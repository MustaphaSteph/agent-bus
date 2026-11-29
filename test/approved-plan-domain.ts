import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const raceChild = process.argv.includes("--race"), probe = process.argv.includes("--probe") || raceChild, cwd = process.cwd();
const previousDir = process.env.AGENT_BUS_DIR;
const dir = probe ? process.env.AGENT_BUS_DIR! : mkdtempSync(join(tmpdir(), "bus-approved-plan-domain-"));
assert(dir && (!probe || dir.startsWith(tmpdir())), "Restart probe requires temporary storage");
process.env.AGENT_BUS_DIR = dir;
process.chdir(dir);
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");

if (probe) {
  if (raceChild) {
    getDb();
    console.log("ready");
    process.stdin.once("data", () => {
      try {
        const request = JSON.parse(process.argv.at(-1)!);
        const result = request.action === "approve" ? bus.approvePlanAsLocalOperator(request.input) : bus.reconcilePlanTaskAsLocalOperator(request.input);
        console.log(JSON.stringify({ ok: true, id: result.current!.id }));
      } catch (error) { console.log(JSON.stringify({ ok: false, message: String(error) })); }
      finally { closeDb(); process.stdin.destroy(); }
    });
  } else {
    try { console.log(JSON.stringify(bus.getApprovedPlan(JSON.parse(process.argv.at(-1)!)))); }
    finally { closeDb(); }
  }
} else {
  after(() => {
    closeDb(); process.chdir(cwd);
    if (previousDir === undefined) delete process.env.AGENT_BUS_DIR;
    else process.env.AGENT_BUS_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  });
  let sequence = 0;
  function fixture(team: string | null = "core") {
    const n = ++sequence, project = `approved-plan-${n}`;
    const scope = { project, team, repo_id: "repo" };
    const taskScope = { project, team: team ?? undefined, area: "source" };
    const owner = `plan-owner-${n}`, worker = `plan-worker-${n}`, session_id = `session-${n}`;
    bus.register({ ...taskScope, name: owner });
    bus.register({ ...taskScope, name: worker, session_id });
    const task = bus.createTask({ ...taskScope, requested_by: owner, title: "Plan-bound work" });
    bus.assignTask({ task_id: task.id, to_agent: worker });
    bus.updateTask({ task_id: task.id, agent: worker, state: "working" });
    const write = (version = 0, extra = {}) => bus.writeKnowledge({
      project, team: team ?? undefined, repo_id: scope.repo_id, key: "implementation", kind: "plan", status: "proposed",
      title: "Implementation plan", summary: "Inspect the current plan", content: `Plan revision ${version + 1}`,
      by_agent: owner, expected_version: version, ...extra,
    });
    const knowledge = write();
    const approve = (extra = {}) => bus.approvePlanAsLocalOperator({ ...scope, key: "implementation",
      expected_knowledge_version: 1, expected_approval_id: 0, task_ids: [task.id], reason: "Operator reviewed the plan", ...extra });
    const reconcile = (approval_id: number, extra = {}) => bus.reconcilePlanTaskAsLocalOperator({ ...scope,
      task_id: task.id, expected_approval_id: approval_id, confirmed_effects_reviewed: true,
      reason: "Operator inspected effects and accepted this task against the plan", ...extra });
    const start = (extra = {}) => {
      const current = bus.getApprovedPlan(scope).current;
      return bus.changeWorkAttempt({ ...taskScope, task_id: task.id, agent: worker, session_id,
        action: "start", ...(current ? { plan_approval_id: current.id } : {}), ...extra });
    };
    const attemptAction = (attempt_id: number, extra: Record<string, unknown>) => bus.changeWorkAttempt({
      ...taskScope, task_id: task.id, agent: worker, session_id, attempt_id, ...extra,
    });
    return { scope, taskScope, owner, worker, session_id, task, knowledge, write, approve, reconcile, start, attemptAction };
  }
  function state() {
    return ["approved_plan_revisions", "approved_plan_tasks", "approved_plan_attempts", "execution_attempts", "execution_work_events"]
      .map(table => getDb().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  }
  function rejectUnchanged(fn: () => unknown, pattern: RegExp) {
    const before = state(); assert.throws(fn, pattern); assert.deepEqual(state(), before);
  }
  function lease(result: ReturnType<typeof bus.changeWorkAttempt>) {
    assert(result.attempt && result.lease_token);
    return { attempt: result.attempt, lease_token: result.lease_token };
  }
  async function race(requests: Array<{ action: "approve" | "reconcile"; input: unknown }>) {
    const children = requests.map(request => {
      const child = spawn(resolve(cwd, "node_modules/.bin/tsx"), [fileURLToPath(import.meta.url), "--race", JSON.stringify(request)],
        { cwd: dir, env: { ...process.env, AGENT_BUS_DIR: dir }, stdio: ["pipe", "pipe", "pipe"] });
      let output = "", errors = "";
      let readyResolve!: () => void, readyReject!: (error: Error) => void;
      const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
      child.stdout.on("data", chunk => { output += String(chunk); if (output.includes("ready\n")) readyResolve(); });
      child.stderr.on("data", chunk => { errors += String(chunk); });
      const done = new Promise<{ ok: boolean; id?: number; message?: string }>((resolve, reject) => {
        const timer = setTimeout(() => child.kill(), 15000);
        child.on("error", error => { clearTimeout(timer); readyReject(error); reject(error); });
        child.on("close", code => {
          clearTimeout(timer);
          if (code !== 0) { const error = new Error(`Child failed: ${code}: ${errors}`); readyReject(error); reject(error); return; }
          try { resolve(JSON.parse(output.trim().split("\n").at(-1)!)); }
          catch (error) { reject(error); }
        });
      });
      return { child, ready, done };
    });
    try {
      await Promise.all(children.map(child => child.ready));
      for (const child of children) child.child.stdin.end("go\n");
      return await Promise.all(children.map(child => child.done));
    } finally {
      for (const child of children) if (child.child.exitCode === null) child.child.kill();
      await Promise.allSettled(children.map(child => child.done));
    }
  }

  test("operator approval is durable, separately attributed and read-only to inspect", () => {
    const f = fixture();
    const before = getDb().prepare("SELECT total_changes()").pluck().get();
    assert.deepEqual(bus.getApprovedPlan(f.scope), { current: null, tasks: [], coverage: "declared_tasks_only" });
    assert.equal(getDb().prepare("SELECT total_changes()").pluck().get(), before);
    const result = f.approve(), saved = result.current!;
    assert.equal(saved.approval.plan.revision_id, f.knowledge.id);
    assert.equal(saved.approval.plan.version, f.knowledge.version);
    assert.equal(saved.approval.approved_by.actor, "human:local-ui");
    const proposal = JSON.parse(saved.approval.proposal_binding);
    assert.equal(proposal.proposed_by, f.owner); assert.equal(proposal.source.author, f.owner);
    assert.equal(proposal.source.verification, "agent_reported");
    assert.equal(proposal.source.reference, `knowledge:${f.knowledge.id}`);
    assert.equal(bus.getTask(f.task.id).state, "working");
    assert.deepEqual(result.tasks.map((row: any) => [row.task_id, row.needs_reconciliation]), [[f.task.id, 1]]);
    const reads = getDb().prepare("SELECT total_changes()").pluck().get();
    assert.deepEqual(bus.getApprovedPlan(f.scope), result);
    assert.equal(getDb().prepare("SELECT total_changes()").pluck().get(), reads);
  });

  test("exact project/team/repository and task enrollment prevent scope crossing", () => {
    const f = fixture(), foreign = fixture();
    rejectUnchanged(() => f.approve({ task_ids: [foreign.task.id] }), /TASK_SCOPE_CONFLICT|exact project\/team/);
    for (const patch of [{ project: "other" }, { team: null }, { repo_id: null }])
      rejectUnchanged(() => f.approve(patch), /PLAN_APPROVAL_STALE/);
    for (const field of ["project", "team", "repo_id"])
      rejectUnchanged(() => f.approve({ [field]: "*" }), /Exact scope/);
    for (const patch of [{ actor: "human:local-ui" }, { by_agent: f.owner }, { operator: { kind: "local_operator" } },
      { task_ids: [f.task.id, f.task.id] }, { task_ids: [Number.MAX_SAFE_INTEGER + 1] }])
      assert.throws(() => f.approve(patch));
    f.approve();
    f.write(0, { repo_id: "other-repo" });
    rejectUnchanged(() => f.approve({ repo_id: "other-repo" }), /already bound to another approved plan scope/);
    assert.equal(bus.getApprovedPlan({ ...f.scope, repo_id: "other-repo" }).current, null);
  });

  test("explicit null team and repository remain independent exact scopes", () => {
    const f = fixture(null);
    const approved = f.approve();
    assert.equal(approved.current!.approval.team, null);
    assert.equal(bus.getApprovedPlan({ ...f.scope, team: "core" }).current, null);
    const g = fixture(); g.write(0, { repo_id: undefined, key: "unscoped" });
    assert.equal(g.approve({ repo_id: null, key: "unscoped" }).current!.approval.repo_id, null);
  });

  test("stale knowledge versions and approval IDs reject without partial mutations", () => {
    const f = fixture(); f.write(1);
    rejectUnchanged(() => f.approve(), /PLAN_APPROVAL_STALE/);
    const first = f.approve({ expected_knowledge_version: 2 }).current!;
    rejectUnchanged(() => f.approve({ expected_knowledge_version: 2 }), /PLAN_APPROVAL_STALE/);
    rejectUnchanged(() => f.approve({ expected_knowledge_version: 2, expected_approval_id: first.id }), /newer distinct plan revision/);
    f.write(2);
    const next = f.approve({ expected_knowledge_version: 3, expected_approval_id: first.id }).current!;
    assert.equal(next.approval.previous_plan!.revision_id, first.approval.plan.revision_id);
    rejectUnchanged(() => f.reconcile(first.id), /PLAN_APPROVAL_STALE/);
  });

  test("goal status, ordinary knowledge and archived plan cannot masquerade as plan candidates", () => {
    const f = fixture();
    bus.writeGoalStatus({ project: f.scope.project, team: f.scope.team!, repo_id: f.scope.repo_id,
      goal_id: "release", by_agent: f.owner, title: "Goal", expected_version: 0,
      data: { owner: f.owner, objective: "Do work", summary: "Not approval", state: "active", next_action: "Review" } });
    rejectUnchanged(() => f.approve({ key: "__goal_status__/release" }), /Goal status is not a plan|Invalid literal|Invalid input/);
    f.write(0, { key: "ordinary", kind: "lesson" });
    rejectUnchanged(() => f.approve({ key: "ordinary" }), /Invalid literal|Invalid input/);
    f.write(1, { status: "archived" });
    rejectUnchanged(() => f.approve({ expected_knowledge_version: 2 }), /Invalid enum|Invalid option/);
  });

  test("successor plans cannot silently drop enrolled tasks, including completed work", () => {
    const f = fixture();
    bus.updateTask({ task_id: f.task.id, agent: f.worker, state: "completed" });
    const first = f.approve().current!;
    assert.equal(bus.getTask(f.task.id).state, "completed", "Approval must not silently reopen a terminal task");
    f.write(1);
    rejectUnchanged(() => f.approve({ expected_knowledge_version: 2, expected_approval_id: first.id, task_ids: [] }), /PLAN_TASK_SNAPSHOT_MISMATCH/);
    const next = f.approve({ expected_knowledge_version: 2, expected_approval_id: first.id });
    assert.equal(bus.getTask(f.task.id).state, "completed");
    assert.equal((next.tasks[0] as any).needs_reconciliation, 1);
  });

  test("approval interrupts active attempts and rejects stale renew/finish without consuming work", () => {
    const f = fixture(), running = lease(f.start({ plan_revision: 1 }));
    const result = f.approve(), current = result.current!;
    const row = getDb().prepare("SELECT state,interruption FROM execution_attempts WHERE id=?").get(running.attempt.id);
    assert.deepEqual(row, { state: "needs_reconciliation", interruption: "approved_plan_changed" });
    assert.equal(bus.getTask(f.task.id).state, "working");
    rejectUnchanged(() => f.attemptAction(running.attempt.id, { action: "renew", lease_token: running.lease_token }), /PLAN_RECONCILIATION_REQUIRED/);
    rejectUnchanged(() => f.attemptAction(running.attempt.id, { action: "finish", lease_token: running.lease_token,
      outcome: "succeeded", summary: "Old plan done" }), /PLAN_RECONCILIATION_REQUIRED/);
    rejectUnchanged(() => f.reconcile(current.id), /unresolved task attempts/);
    rejectUnchanged(() => f.start({ plan_revision: 1 }), /PLAN_RECONCILIATION_REQUIRED/);
  });

  test("manual attempt effects resolution and operator task reconciliation are both required", () => {
    const f = fixture(), old = lease(f.start());
    const current = f.approve().current!;
    rejectUnchanged(() => f.reconcile(current.id, { confirmed_effects_reviewed: false }), /Invalid literal|Invalid input/);
    f.attemptAction(old.attempt.id, { action: "reconcile", outcome: "retry", summary: "Inspected old effects; remaining work needs a new attempt" });
    rejectUnchanged(() => f.start({ plan_revision: 1 }), /PLAN_RECONCILIATION_REQUIRED/);
    f.reconcile(current.id);
    rejectUnchanged(() => f.start(), /PLAN_APPROVAL_STALE/);
    rejectUnchanged(() => f.start({ plan_revision: 1, plan_approval_id: undefined }), /PLAN_APPROVAL_STALE/);
    rejectUnchanged(() => f.start({ plan_revision: 2 }), /PLAN_APPROVAL_STALE/);
    const fresh = lease(f.start({ plan_revision: 1 }));
    assert.notEqual(fresh.attempt.id, old.attempt.id);
    assert.deepEqual(getDb().prepare("SELECT attempt_id,approval_id FROM approved_plan_attempts WHERE attempt_id=?").get(fresh.attempt.id),
      { attempt_id: fresh.attempt.id, approval_id: current.id });
    rejectUnchanged(() => f.attemptAction(old.attempt.id, { action: "finish", lease_token: old.lease_token,
      outcome: "succeeded", summary: "Old result replay" }), /PLAN_APPROVAL_STALE/);
    const finished = f.attemptAction(fresh.attempt.id, { action: "finish", lease_token: fresh.lease_token,
      outcome: "succeeded", summary: "New plan work inspected" });
    assert.equal(finished.attempt!.state, "succeeded");
  });

  test("successor approval invalidates an already-bound live attempt", () => {
    const f = fixture(), first = f.approve().current!; f.reconcile(first.id);
    const old = lease(f.start({ plan_revision: 1 })); f.write(1);
    const next = f.approve({ expected_knowledge_version: 2, expected_approval_id: first.id }).current!;
    f.attemptAction(old.attempt.id, { action: "reconcile", outcome: "retry", summary: "Effects checked after revised plan" });
    f.reconcile(next.id);
    rejectUnchanged(() => f.attemptAction(old.attempt.id, { action: "renew", lease_token: old.lease_token }), /PLAN_APPROVAL_STALE/);
    rejectUnchanged(() => f.attemptAction(old.attempt.id, { action: "finish", lease_token: old.lease_token,
      outcome: "succeeded", summary: "Stale plan result" }), /PLAN_APPROVAL_STALE/);
    rejectUnchanged(() => f.start({ plan_revision: 1 }), /PLAN_APPROVAL_STALE/);
    assert(lease(f.start({ plan_revision: 2 })).attempt.id > old.attempt.id);
  });

  test("task completion cannot bypass a pending plan gate through review or generic updates", () => {
    const f = fixture(); f.approve();
    for (const agent of [f.owner, f.worker])
      rejectUnchanged(() => bus.updateTask({ task_id: f.task.id, agent, state: "completed" }), /PLAN_RECONCILIATION_REQUIRED/);
    rejectUnchanged(() => bus.submitReview({ task_id: f.task.id, reviewer: f.owner, approved: true,
      notes: "Review is not plan reconciliation" }), /PLAN_RECONCILIATION_REQUIRED/);
    rejectUnchanged(() => bus.updateTask({ task_id: f.task.id, agent: f.owner, manager_reviewed: true }), /PLAN_RECONCILIATION_REQUIRED/);
    rejectUnchanged(() => bus.updateTask({ task_id: f.task.id, agent: f.worker, state: "completed" }), /PLAN_RECONCILIATION_REQUIRED/);
    rejectUnchanged(() => bus.updateTask({ task_id: f.task.id, agent: f.owner, state: "completed", review_required: false }), /PLAN_RECONCILIATION_REQUIRED/);
    assert.throws(() => getDb().prepare("UPDATE tasks SET state='completed' WHERE id=?").run(f.task.id), /PLAN_RECONCILIATION_REQUIRED/);
    assert.equal(bus.getTask(f.task.id).state, "working");
  });

  test("approval history and attempt association resist update/delete/replace", () => {
    const f = fixture(), current = f.approve().current!; f.reconcile(current.id);
    const running = lease(f.start({ plan_revision: 1 }));
    for (const sql of ["UPDATE approved_plan_revisions SET reason='rewrite' WHERE id=?", "DELETE FROM approved_plan_revisions WHERE id=?",
      "INSERT OR REPLACE INTO approved_plan_revisions SELECT * FROM approved_plan_revisions WHERE id=?"])
      assert.throws(() => getDb().prepare(sql).run(current.id), /immutable/);
    for (const sql of ["UPDATE approved_plan_attempts SET approval_id=approval_id WHERE attempt_id=?", "DELETE FROM approved_plan_attempts WHERE attempt_id=?",
      "INSERT OR REPLACE INTO approved_plan_attempts SELECT * FROM approved_plan_attempts WHERE attempt_id=?"])
      assert.throws(() => getDb().prepare(sql).run(running.attempt.id), /immutable/);
    for (const alias of ["rowid", "_rowid_", "oid"]) {
      assert.throws(() => getDb().prepare(`UPDATE approved_plan_revisions SET ${alias}=${alias}+100000 WHERE id=?`).run(current.id), /immutable/);
      assert.throws(() => getDb().prepare(`INSERT OR REPLACE INTO approved_plan_revisions
        (${alias},project,team,repo_id,approval_json,reason,created_at)
        SELECT id,project,team,repo_id,approval_json,reason,created_at FROM approved_plan_revisions WHERE id=?`).run(current.id), /immutable/);
      assert.throws(() => getDb().prepare(`UPDATE approved_plan_attempts SET ${alias}=${alias}+100000 WHERE attempt_id=?`).run(running.attempt.id), /immutable/);
      assert.throws(() => getDb().prepare(`INSERT OR REPLACE INTO approved_plan_attempts (${alias},approval_id)
        SELECT attempt_id,approval_id FROM approved_plan_attempts WHERE attempt_id=?`).run(running.attempt.id), /immutable/);
    }
  });

  test("approval insertion, affected gates and interruption commit atomically", () => {
    const f = fixture(), old = lease(f.start());
    getDb().exec("CREATE TEMP TRIGGER reject_plan_gate BEFORE INSERT ON approved_plan_tasks BEGIN SELECT RAISE(ABORT,'fixture gate failure'); END");
    try { rejectUnchanged(() => f.approve(), /fixture gate failure/); }
    finally { getDb().exec("DROP TRIGGER temp.reject_plan_gate"); }
    assert.equal(bus.getApprovedPlan(f.scope).current, null);
    assert.equal(bus.listWorkAttempts({ ...f.taskScope, task_id: f.task.id }).attempts.find(a => a.id === old.attempt.id)!.state, "running");
  });

  test("restart and repeated migration retain approval, gates and immutable attempt association", () => {
    const f = fixture(), first = f.approve().current!; f.reconcile(first.id);
    const running = lease(f.start({ plan_revision: 1 })); f.write(1);
    const expected = f.approve({ expected_knowledge_version: 2, expected_approval_id: first.id });
    closeDb(); assert.deepEqual(bus.getApprovedPlan(f.scope), expected); closeDb();
    const child = spawnSync(resolve(cwd, "node_modules/.bin/tsx"), [fileURLToPath(import.meta.url), "--probe", JSON.stringify(f.scope)],
      { cwd: dir, env: { ...process.env, AGENT_BUS_DIR: dir }, encoding: "utf8", timeout: 30000 });
    assert.equal(child.status, 0, child.stderr); assert.deepEqual(JSON.parse(child.stdout), expected);
    assert.equal((getDb().prepare("SELECT approval_id FROM approved_plan_attempts WHERE attempt_id=?").get(running.attempt.id) as any).approval_id, first.id);
    rejectUnchanged(() => f.attemptAction(running.attempt.id, { action: "finish", lease_token: running.lease_token,
      outcome: "succeeded", summary: "Restart is not approval" }), /PLAN_RECONCILIATION_REQUIRED/);
  });

  test("task completion cannot bypass plan scope fencing after team cleanup", () => {
    const f = fixture(), current = f.approve().current!; f.reconcile(current.id);
    bus.deleteTeam({ project: f.scope.project, team: f.scope.team!, force: true });
    bus.register({ project: f.scope.project, area: "source", name: f.worker, session_id: "replacement-session", replace: true });
    assert.equal(bus.getTask(f.task.id).team, null);
    bus.claimTask({ agent: f.worker, task_id: f.task.id });
    bus.updateTask({ task_id: f.task.id, agent: f.worker, state: "working" });
    assert.throws(() => bus.changeWorkAttempt({ project: f.scope.project, area: "source", task_id: f.task.id,
      agent: f.worker, session_id: "replacement-session", action: "start", plan_revision: 1 }), /PLAN_RECONCILIATION_REQUIRED/);
    assert.throws(() => bus.updateTask({ task_id: f.task.id, agent: f.worker, state: "completed" }),
      /PLAN_RECONCILIATION_REQUIRED|PLAN_APPROVAL_STALE|scope/i,
      "Completion must honor the same scope fence as starting work after team removal");
    assert.throws(() => getDb().prepare("UPDATE tasks SET state='completed' WHERE id=?").run(f.task.id), /PLAN_RECONCILIATION_REQUIRED/);
  });

  test("moved-scope timeline redacts the former plan and rejects old-scope reads", () => {
    const f = fixture(), approved = f.approve().current!;
    const before = bus.listWorkAttempts({ ...f.taskScope, task_id: f.task.id });
    assert.deepEqual(before.approved_plan, { approval_id: approved.id, needs_reconciliation: true,
      plan: approved.approval.plan, approved_at: approved.approval.approved_at });
    bus.deleteTeam({ project: f.scope.project, team: f.scope.team!, force: true });
    const after = bus.listWorkAttempts({ project: f.scope.project, area: "source", task_id: f.task.id });
    assert.deepEqual(after.approved_plan, { unavailable: true, needs_reconciliation: true });
    assert(!JSON.stringify(after).includes('"key":"implementation"'));
    assert(!JSON.stringify(after).includes('"repo_id":"repo"'));
    assert.throws(() => bus.listWorkAttempts({ ...f.taskScope, task_id: f.task.id }), /No task in the exact requested scope/);
    rejectUnchanged(() => f.reconcile(approved.id), /PLAN_APPROVAL_STALE/);
  });

  test("two simultaneous approvals of the same observed head produce exactly one winner", async () => {
    const f = fixture();
    const input = { ...f.scope, key: "implementation", expected_knowledge_version: 1, expected_approval_id: 0,
      task_ids: [f.task.id], reason: "Concurrent operator approval" };
    const results = await race([{ action: "approve", input }, { action: "approve", input }]);
    assert.equal(results.filter(result => result.ok).length, 1);
    assert.match(results.find(result => !result.ok)!.message!, /PLAN_APPROVAL_STALE/);
    assert.equal(getDb().prepare("SELECT count(*) FROM approved_plan_revisions WHERE project=?").pluck().get(f.scope.project), 1);
    assert.equal((bus.getApprovedPlan(f.scope).tasks[0] as any).needs_reconciliation, 1);
  });

  test("stale reconciliation racing a successor approval cannot clear the new gate", async () => {
    const f = fixture(), first = f.approve().current!; f.write(1);
    const results = await race([
      { action: "approve", input: { ...f.scope, key: "implementation", expected_knowledge_version: 2,
        expected_approval_id: first.id, task_ids: [f.task.id], reason: "New plan approval" } },
      { action: "reconcile", input: { ...f.scope, task_id: f.task.id, expected_approval_id: first.id,
        confirmed_effects_reviewed: true, reason: "Effects reviewed for previous plan" } },
    ]);
    assert.equal(results[0]!.ok, true, results[0]!.message);
    if (!results[1]!.ok) assert.match(results[1]!.message!, /PLAN_APPROVAL_STALE/);
    const current = bus.getApprovedPlan(f.scope);
    assert.notEqual(current.current!.id, first.id);
    assert.equal((current.tasks[0] as any).needs_reconciliation, 1);
    assert.equal((current.tasks[0] as any).reconciled_at, null);
  });

  test("a stale start cannot identify a replacement plan solely by a colliding version integer", () => {
    const f = fixture(), first = f.approve().current!; f.reconcile(first.id);
    const staleVersion = first.approval.plan.version;
    f.write(0, { key: "replacement-plan" });
    const next = f.approve({ key: "replacement-plan", expected_approval_id: first.id }).current!;
    assert.equal(next.approval.plan.version, staleVersion);
    assert.notEqual(next.approval.plan.revision_id, first.approval.plan.revision_id);
    f.reconcile(next.id);
    rejectUnchanged(() => f.start({ plan_revision: staleVersion, plan_approval_id: first.id }), /PLAN_APPROVAL_STALE/);
    rejectUnchanged(() => f.start({ plan_revision: staleVersion, plan_approval_id: undefined }), /PLAN_APPROVAL_STALE/);
    const fresh = lease(f.start({ plan_revision: staleVersion, plan_approval_id: next.id }));
    assert.deepEqual(getDb().prepare("SELECT attempt_id,approval_id FROM approved_plan_attempts WHERE attempt_id=?").get(fresh.attempt.id),
      { attempt_id: fresh.attempt.id, approval_id: next.id });
  });

  test("scalar operator inputs cannot mutate durable records", () => {
    const f = fixture(); f.approve();
    for (const value of [null, undefined, true, 1, "approved", []]) {
      const before = state();
      assert.throws(() => bus.approvePlanAsLocalOperator(value));
      assert.throws(() => bus.reconcilePlanTaskAsLocalOperator(value));
      assert.throws(() => bus.getApprovedPlan(value));
      assert.deepEqual(state(), before);
    }
  });

  test("v1 success cannot complete a task after v2 approval and effects reconciliation", () => {
    const f = fixture(), first = f.approve().current!; f.reconcile(first.id);
    const old = lease(f.start({ plan_revision: 1 }));
    f.attemptAction(old.attempt.id, { action: "finish", lease_token: old.lease_token, outcome: "succeeded", summary: "v1 work succeeded" });
    f.write(1); const next = f.approve({ expected_knowledge_version: 2, expected_approval_id: first.id }).current!;
    f.reconcile(next.id);
    rejectUnchanged(() => bus.updateTask({ task_id: f.task.id, agent: f.worker, state: "completed" }), /PLAN_APPROVAL_STALE|ATTEMPT_NOT_READY/);
    const fresh = lease(f.start({ plan_revision: 2 }));
    f.attemptAction(fresh.attempt.id, { action: "finish", lease_token: fresh.lease_token, outcome: "succeeded", summary: "v2 work succeeded" });
    assert.equal(bus.updateTask({ task_id: f.task.id, agent: f.worker, state: "completed" }).state, "completed");
  });

  test("a successor plan queues fresh work even when all v1 events were handled", () => {
    const f = fixture(), first = f.approve().current!; f.reconcile(first.id);
    const old = lease(f.start({ plan_revision: 1 }));
    f.attemptAction(old.attempt.id, { action: "finish", lease_token: old.lease_token, outcome: "succeeded", summary: "v1 work succeeded" });
    assert.equal(bus.listWorkAttempts({ ...f.taskScope, task_id: f.task.id }).pending_event_count, 0);
    f.write(1); const next = f.approve({ expected_knowledge_version: 2, expected_approval_id: first.id }).current!;
    f.reconcile(next.id);
    const fresh = lease(f.start({ plan_revision: 2 }));
    assert(fresh.attempt.event_ids.length > 0);
    assert(fresh.attempt.event_ids.every(id => !old.attempt.event_ids.includes(id)), "Do not silently replay the old successful batch");
  });

  test("new plan invalidates stale review provenance and gates approval/manager acceptance", () => {
    const f = fixture(), first = f.approve().current!; f.reconcile(first.id);
    const old = lease(f.start({ plan_revision: 1 }));
    f.attemptAction(old.attempt.id, { action: "finish", lease_token: old.lease_token, outcome: "succeeded", summary: "v1 work succeeded" });
    bus.submitReview({ task_id: f.task.id, reviewer: f.owner, approved: true, notes: "v1 accepted" });
    assert.equal(bus.getTask(f.task.id).manager_reviewed, true);
    f.write(1); const next = f.approve({ expected_knowledge_version: 2, expected_approval_id: first.id }).current!;
    const task = bus.getTask(f.task.id);
    assert.equal(task.review_state, "pending"); assert.equal(task.manager_reviewed, false);
    assert.equal(task.reviewed_by, null); assert.equal(task.review_notes, null);
    assert.equal(getDb().prepare("SELECT count(*) FROM task_review_approvals WHERE task_id=?").pluck().get(f.task.id), 0);
    const accept = [
      () => bus.submitReview({ task_id: f.task.id, reviewer: f.owner, approved: true }),
      () => bus.updateTask({ task_id: f.task.id, agent: f.owner, manager_reviewed: true }),
      () => bus.updateTask({ task_id: f.task.id, agent: f.owner, review_state: "approved" }),
    ];
    for (const run of accept) assert.throws(run, /PLAN_RECONCILIATION_REQUIRED/);
    f.reconcile(next.id);
    for (const run of accept) assert.throws(run, /PLAN_APPROVAL_STALE|ATTEMPT_NOT_READY/);
    const fresh = lease(f.start({ plan_revision: 2 }));
    for (const run of accept) assert.throws(run, /PLAN_APPROVAL_STALE|ATTEMPT_NOT_READY/);
    f.attemptAction(fresh.attempt.id, { action: "finish", lease_token: fresh.lease_token, outcome: "succeeded", summary: "v2 work succeeded" });
    bus.submitReview({ task_id: f.task.id, reviewer: f.owner, approved: true, notes: "v2 accepted" });
    assert.equal(bus.updateTask({ task_id: f.task.id, agent: f.worker, state: "completed" }).state, "completed");
  });

  test("CLI plan approve/get/reconcile exercise exact scope and explicit operator confirmation", () => {
    const f = fixture();
    const scope = ["--project", f.scope.project, "--team", f.scope.team!, "--repo", f.scope.repo_id];
    const cli = (args: string[], ok = true) => {
      const child = spawnSync(resolve(cwd, "node_modules/.bin/tsx"), [resolve(cwd, "src/cli/index.ts"), "plan", ...args, ...scope],
        { cwd: dir, env: { ...process.env, AGENT_BUS_DIR: dir }, encoding: "utf8", timeout: 30000 });
      if (ok) { assert.equal(child.status, 0, child.stderr); return JSON.parse(child.stdout); }
      assert.notEqual(child.status, 0); return child.stderr + child.stdout;
    };
    assert.equal(cli(["get"]).current, null);
    const args = ["approve", "implementation", "--expected-version", "1", "--expected-approval-id", "0",
      "--task-ids", String(f.task.id), "--reason", "CLI operator approval"];
    const approved = cli(args);
    assert.equal(approved.current.approval.plan.revision_id, f.knowledge.id);
    assert.deepEqual(cli(["get"]), bus.getApprovedPlan(f.scope));
    assert.match(cli(args, false), /PLAN_APPROVAL_STALE/);
    const reconcile = ["reconcile-task", String(f.task.id), "--expected-approval-id", String(approved.current.id),
      "--reason", "CLI inspected task effects"];
    assert.match(cli(reconcile, false), /confirmed-effects-reviewed/);
    assert.equal(cli([...reconcile, "--confirmed-effects-reviewed"]).tasks[0].needs_reconciliation, 0);
  });

  test("MCP exposes approved-plan reads and guidance but no operator write tools", async () => {
    const f = fixture(), expected = f.approve();
    const client = new Client({ name: "approved-plan-domain-fixture", version: "1" });
    try {
      await client.connect(new StdioClientTransport({ command: resolve(cwd, "node_modules/.bin/tsx"),
        args: [resolve(cwd, "src/mcp/server.ts")], cwd: dir, env: { PATH: process.env.PATH!, AGENT_BUS_DIR: dir } }));
      const tools = (await client.listTools()).tools;
      const tool = tools.find(tool => tool.name === "approved_plan_get");
      assert(tool); assert.equal(tool.annotations?.readOnlyHint, true); assert.match(tool.description!, /Required workflow:/);
      assert.match(tool.description!, /operator/i);
      assert(!tools.some(tool => /(?:plan.*(?:approve|reconcile)|(?:approve|reconcile).*plan)/.test(tool.name) && tool.name !== "approved_plan_get"));
      const before = state();
      const result = await client.callTool({ name: "approved_plan_get", arguments: f.scope });
      assert(!result.isError);
      const blocks = result.content as Array<{ type: string; text: string }>;
      assert.deepEqual(JSON.parse(blocks[0]!.text), expected);
      const invalid = await client.callTool({ name: "approved_plan_get", arguments: { ...f.scope, operator: "human:local-ui" } });
      assert(invalid.isError);
      const other = await client.callTool({ name: "approved_plan_get", arguments: { ...f.scope, repo_id: "other" } });
      assert.equal(JSON.parse((other.content as Array<{ text: string }>)[0]!.text).current, null);
      assert.deepEqual(state(), before);
    } finally { await client.close(); }
  });
}
