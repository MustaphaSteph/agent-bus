import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PlanApprovalContext, PlanChange } from "../src/core/plan-change.js";

const previousDir = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(), "bus-plan-change-"));
process.env.AGENT_BUS_DIR = dir;
const domain = await import("../src/core/plan-change.js");
const { approvePlanChange, assertCurrentPlanApproval, assertPlanAttemptBinding, knowledgePlanRef,
  planChangeBinding, planChangeSchema, planApprovalSchema, planTaskReconciliation, planTaskReconciliationSchema } = domain;
after(() => {
  try { assert.deepEqual(readdirSync(dir), [], "Pure module must not write storage"); }
  finally {
    if (previousDir === undefined) delete process.env.AGENT_BUS_DIR;
    else process.env.AGENT_BUS_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

const scope = { project: "fixture", team: "team", repo_id: "repository" };
const operator: PlanApprovalContext["operator"] = {
  kind: "local_operator", actor: "human:local-ui", verification: "local_operator_reported",
};
function fixture() {
  const plan = { ...scope, key: "implementation", version: 2, revision_id: 12 };
  const base = { ...scope, key: "implementation", version: 1, revision_id: 11 };
  const proposal: PlanChange = {
    ...scope, proposal_id: 12, proposal_version: 2, base_plan: base, proposed_plan: plan, proposed_by: "planner",
    source: { kind: "agent", verification: "agent_reported", author: "planner", text: null, reference: null,
      occurred_at: 1000, message_id: null, scope: { project: scope.project, team: scope.team, area: null } },
    affected_task_ids: [2, 1],
  };
  const request = { ...scope, proposal_id: 12, expected_proposal_version: 2, expected_plan: base };
  const context: PlanApprovalContext = { ...scope, current_plan: base, verified_proposed_plan: plan,
    operator, verified_affected_task_ids: [1, 2] };
  const approval = approvePlanChange(request, proposal, context, 2000);
  const tasks = [1, 2].map(id => ({ ...scope, id, area: "source", state: "working" as const, claimed_by: "worker", updated_at: 1500 }));
  const attempts = [
    { ...scope, id: 51, task_id: 1, area: "source", state: "running" as const, plan_revision: 2 },
    { ...scope, id: 52, task_id: 1, area: "source", state: "needs_reconciliation" as const, plan_revision: null },
    { ...scope, id: 53, task_id: 2, area: "source", state: "succeeded" as const, plan_revision: 1 },
  ];
  return { plan, base, proposal, request, context, approval, tasks, attempts };
}
function rejects(fn: () => unknown, code: string) { assert.throws(fn, { name: "PlanChangeError", code }); }
function freeze(value: unknown): void {
  if (value && typeof value === "object") { Object.freeze(value); Object.values(value).forEach(freeze); }
}

test("binds exact knowledge revision, operator provenance and complete task set", () => {
  const { proposal, approval, plan, base } = fixture();
  assert.deepEqual(approval.plan, plan); assert.deepEqual(approval.previous_plan, base);
  assert.deepEqual(approval.approved_by, operator); assert.deepEqual(approval.affected_task_ids, [1, 2]);
  assert.equal(approval.proposal_binding, planChangeBinding(proposal));
  assert.deepEqual(JSON.parse(approval.proposal_binding).source, proposal.source);
  assert.deepEqual(assertCurrentPlanApproval(approval, approval), approval);
});

test("first approval uses explicit null predecessor, not version zero", () => {
  const { proposal, request, context } = fixture();
  const approval = approvePlanChange({ ...request, expected_plan: null }, { ...proposal, base_plan: null }, { ...context, current_plan: null }, 0);
  assert.equal(approval.previous_plan, null); assert.equal(approval.approved_at, 0);
  rejects(() => approvePlanChange({ ...request, expected_plan: 0 }, proposal, context, 0), "INVALID_INPUT");
});

test("knowledge projection rejects goal status, archived and malformed rows", () => {
  const { plan } = fixture();
  const row = { ...scope, id: plan.revision_id, version: plan.version, key: plan.key, kind: "plan", status: "proposed", content: "Plan text" };
  assert.deepEqual(knowledgePlanRef(row), plan);
  assert.deepEqual(knowledgePlanRef({ ...row, status: "active" }), plan);
  for (const patch of [{ kind: "goal_status" }, { key: "__goal_status__/release" }, { status: "archived" }, { id: 0 }, { version: 1.5 }, { repo_id: undefined }])
    rejects(() => knowledgePlanRef({ ...row, ...patch }), "INVALID_INPUT");
});

test("agent, quoted, stored-message and legacy sources do not grant operator authority", () => {
  const { proposal, request, context } = fixture();
  for (const untrusted of [null, { kind: "agent", actor: "planner", verification: "agent_reported" },
    { kind: "external_quote", author: operator.actor, verification: "unverified_external_quote" },
    { kind: "message", author: operator.actor, verification: "stored_message" },
    { kind: "legacy", actor: operator.actor, verification: "legacy_unattributed" }, { ...operator, verification: "agent_reported" }])
    rejects(() => approvePlanChange(request, proposal, { ...context, operator: untrusted }, 2000), "PLAN_APPROVAL_FORBIDDEN");
  rejects(() => approvePlanChange({ ...request, operator }, proposal, context, 2000), "INVALID_INPUT");
});

test("source attribution is retained without trust upgrades", () => {
  const { proposal, request, context } = fixture();
  const external = { ...proposal, source: { ...proposal.source, kind: "external_quote", verification: "unverified_external_quote",
    author: "Someone else", text: "Please revise", reference: "fixture:source" } };
  const approval = approvePlanChange(request, external, context, 2000);
  assert.deepEqual(JSON.parse(approval.proposal_binding).source, external.source);
  assert.equal(planChangeSchema.safeParse({ ...external, source: { ...external.source, verification: "stored_message" } }).success, false);
  assert.equal(planChangeSchema.safeParse({ ...proposal, source: { ...proposal.source, author: "other" } }).success, false);
});

test("stale proposal identity, version, predecessor and candidate head are rejected", () => {
  const { proposal, request, context } = fixture();
  for (const patch of [{ proposal_id: 13 }, { expected_proposal_version: 3 }, { expected_plan: null },
    { expected_plan: { ...context.current_plan!, revision_id: 99 } }])
    rejects(() => approvePlanChange({ ...request, ...patch }, proposal, context, 2000), "PLAN_APPROVAL_STALE");
  rejects(() => approvePlanChange(request, proposal, { ...context, current_plan: null }, 2000), "PLAN_APPROVAL_STALE");
  for (const field of ["key", "version", "revision_id"] as const) {
    const value = field === "key" ? "other" : 99;
    rejects(() => approvePlanChange(request, proposal, { ...context, verified_proposed_plan: { ...context.verified_proposed_plan, [field]: value } }, 2000), "PLAN_APPROVAL_STALE");
  }
});

test("exact scope includes nullable repository and team, never wildcards", () => {
  const { proposal, request, context } = fixture();
  for (const field of ["project", "team", "repo_id"] as const) {
    rejects(() => approvePlanChange({ ...request, [field]: "other" }, proposal, context, 2000), "PLAN_SCOPE_MISMATCH");
    rejects(() => approvePlanChange(request, proposal, { ...context, [field]: "other" }, 2000), "PLAN_SCOPE_MISMATCH");
    rejects(() => approvePlanChange({ ...request, [field]: "*" }, proposal, context, 2000), "INVALID_INPUT");
  }
  for (const field of ["team", "repo_id"] as const)
    rejects(() => approvePlanChange({ ...request, [field]: null }, proposal, context, 2000), "PLAN_SCOPE_MISMATCH");
});

test("service verification cannot silently drop, add or duplicate affected tasks", () => {
  const { proposal, request, context } = fixture();
  for (const ids of [[], [1], [1, 2, 3]])
    rejects(() => approvePlanChange(request, proposal, { ...context, verified_affected_task_ids: ids }, 2000), "PLAN_TASK_SNAPSHOT_MISMATCH");
  rejects(() => approvePlanChange(request, proposal, { ...context, verified_affected_task_ids: [1, 1] }, 2000), "INVALID_INPUT");
  for (const ids of [[1, 1], [0], [Number.MAX_SAFE_INTEGER + 1], Array.from({ length: 26 }, (_, i) => i + 1)])
    assert.equal(planChangeSchema.safeParse({ ...proposal, affected_task_ids: ids }).success, false);
});

test("no freeform plans, goal revisions, rollback or same revision replacement", () => {
  const { proposal } = fixture();
  for (const patch of [{ content: "new freeform plan" }, { goal_id: "goal" }, { proposed_plan: 2 },
    { proposed_plan: proposal.base_plan }, { proposed_plan: { ...proposal.proposed_plan, version: 1 } },
    { proposed_plan: { ...proposal.proposed_plan, revision_id: proposal.base_plan!.revision_id } },
    { proposed_plan: { ...proposal.proposed_plan, repo_id: "other" } }])
    assert.equal(planChangeSchema.safeParse({ ...proposal, ...patch }).success, false);
});

test("canonical bindings ignore task ordering and object insertion order, never wording", () => {
  const { proposal } = fixture();
  const reversed = Object.fromEntries(Object.entries(proposal).reverse());
  assert.equal(planChangeBinding({ ...reversed, affected_task_ids: [1, 2] }), planChangeBinding(proposal));
  assert.notEqual(planChangeBinding({ ...proposal, source: { ...proposal.source, text: "Different wording" } }), planChangeBinding(proposal));
  assert.notEqual(planChangeBinding({ ...proposal, affected_task_ids: [1] }), planChangeBinding(proposal));
});

test("approval record cannot be detached from its proposal or replaced by reported status", () => {
  const { approval } = fixture();
  for (const patch of [{ proposal_id: 100 }, { proposal_version: 100 }, { affected_task_ids: [1] },
    { plan: { ...approval.plan, revision_id: 100 } }, { previous_plan: null }, { proposal_binding: "{}" },
    { proposal_binding: "broken JSON" }, { approved_at: -1 }, { status: "approved" }])
    assert.equal(planApprovalSchema.safeParse({ ...approval, ...patch }).success, false);
  rejects(() => assertCurrentPlanApproval(approval, null), "PLAN_APPROVAL_STALE");
  rejects(() => assertCurrentPlanApproval(approval, { ...approval, approved_at: 3000 }), "PLAN_APPROVAL_STALE");
});

test("new approved head invalidates the entire previous approval", () => {
  const { approval, proposal, context } = fixture();
  const plan = { ...proposal.proposed_plan, version: 3, revision_id: 13 };
  const next = approvePlanChange({ ...scope, proposal_id: 13, expected_proposal_version: 3, expected_plan: approval.plan },
    { ...proposal, proposal_id: 13, proposal_version: 3, base_plan: approval.plan, proposed_plan: plan },
    { ...context, current_plan: approval.plan, verified_proposed_plan: plan }, 3000);
  rejects(() => assertCurrentPlanApproval(approval, next), "PLAN_APPROVAL_STALE");
});

test("legacy behavior only survives where no approved head and no reconciliation gate exist", () => {
  const gate = { ...scope, task_id: 1, needs_reconciliation: false };
  assert.equal(assertPlanAttemptBinding(null, null, gate), null);
  rejects(() => assertPlanAttemptBinding(null, null, { ...gate, needs_reconciliation: true }), "PLAN_RECONCILIATION_REQUIRED");
});

test("attempt binding rejects missing, legacy, stale and foreign references", () => {
  const { approval, base } = fixture();
  const gate = { ...scope, task_id: 1, needs_reconciliation: false };
  const binding = { task_id: 1, plan: approval.plan };
  assert.deepEqual(assertPlanAttemptBinding(binding, approval, gate), binding);
  rejects(() => assertPlanAttemptBinding(2, approval, gate), "INVALID_INPUT");
  rejects(() => assertPlanAttemptBinding(null, approval, gate), "PLAN_APPROVAL_STALE");
  rejects(() => assertPlanAttemptBinding({ ...binding, plan: base }, approval, gate), "PLAN_APPROVAL_STALE");
  rejects(() => assertPlanAttemptBinding(binding, null, gate), "PLAN_APPROVAL_STALE");
  rejects(() => assertPlanAttemptBinding({ ...binding, task_id: 2 }, approval, gate), "PLAN_SCOPE_MISMATCH");
  for (const field of ["project", "team", "repo_id"] as const)
    rejects(() => assertPlanAttemptBinding({ ...binding, plan: { ...binding.plan, [field]: "other" } }, approval, gate), "PLAN_SCOPE_MISMATCH");
});

test("even a current attempt association cannot bypass explicit reconciliation", () => {
  const { approval } = fixture();
  rejects(() => assertPlanAttemptBinding({ task_id: 1, plan: approval.plan }, approval,
    { ...scope, task_id: 1, needs_reconciliation: true }), "PLAN_RECONCILIATION_REQUIRED");
});

test("flags include every affected task and uncertain attempt regardless of reported version", () => {
  const { approval, tasks, attempts } = fixture();
  const result = planTaskReconciliation(approval, tasks, attempts);
  assert.equal(result.coverage, "declared_tasks_only");
  assert.deepEqual(result.tasks.map(t => t.task_id), [1, 2]);
  assert.deepEqual(result.tasks.map(t => t.unresolved_attempt_ids), [[51, 52], []]);
  for (const flag of result.tasks) {
    assert.deepEqual(planTaskReconciliationSchema.parse(flag), flag);
    assert.equal(flag.needs_reconciliation, true); assert.equal(flag.automatic_action, "none");
    assert.equal(flag.block_start, true); assert.equal(flag.block_renew, true);
    assert.deepEqual(flag.plan, approval.plan);
  }
});

test("terminal and unassigned tasks are flagged without reopening or assigning them", () => {
  const { approval, tasks } = fixture();
  for (const state of ["completed", "failed", "canceled", "backlog", "open"] as const) {
    const result = planTaskReconciliation(approval, tasks.map(t => ({ ...t, state, claimed_by: null })), []);
    assert(result.tasks.every(t => t.task_state === state && t.claimed_by === null && t.automatic_action === "none"));
  }
});

test("reconciliation rejects incomplete, duplicate, foreign and moved-scope snapshots", () => {
  const { approval, tasks, attempts } = fixture();
  for (const snapshot of [[], tasks.slice(0, 1), [tasks[0], tasks[0]], [...tasks, { ...tasks[0], id: 3 }]])
    rejects(() => planTaskReconciliation(approval, snapshot, []), "PLAN_TASK_SNAPSHOT_MISMATCH");
  rejects(() => planTaskReconciliation(approval, tasks, [attempts[0], attempts[0]]), "PLAN_TASK_SNAPSHOT_MISMATCH");
  rejects(() => planTaskReconciliation(approval, tasks, [{ ...attempts[0], task_id: 3 }]), "PLAN_TASK_SNAPSHOT_MISMATCH");
  rejects(() => planTaskReconciliation(approval, tasks, [{ ...attempts[0], area: "moved" }]), "PLAN_TASK_SNAPSHOT_MISMATCH");
  for (const field of ["project", "team", "repo_id"] as const) {
    rejects(() => planTaskReconciliation(approval, tasks.map(t => ({ ...t, [field]: "other" })), []), "PLAN_SCOPE_MISMATCH");
    rejects(() => planTaskReconciliation(approval, tasks, [{ ...attempts[0], [field]: "other" }]), "PLAN_SCOPE_MISMATCH");
  }
});

test("empty explicit affected set is supported without implying global coverage", () => {
  const { proposal, request, context } = fixture();
  const approval = approvePlanChange(request, { ...proposal, affected_task_ids: [] }, { ...context, verified_affected_task_ids: [] }, 2000);
  assert.deepEqual(planTaskReconciliation(approval, [], []), { coverage: "declared_tasks_only", tasks: [] });
});

test("helpers are deterministic and do not mutate input objects or alias results", () => {
  const f = fixture(); const before = JSON.stringify(f); freeze(f);
  const approval = approvePlanChange(f.request, f.proposal, f.context, 2000);
  assert.deepEqual(approval, f.approval);
  const result = planTaskReconciliation(f.approval, f.tasks, f.attempts);
  result.tasks[0]!.plan.key = "changed output";
  approval.affected_task_ids.push(9);
  assert.equal(JSON.stringify(f), before);
  assert.notEqual(result.tasks[0]!.plan.key, result.tasks[1]!.plan.key);
});
