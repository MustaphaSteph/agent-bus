import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const previous = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(), "agent-bus-brief-sources-"));
process.env.AGENT_BUS_DIR = dir;
const { closeDb, getDb } = await import("../src/db.js");
try {
  const { collectBriefSources } = await import("../src/core/brief-sources.js");
  const bus = await import("../src/bus.js");
  const scope = { project: "app", team: "red" };
  const actor = { ...scope, by_agent: "writer", area: "api" };
  const read = (s: { project: string; team?: string; repo_id?: string } = scope) =>
    collectBriefSources({ ...s, query: "release" });
  const note = { key: "release", kind: "plan" as const, status: "active" as const,
    title: "Checklist", summary: "Review scope", content: "PRIVATE body", expected_version: 0 };
  for (const [name, project, team] of [
    ["writer", "app", "red"], ["peer", "app", "blue"], ["solo", "app", undefined], ["other", "lib", "red"],
  ] as const) {
    const partition = { project, team };
    bus.register({ ...partition, area: "api", name });
    const by = { ...partition, by_agent: name };
    bus.writeKnowledge({ ...by, ...note, summary: name });
    bus.recordDecision({ ...by, decision: name, rationale: "PRIVATE rationale" });
    bus.openQuestion({ ...by, area: "api", key: "release", question: name, decision_maker: "owner" });
    const task = bus.createTask({ ...partition, requested_by: name, title: name, description: "PRIVATE description" });
    bus.recordTestResult({ ...by, task_id: task.id, command: "PRIVATE command", status: "failed", output_summary: name });
  }
  for (const repo_id of ["client", "server"]) {
    const repo = { ...scope, repo_id, by_agent: "writer" };
    bus.writeKnowledge({ ...repo, ...note, summary: repo_id });
    bus.writeGoalStatus({ ...repo, goal_id: "release", expected_version: 0, title: "Release",
      data: { owner: "writer", objective: "Ship", state: "review", summary: repo_id, next_action: "Review" } });
    const linked = { ...actor, repo_id, goal_id: "release" };
    bus.recordDecision({ ...linked, decision: repo_id });
    bus.openQuestion({ ...linked, key: "release", question: repo_id, decision_maker: "owner" });
  }
  const rows = read();
  assert.deepEqual(rows.map(r => r.kind).sort(), ["decision", "knowledge", "question", "task", "test"]);
  assert(rows.every(r => (r.title + r.text).includes("writer")));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  const unscoped = read({ project: "app" });
  assert.equal(unscoped.length, 5);
  assert(unscoped.every(r => (r.title + r.text).includes("solo")));
  assert.deepEqual(unscoped.find(r => r.kind === "test")!.lookup, {});
  const client = { ...scope, repo_id: "client" };
  const scoped = read(client);
  assert.deepEqual(scoped.map(r => r.kind).sort(), ["decision", "knowledge", "knowledge", "question"]);
  assert(scoped.every(r => r.text.includes("client")));
  assert.doesNotMatch(JSON.stringify(scoped), /server/);
  assert.deepEqual(scoped.find(r => r.id === "release@1")!.lookup,
    { tool: "knowledge_get", input: { ...client, key: "release", version: 1 } });
  const question = scoped.find(r => r.kind === "question")!;
  assert.deepEqual(question.lookup, { tool: "question_get", input: { ...client, area: "api",
    question_id: Number(question.id), source_preview_chars: 0 } });
  const decision = scoped.find(r => r.kind === "decision")!;
  assert.deepEqual(decision.lookup, { tool: "list_decisions", input: { ...client, area: "api",
    id: Number(decision.id), exact_scope: true, status: "active", source_preview_chars: 0 } });
  assert.deepEqual(read({ ...scope, repo_id: "missing" }), []);
  assert.deepEqual(read({ ...scope, team: "*" }), []);
  const peerTask = read({ ...scope, team: "blue" }).find(r => r.kind === "task")!;
  bus.recordTestResult({ ...actor, task_id: Number(peerTask.id), status: "passed",
    command: "test", output_summary: "Mismatched task" });
  assert.deepEqual(read(), rows);

  const id = (kind: string) => Number(rows.find(r => r.kind === kind)!.id);
  const write = { ...scope, by_agent: "writer", ...note };
  bus.writeKnowledge({ ...write, expected_version: 1, summary: "New scope" });
  assert.equal(read().find(r => r.kind === "knowledge")!.id, "release@2");
  bus.writeKnowledge({ ...write, expected_version: 2, status: "archived" });
  const latest = bus.recordDecision({ ...actor, decision: "New approach", supersedes_id: id("decision") });
  bus.updateQuestion({ ...actor, question_id: id("question"), expected_version: 1, action: "cancel", reason: "Obsolete" });
  bus.cancelTask({ agent: "writer", task_id: id("task") });
  const db = getDb();
  db.prepare("DELETE FROM test_results WHERE id=?").run(id("test"));
  assert.deepEqual(read().map(r => [r.kind, r.id]), [["decision", String(latest.id)]]);
  bus.recordDecision({ ...actor, decision: "api_key=PRIVATE", supersedes_id: latest.id });
  bus.writeKnowledge({ ...write, key: "ghp_PRIVATE123456789", title: "Safe label" });
  bus.writeKnowledge({ ...write, key: "next", summary: "Bearer PRIVATE1234" });
  bus.openQuestion({ ...actor, key: "token", question: "claim_token=PRIVATE", decision_maker: "owner" });
  bus.createTask({ ...scope, requested_by: "writer", title: "https://user:PRIVATE@example.com" });
  bus.recordTestResult({ ...actor, status: "passed", command: "test", output_summary: "password: PRIVATE" });
  assert.deepEqual(read(), []);

  const message = bus.send({ from: "writer", to: "writer", content: "PRIVATE chat" });
  const source = { kind: "message" as const, message_id: message.id };
  bus.recordDecision({ ...actor, source, decision: "Review first" });
  bus.openQuestion({ ...actor, source, key: "review", question: "Review when?", decision_maker: "owner" });
  assert.equal(read().length, 2);
  assert.doesNotMatch(JSON.stringify(read()), /PRIVATE/);
  db.prepare("DELETE FROM messages WHERE id=?").run(message.id);
  assert.deepEqual(read(), []);
  for (let i = 0; i < 70; i++) bus.createTask({ ...scope, requested_by: "writer", title: "task-release-check-" + i });
  assert.equal(read().length, 64);
  console.log("PASS brief source isolation, lookups, lifecycle, redaction and bounds");
} finally {
  closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
