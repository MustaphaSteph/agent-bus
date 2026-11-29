import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "bus-question-blockers-"));
process.env.AGENT_BUS_DIR = home;
const bus = await import("../src/bus.js");
const { closeDb, getDb } = await import("../src/db.js");
const scope = { project: "fixture", team: "core" };
try {
  for (const name of ["pm","builder","reviewer"]) bus.register({ name, ...scope });
  const task = (title: string) => {
    const t = bus.createTask({ ...scope, title, requested_by: "pm" });
    return bus.claimTask({ agent: "builder", task_id: t.id });
  };
  const a = task("First"), b = task("Second"), c = task("Context only");
  const input = { ...scope, key: "release", decision_maker: "Owner", question: "Which environment?", by_agent: "pm",
    task_id: c.id, blocking_task_ids: [b.id, a.id] };
  assert.throws(() => bus.openQuestion({ ...input, by_agent: "reviewer" }), /requester, holder/);
  assert.throws(() => bus.openQuestion({ ...input, blocking_task_ids: [a.id, a.id] }), /Duplicate/);
  const q = bus.openQuestion(input).question;
  assert.equal(getDb().prepare("SELECT COUNT(*) FROM messages WHERE thread_id=? AND to_agent='builder'").pluck().get(`owner-question-${q.id}`), 1);
  assert.deepEqual(q.blocking_task_ids, [a.id,b.id]);
  for (const sql of ["DELETE FROM owner_question_blockers", "UPDATE owner_question_blockers SET task_id=task_id",
    "INSERT INTO owner_question_blockers(question_id,task_id) VALUES(?,?)"]) {
    assert.throws(() => getDb().prepare(sql).run(...(sql.startsWith("INSERT") ? [q.id,c.id] : [])), /immutable/);
  }
  assert.equal(bus.openQuestion({ ...input, blocking_task_ids: [a.id,b.id] }).reused, true);
  assert.throws(() => bus.openQuestion({ ...input, blocking_task_ids: [a.id] }), /original blocking tasks/);
  assert.equal(bus.listQuestions({ ...scope, blocking_task_id: b.id }).items[0]?.id, q.id);
  assert.equal(bus.listQuestions({ ...scope, task_id: b.id }).items.length, 0);
  const finish = (id: number) => bus.updateTask({ agent: "builder", task_id: id, state: "completed" });
  const review = (approved: boolean) => bus.submitReview({ task_id: b.id, reviewer: "reviewer", approved });
  const blocked = (fn: () => unknown) => assert.throws(fn, { code: "TASK_QUESTION_BLOCKED" });
  closeDb();
  blocked(() => finish(a.id)); blocked(() => review(true));
  const before = bus.getTask(a.id);
  const child = spawnSync("node_modules/.bin/tsx", ["src/cli/index.ts", "task-done", String(a.id), "--by", "builder", "--result", "Must not persist"], { encoding: "utf8", env: process.env });
  assert.equal(child.status, 1); assert.match(child.stderr, /requires a current answer/);
  assert.deepEqual(bus.getTask(a.id), before, "Rejected CLI completion cannot move claimed tasks to working");
  const result = bus.taskResult(b.id, 1);
  assert.equal(result.has_more_owner_questions, false);
  assert.equal(bus.getQuestion(result.pending_owner_questions[0]!).question.id, q.id);
  for (const patch of [{ manager_reviewed: true }, { review_state: "approved" as const }]) {
    blocked(() => bus.updateTask({ agent: "builder", task_id: b.id, ...patch }));
  }
  assert.equal(bus.getTask(b.id).review_state, "none");
  assert.equal(review(false).review_state, "changes_requested");
  assert.equal(finish(c.id).state, "completed", "Context-only task is not blocked");
  const answer = { ...scope, question_id: q.id, action: "answer", expected_version: 1, expected_decision_id: null, summary: "Staging", answer: "Staging only." };
  bus.writeLocalQuestion(answer);
  getDb().prepare("UPDATE tasks SET team='other' WHERE id=?").run(b.id);
  const moved = bus.taskResult(b.id);
  assert.deepEqual(moved.pending_owner_questions, []);
  assert.deepEqual(moved.owner_question_gate.risks, [{ task_id: b.id, question_id: null }]);
  assert.equal(bus.getQuestion({ ...scope, question_id: q.id }).answer_current, false);
  blocked(() => finish(a.id)); blocked(() => review(true));
  getDb().prepare("UPDATE tasks SET team='core' WHERE id=?").run(b.id);
  // A historical answer is not a current answer for tasks still in the original scope.
  getDb().prepare("UPDATE tasks SET area='retired' WHERE id=?").run(c.id);
  blocked(() => finish(a.id));
  getDb().prepare("UPDATE tasks SET area=NULL WHERE id=?").run(c.id);
  assert.equal(review(true).review_state, "approved");
  assert.deepEqual(bus.taskResult(a.id).pending_owner_questions, []);
  assert.equal(finish(a.id).state, "completed");
  assert.equal(bus.openQuestion(input).reused, true);
  assert.throws(() => bus.openQuestion({ ...input, key: "late" }), /nonterminal/);
  bus.writeLocalQuestion({ ...scope, question_id: q.id, action: "reopen", expected_version: 2, reason: "Changed target" });
  blocked(() => finish(b.id));
  assert.equal(bus.getTask(a.id).state, "completed");
  const report = bus.finalReport({ ...scope, state: "completed" });
  assert.equal(report.safe_to_push, false);
  assert(report.known_risks.some(r => r.includes(`Task #${a.id} needs a current answer`)));
  bus.updateQuestion({ ...scope, question_id: q.id, by_agent: "pm", action: "cancel", expected_version: 3, reason: "No longer required" });
  assert.equal(finish(b.id).state, "completed");
  assert(!bus.finalReport(scope).known_risks.some(r => r.includes("needs a current answer")));
  const concurrent = task("Concurrent gate or finish"), payload = join(home, "race.json");
  writeFileSync(payload, JSON.stringify({ key: "race", question: "Still needed?", decision_maker: "Owner", blocking_task_ids: [concurrent.id] }));
  const cli = (...args: string[]) => promisify(execFile)("node_modules/.bin/tsx", ["src/cli/index.ts", ...args], { env: process.env });
  const [opened, finished] = await Promise.allSettled([
    cli("question", "open", "--project", scope.project, "--team", scope.team, "--by", "pm", "--file", payload),
    cli("task-done", String(concurrent.id), "--by", "builder", "--result", "Fixture result"),
  ]);
  assert.notEqual(opened.status, finished.status);
  if (opened.status === "fulfilled") {
    assert.equal(bus.getTask(concurrent.id).state, "claimed");
    assert.equal(bus.taskResult(concurrent.id).pending_owner_questions.length, 1);
    assert.match(finished.status === "rejected" ? String(finished.reason.stderr) : "", /requires a current answer/);
  } else {
    assert.match(String(opened.reason.stderr), /nonterminal/);
    assert.equal(bus.getTask(concurrent.id).state, "completed");
    assert.equal(bus.taskResult(concurrent.id).pending_owner_questions.length, 0);
  }
  console.log("PASS persisted multi-task question gates, exact links, role checks, aliases, negative review, reopen and cancel without rewriting completed work");
} finally { closeDb(); rmSync(home, { recursive: true, force: true }); }
