import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { changeWorkAttempt, listWorkAttempts, recordTaskEvent, register, send } from "../src/bus.js";
import { closeDb, getDb } from "../src/db.js";

const dir = mkdtempSync(join(tmpdir(), "bus-attempt-migration-"));
process.env.AGENT_BUS_DIR = dir;
try {
  // Pre-backlog schema: no execution tables, session_id, task review columns or team.
  const legacy = new Database(join(dir, "bus.db"));
  try {
    legacy.exec(`CREATE TABLE agents(name TEXT PRIMARY KEY,capabilities TEXT NOT NULL DEFAULT '[]',
      registered_at INTEGER NOT NULL,last_seen INTEGER NOT NULL,paused INTEGER NOT NULL DEFAULT 0,project TEXT,area TEXT);
      CREATE TABLE tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,description TEXT,thread_id TEXT NOT NULL,
        requested_by TEXT NOT NULL,claimed_by TEXT,state TEXT NOT NULL,priority INTEGER NOT NULL DEFAULT 0,cwd TEXT,
        blocked_reason TEXT,blocked_on_task_id INTEGER,result TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
        claimed_at INTEGER,finished_at INTEGER,project TEXT);
      INSERT INTO agents(name,registered_at,last_seen,project) VALUES('old-holder',1,1,'legacy');
      INSERT INTO tasks(title,thread_id,requested_by,claimed_by,state,created_at,updated_at,project)
        VALUES('Old task','old-thread','old-holder','old-holder','working',1,1,'legacy');`);
  } finally { legacy.close(); }
  const key = { project: "legacy", task_id: 1 };
  const who = { agent: "old-holder", session_id: "registered-session" };
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(listWorkAttempts(key).work_events, [], "opening or reading must not fabricate a past assignment");
    assert.deepEqual(getDb().pragma("foreign_key_check"), []);
    closeDb();
  }
  register({ project: key.project, name: who.agent, session_id: who.session_id, replace: true });
  register({ project: key.project, name: "reviewer" });
  const first = changeWorkAttempt({ ...key, ...who, action: "start" });
  const [observed] = listWorkAttempts(key).work_events;
  assert.equal(observed!.kind, "observed_assignment"); assert(Number(observed!.created_at) > 1);
  // Upgrade a database with a live lease and the original unconditional trigger.
  getDb().exec(`DROP TRIGGER execution_session_rebind_v2;
    CREATE TRIGGER execution_session_rebind AFTER UPDATE OF session_id ON agents BEGIN
      UPDATE execution_attempts SET state='needs_reconciliation',interruption='session_rebound' WHERE agent=OLD.name AND state='running'; END;`);
  const beforeRefresh = listWorkAttempts(key);
  const registration = { project: key.project, name: who.agent, session_id: who.session_id };
  for (let i = 0; i < 2; i++) {
    closeDb();
    assert.throws(() => register(registration), { code: "NAME_TAKEN" });
    register({ ...registration, replace: true });
    assert.deepEqual(listWorkAttempts(key), beforeRefresh, "a refresh neither interrupts nor renews the lease");
  }
  assert.throws(() => changeWorkAttempt({ ...key, ...who, action: "renew", attempt_id: first.attempt.id, lease_token: "x".repeat(36) }), {code: "ATTEMPT_STALE"});
  changeWorkAttempt({ ...key, ...who, attempt_id: first.attempt.id, lease_token: first.lease_token,
    action: "finish", outcome: "failed", summary: "Reported old work" });
  const event = (by_agent: string) => recordTaskEvent({ by_agent, task_id: key.task_id, message: "Detailed feedback" });
  event(who.agent);
  send({ from: "reviewer", to: who.agent, content: "task #1: request mentioned only" });
  assert.equal(listWorkAttempts(key).pending_event_count, 0);
  const request = send({ from: "reviewer", to: who.agent, content: "Direct request", work: {
    intent: "request", action_required: true, summary: "Recheck", requested_action: "Read source", task_id: key.task_id,
  } });
  const feedback = Array.from({ length: 34 }, () => event("reviewer").id);
  closeDb();
  const page = listWorkAttempts(key);
  assert.equal(page.pending_event_count, feedback.length + 1);
  assert.equal(page.work_events.length, 20); assert.equal(page.has_more_events, true);
  assert.deepEqual(page.work_events.map(e => e.source_event_id), feedback.slice(-20).reverse());
  const older = listWorkAttempts({ ...key, before_event_id: page.next_before_event_id });
  assert(older.work_events.some(e => e.kind === "message_request" && e.source_message_id === request.id));
  assert(!JSON.stringify(page).includes("Detailed feedback"));
  const next = changeWorkAttempt({ ...key, ...who, action: "start" });
  assert.equal(next.attempt.event_ids.length, 32);
  assert.equal(listWorkAttempts(key).pending_event_count, 3);
  register({ ...registration, replace: true, session_id: "successor" });
  register({ ...registration, replace: true });
  assert.equal(listWorkAttempts(key).attempts[0]!.state, "needs_reconciliation");
  assert.throws(() => changeWorkAttempt({ ...key, ...who, action: "renew", attempt_id: next.attempt.id, lease_token: next.lease_token }), {code:"ATTEMPT_STALE"});
  console.log("PASS Local legacy trigger upgrade and same-session refresh; A -> B -> A cannot restore the old lease");
  closeDb();
  assert.equal(listWorkAttempts(key).pending_event_count, 3);
  let interrupted = next;
  for (const patch of [{ session_id: null }, { area: "other" }]) {
    changeWorkAttempt({ ...key, ...who, action: "reconcile", attempt_id: interrupted.attempt.id, outcome: "retry", summary: "Checked external effects" });
    interrupted = changeWorkAttempt({ ...key, ...who, action: "start" });
    register({ ...registration, replace: true, ...patch });
    register({ ...registration, replace: true });
    assert.throws(() => changeWorkAttempt({ ...key, ...who, action: "renew", attempt_id: interrupted.attempt.id, lease_token: interrupted.lease_token }), {code:"ATTEMPT_STALE"});
  }
  console.log("PASS migration from pre-attempt claimed task: idempotent reopen, observed assignment, feedback and direct-request capture, bounded work and event paging");
} finally { closeDb(); rmSync(dir, { recursive: true, force: true }); }
