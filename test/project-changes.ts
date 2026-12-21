import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-project-changes-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { dispatchProjectContext } = await import("../src/mcp/project-context.js");

const scope = { project: "demo", team: "red" };
const repo = { ...scope, repo_id: "editor" };
const read = (extra: object = {}) => dispatchProjectContext("project_context",
  { ...scope, view: "catch_up", changes_only: true, ...extra }) as {
    events: Array<{ seq: number; category: string; ref: number; at: number; actor: string | null; verified: boolean;
      files?: { paths: string[]; source: string }; reported_test?: string;
      observed_at?: number; revision?: string; reason_preview?: string; citation_count?: number;
      signal: string; title: string | null; drill_down: { tool: string; key?: string; version?: number } }>;
    next: string; next_cursor: number; has_more: boolean;
    event_budget: { required_chars?: number; used_chars: number };
  };
try {
  bus.register({ ...scope, name: "writer", area: "app" });
  bus.register({ ...scope, name: "tester" });
  assert.deepEqual(read().events, []);
  const task = bus.createTask({ ...scope, requested_by: "writer", title: "Legacy task", description: "SECRET",
    changed_files: ["src/claimed.ts", "/SECRET", "../SECRET"] });
  bus.claimTask({ task_id: task.id, agent: "tester" });
  const test = bus.recordTestResult({ task_id: task.id, by_agent: "tester", status: "failed", command: "SECRET" });
  const memory = bus.remember({ ...scope, by_agent: "writer", kind: "handoff", content: "SECRET" });
  const decision = bus.recordDecision({ ...scope, area: "app", by_agent: "writer", decision: "SECRET" });
  const write = { ...repo, key: "design", kind: "plan" as const, status: "proposed" as const,
    by_agent: "writer", title: "New design", content: "SECRET", summary: "SECRET", expected_version: 0, task_id: task.id };
  const first = bus.writeKnowledge(write);
  bus.writeKnowledge({ ...write, expected_version: 1, status: "archived" });
  bus.writeKnowledge({ ...write, repo_id: "other", title: "Other repo" });
  for (const [name, project, team] of [["blue", "demo", "blue"], ["none", "demo", undefined], ["outside", "other", "red"]] as const) {
    bus.register({ name, project, team });
    bus.writeKnowledge({ ...write, by_agent: name, project, team, task_id: undefined, title: "SECRET-" + name });
  }
  const packet = read(repo);
  assert.deepEqual(packet.events.map(e => e.ref), [first.id + 1, first.id]);
  assert.deepEqual(packet.events.map(e => e.signal), ["archived", "planned"]);
  assert.match(packet.next, /knowledge_get/);
  assert(packet.events.every(e => e.actor === "writer" && !e.verified));
  assert(!/SECRET|Legacy task|Other repo/.test(JSON.stringify(packet)));
  assert(!("tasks" in packet));
  assert.equal(packet.events[1]!.title, write.title);
  assert.equal(packet.events[1]!.at, first.created_at);
  assert.deepEqual(packet.events[1]!.drill_down, { tool: "knowledge_get", key: write.key, version: 1 });
  assert.equal(read({ project: "demo", team: undefined }).events[0]?.actor, "none");
  const full = read();
  assert(!JSON.stringify(full).includes("SECRET"));
  assert(full.events.some(e => e.title === "Other repo"));
  assert.match(full.next, /failed test/);
  const event = (kind: string) => full.events.find(e => e.category === kind)!;
  assert.deepEqual(event("decision").drill_down, { tool: "list_decisions", id: decision.id, area: "app", exact_scope: true, status: "all" });
  assert.equal(event("task").actor, "writer");
  assert.equal(event("task_change").actor, null);
  assert.equal(event("task").files, undefined);
  assert.deepEqual(event("task_change").files?.paths, ["src/claimed.ts"]);
  assert.equal(event("task_change").files?.source, "current_task_claim");
  assert.equal(event("task_change").verified, false);
  assert.equal(event("test").reported_test, "failed");
  assert.equal(event("memory").ref, memory.id);
  assert.equal(event("memory").actor, "writer");
  assert.equal(event("test").actor, "tester");
  assert.equal(event("test").ref, test.id);
  assert.equal(event("test").signal, "test_report");
  assert.equal(event("test").verified, false);
  assert.deepEqual(event("test").drill_down, { tool: "task_result", task_id: task.id });
  for (let i = 0; i < 22; i++) bus.remember({ ...scope, by_agent: "writer", kind: "fact", content: "SECRET" });
  const page = read({ after_event: full.next_cursor });
  assert(page.has_more);
  assert.equal(page.events.length, 20);
  assert(!JSON.stringify(page).includes("SECRET"));
  const last = read({ after_event: page.next_cursor });
  assert.equal(last.events.length, 2);
  assert(!last.has_more);
  assert.deepEqual(read({ ...repo, after_event: packet.next_cursor }).events, []);
  bus.writeKnowledge({ ...write, expected_version: 2 });
  bus.approvePlanAsLocalOperator({ ...repo, key: write.key, expected_knowledge_version: 3,
    expected_approval_id: 0, task_ids: [task.id], reason: "SECRET" });
  const approval = read(repo).events[0]!;
  assert.equal(approval.actor, "human:local-ui");
  assert.equal(approval.signal, "approval_record");
  assert.equal(approval.verified, false);
  assert(!JSON.stringify(approval).includes("SECRET"));
  const cursor = read(repo).next_cursor;
  const paths = ["src/parser.ts", "src/runner.ts", "test/parser.ts", "docs/parser.md"];
  const report = { ...write, kind: "file" as const, status: "active" as const, key: "files",
    title: "Parser fix", summary: "Handle escaped quotes", paths,
    evidence: [{ source: "test" as const, ref: "SECRET" }] };
  bus.writeKnowledge(report);
  const head = "a".repeat(40);
  const snapshot = { ...repo, by_agent: "writer", clone_id: "clone", worktree_id: "tree",
    observation: { observed_at: Date.now() - 1000, head, branch: "main", target_ref: "origin/main",
      target_sha: head, upstream: null, upstream_sha: null,
      dirty: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 }, changed_paths: ["src/git.ts"],
      ahead: null, behind: null, target_ancestor: null, consistent: true, errors: [],
      coverage: { files_truncated: true, ignored_files: false as const, remote: "cached" as const } } };
  bus.recordGitObservation(snapshot);
  const query = { ...repo, after_event: cursor };
  const before = read(query);
  closeDb();
  assert.deepEqual(read(query), before);
  const file = before.events[0]!, git = before.events[1]!;
  assert.deepEqual(file.files, { source: "knowledge_reference", count: 4, truncated: true, paths: paths.slice(0, 3) });
  assert.equal(file.reason_preview, report.summary);
  assert.equal(file.citation_count, 1);
  assert.equal(file.verified, false);
  assert.equal(git.observed_at, snapshot.observation.observed_at);
  assert.equal(git.revision, head);
  assert.equal(git.verified, false);
  assert.deepEqual(git.files, { source: "git_snapshot", count: 1, truncated: true, paths: ["src/git.ts"] });
  assert(!JSON.stringify(before).includes("SECRET"));
  const tiny = read({ ...query, budget_chars: 256 });
  assert.equal(tiny.events.length, 0);
  assert.equal(tiny.next_cursor, cursor);
  assert(tiny.has_more);
  const exact = read({ ...query, budget_chars: tiny.event_budget.required_chars });
  assert.deepEqual(exact.events, [file]);
  assert.equal(exact.event_budget.used_chars, JSON.stringify([file]).length);
  assert.equal(exact.next_cursor, file.seq);
  assert(exact.has_more);
  assert.deepEqual(read({ ...repo, after_event: exact.next_cursor }).events, [git]);
  closeDb();
  process.env.AGENT_BUS_DIR = join(dir, "separate");
  bus.register({ ...scope, name: "writer" });
  bus.recordGitObservation({ ...snapshot, observation: { ...snapshot.observation, changed_paths: ["other.ts"] } });
  const isolated = read(repo);
  assert.equal(isolated.events.length, 1);
  assert.equal(isolated.events[0]!.ref, git.ref);
  assert.deepEqual(isolated.events[0]!.files?.paths, ["other.ts"]);
  console.log("PASS scoped project changes, evidence, attribution, privacy and replay");
} finally {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
}
