import { z } from "zod";

const text = (max: number) => z.string().min(1).max(max)
  .refine(value => !!value.trim() && !value.includes("\0"), "Nonblank text without NUL required");
const name = text(128).refine(value => !value.includes("*"), "Exact scope required");
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const timestamp = z.number().int().min(0).max(8640000000000000);
const taskIds = z.array(id).max(25).refine(ids => new Set(ids).size === ids.length, "Duplicate task IDs");
const scopeFields = { project: name, team: name.nullable(), repo_id: name.nullable() };
export const planScopeSchema = z.object(scopeFields).strict();
const planKey = text(200).refine(value => !value.startsWith("__goal_status__/"), "Goal status is not a plan");
export const knowledgePlanRefSchema = z.object({ ...scopeFields, key: planKey, version: id, revision_id: id }).strict();
export const planOperatorSchema = z.object({
  kind: z.literal("local_operator"), actor: z.literal("human:local-ui"),
  verification: z.literal("local_operator_reported"),
}).strict();

// These are stored provenance projections, never authentication or approval inputs.
export const planSourceSchema = z.object({
  kind: z.enum(["agent", "external_quote", "message", "legacy", "local_operator"]),
  verification: z.enum(["agent_reported", "unverified_external_quote", "stored_message", "legacy_unattributed", "local_operator_reported"]),
  author: text(200), text: text(16000).nullable(), reference: text(2000).nullable(),
  occurred_at: timestamp.nullable(), message_id: id.nullable(),
  scope: z.object({ project: name, team: name.nullable(), area: name.nullable() }).strict(),
  overrides_recorder: text(200).optional(),
}).strict().superRefine((source, ctx) => {
  const verification = { agent: "agent_reported", external_quote: "unverified_external_quote",
    message: "stored_message", legacy: "legacy_unattributed", local_operator: "local_operator_reported" };
  if (verification[source.kind] !== source.verification) ctx.addIssue({ code: "custom", message: "Source trust mismatch" });
  if (source.kind === "external_quote" && (!source.text || !source.reference))
    ctx.addIssue({ code: "custom", message: "External quote needs wording and reference" });
  if ((source.kind === "message") !== (source.message_id !== null) || source.kind === "message" && !source.text)
    ctx.addIssue({ code: "custom", message: "Stored message needs an exact ID and wording" });
});

export const planChangeSchema = z.object({
  ...scopeFields, proposal_id: id, proposal_version: id, base_plan: knowledgePlanRefSchema.nullable(),
  proposed_plan: knowledgePlanRefSchema, proposed_by: text(64), source: planSourceSchema,
  affected_task_ids: taskIds,
}).strict().superRefine((change, ctx) => {
  if (change.project !== change.source.scope.project || change.team !== change.source.scope.team)
    ctx.addIssue({ code: "custom", message: "Source must be in the exact project/team scope" });
  if (!sameScope(change, change.proposed_plan) || change.base_plan && !sameScope(change, change.base_plan))
    ctx.addIssue({ code: "custom", message: "Plan references must be in the exact scope" });
  if (change.base_plan && (change.base_plan.revision_id === change.proposed_plan.revision_id ||
      change.base_plan.key === change.proposed_plan.key && change.proposed_plan.version <= change.base_plan.version))
    ctx.addIssue({ code: "custom", message: "Replacement must reference a newer distinct plan revision" });
  if (change.source.kind === "agent" && change.source.author !== change.proposed_by)
    ctx.addIssue({ code: "custom", message: "Agent source author must match proposer" });
});
export const planApprovalRequestSchema = z.object({
  ...scopeFields, proposal_id: id, expected_proposal_version: id, expected_plan: knowledgePlanRefSchema.nullable(),
}).strict();

// The service constructs this from trusted reads, not caller-supplied approval fields.
export const planApprovalContextSchema = z.object({
  ...scopeFields, current_plan: knowledgePlanRefSchema.nullable(), operator: planOperatorSchema,
  verified_proposed_plan: knowledgePlanRefSchema,
  verified_affected_task_ids: taskIds,
}).strict();
const approvalRecord = z.object({
  ...scopeFields, plan: knowledgePlanRefSchema, previous_plan: knowledgePlanRefSchema.nullable(),
  proposal_id: id, proposal_version: id, proposal_binding: text(400000),
  affected_task_ids: taskIds, approved_by: planOperatorSchema, approved_at: timestamp,
}).strict();
export const planApprovalSchema = approvalRecord.superRefine((approval, ctx) => {
  let proposal: PlanChange;
  try { proposal = planChangeSchema.parse(JSON.parse(approval.proposal_binding)); }
  catch { ctx.addIssue({ code: "custom", message: "Invalid proposal binding" }); return; }
  if (planChangeBinding(proposal) !== approval.proposal_binding || !sameScope(approval, proposal) ||
      approval.proposal_id !== proposal.proposal_id || approval.proposal_version !== proposal.proposal_version ||
      !samePlan(approval.previous_plan, proposal.base_plan) || !samePlan(approval.plan, proposal.proposed_plan) ||
      !sameIds(approval.affected_task_ids, proposal.affected_task_ids))
    ctx.addIssue({ code: "custom", message: "Approval does not bind the exact proposal and successor revision" });
});

export const planAttemptBindingSchema = z.object({ task_id: id, plan: knowledgePlanRefSchema }).strict();
export const planTaskGateSchema = z.object({ ...scopeFields, task_id: id, needs_reconciliation: z.boolean() }).strict();
export const planTaskSnapshotSchema = z.object({
  ...scopeFields, id, area: name.nullable(),
  state: z.enum(["backlog", "open", "claimed", "working", "blocked", "completed", "failed", "canceled"]),
  claimed_by: text(96).nullable(), updated_at: timestamp,
}).strict();
export const planAttemptSnapshotSchema = z.object({
  ...scopeFields, id, task_id: id, area: name.nullable(),
  state: z.enum(["running", "needs_reconciliation", "interrupted", "succeeded", "failed", "blocked", "retried"]),
  // Legacy reported integer is deliberately not used to exempt an attempt from reconciliation.
  plan_revision: id.nullable(),
}).strict();
export const planTaskReconciliationSchema = z.object({
  ...scopeFields, task_id: id, area: name.nullable(), plan: knowledgePlanRefSchema,
  needs_reconciliation: z.literal(true), block_start: z.literal(true), block_renew: z.literal(true),
  task_state: planTaskSnapshotSchema.shape.state, claimed_by: text(96).nullable(), task_updated_at: timestamp,
  unresolved_attempt_ids: z.array(id).max(1000).refine(ids => new Set(ids).size === ids.length, "Duplicate attempt IDs"),
  automatic_action: z.literal("none"),
}).strict();

export type PlanScope = z.infer<typeof planScopeSchema>;
export type KnowledgePlanRef = z.infer<typeof knowledgePlanRefSchema>;
export type PlanSource = z.infer<typeof planSourceSchema>;
export type PlanOperator = z.infer<typeof planOperatorSchema>;
export type PlanChange = z.infer<typeof planChangeSchema>;
export type PlanApproval = z.infer<typeof planApprovalSchema>;
export type PlanApprovalRequest = z.infer<typeof planApprovalRequestSchema>;
export type PlanApprovalContext = z.infer<typeof planApprovalContextSchema>;
export type PlanAttemptBinding = z.infer<typeof planAttemptBindingSchema>;
export type PlanTaskReconciliation = z.infer<typeof planTaskReconciliationSchema>;
export type PlanChangeErrorCode = "INVALID_INPUT" | "PLAN_SCOPE_MISMATCH" | "PLAN_APPROVAL_FORBIDDEN" |
  "PLAN_APPROVAL_STALE" | "PLAN_TASK_SNAPSHOT_MISMATCH" | "PLAN_RECONCILIATION_REQUIRED";
export class PlanChangeError extends Error {
  constructor(readonly code: PlanChangeErrorCode, message: string) { super(message); this.name = "PlanChangeError"; }
}
function fail(code: PlanChangeErrorCode, message: string): never { throw new PlanChangeError(code, message); }
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) fail("INVALID_INPUT", result.error.message);
  return result.data;
}
function sameScope(a: PlanScope, b: PlanScope): boolean {
  return a.project === b.project && a.team === b.team && a.repo_id === b.repo_id;
}
function samePlan(a: KnowledgePlanRef | null, b: KnowledgePlanRef | null): boolean {
  return a === null || b === null ? a === b : sameScope(a, b) && a.key === b.key && a.version === b.version && a.revision_id === b.revision_id;
}
function sorted(ids: readonly number[]): number[] { return [...ids].sort((a, b) => a - b); }
function sameIds(a: readonly number[], b: readonly number[]): boolean {
  const right = sorted(b);
  return a.length === b.length && sorted(a).every((value, index) => value === right[index]);
}
function requireScope(a: PlanScope, b: PlanScope): void {
  if (!sameScope(a, b)) fail("PLAN_SCOPE_MISMATCH", "Exact project/team/repository required; null is not a wildcard.");
}

/** Project a full stored knowledge row, not a goal card. Service must resolve the intended current row. */
export function knowledgePlanRef(raw: unknown): KnowledgePlanRef {
  const row = parse(z.object({ ...scopeFields, id, key: planKey, version: id,
    kind: z.literal("plan"), status: z.enum(["proposed", "active"]),
  }).passthrough(), raw);
  return { project: row.project, team: row.team, repo_id: row.repo_id, key: row.key, version: row.version, revision_id: row.id };
}

/** Canonical, lossless binding, not a signature. Immutable persistence and authorization belong to the service. */
export function planChangeBinding(raw: unknown): string {
  const change = parse(planChangeSchema, raw);
  return JSON.stringify({ ...change, affected_task_ids: sorted(change.affected_task_ids) });
}

/** Run with the proposal, head and verified task inventory from one write transaction. */
export function approvePlanChange(rawRequest: unknown, rawProposal: unknown, rawContext: unknown, approvedAt: number): PlanApproval {
  const request = parse(planApprovalRequestSchema, rawRequest), proposal = parse(planChangeSchema, rawProposal);
  // Operator provenance must be derived by the service's operator-only entry point.
  if (!rawContext || typeof rawContext !== "object" || !("operator" in rawContext) ||
      !planOperatorSchema.safeParse(rawContext.operator).success)
    fail("PLAN_APPROVAL_FORBIDDEN", "Only the operator may approve a plan; proposal sources are not approval.");
  const context = parse(planApprovalContextSchema, rawContext);
  requireScope(request, proposal); requireScope(request, context);
  if (request.proposal_id !== proposal.proposal_id || request.expected_proposal_version !== proposal.proposal_version ||
      !samePlan(request.expected_plan, context.current_plan) || !samePlan(proposal.base_plan, context.current_plan) ||
      !samePlan(proposal.proposed_plan, context.verified_proposed_plan))
    fail("PLAN_APPROVAL_STALE", "Proposal or approved head changed; inspect the latest revision before approving.");
  if (!sameIds(proposal.affected_task_ids, context.verified_affected_task_ids))
    fail("PLAN_TASK_SNAPSHOT_MISMATCH", "Service-verified affected tasks must match the complete proposal snapshot.");
  return parse(planApprovalSchema, {
    project: proposal.project, team: proposal.team, repo_id: proposal.repo_id,
    plan: proposal.proposed_plan, previous_plan: context.current_plan,
    proposal_id: proposal.proposal_id, proposal_version: proposal.proposal_version,
    proposal_binding: planChangeBinding(proposal), affected_task_ids: sorted(proposal.affected_task_ids),
    approved_by: context.operator, approved_at: parse(timestamp, approvedAt),
  });
}

/** Compare with the persisted current head, never a caller-provided head or a goal status. */
export function assertCurrentPlanApproval(rawApproval: unknown, rawCurrent: unknown): PlanApproval {
  const approval = parse(planApprovalSchema, rawApproval);
  if (rawCurrent === null) fail("PLAN_APPROVAL_STALE", "There is no current approved plan.");
  const current = parse(planApprovalSchema, rawCurrent);
  requireScope(approval, current);
  const canonical = (value: PlanApproval) => JSON.stringify({ ...value, affected_task_ids: sorted(value.affected_task_ids) });
  if (canonical(approval) !== canonical(current)) fail("PLAN_APPROVAL_STALE", "Approval no longer matches the persisted head.");
  return approval;
}

/** A separately persisted association, not execution_attempts.plan_revision. Call at start AND renew. */
export function assertPlanAttemptBinding(rawBinding: unknown, rawCurrent: unknown, rawGate: unknown): PlanAttemptBinding | null {
  const gate = parse(planTaskGateSchema, rawGate);
  const binding = rawBinding === null ? null : parse(planAttemptBindingSchema, rawBinding);
  const current = rawCurrent === null ? null : parse(planApprovalSchema, rawCurrent);
  if (binding) {
    requireScope(binding.plan, gate);
    if (binding.task_id !== gate.task_id) fail("PLAN_SCOPE_MISMATCH", "Plan association belongs to another task.");
  }
  if (current) requireScope(current, gate);
  if (gate.needs_reconciliation) fail("PLAN_RECONCILIATION_REQUIRED", "Inspect effects and explicitly reconcile the task before starting or renewing.");
  if (current ? !binding || !samePlan(binding.plan, current.plan) : binding !== null)
    fail("PLAN_APPROVAL_STALE", "Attempt requires the current separately stored approved-plan association.");
  return binding;
}

/** Flags only. The service must supply every declared task and every unresolved attempt, atomically. */
export function planTaskReconciliation(rawApproval: unknown, rawTasks: unknown, rawAttempts: unknown): {
  coverage: "declared_tasks_only"; tasks: PlanTaskReconciliation[];
} {
  const approval = parse(planApprovalSchema, rawApproval);
  const tasks = parse(z.array(planTaskSnapshotSchema).max(25), rawTasks);
  const attempts = parse(z.array(planAttemptSnapshotSchema).max(1000), rawAttempts);
  if (new Set(tasks.map(task => task.id)).size !== tasks.length ||
      !sameIds(approval.affected_task_ids, tasks.map(task => task.id)) || new Set(attempts.map(a => a.id)).size !== attempts.length)
    fail("PLAN_TASK_SNAPSHOT_MISMATCH", "Missing, extra or duplicate tasks/attempts in the affected snapshot.");
  const byId = new Map(tasks.map(task => [task.id, task]));
  for (const task of tasks) requireScope(approval, task);
  for (const attempt of attempts) {
    requireScope(approval, attempt);
    const task = byId.get(attempt.task_id);
    if (!task || task.area !== attempt.area) fail("PLAN_TASK_SNAPSHOT_MISMATCH", "Attempt is not in the current affected task scope.");
  }
  return { coverage: "declared_tasks_only", tasks: [...tasks].sort((a, b) => a.id - b.id).map(task => ({
    project: task.project, team: task.team, repo_id: task.repo_id, task_id: task.id, area: task.area, plan: { ...approval.plan },
    needs_reconciliation: true, block_start: true, block_renew: true,
    task_state: task.state, claimed_by: task.claimed_by, task_updated_at: task.updated_at,
    unresolved_attempt_ids: sorted(attempts.filter(a => a.task_id === task.id &&
      (a.state === "running" || a.state === "needs_reconciliation")).map(a => a.id)),
    automatic_action: "none",
  })) };
}
