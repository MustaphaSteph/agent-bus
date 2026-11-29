import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOAL_STATUS_PREFIX, type WriteGoalStatusOptions } from "../src/core/goal-status.js";

const child = process.argv.includes("--cas-child");
const previousDir = process.env.AGENT_BUS_DIR;
const dir = child ? process.env.AGENT_BUS_DIR! : mkdtempSync(join(tmpdir(), "agent-bus-goal-test-"));
assert(dir.includes("agent-bus-goal-test-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const scope = { project: "project", team: "team" };
const base: WriteGoalStatusOptions = { ...scope, goal_id: "release", by_agent: "owner", title: "Release current status", expected_version: 0,
  data: { owner: "owner", objective: "Ship reviewed changes", summary: "Review pending", state: "review", next_action: "Ask reviewer" } };
if (child) {
  try { bus.writeGoalStatus({ ...base, goal_id: "concurrent", expected_version: 1 }); console.log("won"); }
  catch (error) { if (error instanceof Error && error.message.includes("KNOWLEDGE_VERSION_CONFLICT")) console.log("conflict"); else throw error; }
  finally { closeDb(); }
} else {
  let count = 0;
  const test = async (name: string, fn: () => unknown | Promise<unknown>) => { await fn(); count++; console.log(`PASS ${name}`); };
  try {
    for (const name of ["owner", "next", "worker"]) bus.register({ name, ...scope });
    bus.register({ name: "foreign", project: "private", team: "secret" });
    const task = bus.createTask({ ...scope, requested_by: "owner", title: "Tracked work" });
    const foreignTask = bus.createTask({ requested_by: "foreign", title: "Private task" });
    const first = bus.send({ from: "owner", to: "worker", content: "Review release" });
    const foreignMessage = bus.send({ from: "foreign", to: "foreign", content: "PRIVATE" });
    const data = { ...base.data, task_ids: [task.id], coverage: { threads: [{ thread_id: first.thread_id!, through_message_id: first.id }], tasks: [{ task_id: task.id, through_event_id: 0 }] } };
    await test("one current status, append-only revisions and bounded brief/search", () => {
      const saved = bus.writeGoalStatus({ ...base, data });
      assert.equal(saved.record?.version, 1); assert.equal(saved.data?.source_revision, null);
      assert.equal(saved.coverage[0]?.state, "reflected");
      assert.equal(bus.searchKnowledge({ ...scope, kind: "goal_status" }).items.length, 1);
      assert(!("content" in bus.searchKnowledge({ ...scope, kind: "goal_status" }).items[0]!));
      assert.match(JSON.stringify(bus.projectContext({ ...scope, budget_chars: 4000 })), /Review pending/);
      assert.throws(() => bus.writeGoalStatus({ ...base, data }), /KNOWLEDGE_VERSION_CONFLICT/);
      assert.throws(() => getDb().prepare("DELETE FROM knowledge_revisions WHERE kind='goal_status'").run(), /append-only/);
    });
    let secondId = 0;
    await test("a stored goal resolves the current task area without crossing teams", () => {
      const linked = () => bus.getGoalStatus({...scope,goal_id:"release",version:1}).linked_tasks[0]!;
      assert.deepEqual((linked() as {lookup:unknown}).lookup,{...scope,task_id:task.id});
      const move=getDb().prepare("UPDATE tasks SET area=?,team=? WHERE id=?");
      try {
        move.run("on-call",scope.team,task.id);
        assert.deepEqual((linked() as {lookup:unknown}).lookup,{...scope,task_id:task.id,area:"on-call"});
        move.run("other-area","other-team",task.id);
        assert.deepEqual(linked(),{id:task.id,unavailable:true});
      } finally { move.run(null,scope.team,task.id); }
    });
    await test("live goal links stay separate from card revisions, quotes and neighboring scopes", () => {
      const isolated = { project: "links", team: "team" };
      const writer = "links-owner";
      bus.register({ name: writer, ...isolated });
      const draft = { ...base, by_agent: writer, data: { ...base.data, owner: writer } };
      const local = { ...isolated, repo_id: "checkout", goal_id: "linked" };
      const saved = bus.writeGoalStatus({ ...draft, ...local });
      for (const other of [{ repo_id: "another" }, { repo_id: undefined }, { goal_id: "another" }]) {
        const s = { ...local, ...other }; bus.writeGoalStatus({ ...draft, ...s });
        bus.openQuestion({ ...s, by_agent:writer, key:"other", question:"Foreign question", decision_maker:"Owner" });
        bus.recordDecision({ ...s, by_agent:writer, decision:"Foreign decision" });
      }
      const actor = { ...local, by_agent:writer };
      const q = bus.openQuestion({ ...actor, key:"staging", question:"x".repeat(250), decision_maker:"Owner" }).question;
      const d = bus.recordDecision({ ...actor, decision:"staging", source:{kind:"external_quote",author:"Owner",text:"Private detail, expand only",reference:"fixture:choice"} });
      const lookup = { ...isolated, repo_id:local.repo_id, question_id:q.id, by_agent:writer };
      bus.updateQuestion({ ...lookup, expected_version:1, action:"answer", decision_id:d.id });
      assert.equal(bus.getGoalStatus(local).live_links!.questions.length, 0);
      const r = bus.recordDecision({ ...actor, decision:"y".repeat(250), supersedes_id:d.id, source:{kind:"external_quote",author:"Owner",text:"Private detail on active decision",reference:"fixture:replacement"} });
      const current = bus.getGoalStatus({ ...local, version:1 });
      assert.deepEqual(current.record, saved.record);
      assert.deepEqual(current.data?.pending_questions, []);
      assert.deepEqual(current.live_links!.questions.map(x => x.lookup.question_id), [q.id]);
      assert.deepEqual(current.live_links!.decisions.map(x => x.id), [r.id]);
      assert.equal(current.live_links!.decisions[0]!.supersedes_id, d.id);
      assert.equal(current.live_links!.questions[0]!.preview.length, 180);
      assert.equal(current.live_links!.decisions[0]!.preview.length, 180);
      assert(!JSON.stringify(current.live_links).includes("Private detail"));
      assert.equal(bus.getGoalStatus({ ...local, version:100 }).live_links, null);
      assert.equal(bus.getGoalStatus({ ...local, before_question_id:q.id }).live_links!.decisions.length, 1);
      assert.throws(() => bus.getGoalStatus({ ...local, before_decision_id:0 }));
    });
    await test("new thread events are unreflected, not invalidated; refresh creates a revision", () => {
      secondId = bus.send({ from: "worker", to: "owner", content: "New findings", thread_id: first.thread_id! }).id;
      const before = bus.getGoalStatus({ ...scope, goal_id: "release" });
      assert.equal(before.coverage[0]?.unreflected_count, 1); assert.equal(before.data?.summary, "Review pending");
      const updated = bus.writeGoalStatus({ ...base, expected_version: 1, data: { ...data, coverage: { ...data.coverage, threads: [{ thread_id: first.thread_id!, through_message_id: secondId }] } } });
      assert.equal(updated.record?.version, 2); assert.equal(updated.coverage[0]?.state, "reflected");
      const old = bus.getGoalStatus({ ...scope, goal_id: "release", version: 1 });
      assert.equal(old.coverage[0]?.unreflected_count, 1);
      assert.equal(bus.knowledgeChanges({ ...scope, kind: "goal_status" }).items.length, 2);
    });
    await test("maintainer handoff, scope guards and generic write cannot bypass status rules", () => {
      const current = bus.getGoalStatus({ ...scope, goal_id: "release" });
      assert.throws(() => bus.writeGoalStatus({ ...base, data: current.data!, by_agent: "worker", expected_version: 2 }), /GOAL_OWNER_REQUIRED/);
      assert.throws(() => bus.writeGoalStatus({ ...base, data: { ...current.data!, owner: "foreign" }, expected_version: 2 }), /exact project\/team/);
      const row = current.record!;
      const generic = { ...scope, key: row.key, by_agent: "worker", title: row.title, expected_version: 2, kind: "goal_status" as const, status: "active" as const, summary: "Forged summary", content: row.content };
      assert.throws(() => bus.writeKnowledge(generic), /GOAL_OWNER_REQUIRED/);
      assert.throws(() => bus.writeKnowledge({ ...generic, by_agent: "owner", kind: "plan" }), /cannot be converted/);
      const next = bus.writeGoalStatus({ ...base, expected_version: 2, data: { ...current.data!, owner: "next" } });
      assert.equal(next.data?.owner, "next");
      assert.throws(() => bus.writeGoalStatus({ ...base, expected_version: 3, data: next.data! }), /GOAL_OWNER_REQUIRED/);
    });
    await test("checkpoints reject foreign, missing, future, regressing or dropped streams", () => {
      const current = bus.getGoalStatus({ ...scope, goal_id: "release" }).data!;
      const attempt = (patch: Partial<typeof current>) => bus.writeGoalStatus({ ...base, by_agent: "next", expected_version: 3, data: { ...current, ...patch } });
      for (const through of [first.id, foreignMessage.id, 999999]) assert.throws(() => attempt({ coverage: { ...current.coverage, threads: [{ thread_id: first.thread_id!, through_message_id: through }] } }), /GOAL_COVERAGE_INVALID/);
      assert.throws(() => attempt({ coverage: { ...current.coverage, threads: [] } }), /GOAL_COVERAGE_INVALID/);
      assert.throws(() => attempt({ task_ids: [foreignTask.id], coverage: { ...current.coverage, tasks: [] } }), /exact project\/team/);
      assert.throws(() => attempt({ evidence: [{ source: "message", ref: String(foreignMessage.id) }] }), /exact project\/team/);
      assert.throws(() => attempt({ coverage: { ...current.coverage, tasks: [{ task_id: task.id, through_event_id: 999999 }] } }), /GOAL_COVERAGE_INVALID/);
    });
    await test("honest evidence requirements, unknown coverage and contradictory tasks", () => {
      assert.throws(() => bus.writeGoalStatus({ ...base, goal_id: "bad", data: { ...base.data, checks: [{ label: "Tests", result: "passed" }] } }), /evidence/);
      assert.throws(() => bus.writeGoalStatus({ ...base, goal_id: "bad", data: { ...base.data, state: "complete", blockers: ["Not done"] } }), /conflicts/);
      assert.throws(() => bus.writeGoalStatus({ ...base, goal_id: "bad", data: { ...base.data, task_ids: [task.id, task.id] } }), /duplicates/);
      const complete = bus.writeGoalStatus({ ...base, goal_id: "reported", data: { ...base.data, state: "complete", task_ids: [task.id] } });
      assert(complete.warnings.some(s => s.includes("currently open")));
      assert(complete.warnings.some(s => s.includes("no event coverage")));
      assert.equal(complete.provenance, "caller_reported");
      assert.equal(complete.data?.deployed_revision, null);
    });
    await test("exact scope/repo identity, archival, defaults and freshness", () => {
      assert.equal(bus.getGoalStatus({ ...scope, goal_id: "release", repo_id: "other" }).record, null);
      assert.equal(bus.getGoalStatus({ project: "project", goal_id: "release" }).record, null);
      const row = bus.getGoalStatus({ ...scope, goal_id: "release" });
      const archived = bus.writeGoalStatus({ ...base, expected_version: 3, by_agent: "next", archived: true, data: row.data! });
      assert.equal(archived.record?.status, "archived");
      assert(!bus.searchKnowledge({ ...scope, kind: "goal_status" }).items.some(r => r.key === GOAL_STATUS_PREFIX + "release"));
      assert.equal(bus.getGoalStatus({ ...scope, goal_id: "release", version: 1, stale_after_ms: 0 }).stale, true);
    });
    await test("cross-process status CAS admits exactly one update", async () => {
      bus.writeGoalStatus({ ...base, goal_id: "concurrent" });
      const start = () => new Promise<string>((resolve, reject) => {
        const process = spawn("./node_modules/.bin/tsx", ["test/goal-status.ts", "--cas-child"], { env: { ...globalThis.process.env, AGENT_BUS_DIR: dir } });
        let out = "", error = ""; process.stdout.on("data", b => out += b); process.stderr.on("data", b => error += b);
        process.on("error", reject); process.on("exit", code => code === 0 ? resolve(out.trim()) : reject(new Error(error)));
      });
      assert.deepEqual((await Promise.all([start(), start()])).sort(), ["conflict", "won"]);
      assert.equal(bus.getGoalStatus({ ...scope, goal_id: "concurrent" }).record?.version, 2);
    });
    console.log(`${count} goal status scenarios passed; isolated SQLite only`);
  } finally { closeDb(); rmSync(dir, { recursive: true, force: true }); if (previousDir === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previousDir; }
}
