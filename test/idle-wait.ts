import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

// Waiting must stay cheap without becoming slow, deaf or invisible.
const dir = mkdtempSync(join(tmpdir(), "agent-bus-idle-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_POLL_MS;
const bus = await import("../src/bus.js");
const { closeDb, getDb } = await import("../src/db.js");
const scope = { project: "p", team: "t" };
const other = () => { const db = new Database(join(dir, "bus.db")); db.pragma("busy_timeout = 5000"); return db; };
const NOTICED_MS = 1200; // Generous for a busy machine; a lost wake-up would take the full wait.

try {
  for (const name of ["a", "b", "sender", "late"]) bus.register({ ...scope, name });
  const outside = other(); // A second connection stands in for another process.
  const send = (to = "a", content = "hi") => outside.prepare(`INSERT INTO messages(from_agent,to_agent,kind,content,status,created_at,thread_id,project,team)
    VALUES('sender',?,'msg',?,'pending',?,'t1','p','t')`).run(to, content, Date.now()).lastInsertRowid as number;
  const timed = async <T>(work: Promise<T>) => { const start = performance.now(); const value = await work; return { value, ms: performance.now() - start }; };
  const agent = (name: string) => outside.prepare("SELECT last_seen, listening_until FROM agents WHERE name=?").get(name) as { last_seen: number; listening_until: number };

  // Idle: few writes, still shown as listening the whole time, and the full wait is respected.
  let writes = 0, lapses = 0, last = outside.pragma("data_version", { simple: true }), done = false;
  const idle = timed(bus.inbox({ ...scope, agent: "a", wait_s: 4 })).finally(() => { done = true; });
  await delay(100);
  while (!done) {
    const version = outside.pragma("data_version", { simple: true });
    if (version !== last) { writes++; last = version; }
    if (!done && agent("a").listening_until <= Date.now()) lapses++;
    await delay(5);
  }
  const quiet = await idle;
  assert.deepEqual(quiet.value, []); assert(quiet.ms >= 3950, `returned after ${quiet.ms} ms`);
  assert(writes <= 6, `an idle listener wrote ${writes} times in 4 s`);
  assert(lapses <= 1, "presence lapsed while listening");

  // Each kind of wait notices a write from another process.
  for (const [label, wait] of [
    ["inbox", () => bus.inbox({ ...scope, agent: "a", wait_s: 10 })],
    ["leased inbox", () => bus.inbox({ ...scope, agent: "a", wait_s: 10, claim_s: 60 })],
    ["previews", () => bus.inboxPreviews({ ...scope, agent: "a", wait_s: 10 })],
    ["ack_and_wait", () => bus.ackAndWait({ ...scope, agent: "a", request_id: "r1", claim_s: 60, wait_s: 10 }).then((result) => result.messages)],
  ] as const) {
    outside.prepare("UPDATE messages SET status='delivered'").run();
    const waiting = timed(wait() as Promise<unknown[]>); await delay(300);
    const sent = performance.now(); send(); const { value } = await waiting;
    assert.equal(value.length, 1, label); assert(performance.now() - sent < NOTICED_MS, `${label} took ${performance.now() - sent} ms`);
  }

  // A write on the same connection counts too: one server can hold both the waiter and the sender.
  outside.prepare("UPDATE messages SET status='delivered'").run();
  const local = timed(bus.inbox({ ...scope, agent: "a", wait_s: 10 })); await delay(200);
  bus.send({ from: "sender", to: "a", content: "same process" });
  assert.equal((await local).value.length, 1); assert((await local).ms < 200 + NOTICED_MS);

  // An expired lease frees its message without any write at all.
  outside.prepare("UPDATE messages SET status='delivered'").run();
  const held = send(); outside.prepare("UPDATE messages SET claim_deadline=?, claimed_by='b', claim_token='x' WHERE id=?").run(Date.now() + 700, held);
  const freed = await timed(bus.inbox({ ...scope, agent: "a", wait_s: 10, claim_s: 60 }));
  assert.equal(freed.value[0]?.id, held); assert(freed.ms > 500 && freed.ms < 700 + NOTICED_MS, `expired lease noticed after ${freed.ms} ms`);

  // Asks, tasks and agent readiness use the same waiting.
  const listening = bus.inbox({ ...scope, agent: "b", wait_s: 10 }); await delay(100);
  const asked = timed(bus.ask({ from: "sender", to: "b", question: "ok?", timeout_s: 10 }));
  const question = (await listening)[0]!; bus.reply({ from: "b", ask_id: question.id, answer: "yes" });
  assert.equal((await asked).value.content, "yes"); assert((await asked).ms < 2 * NOTICED_MS);
  const task = bus.createTask({ ...scope, requested_by: "sender", title: "Watch me" });
  const watched = timed(bus.waitForTask({ task_id: task.id, wait_s: 10 })); await delay(200);
  outside.prepare("UPDATE tasks SET phase='testing', updated_at=? WHERE id=?").run(Date.now() + 1, task.id);
  assert.equal((await watched).value.timed_out, false); assert((await watched).ms < 200 + NOTICED_MS);
  outside.prepare("UPDATE agents SET last_seen=1, listening_until=NULL WHERE name='late'").run();
  const ready = timed(bus.waitForAgents({ ...scope, names: ["late"], timeout_s: 10 })); await delay(200);
  outside.prepare("UPDATE agents SET last_seen=? WHERE name='late'").run(Date.now());
  assert.equal((await ready).value.stale.length, 0); assert((await ready).ms < 200 + NOTICED_MS);

  // A new call with the same request_id takes over even though nothing is written.
  outside.prepare("UPDATE messages SET status='delivered'").run();
  const step = { ...scope, agent: "a", request_id: "r2", claim_s: 60 };
  const replaced = timed(bus.ackAndWait({ ...step, wait_s: 10 })); await delay(200);
  const current = bus.ackAndWait({ ...step, wait_s: 1 });
  assert.equal((await replaced).value.messages.length, 0); assert((await replaced).ms < 200 + NOTICED_MS); await current;

  // Scope filters must not walk a team's whole history on every check.
  outside.transaction(() => { const old = outside.prepare("INSERT INTO messages(from_agent,to_agent,kind,content,status,created_at,delivered_at,thread_id,project,team) VALUES('sender','b','msg','old','delivered',1,1,'t1','p','t')"); for (let i = 0; i < 20000; i++) old.run(); })();
  const plans: string[] = [], db = getDb(), prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => { if (/FROM messages\s+WHERE to_agent/.test(sql)) plans.push((prepare("EXPLAIN QUERY PLAN " + sql).all(...Array(sql.split("?").length - 1).fill(1)) as { detail: string }[]).map((row) => row.detail).join(" ")); return prepare(sql); }) as typeof db.prepare;
  try { for (const read of [bus.inbox, bus.inboxPreviews]) await read({ project: "p", area: "x", team: "t", thread_id: "t1", agent: "a" }); } finally { db.prepare = prepare as typeof db.prepare; }
  assert.equal(plans.length, 2); for (const plan of plans) assert.match(plan, /idx_messages_to_status \(to_agent=\? AND status=\? AND id>\?\)/);
  outside.close();
  console.log(`PASS idle waiting: ${writes} writes in 4 s, steady presence, prompt delivery for every wait, lease expiry, takeover and index use`);
} finally { closeDb(); rmSync(dir, { recursive: true, force: true }); }
