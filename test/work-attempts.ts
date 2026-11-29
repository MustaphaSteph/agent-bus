import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { assignTask, changeWorkAttempt, createTask, getTask, handoffTask, listWorkAttempts, recordTaskEvent, register, submitReview, updateTask } from "../src/bus.js";
import { closeDb, getDb } from "../src/db.js";
import { BusError } from "../src/util/errors.js";

const dir = mkdtempSync(join(tmpdir(), "bus-attempt-"));
process.env.AGENT_BUS_DIR = dir;
const clients = new Set<Client>();
async function openClient() {
  const client = new Client({ name: "attempt-fixture", version: "1" });
  clients.add(client);
  await client.connect(new StdioClientTransport({
    command: resolve("node_modules/.bin/tsx"), args: [resolve("src/mcp/server.ts")],
    cwd: dir, env: { PATH: process.env.PATH!, AGENT_BUS_DIR: dir },
  }));
  return client;
}
async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const [body, ...guidance] = result.content as { text: string }[];
  return { error: Boolean(result.isError), data: JSON.parse(body!.text), guidance: guidance.map(b => b.text).join("\n") };
}
function unrelatedState() {
  const db = getDb();
  return ["messages", "agents", "tasks", "task_events"].map(t => db.prepare("SELECT * FROM " + t + " ORDER BY rowid").all());
}
const isBusError = (error: unknown) => error instanceof BusError;
try {
  const scope = { project: "attempts", team: "core", area: "editor" };
  const holder = { agent: "worker", session_id: "worker-session" };
  register({ ...scope, name: "owner" });
  register({ ...scope, name: holder.agent, session_id: holder.session_id });
  const task = createTask({ ...scope, requested_by: "owner", title: "Review separately", independent_review: true, review_required: true });
  const key = { ...scope, task_id: task.id }, start = { ...key, ...holder, action: "start" };
  assert.throws(() => changeWorkAttempt(start), isBusError);
  assignTask({ task_id: task.id, to_agent: holder.agent });
  const before = unrelatedState();
  const changes = () => getDb().prepare("SELECT total_changes()").pluck().get();
  const n = changes();
  const initial = listWorkAttempts(key);
  assert.equal(initial.task_id, task.id);
  assert.equal(initial.attempts.length, 0);
  assert(initial.work_events.some(e => e.kind === "assigned"));
  assert(initial.pending_event_count > 0);
  assert.equal(changes(), n, "timeline must be a pure read");
  for (const patch of [{ project: "other" }, { team: undefined }, { area: undefined }, { area: "*" }]) {
    assert.throws(() => listWorkAttempts({ ...key, ...patch }), isBusError);
    assert.throws(() => changeWorkAttempt({ ...start, ...patch }), isBusError);
  }
  for (const patch of [{ agent: "owner" }, { session_id: "another-session" }, { session_id: "" }]) {
    assert.throws(() => changeWorkAttempt({ ...start, ...patch }), isBusError);
  }
  const db = getDb();
  db.exec("CREATE TEMP TRIGGER abort_event_claim BEFORE UPDATE OF attempt_id ON execution_work_events BEGIN SELECT RAISE(ABORT,'injected claim failure'); END");
  assert.throws(() => changeWorkAttempt(start), /injected claim failure/);
  db.exec("DROP TRIGGER temp.abort_event_claim");
  assert.deepEqual(listWorkAttempts(key), initial, "failed event binding must roll back both the attempt and event changes");
  for (const [set, reset] of [["paused=1", "paused=0"], ["removed_at=1", "removed_at=NULL"]]) {
    db.prepare("UPDATE agents SET " + set + " WHERE name=?").run(holder.agent);
    assert.throws(() => changeWorkAttempt(start), isBusError);
    db.prepare("UPDATE agents SET " + reset + " WHERE name=?").run(holder.agent);
  }
  const a = await openClient(), b = await openClient();
  const tools = (await a.listTools()).tools;
  for (const name of ["work_attempts", "work_attempt_update"]) {
    const tool = tools.find(t => t.name === name)!;
    assert.match(tool.description!, /Required workflow:/);
    assert(tool.inputSchema.properties?.task_id);
  }
  assert.equal(tools.find(t => t.name === "work_attempts")!.annotations?.readOnlyHint, true);
  assert((await call(a, "work_attempts", { project: scope.project, task_id: task.id })).error);
  const invalid = await call(b, "work_attempt_update", { ...start, session_id: "wrong-session" });
  assert(invalid.error); assert.equal(invalid.data.error.code, "ATTEMPT_FORBIDDEN");
  const race = await Promise.all([a, b].map(c => call(c, "work_attempt_update", start)));
  assert.equal(race.filter(r => !r.error).length, 1, "two MCP processes must not both acquire a lease");
  assert.equal(race.find(r => r.error)!.data.error.code, "ATTEMPT_BUSY");
  const { attempt, lease_token } = race.find(r => !r.error)!.data;
  assert.match(lease_token, /^[A-Za-z0-9._~-]{32,128}$/);
  assert(!race.some(r => r.guidance.includes(lease_token)));
  const hash = createHash("sha256").update(lease_token).digest("hex");
  assert.equal(db.prepare("SELECT token_hash FROM execution_attempts WHERE id=?").pluck().get(attempt.id), hash);
  assert.equal(attempt.state, "running");
  assert.equal(attempt.agent, holder.agent);
  assert.equal(attempt.session_id, holder.session_id);
  const target = { ...key, ...holder, attempt_id: attempt.id };
  const cred = { ...target, lease_token };
  const renew = await call(a, "work_attempt_update", { ...cred, action: "renew" });
  assert(!renew.error); assert(!Object.hasOwn(renew.data, "lease_token"));
  assert(!JSON.stringify(renew.data).includes(lease_token));
  for (const action of ["renew", "finish"]) {
    const r = await call(b, "work_attempt_update", { ...cred, action, lease_token: "x".repeat(36),
      ...(action === "finish" ? { outcome: "succeeded", summary: "Not authorized" } : {}) });
    assert(r.error); assert(!JSON.stringify(r.data).includes(lease_token));
  }
  const live = (await call(a, "work_attempts", key)).data;
  assert.equal(live.attempts.length, 1);
  assert(!JSON.stringify(live).includes(lease_token));
  assert(!JSON.stringify(live).includes(hash));
  await a.close(); clients.delete(a);
  await b.close(); clients.delete(b);
  closeDb();
  const restarted = await openClient();
  assert.deepEqual((await call(restarted, "work_attempts", key)).data, live);
  const result = await call(restarted, "work_attempt_update", { ...cred, action: "finish", outcome: "succeeded", summary: "Fixture report" });
  assert(!result.error); assert.equal(result.data.attempt.state, "succeeded");
  assert.equal(result.data.attempt.summary, "Fixture report");
  assert(!Object.hasOwn(result.data, "lease_token"));
  assert.deepEqual(unrelatedState(), before, "attempt operations must not alter delivery, task state, review, or presence");
  assert.equal(getTask(task.id).review_state, "pending");

  submitReview({ task_id: task.id, reviewer: "owner", approved: false, notes: "Recheck the output" });
  assert(listWorkAttempts(key).work_events.some(e => e.kind === "review_changes_requested"));
  const next = changeWorkAttempt(start);
  const second = next.attempt;
  assert(second.id > attempt.id);
  const page = listWorkAttempts({ ...key, limit: 1 });
  assert.equal(page.attempts[0]!.id, second.id);
  assert.equal(page.next_before_id, second.id);
  assert.deepEqual(listWorkAttempts({ ...key, limit: 1, before_id: page.next_before_id }).attempts.map(x => x.id), [attempt.id]);
  const realNow = Date.now;
  try {
    Date.now = () => Number(second.lease_until) + 1;
    const expired = { ...target, attempt_id: second.id };
    const beforeRead = changes();
    assert.equal(listWorkAttempts(key).attempts[0]!.state, "needs_reconciliation");
    assert.equal(changes(), beforeRead);
    assert.throws(() => changeWorkAttempt({ ...expired, lease_token: next.lease_token, action: "finish", outcome: "succeeded", summary: "Expired" }), isBusError);
    const reconciled = changeWorkAttempt({ ...expired, action: "reconcile", outcome: "retry", summary: "Checked actual state" });
    assert.equal(reconciled.attempt.state, "retried"); assert(!Object.hasOwn(reconciled, "lease_token"));
    const retried = changeWorkAttempt(start);
    assert.deepEqual(retried.attempt.event_ids, second.event_ids);
    assert.notEqual(retried.lease_token, next.lease_token);
    Date.now = () => Number(retried.attempt.lease_until) + 1;
    const reconcile = { ...key, ...holder, action: "reconcile", summary: "Checked actual state" };
    changeWorkAttempt({ ...reconcile, attempt_id: retried.attempt.id, outcome: "retry" });
    const last = changeWorkAttempt(start);
    Date.now = () => Number(last.attempt.lease_until) + 1;
    assert.throws(() => changeWorkAttempt({ ...reconcile, attempt_id: last.attempt.id, outcome: "retry" }),
      (e: unknown) => e instanceof BusError && e.code === "ATTEMPT_RETRY_LIMIT");
    changeWorkAttempt({ ...reconcile, attempt_id: last.attempt.id, outcome: "blocked" });
  } finally { Date.now = realNow; }

  const newHolder = { agent: "next-worker", session_id: "next-session" };
  register({ ...scope, name: newHolder.agent, session_id: newHolder.session_id });
  const transferTask = createTask({ ...scope, requested_by: "owner", title: "Transfer during execution" });
  assignTask({ task_id: transferTask.id, to_agent: holder.agent });
  const oldKey = { ...scope, task_id: transferTask.id };
  const previous = changeWorkAttempt({ ...oldKey, ...holder, action: "start" }).attempt;
  handoffTask({ task_id: transferTask.id, from_agent: holder.agent, to_agent: newHolder.agent, reason: "Transfer", memory: null });
  const sameScope = { ...oldKey, ...newHolder };
  assert.equal(listWorkAttempts(oldKey).scope_gate_event_id, null);
  const closePrevious = { ...sameScope, action: "reconcile", attempt_id: previous.id, summary: "Inspected former attempt" };
  assert.throws(() => changeWorkAttempt({ ...closePrevious, outcome: "retry" }),
    (e: unknown) => e instanceof BusError && e.code === "ATTEMPT_FORBIDDEN");
  changeWorkAttempt({ ...closePrevious, outcome: "blocked" });
  const own = changeWorkAttempt({ ...sameScope, action: "start" });
  assert(own.attempt.event_ids.every(id => !previous.event_ids.includes(id)));
  const moved = { ...oldKey, area: "new-area" };
  const destination = { agent: "destination", session_id: "destination-session" };
  register({ ...scope, area: moved.area, name: destination.agent, session_id: destination.session_id });
  getDb().prepare("UPDATE tasks SET area=?,claimed_by=? WHERE id=?").run(moved.area, destination.agent, transferTask.id);
  assert.throws(() => listWorkAttempts(oldKey), (e: unknown) => e instanceof BusError && e.code === "TASK_NOT_FOUND");
  const notice = await call(restarted, "work_attempts", moved);
  assert(!notice.error); assert.deepEqual(notice.data.attempts, []);
  assert.match(notice.guidance, /scope_event_id/);
  const gate = notice.data.scope_gate_event_id;
  assert(Number.isSafeInteger(gate));
  for (const hidden of [newHolder.agent, newHolder.session_id, own.lease_token, closePrevious.summary]) {
    assert(!JSON.stringify(notice.data).includes(hidden));
  }
  const movedStart = { ...moved, ...destination, action: "start" };
  assert.equal((await call(restarted, "work_attempt_update", movedStart)).data.error.code, "ATTEMPT_UNCERTAIN");
  const resolution = await call(restarted, "work_attempt_update", {
    ...moved, ...destination, action: "reconcile", scope_event_id: gate, outcome: "succeeded", summary: "Inspected externally",
  });
  assert(!resolution.error); assert.equal(resolution.data.scope_gate.id, gate);
  assert.match(resolution.guidance, /not an execution attempt/);
  assert(!Object.hasOwn(resolution.data, "attempt")); assert(!Object.hasOwn(resolution.data, "lease_token"));
  const afterGate = listWorkAttempts(moved);
  assert.equal(afterGate.scope_gate_event_id, null); assert.deepEqual(afterGate.attempts, []);
  assert.equal(getTask(transferTask.id).state, "claimed");
  assert.equal(changeWorkAttempt(movedStart).attempt.state, "running");

  const enrolled = createTask({ ...scope, requested_by: "owner", title: "Completion gates", independent_review: true, review_required: true });
  assignTask({ task_id: enrolled.id, to_agent: holder.agent });
  const work = { ...scope, ...holder, task_id: enrolled.id };
  const acquire = () => changeWorkAttempt({ ...work, action: "start" });
  const finish = (lease: ReturnType<typeof acquire>, outcome: "succeeded" | "failed") =>
    changeWorkAttempt({ ...work, action: "finish", attempt_id: lease.attempt!.id, lease_token: lease.lease_token, outcome, summary: "Local fixture report" });
  const cliDone = (id: number) => spawnSync(resolve("node_modules/.bin/tsx"), [resolve("src/cli/index.ts"), "task-done", String(id), "--by", holder.agent, "--result", "Fixture result"],
    { cwd: dir, env: { PATH: process.env.PATH, AGENT_BUS_DIR: dir }, encoding: "utf8", timeout: 15000 });
  const complete = { agent: holder.agent, task_id: enrolled.id, state: "completed" as const };
  const review = (approved: boolean) => submitReview({ task_id: enrolled.id, reviewer: "owner", approved });
  const firstLease = acquire();
  review(true);
  const priorTask = getTask(enrolled.id);
  assert.throws(() => updateTask(complete), (e: unknown) => e instanceof BusError && e.code === "ATTEMPT_NOT_READY");
  const denied = cliDone(enrolled.id);
  assert.equal(denied.status, 1); assert.match(denied.stderr, /ATTEMPT_NOT_READY: inspect work_attempts/);
  const deniedRpc = await call(restarted, "update_task", complete);
  assert(deniedRpc.error); assert.equal(deniedRpc.data.error.code, "ATTEMPT_NOT_READY");
  assert(!/SQLITE|RAISE\(|execution_attempts/.test(denied.stderr + deniedRpc.data.error.message));
  assert.deepEqual(getTask(enrolled.id), priorTask);
  assert.equal(getDb().prepare("SELECT count(*) FROM task_events WHERE task_id=? AND event_type='result'").pluck().get(enrolled.id), 0);
  finish(firstLease, "failed");
  assert.equal((await call(restarted, "update_task", complete)).data.error.code, "ATTEMPT_NOT_READY");
  review(false);
  finish(acquire(), "succeeded");
  assert.equal((await call(restarted, "update_task", complete)).data.error.code, "TASK_REVIEW_REQUIRED");
  review(true);
  recordTaskEvent({ task_id: enrolled.id, by_agent: "owner", message: "Additional work" });
  assert.equal((await call(restarted, "update_task", complete)).data.error.code, "ATTEMPT_NOT_READY");
  finish(acquire(), "succeeded");
  const ok = cliDone(enrolled.id);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(getTask(enrolled.id).state, "completed");

  const legacy = createTask({ ...scope, requested_by: "owner", title: "Never enrolled", independent_review: true, review_required: true });
  assignTask({ task_id: legacy.id, to_agent: holder.agent });
  submitReview({ task_id: legacy.id, reviewer: "owner", approved: true });
  assert.equal((await call(restarted, "update_task", { ...complete, task_id: legacy.id })).data.state, "completed");
  console.log("PASS Local direct, CLI and stdio MCP completion: enrolled conflicts, independent review, reviewed success, unchanged unenrolled tasks");
  console.log("PASS Local work attempts: exact scope/session, MCP discovery and two-process race, restart, lease recovery, pagination, independent review and no transport side effects");
} finally {
  try { for (const client of clients) await client.close(); }
  finally { closeDb(); rmSync(dir, { recursive: true, force: true }); }
}
