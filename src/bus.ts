import { getDb } from "./db.js";
import { prReport,prWorkflow,type PullRequest } from "./core/task-pr.js";
import { compileBrief } from "./core/brief-compiler.js";
import { collectBriefSources } from "./core/brief-sources.js";
import { autonomyInput, verificationReceipt } from "./core/autonomy-input.js";
import { recurringFailures, signalKey } from "./core/autonomy-signals.js";
import { canAct, recommendRoutes, replacement, stalled, type TaskAttention } from "./core/autonomy-policy.js";
import { readCoordination } from "./core/coordination.js";
import { ANY_WORD_BM25, ANY_WORD_CANDIDATES, ANY_WORD_MIN_COVERAGE, anyWordQuery, contentWords, pathOnlyQuery, wordCoverage } from "./core/knowledge-match.js";
import { SemanticKnowledgeScope } from "./core/semantic-knowledge.js";
import { semanticSourceHash, SEMANTIC_LIMITS, type SemanticSourceStore, type SemanticScope } from "./core/semantic-retrieval.js";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, parse as parsePath } from "node:path";
import { z, ZodError } from "zod";
import { approvePlanChange, knowledgePlanRef, planApprovalSchema, planScopeSchema, type PlanApproval } from "./core/plan-change.js";
import { parseMemoryProposal, type MemoryProposal } from "./core/memory-proposal.js";
import { buildMemoryLesson, publicationKey } from "./core/memory-publication.js";
import { approvalBlock, briefBlock, briefText, currentBriefState, doneCheckInput, proofChanged, readBrief, solvesRequestInput, taskBriefInput, understandingInput, understandingMissing, unmetItems,
  type BriefState, type DoneCheckInput, type SolvesRequest, type TaskBrief, type TaskBriefInput } from "./core/task-brief.js";
import { KnowledgeRankCursorError, rankedKnowledgeWindow } from "./core/knowledge-rank.js";
import { readWorkAttempts, updateWorkAttempt, WorkAttemptError, workAttemptWakeHint } from "./core/work-attempt.js";
import { threadDigestSchema, readThreadDigestPage, decisionSourceMessageIdSql, exactDecisionSource, type ThreadDigestInput } from "./core/thread-digest.js";
import { setTimeout as abortableDelay } from "node:timers/promises";
import { BusError } from "./util/errors.js";
import { ReserveEdits, ReadEditReservations, UpdateEditReservation, EditReservationRef, type EditReservation, type EditReservationConflict } from "./core/edit-reservations.js";
import type { AttemptEditGuard, EditReservationCitation, TaskEditGuard } from "./core/task-edit-guard.js";
import { GitDeliveryRecordInput, GitDeliveryReadInput, GitDeliverySource, type GitDeliveryRecord } from "./core/git-delivery.js";
import { ReceiverCheckStart, ReceiverCheckGet, ReceiverCheckOperatorForm, ReceiverCheckOperatorStart, LOCAL_RECEIVER_OPERATOR, type ReceiverCheck } from "./core/receiver-check.js";
export type { ReceiverCheck } from "./core/receiver-check.js";
import { GitAttentionInput, GIT_ATTENTION_REASONS, GIT_ATTENTION_NEXT_STEPS,
  type GitAttentionItem, type GitAttentionObservation, type GitAttentionDeliveryPointer, type GitAttentionResult } from "./core/git-attention.js";
export type * from "./core/git-attention.js";
import { assessKnowledgeSchema, assessKnowledgeAsOperatorSchema, knowledgeAssessmentsSchema, knowledgeAssessmentChangesSchema,
  type KnowledgeAssessment, type KnowledgeAssessmentSummary, type KnowledgeAssessmentChange } from "./core/knowledge-assessment.js";
export type * from "./core/knowledge-assessment.js";
import { runLocalHook } from "./util/hooks.js";
import { messageWorkSchema, previewMessageWork, readStoredMessageWork, type MessageWork, type MessageWorkInput, type MessageWorkPreview } from "./core/message-work.js";
import { historySearchSchema, readHistoryPage, type HistorySearchInput } from "./core/history-search.js";
import { now } from "./util/time.js";
import { TASK_TRANSITIONS, buildFinalReport } from "./core/workflow.js";
import {
  parseProjectInput, writeKnowledgeSchema, searchKnowledgeSchema, getKnowledgeSchema,
  knowledgeChangesSchema, projectContextSchema, focusedBriefSchema, recordGitObservationSchema, gitOverviewSchema,
  type ProjectScope, type WriteKnowledgeOptions, type Knowledge, type KnowledgePreview,
  type KnowledgeFilters, type SearchKnowledgeOptions, type GetKnowledgeOptions,
  type KnowledgeChangesOptions, type KnowledgeSearchResult, type KnowledgeChangesResult,
  type ProjectContextOptions, type ProjectContextResult, type ContextTask, type ContextMemory,
  type ContextDecision, type ContextGit, type RecordGitObservationOptions, type GitObservation,
  type GitSnapshot, type GitOverviewOptions, type GitOverviewResult, type GitObservationView,
  type GitPathConflict,
} from "./core/project-context.js";
export type * from "./core/project-context.js";
import { GOAL_STATUS_PREFIX, LOCAL_GOAL_OPERATOR, goalIdSchema, goalStatusDataSchema, writeGoalStatusSchema, writeLocalGoalStatusSchema, getGoalStatusSchema, goalStatusSummary,
  type GoalStatusData, type GoalStatusResult, type WriteGoalStatusOptions, type GetGoalStatusOptions } from "./core/goal-status.js";
export type * from "./core/goal-status.js";
import { decisionFieldsSchema, decisionFiltersSchema, type DecisionFields, type DecisionFilters, type DecisionSource } from "./core/decisions.js";
import { openQuestionSchema, getQuestionSchema, listQuestionsSchema, followQuestionSchema, updateQuestionSchema, writeLocalQuestionSchema,
  type QuestionScope, type OpenQuestionOptions, type GetQuestionOptions, type ListQuestionsOptions,
  type FollowQuestionOptions, type UpdateQuestionOptions } from "./core/owner-questions.js";
export type * from "./core/owner-questions.js";

export const MAX_ASK_TIMEOUT_S = 110;

const planReadInput = planScopeSchema;
const planApproveInput = planReadInput.extend({ key: z.string().min(1).max(200),
  expected_knowledge_version: z.number().int().positive(), expected_approval_id: z.number().int().min(0),
  task_ids: z.array(z.number().int().positive()).max(50).refine(ids => new Set(ids).size === ids.length),
  reason: z.string().min(1).max(1000).refine(v => !!v.trim() && !v.includes("\0")),
}).strict();
function currentApprovedPlan(scope: z.infer<typeof planReadInput>) {
  const row = getDb().prepare("SELECT id,approval_json,reason,created_at FROM approved_plan_revisions WHERE project=? AND team=? AND repo_id=? ORDER BY id DESC LIMIT 1")
    .get(scope.project, scope.team ?? "", scope.repo_id ?? "") as { id: number; approval_json: string; reason: string; created_at: number } | undefined;
  return row ? { id: row.id, approval: planApprovalSchema.parse(JSON.parse(row.approval_json)), reason: row.reason, created_at: row.created_at } : null;
}
export function getApprovedPlan(raw: unknown) {
  const scope = planReadInput.parse(raw);
  return getDb().transaction(() => {
    const current = currentApprovedPlan(scope);
    const tasks = current ? getDb().prepare("SELECT task_id,needs_reconciliation,reason,reconciled_at FROM approved_plan_tasks WHERE approval_id=? ORDER BY task_id")
      .all(current.id) : [];
    return { current, tasks, coverage: "declared_tasks_only" as const };
  })();
}

// Local operator surface only. No agent/MCP caller can supply approval identity.
export function approvePlanAsLocalOperator(raw: unknown) {
  const s = planApproveInput.parse(raw), db = getDb();
  return db.transaction(() => {
    const scope = { project: s.project, team: s.team, repo_id: s.repo_id };
    const current = currentApprovedPlan(scope);
    if ((current?.id ?? 0) !== s.expected_approval_id)
      throw new BusError("INVALID_INPUT", "PLAN_APPROVAL_STALE: read the current approved plan before deciding again.");
    const record = getKnowledge({ project: s.project, team: s.team ?? undefined, repo_id: s.repo_id ?? undefined, key: s.key });
    if (!record || record.version !== s.expected_knowledge_version)
      throw new BusError("INVALID_INPUT", "PLAN_APPROVAL_STALE: inspect the exact current knowledge revision.");
    const plan = knowledgePlanRef(record);
    // Previously enrolled tasks cannot disappear silently from a successor plan.
    const required = current?.approval.affected_task_ids ?? [];
    if (required.some(id => !s.task_ids.includes(id)))
      throw new BusError("INVALID_INPUT", "PLAN_TASK_SNAPSHOT_MISMATCH: include previously enrolled tasks in this change.");
    for (const id of s.task_ids) {
      const task = getTaskRow(id);
      if (task.project !== s.project || task.team !== s.team)
        throw new BusError("TASK_SCOPE_CONFLICT", "Plan tasks must remain in the exact project/team; reconcile scope transfers first.");
      const other = db.prepare("SELECT a.project,a.team,a.repo_id FROM approved_plan_tasks p JOIN approved_plan_revisions a ON a.id=p.approval_id WHERE p.task_id=?")
        .get(id) as { project: string; team: string; repo_id: string } | undefined;
      if (other && (other.project !== s.project || other.team !== (s.team ?? "") || other.repo_id !== (s.repo_id ?? "")))
        throw new BusError("TASK_SCOPE_CONFLICT", "Task is already bound to another approved plan scope.");
    }
    const proposal = { ...scope, proposal_id: record.id, proposal_version: record.version,
      base_plan: current?.approval.plan ?? null, proposed_plan: plan, proposed_by: record.by_agent,
      source: { kind: "agent", verification: "agent_reported", author: record.by_agent,
        text: null, reference: `knowledge:${record.id}`, occurred_at: record.created_at, message_id: null,
        scope: { project: s.project, team: s.team, area: null } }, affected_task_ids: s.task_ids };
    const approval = approvePlanChange({ ...scope, proposal_id: record.id, expected_proposal_version: record.version,
      expected_plan: current?.approval.plan ?? null }, proposal, { ...scope, current_plan: current?.approval.plan ?? null,
      operator: { kind: "local_operator", actor: "human:local-ui", verification: "local_operator_reported" },
      verified_proposed_plan: plan, verified_affected_task_ids: s.task_ids }, now());
    const result = db.prepare("INSERT INTO approved_plan_revisions(project,team,repo_id,approval_json,reason,created_at) VALUES(?,?,?,?,?,?)")
      .run(s.project, s.team ?? "", s.repo_id ?? "", JSON.stringify(approval), s.reason, now());
    const approvalId = Number(result.lastInsertRowid);
    for (const taskId of s.task_ids) {
      db.prepare("INSERT INTO approved_plan_tasks(task_id,approval_id,needs_reconciliation) VALUES(?,?,1) ON CONFLICT(task_id) DO UPDATE SET approval_id=excluded.approval_id,needs_reconciliation=1,reason=NULL,reconciled_at=NULL")
        .run(taskId, approvalId);
      db.prepare("UPDATE execution_attempts SET state='needs_reconciliation',interruption='approved_plan_changed' WHERE task_id=? AND state='running'").run(taskId);
      db.prepare("DELETE FROM task_review_approvals WHERE task_id=?").run(taskId);
      db.prepare(`UPDATE tasks SET review_state=CASE WHEN review_required=1 THEN 'pending' ELSE 'none' END,
        reviewed_by=NULL,review_notes=NULL,manager_reviewed=0,updated_at=? WHERE id=?`).run(now(), taskId);
      // A new plan is new work, not a retry of an already handled successful batch.
      db.prepare(`INSERT INTO execution_work_events(task_id,project,team,area,assignee,actor,kind,created_at)
        SELECT id,project,team,area,claimed_by,'human:local-ui','approved_plan_changed',? FROM tasks
        WHERE id=? AND claimed_by IS NOT NULL AND state IN ('claimed','working','blocked')`).run(now(), taskId);
    }
    return getApprovedPlan(scope);
  }).immediate();
}

export function reconcilePlanTaskAsLocalOperator(raw: unknown) {
  const s = planReadInput.extend({ task_id: z.number().int().positive(), expected_approval_id: z.number().int().positive(),
    reason: z.string().min(1).max(1000).refine(v => !!v.trim() && !v.includes("\0")), confirmed_effects_reviewed: z.literal(true) }).strict().parse(raw);
  return getDb().transaction(() => {
    const current = currentApprovedPlan(s), task = getTaskRow(s.task_id);
    const gate = getDb().prepare("SELECT approval_id FROM approved_plan_tasks WHERE task_id=?").get(s.task_id) as { approval_id: number } | undefined;
    if (!current || current.id !== s.expected_approval_id || gate?.approval_id !== current.id || task.project !== s.project || task.team !== s.team)
      throw new BusError("INVALID_INPUT", "PLAN_APPROVAL_STALE: exact plan and task scope required.");
    if (getDb().prepare("SELECT 1 FROM execution_attempts WHERE task_id=? AND state IN ('running','needs_reconciliation')").get(s.task_id))
      throw new BusError("ATTEMPT_UNCERTAIN", "Inspect and reconcile unresolved task attempts first.");
    getDb().prepare("UPDATE approved_plan_tasks SET needs_reconciliation=0,reason=?,reconciled_at=? WHERE task_id=? AND needs_reconciliation=1")
      .run(s.reason, now(), s.task_id);
    return getApprovedPlan({ project: s.project, team: s.team, repo_id: s.repo_id });
  }).immediate();
}

// Invoke inside the accepting write transaction. Effects reconciliation alone is not new-plan success.
function assertApprovedPlanAcceptance(taskId: number): void {
  const db = getDb(), task = getTaskRow(taskId);
  const gate = db.prepare(`SELECT p.approval_id,p.needs_reconciliation,a.project,a.team FROM approved_plan_tasks p
    JOIN approved_plan_revisions a ON a.id=p.approval_id WHERE p.task_id=?`).get(taskId) as
    { approval_id: number; needs_reconciliation: number; project: string; team: string } | undefined;
  if (!gate) return;
  if (gate.needs_reconciliation || task.project !== gate.project || (task.team ?? "") !== gate.team)
    throw new BusError("ATTEMPT_UNCERTAIN", "PLAN_RECONCILIATION_REQUIRED: reconcile the exact approved-plan task before accepting its work.");
  const latest = db.prepare(`SELECT a.state,p.approval_id FROM execution_attempts a
    LEFT JOIN approved_plan_attempts p ON p.attempt_id=a.id
    WHERE a.task_id=? AND a.project IS ? AND a.team IS ? AND a.area IS ? AND a.agent IS ? ORDER BY a.id DESC LIMIT 1`)
    .get(taskId, task.project, task.team, task.area, task.claimed_by) as { state: string; approval_id: number | null } | undefined;
  if (!latest || latest.state !== "succeeded" || latest.approval_id !== gate.approval_id ||
      db.prepare("SELECT 1 FROM execution_attempts WHERE task_id=? AND state IN ('running','needs_reconciliation')").get(taskId) ||
      db.prepare(`SELECT 1 FROM execution_work_events WHERE task_id=? AND project IS ? AND team IS ? AND area IS ?
        AND state IN ('queued','claimed','needs_reconciliation') AND (assignee IS ? OR assignee='')`)
        .get(taskId, task.project, task.team, task.area, task.claimed_by))
    throw new BusError("ATTEMPT_NOT_READY", "ATTEMPT_NOT_READY: acceptance requires successful current-holder work bound to the current plan approval and no unresolved or queued work.");
}

export const MAX_INBOX_WAIT_S = 110;
const ACTIVE_ASK_CYCLE_WINDOW_MS = MAX_ASK_TIMEOUT_S * 1000;

function readPollInterval(): number {
  const raw = process.env.AGENT_BUS_POLL_MS;
  if (!raw) return 50;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 5) return 50;
  return Math.min(parsed, 5000);
}

export const POLL_INTERVAL_MS = readPollInterval();
export const LISTENING_HORIZON_MS = Math.max(5000, 3 * POLL_INTERVAL_MS);
// Every presence write wakes every other waiter, so renew it well before it lapses, not on every poll.
const PRESENCE_REFRESH_MS = Math.floor(LISTENING_HORIZON_MS / 3);

export type MessageKind = "msg" | "ask" | "reply";
export type MessageStatus = "pending" | "delivered" | "answered";
export type MessagePriority = "low" | "normal" | "high" | "urgent";
export type AgentRole = "pm" | "worker" | "verifier" | "reviewer" | "listener" | string;
export type AgentStatus = "idle" | "working" | "blocked" | "waiting_review" | "sleeping";
export type TaskMode = "investigate_only" | "propose_patch" | "edit_files" | "test_only";
export type MemoryKind = "summary" | "handoff" | "risk" | "todo" | "fact" | "blocker" | "lesson" | "gotcha" | string;
export type TaskReviewState = "none" | "pending" | "approved" | "changes_requested";
export type TaskAckResponse = "claimed" | "declined" | "blocked";
export type TestResultStatus = "passed" | "failed" | "skipped";
export type TaskEventType = "note" | "phase" | "progress" | "log" | "result" | "cancel";

export const PROJECT_WILDCARD = "*";
export const AREA_WILDCARD = PROJECT_WILDCARD;
export const TEAM_WILDCARD = PROJECT_WILDCARD;

export interface Agent {
  name: string;
  capabilities: string[];
  registered_at: number;
  last_seen: number;
  paused: boolean;
  project: string | null;
  area: string | null;
  team: string | null;
  role: AgentRole | null;
  routing_weight: number;
  status: AgentStatus;
  session_id: string | null;
  removed_at: number | null;
  bus_version: string | null;
  listening_until: number | null;
}

export interface LocalAttachment {
  id: string;
  name: string;
  size: number;
  url: string;
}

export interface Message {
  assignment_notice?: true;
  attachments?: LocalAttachment[];
  work?: MessageWork;
  id: number;
  from_agent: string;
  to_agent: string;
  kind: MessageKind;
  content: string;
  reply_to: number | null;
  status: MessageStatus;
  created_at: number;
  delivered_at: number | null;
  replied_at: number | null;
  thread_id: string;
  claim_deadline: number | null;
  claimed_by: string | null;
  /** When the current lease started; null for unclaimed or legacy claims. */
  claimed_at: number | null;
  /** Per-message receipt; returned only to the claimer by inbox/ack_and_wait. */
  claim_token?: string;
  channel: string | null;
  project: string | null;
  area: string | null;
  team: string | null;
  priority: MessagePriority;
}

export interface MessagePreview extends Omit<Message, "content" | "work"> {
  work_preview?: MessageWorkPreview;
  content_preview: string;
  content_length: number;
  truncated: boolean;
}

export interface Subscription {
  channel: string;
  agent: string;
  subscribed_at: number;
}

interface AgentRow {
  name: string;
  capabilities: string;
  registered_at: number;
  last_seen: number;
  paused: number;
  project: string | null;
  area: string | null;
  team: string | null;
  role: AgentRole | null;
  routing_weight: number;
  status: AgentStatus;
  session_id: string | null;
  removed_at: number | null;
  bus_version: string | null;
  listening_until: number | null;
}

interface MessageRow {
  assignment_notice: number | null;
  work_json: string | null;
  id: number;
  from_agent: string;
  to_agent: string;
  kind: MessageKind;
  content: string;
  reply_to: number | null;
  status: MessageStatus;
  created_at: number;
  delivered_at: number | null;
  replied_at: number | null;
  thread_id: string | null;
  claim_deadline: number | null;
  claimed_by: string | null;
  claim_token?: string | null;
  claimed_at?: number | null;
  channel: string | null;
  project: string | null;
  area: string | null;
  team: string | null;
  priority: MessagePriority;
}

function toAgent(row: AgentRow): Agent {
  return {
    name: row.name,
    capabilities: JSON.parse(row.capabilities) as string[],
    registered_at: row.registered_at,
    last_seen: row.last_seen,
    paused: row.paused === 1,
    project: row.project,
    area: row.area,
    team: row.team,
    role: row.role,
    routing_weight: row.routing_weight,
    status: row.status,
    session_id: row.session_id,
    removed_at: row.removed_at,
    bus_version: row.bus_version,
    listening_until: row.listening_until,
  };
}

function toMessage(row: MessageRow): Message {
  const work = readStoredMessageWork(row.work_json);
  const attachments = messageAttachments(row.id);
  return {
    ...(row.assignment_notice === 1 ? { assignment_notice: true } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(work ? { work } : {}),
    id: row.id,
    from_agent: row.from_agent,
    to_agent: row.to_agent,
    kind: row.kind,
    content: row.content,
    reply_to: row.reply_to,
    status: row.status,
    created_at: row.created_at,
    delivered_at: row.delivered_at,
    replied_at: row.replied_at,
    thread_id: row.thread_id ?? "",
    claim_deadline: row.claim_deadline,
    claimed_by: row.claimed_by,
    claimed_at: row.claimed_at ?? null,
    channel: row.channel,
    project: row.project,
    area: row.area,
    team: row.team,
    priority: row.priority,
  };
}

function previewContent(content: string, previewChars: number): { content_preview: string; content_length: number; truncated: boolean } {
  const contentLength = content.length;
  const truncated = contentLength > previewChars;
  return {
    content_preview: truncated ? content.slice(0, previewChars) : content,
    content_length: contentLength,
    truncated,
  };
}

function toMessagePreview(row: MessageRow, previewChars = 300): MessagePreview {
  const message = toMessage(row);
  const { content, work, ...withoutContent } = message;
  return {
    ...withoutContent,
    ...(work ? { work_preview: previewMessageWork(work) } : {}),
    ...previewContent(content, Math.min(Math.max(previewChars, 0), 4000)),
  };
}

function getMessageRow(id: number): MessageRow {
  const row = getDb()
    .prepare("SELECT * FROM messages WHERE id = ?")
    .get(id) as MessageRow | undefined;
  if (!row) throw new BusError("MESSAGE_NOT_FOUND", `no message with id ${id}`);
  return row;
}

function validateScopeName(kind: "project" | "area" | "team" | "role", value: string | null | undefined): void {
  if (value === null || value === undefined) return;
  if (typeof value !== "string" || value.length === 0 || value.length > 64) {
    throw new BusError("INVALID_INPUT", `${kind} must be 1-64 chars or omitted`);
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(value)) {
    throw new BusError(
      "INVALID_INPUT",
      `${kind} may only contain letters, digits, _ . -`,
    );
  }
}

function validateProject(project: string | null | undefined): void {
  validateScopeName("project", project);
}

function validateArea(area: string | null | undefined): void {
  if (area === AREA_WILDCARD) return;
  validateScopeName("area", area);
}

function validateTeam(team: string | null | undefined): void {
  if (team === TEAM_WILDCARD) return;
  validateScopeName("team", team);
}

function validateRole(role: string | null | undefined): void {
  validateScopeName("role", role);
}

function validatePriority(priority: MessagePriority | undefined): void {
  if (priority === undefined) return;
  if (!["low", "normal", "high", "urgent"].includes(priority)) {
    throw new BusError("INVALID_INPUT", "priority must be low, normal, high, or urgent");
  }
}

function validateAgentStatus(status: AgentStatus | undefined): void {
  if (status === undefined) return;
  if (!["idle", "working", "blocked", "waiting_review", "sleeping"].includes(status)) {
    throw new BusError("INVALID_INPUT", "status must be idle, working, blocked, waiting_review, or sleeping");
  }
}

function validateTaskMode(mode: TaskMode | undefined): void {
  if (mode === undefined) return;
  if (!["investigate_only", "propose_patch", "edit_files", "test_only"].includes(mode)) {
    throw new BusError("INVALID_INPUT", "mode must be investigate_only, propose_patch, edit_files, or test_only");
  }
}

function validateReviewState(state: TaskReviewState | undefined): void {
  if (state === undefined) return;
  if (!["none", "pending", "approved", "changes_requested"].includes(state)) {
    throw new BusError("INVALID_INPUT", "review_state must be none, pending, approved, or changes_requested");
  }
}

function validateTestResultStatus(status: TestResultStatus | undefined): void {
  if (status === undefined) return;
  if (!["passed", "failed", "skipped"].includes(status)) {
    throw new BusError("INVALID_INPUT", "status must be passed, failed, or skipped");
  }
}

function validateTaskEventType(eventType: TaskEventType | undefined): void {
  if (eventType === undefined) return;
  if (!["note", "phase", "progress", "log", "result", "cancel"].includes(eventType)) {
    throw new BusError("INVALID_INPUT", "event_type must be note, phase, progress, log, result, or cancel");
  }
}

function validateMilestone(milestone: string | null | undefined): void {
  if (milestone === undefined || milestone === null) return;
  if (typeof milestone !== "string" || milestone.length === 0 || milestone.length > 120) {
    throw new BusError("INVALID_INPUT", "milestone must be 1-120 chars or null");
  }
}

function validateSessionId(sessionId: string | null | undefined): void {
  if (sessionId === undefined || sessionId === null) return;
  if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 128) {
    throw new BusError("INVALID_INPUT", "session_id must be 1-128 chars");
  }
}

function validateMemoryKind(kind: string): void {
  if (typeof kind !== "string" || kind.length === 0 || kind.length > 64) {
    throw new BusError("INVALID_INPUT", "kind must be 1-64 chars");
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(kind)) {
    throw new BusError("INVALID_INPUT", "kind may only contain letters, digits, _ . -");
  }
}

function requireAgent(name: string): Agent {
  const db = getDb();
  const row = db.prepare("SELECT * FROM agents WHERE name = ?").get(name) as
    | AgentRow
    | undefined;
  if (!row || row.removed_at !== null) throw new BusError("UNKNOWN_AGENT", `agent '${name}' is not registered`);
  return toAgent(row);
}

function validateName(name: string): void {
  if (typeof name !== "string" || name.length === 0 || name.length > 64) {
    throw new BusError("INVALID_INPUT", "name must be 1-64 chars");
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(name)) {
    throw new BusError("INVALID_INPUT", "name may only contain letters, digits, _ . -");
  }
}

function validateChannel(channel: string): void {
  if (typeof channel !== "string" || channel.length === 0 || channel.length > 64) {
    throw new BusError("INVALID_INPUT", "channel must be 1-64 chars");
  }
  if (!/^[a-zA-Z0-9_.:#-]+$/.test(channel)) {
    throw new BusError(
      "INVALID_INPUT",
      "channel may only contain letters, digits, _ . : # -",
    );
  }
}

function newThreadId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `t_${ts}_${rand}`;
}

export interface RegisterOptions {
  name: string;
  capabilities?: string[];
  replace?: boolean;
  project?: string | null;
  area?: string | null;
  team?: string | null;
  role?: AgentRole | null;
  routing_weight?: number;
  status?: AgentStatus;
  session_id?: string | null;
  bus_version?: string | null;
}

export interface RegisterScopeSummary {
  project: string | null;
  area: string | null;
  team: string | null;
  pinned_handoffs: number;
  pinned_risks: number;
  open_tasks: number;
  blocked_tasks: number;
  recent_decisions_7d: number;
  recent_memories_7d: number;
  last_activity_at: number | null;
}

export interface RegisteredAgent extends Agent {
  scope_summary?: RegisterScopeSummary;
  suggested_next_actions?: string[];
}

function scopeWhere(
  alias: string,
  scope: { project?: string | null; area?: string | null; team?: string | null },
  nullMatches = false,
): { where: string[]; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  const col = (name: "project" | "area" | "team") => `${alias}.${name}`;
  if (scope.project !== undefined && scope.project !== null && scope.project !== PROJECT_WILDCARD) {
    where.push(nullMatches ? `(${col("project")} = ? OR ${col("project")} IS NULL)` : `${col("project")} = ?`);
    params.push(scope.project);
  }
  if (scope.area !== undefined && scope.area !== null && scope.area !== AREA_WILDCARD) {
    where.push(nullMatches ? `(${col("area")} = ? OR ${col("area")} IS NULL)` : `${col("area")} = ?`);
    params.push(scope.area);
  }
  if (scope.team !== undefined && scope.team !== null && scope.team !== TEAM_WILDCARD) {
    where.push(`${col("team")} = ?`);
    params.push(scope.team);
  }
  return { where, params };
}

function countRows(table: "tasks" | "memories" | "decisions", scope: RegisterScopeSummary, extraWhere: string[], extraParams: unknown[], nullMatches = false): number {
  const scoped = scopeWhere("r", scope, nullMatches);
  const where = [...scoped.where, ...extraWhere];
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS count FROM ${table} r${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`)
    .get(...scoped.params, ...extraParams) as { count: number };
  return row.count;
}

function lastActivityAt(scope: RegisterScopeSummary): number | null {
  const scoped = scopeWhere("m", scope, true);
  const where = scoped.where;
  const row = getDb()
    .prepare(`SELECT MAX(created_at) AS at FROM messages m${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`)
    .get(...scoped.params) as { at: number | null };
  return row.at ?? null;
}

function buildRegisterScopeSummary(scope: { project: string | null; area: string | null; team: string | null }): RegisterScopeSummary | undefined {
  if (scope.project === null && scope.area === null && scope.team === null) return undefined;
  // Keep register cheap: this teaser uses count/max queries only and never
  // generates a full session brief.
  const summary: RegisterScopeSummary = {
    project: scope.project,
    area: scope.area,
    team: scope.team,
    pinned_handoffs: 0,
    pinned_risks: 0,
    open_tasks: 0,
    blocked_tasks: 0,
    recent_decisions_7d: 0,
    recent_memories_7d: 0,
    last_activity_at: null,
  };
  const sevenDaysAgo = now() - 7 * 24 * 60 * 60 * 1000;
  summary.pinned_handoffs = countRows("memories", summary, ["r.kind = 'handoff'", "r.pinned = 1"], [], true);
  summary.pinned_risks = countRows("memories", summary, ["r.kind = 'risk'", "r.pinned = 1"], [], true);
  summary.open_tasks = countRows("tasks", summary, ["r.state = 'open'"], [], false);
  summary.blocked_tasks = countRows("tasks", summary, ["r.state = 'blocked'"], [], false);
  summary.recent_decisions_7d = countRows("decisions", summary, ["r.created_at >= ?"], [sevenDaysAgo], true);
  summary.recent_memories_7d = countRows("memories", summary, ["r.created_at >= ?"], [sevenDaysAgo], true);
  summary.last_activity_at = lastActivityAt(summary);
  const total =
    summary.pinned_handoffs +
    summary.pinned_risks +
    summary.open_tasks +
    summary.blocked_tasks +
    summary.recent_decisions_7d +
    summary.recent_memories_7d +
    (summary.last_activity_at === null ? 0 : 1);
  return total > 0 ? summary : undefined;
}

function registerSuggestedNextActions(summary: RegisterScopeSummary | undefined): string[] | undefined {
  if (summary === undefined) return undefined;
  const actions: string[] = [];
  if (summary.pinned_handoffs > 0) actions.push(`Read session_brief before taking work; ${summary.pinned_handoffs} pinned handoff(s) exist.`);
  if (summary.pinned_risks > 0) actions.push(`Review pinned risks before editing; ${summary.pinned_risks} risk memory item(s) exist.`);
  if (summary.blocked_tasks > 0) actions.push(`Inspect blocked tasks before claiming new work; ${summary.blocked_tasks} blocked task(s) exist.`);
  if (summary.open_tasks > 0) actions.push(`Use claim_best_task or ask the PM before starting; ${summary.open_tasks} open task(s) exist.`);
  if (actions.length === 0 && (summary.recent_decisions_7d > 0 || summary.recent_memories_7d > 0)) {
    actions.push("Read session_brief for recent decisions and memories before taking work.");
  }
  return actions.length > 0 ? actions : undefined;
}

export function register(opts: RegisterOptions): RegisteredAgent {
  validateName(opts.name);
  validateProject(opts.project);
  validateArea(opts.area);
  validateTeam(opts.team);
  validateRole(opts.role);
  validateAgentStatus(opts.status);
  validateSessionId(opts.session_id);
  if (opts.bus_version !== undefined && opts.bus_version !== null && (opts.bus_version.length === 0 || opts.bus_version.length > 64)) {
    throw new BusError("INVALID_INPUT", "bus_version must be 1-64 chars or omitted");
  }
  if (opts.routing_weight !== undefined && !Number.isFinite(opts.routing_weight)) {
    throw new BusError("INVALID_INPUT", "routing_weight must be a number");
  }
  const caps = opts.capabilities ?? [];
  const db = getDb();
  const existing = db
    .prepare("SELECT * FROM agents WHERE name = ?")
    .get(opts.name) as AgentRow | undefined;

  const ts = now();
  if (existing && existing.removed_at === null && !opts.replace) {
    const ageMs = ts - existing.last_seen;
    if (ageMs < 60_000) {
      throw new BusError(
        "NAME_TAKEN",
        `agent '${opts.name}' is active (last seen ${Math.round(ageMs / 1000)}s ago); pass replace:true to take over`,
      );
    }
  }

  const project = opts.project ?? null;
  const area = opts.area ?? null;
  const team = opts.team ?? null;
  const role = opts.role ?? null;
  const routingWeight = Math.trunc(opts.routing_weight ?? 0);
  const status = opts.status ?? "idle";
  const sessionId = opts.session_id ?? null;
  const busVersion = opts.bus_version ?? null;
  db.prepare(
    `INSERT INTO agents (name, capabilities, registered_at, last_seen, paused, project, area, team, role, routing_weight, status, session_id, removed_at, bus_version, listening_until)
       VALUES (@name, @capabilities, @ts, @ts, 0, @project, @area, @team, @role, @routingWeight, @status, @sessionId, NULL, @busVersion, NULL)
     ON CONFLICT(name) DO UPDATE SET
       capabilities = excluded.capabilities,
       registered_at = excluded.registered_at,
       last_seen = excluded.last_seen,
       paused = 0,
       project = excluded.project,
       area = excluded.area,
       team = excluded.team,
       role = excluded.role,
       routing_weight = excluded.routing_weight,
       status = excluded.status,
       session_id = excluded.session_id,
       bus_version = excluded.bus_version,
       listening_until = NULL,
       removed_at = NULL`,
  ).run({ name: opts.name, capabilities: JSON.stringify(caps), ts, project, area, team, role, routingWeight, status, sessionId, busVersion });

  const agent = requireAgent(opts.name) as RegisteredAgent;
  notifyPendingAssignments(agent.name);
  const summary = buildRegisterScopeSummary({ project, area, team });
  const suggested = registerSuggestedNextActions(summary);
  if (summary !== undefined) agent.scope_summary = summary;
  if (suggested !== undefined) agent.suggested_next_actions = suggested;
  return agent;
}

function notifyPendingAssignments(name: string): void {
  const rows = getDb()
    .prepare("SELECT * FROM tasks WHERE pending_assignee = ? AND state = 'open' ORDER BY priority DESC, created_at ASC LIMIT 50")
    .all(name) as TaskRow[];
  for (const row of rows) {
    assignmentNotice(row, name, `pending assignment task #${row.id}: ${row.title}. Claim with claim_task then acknowledge_task.`);
  }
}

export function heartbeat(name: string): void {
  const db = getDb();
  db.prepare("UPDATE agents SET last_seen = ? WHERE name = ? AND removed_at IS NULL").run(now(), name);
}

function markAgentListening(name: string, listeningUntil: number): void {
  const ts = now();
  const boundedListeningUntil = Math.min(listeningUntil, ts + LISTENING_HORIZON_MS);
  getDb()
    .prepare("UPDATE agents SET last_seen = ?, listening_until = ? WHERE name = ? AND removed_at IS NULL")
    .run(ts, boundedListeningUntil, name);
}

type ChangeCounters = { others: ReturnType<typeof prepareCounter>; own: ReturnType<typeof prepareCounter> };
const prepareCounter = (sql: string) => getDb().prepare(sql).pluck();
const changeCounters = new WeakMap<ReturnType<typeof getDb>, ChangeCounters>();
/** Changes whenever any connection writes to the bus. data_version covers the others, total_changes() our own. */
function busVersion(): string {
  const db = getDb();
  let counters = changeCounters.get(db);
  if (!counters) changeCounters.set(db, counters = { others: prepareCounter("PRAGMA data_version"), own: prepareCounter("SELECT total_changes()") });
  return `${counters.others.get()}:${counters.own.get()}`;
}

/**
 * Sleeps until the bus changes after `seen`, or until `wakeAt`. Read busVersion() before the
 * query that found nothing, so a write between the two is never missed.
 */
async function busChange(seen: string, wakeAt: number, opts: { signal?: AbortSignal; stop?: () => boolean } = {}): Promise<void> {
  do await abortableDelay(Math.min(POLL_INTERVAL_MS, Math.max(1, wakeAt - now())), undefined, { signal: opts.signal });
  while (now() < wakeAt && !opts.stop?.() && busVersion() === seen);
}

/** A lease runs out without any write, so a waiter has to know when to look again. */
function nextLeaseExpiry(agent: string): number {
  const end = getDb().prepare("SELECT min(claim_deadline) FROM messages WHERE to_agent = ? AND status = 'pending' AND claim_deadline >= ?")
    .pluck().get(agent, now()) as number | null;
  return end === null ? Infinity : end + 1;
}

async function waitForInbox<T>(agent: string, deadline: number, read: () => T[]): Promise<T[]> {
  let renewAt = 0;
  for (;;) {
    if (now() >= renewAt && now() < deadline) { markAgentListening(agent, deadline); renewAt = now() + PRESENCE_REFRESH_MS; }
    const seen = busVersion(), fresh = read();
    if (fresh.length > 0 || now() >= deadline) return fresh;
    await busChange(seen, Math.min(deadline, renewAt, nextLeaseExpiry(agent)));
  }
}

export interface WhoisOptions {
  project?: string;
  area?: string;
  team?: string;
}

export function whois(opts: WhoisOptions = {}): Agent[] {
  const db = getDb();
  const where: string[] = ["removed_at IS NULL"];
  const params: unknown[] = [];
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    validateProject(opts.project);
    where.push("(project = ? OR project IS NULL)");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    validateArea(opts.area);
    where.push("(area = ? OR area IS NULL)");
    params.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    validateTeam(opts.team);
    where.push("team = ?");
    params.push(opts.team);
  }
  const rows = db
    .prepare(
      `SELECT * FROM agents${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
         ORDER BY last_seen DESC`,
    )
    .all(...params) as AgentRow[];
  return rows.map(toAgent);
}

export interface AgentDirectoryEntry extends Agent {
  presence: "online" | "idle" | "stale" | "paused";
  age_s: number;
  listening: boolean;
  active_task_id: number | null;
}

export function directory(opts: WhoisOptions = {}): AgentDirectoryEntry[] {
  const agents = whois(opts);
  const db = getDb();
  const activeRows = db
    .prepare(
      `SELECT claimed_by, id
         FROM tasks
        WHERE claimed_by IS NOT NULL
          AND state IN ('claimed','working','blocked')
        ORDER BY updated_at DESC`,
    )
    .all() as { claimed_by: string; id: number }[];
  const activeByAgent = new Map<string, number>();
  for (const row of activeRows) {
    if (!activeByAgent.has(row.claimed_by)) activeByAgent.set(row.claimed_by, row.id);
  }
  const ts = now();
  return agents.map((agent) => {
    const age_s = Math.max(0, Math.round((ts - agent.last_seen) / 1000));
    const listening = agent.listening_until !== null && agent.listening_until > ts && !agent.paused;
    const presence =
      agent.paused
        ? "paused"
        : age_s < 60
          ? "online"
          : age_s < 300
            ? "idle"
            : "stale";
    return {
      ...agent,
      presence,
      age_s,
      listening,
      active_task_id: activeByAgent.get(agent.name) ?? null,
    };
  });
}

export interface WaitForAgentsOptions extends WhoisOptions {
  names: string[];
  timeout_s?: number;
}

export interface WaitForAgentsResult {
  ready: AgentDirectoryEntry[];
  missing: string[];
  stale: AgentDirectoryEntry[];
  wrong_scope: Array<{
    name: string;
    project: string | null;
    area: string | null;
    team: string | null;
    expected_project: string | null;
    expected_area: string | null;
    expected_team: string | null;
  }>;
}

export async function waitForAgents(opts: WaitForAgentsOptions): Promise<WaitForAgentsResult> {
  if (!Array.isArray(opts.names) || opts.names.length === 0) {
    throw new BusError("INVALID_INPUT", "names must be a non-empty array");
  }
  for (const name of opts.names) validateName(name);
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) validateProject(opts.project);
  validateArea(opts.area);
  validateTeam(opts.team);
  const timeout = Math.min(Math.max(opts.timeout_s ?? 60, 0), MAX_INBOX_WAIT_S);
  const deadline = now() + timeout * 1000;
  let seen = busVersion();
  let latest = inspectAgents(opts);
  while ((latest.missing.length > 0 || latest.stale.length > 0 || latest.wrong_scope.length > 0) && now() < deadline) {
    await busChange(seen, Math.min(deadline, now() + 1000)); // Presence also ages without a write.
    seen = busVersion();
    latest = inspectAgents(opts);
  }
  return latest;
}

function inspectAgents(opts: WaitForAgentsOptions): WaitForAgentsResult {
  const expected = new Set(opts.names);
  const all = directory({ project: PROJECT_WILDCARD, area: AREA_WILDCARD, team: TEAM_WILDCARD }).filter((agent) => expected.has(agent.name));
  const byName = new Map(all.map((agent) => [agent.name, agent]));
  const missing = opts.names.filter((name) => !byName.has(name));
  const wrong_scope: WaitForAgentsResult["wrong_scope"] = [];
  const stale: AgentDirectoryEntry[] = [];
  const ready: AgentDirectoryEntry[] = [];
  for (const agent of all) {
    const projectWrong = opts.project !== undefined && opts.project !== PROJECT_WILDCARD && agent.project !== opts.project;
    const areaWrong = opts.area !== undefined && opts.area !== AREA_WILDCARD && agent.area !== opts.area;
    const teamWrong = opts.team !== undefined && opts.team !== TEAM_WILDCARD && agent.team !== opts.team;
    if (projectWrong || areaWrong || teamWrong) {
      wrong_scope.push({
        name: agent.name,
        project: agent.project,
        area: agent.area,
        team: agent.team,
        expected_project: opts.project === undefined || opts.project === PROJECT_WILDCARD ? null : opts.project,
        expected_area: opts.area === undefined || opts.area === AREA_WILDCARD ? null : opts.area,
        expected_team: opts.team === undefined || opts.team === TEAM_WILDCARD ? null : opts.team,
      });
    } else if (agent.presence === "stale" || agent.presence === "paused") {
      stale.push(agent);
    } else {
      ready.push(agent);
    }
  }
  return { ready, missing, stale, wrong_scope };
}

export interface SendOptions {
  attachments?: {name:string; data_base64:string}[];
  work?: MessageWorkInput;
  from: string;
  to: string;
  content: string;
  kind?: MessageKind;
  reply_to?: number;
  thread_id?: string;
  channel?: string | null;
  priority?: MessagePriority;
}

function insertMessage(
  opts: SendOptions,
  threadId: string,
  senderProject: string | null,
  senderArea: string | null,
  senderTeam: string | null,
  work?: MessageWork,
  hook: typeof runLocalHook = runLocalHook,
  assignmentNotice = false,
): Message {
  validatePriority(opts.priority);
  const db = getDb();
  const ts = now();
  const priority = opts.priority ?? "normal";
  const info = db
    .prepare(
      `INSERT INTO messages
         (from_agent, to_agent, kind, content, reply_to, status, created_at, thread_id, channel, project, area, team, priority, work_json, assignment_notice)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.from,
      opts.to,
      opts.kind ?? "msg",
      opts.content,
      opts.reply_to ?? null,
      ts,
      threadId,
      opts.channel ?? null,
      senderProject,
      senderArea,
      senderTeam,
      priority,
      work ? JSON.stringify(work) : null,
      assignmentNotice ? 1 : null,
    );

  // Dashboard recipients have no agent inbox or delivery lease.
  if (opts.to === LOCAL_GOAL_OPERATOR) {
    db.prepare("UPDATE messages SET status='delivered', delivered_at=? WHERE id=?").run(ts, info.lastInsertRowid);
  }
  const row = db
    .prepare("SELECT * FROM messages WHERE id = ?")
    .get(info.lastInsertRowid as number) as MessageRow;
  const message = toMessage(row);
  if (!work) hook("message.created", message);
  return message;
}

export function send(opts: SendOptions): Message {
  return sendInternal(opts, false);
}

function sendInternal(opts: SendOptions, assignmentNotice: boolean): Message {
  validateName(opts.from);
  const files = opts.attachments === undefined ? [] : parseProjectInput(localFiles, opts.attachments);
  // Agents may respond to the Local operator, never act as it or delegate work to it.
  const toOperator = opts.to === LOCAL_GOAL_OPERATOR && opts.work === undefined;
  if (!toOperator) validateName(opts.to);
  if (typeof opts.content !== "string") {
    throw new BusError("INVALID_INPUT", "content must be a string");
  }
  const work = opts.work === undefined ? undefined : parseProjectInput(messageWorkSchema, opts.work);
  const write = () => {
    const sender = requireAgent(opts.from), recipient = toOperator ? null : requireAgent(opts.to);
    if (files.length && recipient && (recipient.project !== sender.project || recipient.team !== sender.team || recipient.area !== sender.area))
      throw new BusError("INVALID_INPUT", "Files require an exact shared project, team and area.");
    let threadId = opts.thread_id;
    if (work && threadId !== undefined && (typeof threadId !== "string" || !threadId.trim()))
      throw new BusError("INVALID_INPUT", "Structured work requires a nonblank thread ID when supplied");
    if (work?.task_id || work?.goal_id) {
      const exact = (other: Pick<Agent, "project" | "team" | "area">) =>
        other.project === sender.project && other.team === sender.team && other.area === sender.area;
      if (!sender.project || !recipient || !exact(recipient) || [sender.project,sender.team,sender.area].includes("*"))
        throw new BusError("INVALID_INPUT", "Linked work requires an exact shared project, team and area");
      if (work.task_id) {
        const task = getDb().prepare("SELECT project,team,area,thread_id FROM tasks WHERE id=?").get(work.task_id) as Pick<TaskRow,"project"|"team"|"area"|"thread_id"> | undefined;
        if (!task || !task.thread_id?.trim() || !exact(task) || (threadId !== undefined && threadId !== task.thread_id))
          throw new BusError("INVALID_INPUT", "Task reference must match this scope and thread");
        threadId = task.thread_id;
      }
      if (work.goal_id && !goalExists({ project: sender.project, team: sender.team ?? undefined, repo_id: work.repo_id, goal_id: work.goal_id }))
        throw new BusError("INVALID_INPUT", "Goal reference must match this project, team and repository");
      if (threadId) {
        const bindings = [threadId, sender.project, sender.area, sender.team];
        // An unassigned task can own a thread before its first message.
        if (getDb().prepare(`SELECT 1 FROM tasks WHERE thread_id=? AND NOT(project IS ? AND area IS ? AND team IS ?)
          UNION ALL SELECT 1 FROM messages WHERE thread_id=? AND NOT(project IS ? AND area IS ? AND team IS ?) LIMIT 1`)
          .get(...bindings, ...bindings)) throw new BusError("INVALID_INPUT", "Linked work thread must match its scope");
      }
    }
    heartbeat(opts.from);
    threadId ??= (!work ? inferTaskThreadId(opts.content, opts.from, opts.to) : null) ?? newThreadId();
    if (!files.length) return insertMessage(opts, threadId, sender.project, sender.area, sender.team, work, runLocalHook, assignmentNotice);
    const ids = storeFiles(files, 256 * 1024);
    const message = insertMessage(opts, threadId, sender.project, sender.area, sender.team, work, () => {});
    attachFiles(message,ids);
    return message;
  };
  if (!work && !files.length) return write();
  const message = getDb().transaction(write).immediate();
  // Hooks may open another SQLite connection. Notify only after the structured send commits.
  runLocalHook("message.created", message);
  return message;
}

function inferTaskThreadId(content: string, from: string, to: string): string | null {
  const match = content.match(/\btask\s*#(\d+)\b/i) ?? content.match(/#(\d+)\b/);
  if (!match?.[1]) return null;
  const id = Number(match[1]);
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = getDb()
    .prepare("SELECT * FROM tasks WHERE id = ?")
    .get(id) as TaskRow | undefined;
  if (!row) return null;
  const participants = [row.requested_by, row.claimed_by, row.pending_assignee].filter(Boolean);
  if (!participants.includes(from) && !participants.includes(to)) return null;
  return row.thread_id;
}

export interface InboxOptions {
  agent: string;
  project?: string;
  area?: string;
  team?: string;
  thread_id?: string;
  since_id?: number;
  mark_delivered?: boolean;
  limit?: number;
  wait_s?: number;
  claim_s?: number;
}

export interface InboxPreviewOptions {
  agent: string;
  project?: string;
  area?: string;
  team?: string;
  thread_id?: string;
  since_id?: number;
  limit?: number;
  wait_s?: number;
  preview_chars?: number;
}

// Never infer wake context from sender-provided body text or from thread ID alone.
function localWakeContext(agent: Pick<Agent, "name" | "project" | "team" | "area">, msg: Message) {
  const scope = { project: agent.project, team: agent.team, area: agent.area };
  const authority = "context_only" as const;
  if (JSON.stringify(scope).length > 1024) return { authority, status: "scope_too_large" as const };
  const base = { authority, scope, as_of: now() };
  const none = { ...base, status: "no_linked_task" as const };
  if (!agent.project || msg.to_agent !== agent.name || msg.project !== agent.project ||
      msg.team !== agent.team || msg.area !== agent.area) return none;
  const rows = getDb().prepare(`SELECT id,substr(title,1,120) AS title_preview,state,claimed_by,pending_assignee,requested_by
    FROM tasks WHERE thread_id=? AND project=? AND team IS ? AND area IS ? LIMIT 2`)
    .all(msg.thread_id, agent.project, agent.team, agent.area) as
    (Pick<TaskRow,"id"|"state"|"claimed_by"|"pending_assignee"|"requested_by"> & { title_preview:string })[];
  if (rows.length !== 1) return none;
  const t = rows[0]!;
  const participants = [t.claimed_by, t.pending_assignee, t.requested_by];
  if (!participants.includes(agent.name) || !participants.includes(msg.from_agent)) return none;
  const execution=workAttemptWakeHint(t,scope,(q,args)=>getDb().prepare(q).all(...args) as Record<string,unknown>[],base.as_of);
  const unresolved = unresolvedTaskQuestions([t.id], 4);
  const packet = { ...base, status: "task" as const, task: { id: t.id, title_preview: t.title_preview, state: t.state,
    recipient_role: t.claimed_by === agent.name ? "holder" : t.pending_assignee === agent.name ? "proposed_assignee" : "requester",
    lookup: { task_id: t.id } }, blocked_by_owner_question: unresolved.length > 0,
    questions: unresolved.slice(0, 3).filter(q => q.visible).map(questionLookup),
    questions_omitted: unresolved.length > 3 || unresolved.some(q => !q.visible), ...(execution ? {execution} : {}) };
  if (JSON.stringify(packet).length > 4096) return { ...packet, questions: [], questions_omitted: true };
  return packet;
}

/** Native host delivery is opt-in; legacy inbox/ack semantics stay unchanged. */
export async function wakeInbox(opts: Pick<InboxOptions, "agent" | "project" | "team" | "since_id" | "wait_s"> & { binding_generation?: number }, signal: AbortSignal,
  exact?: { id: number; peer: string; area: string | null }) {
  validateName(opts.agent);
  validateProject(opts.project);
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) validateTeam(opts.team);
  if (opts.wait_s !== undefined && (!Number.isFinite(opts.wait_s) || opts.wait_s < 0)) throw new BusError("INVALID_INPUT", "Invalid wait_s");
  if (opts.since_id !== undefined && (!Number.isSafeInteger(opts.since_id) || opts.since_id < 0)) throw new BusError("INVALID_INPUT", "Invalid cursor");
  if (opts.binding_generation !== undefined && (!Number.isSafeInteger(opts.binding_generation) || opts.binding_generation < 1))
    throw new BusError("INVALID_INPUT", "Invalid native wake binding generation");
  const expectedGeneration = opts.binding_generation ?? wakeBinding(opts.agent).binding_generation;
  const db = getDb();
  const deadline = now() + Math.min(opts.wait_s ?? 110, MAX_INBOX_WAIT_S) * 1000;
  let renewAt = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const seen = busVersion();
      const result = db.transaction(() => {
        const agent = requireAgent(opts.agent);
        const generation = nativeWakeBinding(opts.agent, true);
        if (generation !== expectedGeneration) throw new BusError("INVALID_INPUT", "Native wake binding changed; restart the listener");
        const renew = now() >= renewAt;
        if (renew) { heartbeat(opts.agent); renewAt = now() + PRESENCE_REFRESH_MS; }
        if (agent.paused) return { messages: [], paused: true };
        // Always replay unacknowledged older IDs: priority ordering and expired
        // leases mean a high-water cursor cannot safely exclude older work.
        const message = readInboxLocked({ ...opts, since_id: 0, limit: 1, claim_s: 300 }, exact)[0];
        if (!message) {
          if (renew && now() < deadline) markAgentListening(opts.agent, deadline);
          return { messages: [] };
        }
        // One receipt per lease: the wake token is the message's own claim token.
        const token = message.claim_token!;
        db.prepare(`INSERT INTO wake_receipts(message_id, token, binding_agent, binding_generation) VALUES (?, ?, ?, ?)
          ON CONFLICT(message_id) DO UPDATE SET token = excluded.token,
            binding_agent = excluded.binding_agent, binding_generation = excluded.binding_generation`)
          .run(message.id, token, opts.agent, generation);
        const receipt = db.prepare("SELECT reply_id FROM wake_receipts WHERE message_id = ?").get(message.id) as { reply_id: number | null };
        return { messages: [{ ...message, claim_token: token, claim_deadline: message.claim_deadline!, wake_handled: receipt.reply_id !== null,
          wake_context: localWakeContext(agent, message) }] };
      }).immediate();
      if (result.messages.length || result.paused || now() >= deadline) return result;
      await busChange(seen, Math.min(deadline, renewAt, nextLeaseExpiry(opts.agent)), { signal });
    }
  } finally {
    db.prepare(`UPDATE agents SET listening_until = NULL WHERE name = ? AND EXISTS (
      SELECT 1 FROM wake_agent_bindings WHERE agent = ? AND generation = ?)`).run(opts.agent, opts.agent, expectedGeneration);
  }
}

export function wakeBinding(agent: string): { binding_generation: number } {
  validateName(agent);
  requireAgent(agent);
  return { binding_generation: nativeWakeBinding(agent, true) };
}

// Capture the join boundary before registration emits any assignment notices.
export function joinForAutoWake(opts: RegisterOptions, peer: string) {
  validateName(peer);
  if (!opts.project || !opts.team || opts.area === "*" || opts.team === "*" ||
      peer === opts.name || !opts.session_id) {
    throw new BusError("INVALID_INPUT", "Auto-wake needs a project, concrete team, session and a different sender");
  }
  const db = getDb();
  return db.transaction(() => {
    const after = db.prepare("SELECT coalesce(max(id),0) FROM messages").pluck().get() as number;
    const agent = register(opts);
    return { agent, peer, after, generation: nativeWakeBinding(agent.name) };
  }).immediate();
}

// Notifications never acquire receipts. Leave the head pending until the actual
// recipient handles it, including through a separate, already running MCP host.
export async function watchAutoWake(
  join: ReturnType<typeof joinForAutoWake>, signal: AbortSignal,
  notify: (id: number) => Promise<void>, handled: () => void,
) {
  const { agent, peer, generation, after } = join;
  const db = getDb();
  const next = db.prepare(`SELECT id, claim_deadline FROM messages
    WHERE to_agent=? AND status='pending' AND id>? AND from_agent=? AND channel IS NULL
      AND project IS ? AND area IS ? AND team IS ? ORDER BY id LIMIT 1`);
  let notified = 0, renewAt = 0;
  try {
    while (!signal.aborted) {
      const seen = busVersion();
      if (nativeWakeBinding(agent.name, true) !== generation) break;
      const row = next.get(agent.name, after, peer, agent.project, agent.area, agent.team) as
        { id: number; claim_deadline: number | null } | undefined;
      if (notified && row?.id !== notified) {
        notified = 0;
        handled();
      }
      if (row && row.id !== notified && (row.claim_deadline ?? 0) < now()) {
        if (nativeWakeBinding(agent.name) !== generation) break;
        notified = row.id;
        await notify(row.id);
        continue;
      }
      if (now() >= renewAt) {
        markAgentListening(agent.name, now() + LISTENING_HORIZON_MS);
        renewAt = now() + PRESENCE_REFRESH_MS;
      }
      const expires = row?.claim_deadline && row.id !== notified ? row.claim_deadline + 1 : Infinity;
      await busChange(seen, Math.min(renewAt, expires), { signal });
    }
  } finally {
    db.prepare(`UPDATE agents SET listening_until=NULL WHERE name=? AND EXISTS
      (SELECT 1 FROM wake_agent_bindings WHERE agent=? AND generation=?)`).run(agent.name, agent.name, generation);
  }
}

function nativeWakeBinding(agent: string, allowPaused = false): number {
  const binding = getDb().prepare(`SELECT b.generation FROM wake_agent_bindings b JOIN agents a ON a.name=b.agent
    WHERE a.name=? AND (a.paused=0 OR ?=1) AND a.removed_at IS NULL`).get(agent, Number(allowPaused)) as { generation: number } | undefined;
  if (!binding || !Number.isSafeInteger(binding.generation) || binding.generation < 1)
    throw new BusError("INVALID_INPUT", "Native wake binding is unavailable");
  return binding.generation;
}

function requireWakeReceipt(agent: string, id: number, token: string) {
  validateName(agent);
  requireAgent(agent);
  const row = getMessageRow(id);
  const receipt = getDb().prepare("SELECT token, reply_id, binding_agent, binding_generation FROM wake_receipts WHERE message_id = ?")
    .get(id) as { token: string; reply_id: number | null; binding_agent: string | null; binding_generation: number | null } | undefined;
  if (row.to_agent !== agent || !receipt || receipt.token !== token) throw new BusError("INVALID_INPUT", "Invalid wake receipt");
  if (receipt.binding_agent !== agent || receipt.binding_generation !== nativeWakeBinding(agent))
    throw new BusError("INVALID_INPUT", "Native wake receipt binding is stale; claim the delivery again");
  if (row.status === "pending" && (row.claim_token !== token || row.claimed_by !== agent || (row.claim_deadline ?? 0) <= now())) throw new BusError("INVALID_INPUT", "Wake lease expired");
  return { row, receipt };
}

interface ReceiverCheckRow {
  id: number; message_id: number; reply_id: number | null; by_agent: string; agent: string;
  project: string; team: string | null; area: string | null;
  requester_generation: number; target_generation: number; request_id: string;
  receiving_mode: ReceiverCheck["requested_receiving_mode"]; ttl_s: number; expected_hash: string;
  started_at: number; expires_at: number; replied_at: number | null; acknowledged_at: number | null;
  reply_matched: number | null;
}

function receiverCheckView(row: ReceiverCheckRow, at: number): ReceiverCheck {
  const binding_current = !!getDb().prepare(`SELECT 1 FROM wake_agent_bindings b JOIN agents a ON a.name=b.agent
    WHERE a.name=? AND b.generation=? AND a.project=? AND a.team IS ? AND a.area IS ?
      AND a.paused=0 AND a.removed_at IS NULL AND length(trim(a.session_id))>0`)
    .get(row.agent, row.target_generation, row.project, row.team, row.area);
  let state: ReceiverCheck["state"], reason: ReceiverCheck["reason"] = null;
  if (!binding_current) { state = "stale"; reason = "binding_changed"; }
  else if (row.reply_matched === 0) { state = "failed"; reason = "reply_mismatch"; }
  else if (row.reply_matched === 1 && row.replied_at !== null && row.acknowledged_at !== null &&
    row.replied_at <= row.expires_at && row.acknowledged_at <= row.expires_at) state = "passed";
  else if (at > row.expires_at) { state = "expired"; reason = "proof_expired"; }
  else state = row.reply_matched === 1 ? "replied" : "queued";
  return { check_id: row.id, message_id: row.message_id, reply_id: row.reply_id, by_agent: row.by_agent, agent: row.agent,
    project: row.project, team: row.team, area: row.area, requested_receiving_mode: row.receiving_mode,
    proof_kind: "native_reply_and_ack", started_at: row.started_at, expires_at: row.expires_at,
    replied_at: row.replied_at, acknowledged_at: row.acknowledged_at, state, binding_current, reason };
}

export function receiverCheckGet(input: unknown): ReceiverCheck {
  const s = parseProjectInput(ReceiverCheckGet, input), db = getDb();
  return db.transaction(() => {
    const row = db.prepare("SELECT * FROM receiver_checks WHERE id=? AND project=? AND team IS ? AND area IS ?")
      .get(s.check_id, s.project, s.team ?? null, s.area ?? null) as ReceiverCheckRow | undefined;
    if (!row) throw new BusError("INVALID_INPUT", "No receiver check in the exact scope");
    return receiverCheckView(row, now());
  })();
}

export function receiverCheckStart(input: unknown): ReceiverCheck {
  return receiverCheckStartInternal(parseProjectInput(ReceiverCheckStart, input));
}

export function receiverCheckOperatorForm(input: unknown) {
  const s=parseProjectInput(ReceiverCheckOperatorForm,input);
  return getDb().transaction(()=>{
    const target=requireAgent(s.agent);
    if(target.paused || target.project!==s.project || target.team!==(s.team??null) || target.area!==(s.area??null) || !target.session_id?.trim())
      throw new BusError("INVALID_INPUT","Select an active exact-scope target with a registered session");
    return {...s,target_generation:nativeWakeBinding(s.agent),request_id:randomUUID()};
  })();
}

// Local operator action only. No authenticated-human claim and no agent impersonation.
export function receiverCheckStartAsOperator(input: unknown): ReceiverCheck {
  const {target_generation,...s}=parseProjectInput(ReceiverCheckOperatorStart,input);
  return receiverCheckStartInternal({...s,by_agent:LOCAL_RECEIVER_OPERATOR},target_generation);
}

function receiverCheckStartInternal(s:ReturnType<typeof ReceiverCheckStart.parse>,operatorGeneration?:number):ReceiverCheck {
  const db=getDb(),operator=operatorGeneration!==undefined;
  return db.transaction(() => {
    const matches = (a: Agent) => !a.paused && a.project === s.project && a.team === (s.team ?? null) && a.area === (s.area ?? null);
    if (!operator && !matches(requireAgent(s.by_agent))) throw new BusError("INVALID_INPUT", "Receiver check requires an active exact-scope requester");
    const requesterGeneration = operator?0:nativeWakeBinding(s.by_agent), at = now();
    const old = db.prepare("SELECT * FROM receiver_checks WHERE by_agent=? AND requester_generation=? AND request_id=?")
      .get(s.by_agent, requesterGeneration, s.request_id) as ReceiverCheckRow | undefined;
    if (old) {
      if (old.agent !== s.agent || old.project !== s.project || old.team !== (s.team ?? null) || old.area !== (s.area ?? null) ||
          old.receiving_mode !== s.receiving_mode || old.ttl_s !== s.ttl_s || (operator && old.target_generation!==operatorGeneration))
        throw new BusError("INVALID_INPUT", "Receiver check request ID already used for different input");
      return receiverCheckView(old, at);
    }
    const target = requireAgent(s.agent);
    if (!matches(target) || !target.session_id?.trim())
      throw new BusError("INVALID_INPUT", "Receiver check requires an active exact-scope target session");
    const targetGeneration = nativeWakeBinding(s.agent);
    if (operator && targetGeneration!==operatorGeneration)
      throw new BusError("INVALID_INPUT","Target binding changed; reopen the diagnostic before starting a new check");
    if (db.prepare(`SELECT 1 FROM receiver_checks WHERE agent=? AND target_generation=? AND expires_at>=?
      AND acknowledged_at IS NULL AND (reply_matched IS NULL OR reply_matched=1) LIMIT 1`).get(s.agent, targetGeneration, at))
      throw new BusError("INVALID_INPUT", "An outstanding receiver check already exists for this binding");
    const expected = "AGENT_BUS_CHECK_" + randomUUID();
    const content = `${operator?"Requested by the Local operator (not an authenticated human identity). ":""}Receiving path check. Reply with exactly this response and nothing else: ${expected}\nDo not edit files, run commands, or call external services.`;
    if(operator) db.prepare("INSERT OR IGNORE INTO agents(name,registered_at,last_seen,paused,removed_at,role) VALUES(?,?,?,1,?,'local_operator')")
      .run(LOCAL_RECEIVER_OPERATOR,at,at,at);
    // Diagnostics enqueue only; they do not invoke external message hooks.
    const message = db.prepare(`INSERT INTO messages(from_agent,to_agent,kind,content,status,created_at,thread_id,project,area,team)
      VALUES(?,?,'msg',?,'pending',?,?,?,?,?)`).run(s.by_agent, s.agent, content, at, newThreadId(), s.project, s.area ?? null, s.team ?? null);
    const created = db.prepare(`INSERT INTO receiver_checks(message_id,by_agent,agent,project,team,area,requester_generation,
      target_generation,request_id,receiving_mode,ttl_s,expected_hash,started_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(Number(message.lastInsertRowid), s.by_agent, s.agent, s.project, s.team ?? null, s.area ?? null,
      requesterGeneration, targetGeneration, s.request_id, s.receiving_mode, s.ttl_s,
      createHash("sha256").update(expected).digest("hex"), at, at + s.ttl_s * 1000);
    return receiverCheckView(db.prepare("SELECT * FROM receiver_checks WHERE id=?").get(created.lastInsertRowid) as ReceiverCheckRow, at);
  }).immediate();
}

export function wakeReply(opts: { agent: string; message_id: number; claim_token: string; message: string }): Message {
  if (typeof opts.message !== "string" || !opts.message.trim() || opts.message.length > 50000) throw new BusError("INVALID_INPUT", "Invalid wake reply");
  return getDb().transaction(() => {
    const { row, receipt } = requireWakeReceipt(opts.agent, opts.message_id, opts.claim_token);
    if (receipt.reply_id !== null) return toMessage(getMessageRow(receipt.reply_id));
    if (row.status !== "pending") throw new BusError("INVALID_INPUT", "Delivery is no longer pending");
    const agent = requireAgent(opts.agent);
    const result = insertMessage({ from: opts.agent, to: row.from_agent, content: opts.message, kind: "reply", reply_to: row.id },
      row.thread_id ?? newThreadId(), agent.project, agent.area, agent.team);
    getDb().prepare("UPDATE wake_receipts SET reply_id = ? WHERE message_id = ?").run(result.id, row.id);
    getDb().prepare("UPDATE messages SET replied_at = ? WHERE id = ?").run(now(), row.id);
    getDb().prepare(`UPDATE receiver_checks SET reply_id=?,replied_at=?,reply_matched=(expected_hash=?)
      WHERE message_id=? AND agent=? AND target_generation=? AND reply_id IS NULL`)
      .run(result.id, now(), createHash("sha256").update(opts.message).digest("hex"), row.id, opts.agent, receipt.binding_generation);
    heartbeat(opts.agent);
    return result;
  }).immediate();
}

export function sessionHandled(opts: { agent: string; message_id: number; claim_token: string }): Message {
  return getDb().transaction(() => {
    const { row } = requireWakeReceipt(opts.agent, opts.message_id, opts.claim_token);
    if (row.kind === "ask") throw new BusError("INVALID_INPUT", "An ask requires a reply");
    return ack(opts);
  }).immediate();
}

export function wakeAck(opts: { agent: string; message_id: number; claim_token: string }): Message {
  return getDb().transaction(() => {
    const { row, receipt } = requireWakeReceipt(opts.agent, opts.message_id, opts.claim_token);
    if (receipt.reply_id === null) throw new BusError("INVALID_INPUT", "Handle and reply before acknowledgement");
    if (row.status === "pending") getDb().prepare(`UPDATE messages SET status = ?, delivered_at = ?,
      claim_deadline = NULL, claimed_by = NULL, claim_token = NULL WHERE id = ?`).run(row.kind === "ask" ? "answered" : "delivered", now(), row.id);
    getDb().prepare(`UPDATE receiver_checks SET acknowledged_at=? WHERE message_id=? AND agent=? AND target_generation=?
      AND reply_id=? AND replied_at IS NOT NULL AND acknowledged_at IS NULL`)
      .run(now(), row.id, opts.agent, receipt.binding_generation, receipt.reply_id);
    heartbeat(opts.agent);
    return toMessage(getMessageRow(row.id));
  }).immediate();
}

export async function inbox(opts: InboxOptions): Promise<Message[]> {
  validateName(opts.agent);
  validateProject(opts.project);
  validateArea(opts.area);
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) validateTeam(opts.team);
  const agent = requireAgent(opts.agent);
  heartbeat(opts.agent);
  if (agent.paused) return [];

  const immediate = readInbox(opts);
  if (immediate.length > 0 || !opts.wait_s) return immediate;

  const waitMs = Math.min(opts.wait_s, MAX_INBOX_WAIT_S) * 1000;
  return waitForInbox(opts.agent, now() + waitMs, () => readInbox(opts));
}

export async function inboxPreviews(opts: InboxPreviewOptions): Promise<MessagePreview[]> {
  validateName(opts.agent);
  validateProject(opts.project);
  validateArea(opts.area);
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) validateTeam(opts.team);
  const agent = requireAgent(opts.agent);
  heartbeat(opts.agent);
  if (agent.paused) return [];

  const immediate = readInboxPreviews(opts);
  if (immediate.length > 0 || !opts.wait_s) return immediate;

  const waitMs = Math.min(opts.wait_s, MAX_INBOX_WAIT_S) * 1000;
  return waitForInbox(opts.agent, now() + waitMs, () => readInboxPreviews(opts));
}

function readInbox(opts: InboxOptions): Message[] {
  const db = getDb();
  // Select and lease under one write lock so two processes cannot claim the same row.
  const run = () => readInboxLocked(opts);
  return opts.claim_s && opts.claim_s > 0 && !db.inTransaction ? db.transaction(run).immediate() : run();
}

function readInboxLocked(opts: InboxOptions, exact?: { id: number; peer: string; area: string | null }): Message[] {
  const db = getDb();
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const since = opts.since_id ?? 0;
  const ts = now();
  const teamFilter = opts.team !== undefined && opts.team !== TEAM_WILDCARD ? opts.team : null;
  // The + keeps SQLite on the (to_agent, status, id) index. Without it a scope filter
  // picks the project or team index and reads that team's whole history on every check.
  const where = [
    "to_agent = ?",
    "id > ?",
    "status = 'pending'",
    "(claim_deadline IS NULL OR claim_deadline < ?)",
  ];
  const params: unknown[] = [opts.agent, since, ts];
  if (exact) {
    where.push("id = ?", "from_agent = ?", "area IS ?", "channel IS NULL");
    params.push(exact.id, exact.peer, exact.area);
  }
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    where.push("+project = ?");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    where.push("+area = ?");
    params.push(opts.area);
  }
  if (teamFilter !== null) {
    where.push("+team = ?");
    params.push(teamFilter);
  }
  if (opts.thread_id !== undefined) {
    where.push("+thread_id = ?");
    params.push(opts.thread_id);
  }

  const rows = db
    .prepare(
      `SELECT * FROM messages
         WHERE ${where.join("\n           AND ")}
         ORDER BY CASE priority
           WHEN 'urgent' THEN 3
           WHEN 'high' THEN 2
           WHEN 'normal' THEN 1
           ELSE 0
         END DESC, id ASC
         LIMIT ?`,
    )
    .all(...params, limit) as MessageRow[];

  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => "?").join(",");

  if (opts.claim_s && opts.claim_s > 0) {
    const claimDeadline = ts + opts.claim_s * 1000;
    const lease = db.prepare(
      `UPDATE messages
         SET claim_deadline = ?, claimed_by = ?, claim_token = ?, claimed_at = ?
         WHERE id = ?`,
    );
    const leased: Message[] = [];
    for (const row of rows) {
      const token = randomUUID();
      lease.run(claimDeadline, opts.agent, token, ts, row.id);
      row.claim_deadline = claimDeadline;
      row.claimed_by = opts.agent;
      row.claimed_at = ts;
      leased.push({ ...toMessage(row), claim_token: token });
    }
    return leased;
  } else if (opts.mark_delivered !== false) {
    db.prepare(
      `UPDATE messages
         SET status = 'delivered', delivered_at = ?
         WHERE id IN (${placeholders}) AND status = 'pending'`,
    ).run(ts, ...ids);
    for (const row of rows) {
      row.status = "delivered";
      row.delivered_at = ts;
    }
  }

  return rows.map(toMessage);
}

function readInboxPreviews(opts: InboxPreviewOptions): MessagePreview[] {
  const db = getDb();
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const since = opts.since_id ?? 0;
  const ts = now();
  const teamFilter = opts.team !== undefined && opts.team !== TEAM_WILDCARD ? opts.team : null;
  // The + keeps SQLite on the (to_agent, status, id) index. Without it a scope filter
  // picks the project or team index and reads that team's whole history on every check.
  const where = [
    "to_agent = ?",
    "id > ?",
    "status = 'pending'",
    "(claim_deadline IS NULL OR claim_deadline < ?)",
  ];
  const params: unknown[] = [opts.agent, since, ts];
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    where.push("+project = ?");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    where.push("+area = ?");
    params.push(opts.area);
  }
  if (teamFilter !== null) {
    where.push("+team = ?");
    params.push(teamFilter);
  }
  if (opts.thread_id !== undefined) {
    where.push("+thread_id = ?");
    params.push(opts.thread_id);
  }
  const rows = db
    .prepare(
      `SELECT * FROM messages
         WHERE ${where.join("\n           AND ")}
         ORDER BY CASE priority
           WHEN 'urgent' THEN 3
           WHEN 'high' THEN 2
           WHEN 'normal' THEN 1
           ELSE 0
         END DESC, id ASC
         LIMIT ?`,
    )
    .all(...params, limit) as MessageRow[];
  return rows.map((row) => toMessagePreview(row, opts.preview_chars));
}

export interface GetMessageOptions {
  message_id: number;
  exact_scope?: boolean;
  preview_chars?: number;
  include_content?: boolean;
  project?: string;
  area?: string;
  team?: string;
}

export interface GetMessageResult {
  message: Message | MessagePreview;
  full_content_included: boolean;
  suggested_next_actions: string[];
}

export function getMessage(opts: GetMessageOptions): GetMessageResult {
  if (opts.exact_scope && (!opts.project || [opts.project,opts.team,opts.area].includes("*")))
    throw new BusError("INVALID_INPUT","Exact message lookup requires a concrete project and no wildcard scope");
  const row = opts.exact_scope ? getDb().prepare("SELECT * FROM messages WHERE id=? AND project=? AND team IS ? AND area IS ?")
    .get(opts.message_id,opts.project,opts.team ?? null,opts.area ?? null) as MessageRow | undefined : getMessageRow(opts.message_id);
  if (!row) throw new BusError("MESSAGE_NOT_FOUND","No message in the requested scope");
  assertMessageInScope(row, {
    project: opts.project,
    area: opts.area,
    team: opts.team,
  });
  const previewOnly = opts.include_content === false || opts.preview_chars !== undefined;
  const message = previewOnly ? toMessagePreview(row, opts.preview_chars) : toMessage(row);
  return {
    message,
    full_content_included: !previewOnly,
    suggested_next_actions: [
      row.kind === "ask"
        ? `answer with reply(from=<you>, ask_id=${row.id}, answer=...)`
        : `this is kind=${row.kind}; continue the conversation with reply_thread(thread_id="${row.thread_id ?? ""}", ...) or send(..., thread_id="${row.thread_id ?? ""}")`,
      row.thread_id ? `read related context with thread(thread_id="${row.thread_id}")` : "message has no thread id",
    ],
  };
}

function assertMessageInScope(
  row: MessageRow,
  scope: { project?: string; area?: string; team?: string },
): void {
  validateProject(scope.project);
  validateArea(scope.area);
  validateTeam(scope.team);
  const mismatches: string[] = [];
  if (scope.project !== undefined && scope.project !== PROJECT_WILDCARD && row.project !== scope.project) {
    mismatches.push(`project=${row.project ?? "none"}`);
  }
  if (scope.area !== undefined && scope.area !== AREA_WILDCARD && row.area !== scope.area) {
    mismatches.push(`area=${row.area ?? "none"}`);
  }
  if (scope.team !== undefined && scope.team !== TEAM_WILDCARD && row.team !== scope.team) {
    mismatches.push(`team=${row.team ?? "none"}`);
  }
  if (mismatches.length > 0) {
    const expected = [
      scope.project !== undefined && scope.project !== PROJECT_WILDCARD ? `project=${scope.project}` : null,
      scope.area !== undefined && scope.area !== AREA_WILDCARD ? `area=${scope.area}` : null,
      scope.team !== undefined && scope.team !== TEAM_WILDCARD ? `team=${scope.team}` : null,
    ].filter(Boolean).join(", ");
    throw new BusError(
      "MESSAGE_NOT_FOUND",
      `message ${row.id} is outside requested scope (${expected}); actual ${mismatches.join(", ")}`,
    );
  }
}

export interface AckOptions {
  agent: string;
  message_id: number;
  /** Optional receipt from inbox(claim_s) / ack_and_wait. When given it must match the live lease. */
  claim_token?: string;
}

export function ack(opts: AckOptions): Message {
  validateName(opts.agent);
  requireAgent(opts.agent);
  if (opts.claim_token !== undefined && (typeof opts.claim_token !== "string" || !opts.claim_token || opts.claim_token.length > 128)) {
    throw new BusError("INVALID_INPUT", "claim_token must be a non-empty string of at most 128 characters");
  }

  const db = getDb();
  return db.transaction(() => {
    const row = getMessageRow(opts.message_id);
    if (row.to_agent !== opts.agent) {
      throw new BusError(
        "INVALID_INPUT",
        `message ${opts.message_id} is addressed to '${row.to_agent}', not '${opts.agent}'`,
      );
    }
    // Already finalized: acknowledging again is a no-op, with or without the old receipt.
    if (row.status === "pending" && opts.claim_token !== undefined) {
      if (row.claim_token !== opts.claim_token || row.claimed_by !== opts.agent) {
        throw new BusError("CLAIM_RECEIPT_INVALID", `claim_token does not match the current lease on message ${row.id}; read it again from inbox`);
      }
      if ((row.claim_deadline ?? 0) < now()) {
        throw new BusError("CLAIM_EXPIRED", `the lease on message ${row.id} expired; it may be redelivered, so read it again before acknowledging`);
      }
    }

    db.prepare(
      `UPDATE messages
         SET status = 'delivered', delivered_at = ?, claim_deadline = NULL, claimed_by = NULL, claim_token = NULL
         WHERE id = ? AND status = 'pending'`,
    ).run(now(), opts.message_id);

    return toMessage(getMessageRow(opts.message_id));
  }).immediate();
}

export interface AckAndWaitOptions {
  agent: string;
  /** The message you just handled. Acknowledged idempotently before waiting. */
  ack?: { message_id: number; claim_token?: string };
  /** Caller-chosen id for this call. Reuse it when retrying after a lost response. */
  request_id: string;
  claim_s: number;
  wait_s?: number;
  limit?: number;
  project?: string;
  area?: string;
  team?: string;
  thread_id?: string;
}

export interface AckAndWaitResult {
  completed: { message_id: number; acknowledged_at: number | null } | null;
  messages: Message[];
  /** True when a retried request_id returned the leases from the original call. */
  replayed: boolean;
  server_now: number;
}

const INBOX_REQUEST_TTL_MS = 60 * 60 * 1000;
// The newest ack_and_wait call per (agent, request_id) in this process owns the wait.
const inboxWaiters = new Map<string, symbol>();

/**
 * Acknowledge the previous message, then long-poll for the next one under a new lease.
 * New messages are never acknowledged here. Retrying with the same request_id while
 * its leases are live returns the same messages and receipts instead of claiming more.
 * Aborting the signal stops the wait without claiming anything further.
 */
export async function ackAndWait(opts: AckAndWaitOptions, signal?: AbortSignal): Promise<AckAndWaitResult> {
  validateName(opts.agent);
  validateProject(opts.project);
  validateArea(opts.area);
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) validateTeam(opts.team);
  if (typeof opts.request_id !== "string" || !opts.request_id.trim() || opts.request_id.length > 128) {
    throw new BusError("INVALID_INPUT", "request_id must be 1-128 characters");
  }
  if (!Number.isSafeInteger(opts.claim_s) || opts.claim_s < 1 || opts.claim_s > 3600) throw new BusError("INVALID_INPUT", "claim_s must be an integer from 1 to 3600");
  const limit = opts.limit ?? 1;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) throw new BusError("INVALID_INPUT", "limit must be an integer from 1 to 25");
  if (opts.wait_s !== undefined && (!Number.isFinite(opts.wait_s) || opts.wait_s < 0)) throw new BusError("INVALID_INPUT", "Invalid wait_s");
  requireAgent(opts.agent);
  heartbeat(opts.agent);
  const db = getDb();
  db.prepare("DELETE FROM inbox_requests WHERE created_at < ?").run(now() - INBOX_REQUEST_TTL_MS);

  // A record pins the exact receipts it issued and the filters it was issued under.
  const filters = JSON.stringify([opts.project ?? null, opts.area ?? null, opts.team ?? null, opts.thread_id ?? null, limit]);
  const readRecord = () => {
    const row = db.prepare("SELECT message_ids, created_at FROM inbox_requests WHERE agent = ? AND request_id = ?")
      .get(opts.agent, opts.request_id) as { message_ids: string; created_at: number } | undefined;
    if (!row) return null;
    let record: unknown;
    try { record = JSON.parse(row.message_ids); } catch { return null; }
    if (!record || typeof record !== "object" || !Array.isArray((record as { leases?: unknown }).leases)) return null;
    const { leases, filters: recorded } = record as { leases: Array<{ id: number; token: string }>; filters: string };
    if (recorded !== filters) throw new BusError("INVALID_INPUT", "request_id was already used with different filters or limit; use a new request_id");
    return { leases, created_at: row.created_at };
  };
  // Only a lease this request was issued, still live under the same receipt, may be returned again.
  const liveLeases = (leases: Array<{ id: number; token: string }>) => leases.flatMap(({ id, token }) => {
    const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as MessageRow | undefined;
    return row && row.status === "pending" && row.claimed_by === opts.agent && typeof token === "string" &&
      row.claim_token === token && (row.claim_deadline ?? 0) >= now() ? [{ ...toMessage(row), claim_token: token }] : [];
  });
  const startedFrom = readRecord()?.created_at ?? null;

  let completed: AckAndWaitResult["completed"] = null;
  if (opts.ack) {
    const done = ack({ agent: opts.agent, message_id: opts.ack.message_id, claim_token: opts.ack.claim_token });
    completed = { message_id: done.id, acknowledged_at: done.delivered_at };
  }

  const inboxOpts: InboxOptions = { agent: opts.agent, project: opts.project, area: opts.area, team: opts.team,
    thread_id: opts.thread_id, since_id: 0, limit, claim_s: opts.claim_s };
  type Step = { messages: Message[]; replayed: boolean; stop: boolean };
  // Replay, lease and record under one write lock: overlapping calls with one
  // request_id share a result, and an abandoned wait never claims for nobody.
  const step = () => db.transaction((): Step => {
    if (requireAgent(opts.agent).paused) return { messages: [], replayed: false, stop: true };
    const record = readRecord();
    if (record) {
      const live = liveLeases(record.leases);
      if (live.length) return { messages: live, replayed: true, stop: true };
      // Another call with this request_id already took and finished its work.
      if (record.created_at !== startedFrom) return { messages: [], replayed: true, stop: true };
    }
    // A newer call with this request_id replaced this one, so it must not claim for nobody.
    if (inboxWaiters.get(waiterKey) !== call) return { messages: [], replayed: true, stop: true };
    const messages = readInbox(inboxOpts);
    if (messages.length) db.prepare(`INSERT INTO inbox_requests(agent, request_id, message_ids, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(agent, request_id) DO UPDATE SET message_ids = excluded.message_ids,
        created_at = MAX(excluded.created_at, inbox_requests.created_at + 1)`)
      .run(opts.agent, opts.request_id, JSON.stringify({ filters, leases: messages.map((m) => ({ id: m.id, token: m.claim_token })) }), now());
    return { messages, replayed: false, stop: messages.length > 0 };
  }).immediate();

  signal?.throwIfAborted();
  const waiterKey = JSON.stringify([opts.agent, opts.request_id]), call = Symbol("ack_and_wait");
  inboxWaiters.set(waiterKey, call);
  try {
    let result = step();
    if (!result.stop && opts.wait_s) {
      const deadline = now() + Math.min(opts.wait_s, MAX_INBOX_WAIT_S) * 1000;
      const replaced = () => inboxWaiters.get(waiterKey) !== call;
      let renewAt = 0, seen = "";
      while (!result.stop && now() < deadline) {
        if (now() >= renewAt) { markAgentListening(opts.agent, deadline); renewAt = now() + PRESENCE_REFRESH_MS; }
        if (seen) await busChange(seen, Math.min(deadline, renewAt, nextLeaseExpiry(opts.agent)), { signal, stop: replaced });
        signal?.throwIfAborted();
        seen = busVersion();
        result = step();
      }
    }
    return { completed, messages: result.messages, replayed: result.replayed, server_now: now() };
  } finally {
    if (inboxWaiters.get(waiterKey) === call) inboxWaiters.delete(waiterKey);
  }
}

export interface InboxStatusOptions {
  agent: string;
  project?: string;
  area?: string;
  team?: string;
  thread_id?: string;
  since_id?: number;
  limit?: number;
}

type StatusMessage = Omit<Message, "work"> & { work_preview?: MessageWorkPreview };

function toStatusMessage(row: MessageRow): StatusMessage {
  const { work, ...message } = toMessage(row);
  return work ? { ...message, work_preview: previewMessageWork(work) } : message;
}

export interface InboxStatus {
  agent: string;
  unread: StatusMessage[];
  in_flight: StatusMessage[];
  delivered_recent: StatusMessage[];
  last_message: StatusMessage | null;
  next_claim_deadline: number | null;
  /** Live leases, soonest expiry first (max 50). Ages use server_now. */
  claims: InboxClaim[];
  server_now: number;
  summary: string;
}

export interface InboxClaim {
  message_id: number;
  claimed_by: string | null;
  claimed_at: number | null;
  claim_deadline: number;
  claim_age_ms: number | null;
  claim_expires_in_ms: number;
}

export function inboxStatus(opts: InboxStatusOptions): InboxStatus {
  validateName(opts.agent);
  validateProject(opts.project);
  validateArea(opts.area);
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) validateTeam(opts.team);
  requireAgent(opts.agent);
  heartbeat(opts.agent);
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const ts = now();
  const filters: string[] = [];
  const filterParams: unknown[] = [];
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    filters.push("project = ?");
    filterParams.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    filters.push("area = ?");
    filterParams.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    filters.push("team = ?");
    filterParams.push(opts.team);
  }
  if (opts.thread_id !== undefined) {
    filters.push("thread_id = ?");
    filterParams.push(opts.thread_id);
  }
  if (opts.since_id !== undefined) {
    filters.push("id > ?");
    filterParams.push(opts.since_id);
  }
  const filterWhere = filters.length === 0 ? "" : ` AND ${filters.join(" AND ")}`;
  const unreadParams = [opts.agent, ts, ...filterParams, limit];
  const deliveredParams = [opts.agent, ...filterParams, limit];
  const lastParams = [opts.agent, ...filterParams];
  const unread = getDb()
    .prepare(
      `SELECT * FROM messages
        WHERE to_agent = ?
          AND status = 'pending'
          AND (claim_deadline IS NULL OR claim_deadline < ?)
          ${filterWhere}
        ORDER BY id ASC
        LIMIT ?`,
    )
    .all(...unreadParams) as MessageRow[];
  const inFlight = getDb()
    .prepare(
      `SELECT * FROM messages
        WHERE to_agent = ?
          AND status = 'pending'
          AND claim_deadline IS NOT NULL
          AND claim_deadline >= ?
          ${filterWhere}
        ORDER BY claim_deadline ASC, id ASC
        LIMIT ?`,
    )
    .all(...unreadParams) as MessageRow[];
  const delivered = getDb()
    .prepare(
      `SELECT * FROM messages
        WHERE to_agent = ?
          AND status IN ('delivered','answered')
          ${filterWhere}
        ORDER BY id DESC
        LIMIT ?`,
    )
    .all(...deliveredParams) as MessageRow[];
  const last = getDb()
    .prepare(`SELECT * FROM messages WHERE to_agent = ?${filterWhere} ORDER BY id DESC LIMIT 1`)
    .get(...lastParams) as MessageRow | undefined;
  const claimRows = getDb()
    .prepare(
      `SELECT id, claimed_by, claimed_at, claim_deadline FROM messages
        WHERE to_agent = ?
          AND status = 'pending'
          AND claim_deadline IS NOT NULL
          AND claim_deadline >= ?
          ${filterWhere}
        ORDER BY claim_deadline ASC, id ASC
        LIMIT 50`,
    )
    .all(opts.agent, ts, ...filterParams) as { id: number; claimed_by: string | null; claimed_at: number | null; claim_deadline: number }[];
  const claims: InboxClaim[] = claimRows.map((row) => ({
    message_id: row.id,
    claimed_by: row.claimed_by,
    claimed_at: row.claimed_at,
    claim_deadline: row.claim_deadline,
    claim_age_ms: row.claimed_at === null ? null : Math.max(0, ts - row.claimed_at),
    claim_expires_in_ms: Math.max(0, row.claim_deadline - ts),
  }));
  const nextClaim = inFlight.reduce<number | null>(
    (best, row) => row.claim_deadline !== null && (best === null || row.claim_deadline < best) ? row.claim_deadline : best,
    null,
  );
  const summary =
    unread.length > 0
      ? `${unread.length} unread message(s)`
      : inFlight.length > 0
        ? `no unread messages; ${inFlight.length} message(s) currently claimed/in-flight`
        : delivered.length > 0
          ? `no unread messages; ${delivered.length} recent delivered/answered message(s), last message #${last?.id ?? delivered[0]?.id} was ${last?.status ?? delivered[0]?.status}`
        : last
          ? `no unread messages; last message #${last.id} was ${last.status}`
          : "no messages for this agent";
  return {
    agent: opts.agent,
    unread: unread.map(toStatusMessage),
    in_flight: inFlight.map(toStatusMessage),
    delivered_recent: delivered.reverse().map(toStatusMessage),
    last_message: last ? toStatusMessage(last) : null,
    next_claim_deadline: nextClaim,
    claims,
    server_now: ts,
    summary,
  };
}

export interface AskOptions {
  from: string;
  to: string;
  question: string;
  timeout_s?: number;
  thread_id?: string;
}

interface BlockingAskInfo {
  id: number;
  status: MessageStatus;
  age_s: number;
  thread_id: string | null;
  claim_deadline: number | null;
  claimed_by: string | null;
}

function activeOppositeAsk(from: string, to: string): BlockingAskInfo | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM messages
         WHERE kind = 'ask'
           AND from_agent = ?
           AND to_agent = ?
           AND status != 'answered'
         ORDER BY id DESC
         LIMIT 1`,
    )
    .get(from, to) as MessageRow | undefined;
  if (!row) return null;
  const ts = now();
  const ageMs = Math.max(0, ts - row.created_at);
  const claimActive = row.claim_deadline !== null && row.claim_deadline >= ts;
  const withinActiveAskWindow = ageMs <= ACTIVE_ASK_CYCLE_WINDOW_MS;
  if (!claimActive && !withinActiveAskWindow) return null;
  return {
    id: row.id,
    status: row.status,
    age_s: Math.floor(ageMs / 1000),
    thread_id: row.thread_id,
    claim_deadline: row.claim_deadline,
    claimed_by: row.claimed_by,
  };
}

async function askWithScope(
  opts: AskOptions,
  scope?: { project: string | null; area: string | null; team: string | null },
): Promise<Message> {
  const timeout_s = Math.min(opts.timeout_s ?? 60, MAX_ASK_TIMEOUT_S);
  const { asked } = createAskMessage(opts, scope, { failIfUnavailable: true });

  const deadline = now() + timeout_s * 1000;
  const db = getDb();
  const stmt = db.prepare(
    `SELECT * FROM messages WHERE reply_to = ? AND kind = 'reply' LIMIT 1`,
  );

  while (now() < deadline) {
    const seen = busVersion();
    const reply = stmt.get(asked.id) as MessageRow | undefined;
    if (reply) return toMessage(reply);
    await busChange(seen, deadline);
  }

  throw new BusError(
    "ASK_TIMEOUT",
    `no reply from '${opts.to}' within ${timeout_s}s (ask_id=${asked.id}); ask remains pending, use message_status(${asked.id}) or inbox_status(${opts.from}) later`,
  );
}

export interface AskAsyncResult {
  ask: Message;
  recipient: AgentDirectoryEntry | null;
  suggested_next_actions: string[];
}

export function askAsync(opts: AskOptions): AskAsyncResult {
  return askAsyncWithScope(opts);
}

function askAsyncWithScope(
  opts: AskOptions,
  scope?: { project: string | null; area: string | null; team: string | null },
): AskAsyncResult {
  const { asked, recipient } = createAskMessage(opts, scope, { failIfUnavailable: false });
  const suggested = [
    `ask #${asked.id} is pending; keep working and check inbox_status(${opts.from}) later`,
    `recipient ${opts.to} is ${recipient ? `${recipient.status}/${recipient.presence}${recipient.listening ? "/listening" : "/not-listening"}, seen ${recipient.age_s}s ago` : "not in directory"}`,
    `use message_status(${asked.id}) or why_no_reply(${asked.id}) for diagnostics`,
  ];
  if (recipient?.presence === "stale" || recipient?.presence === "paused") {
    suggested.unshift(`recipient is ${recipient.presence}; wake/start ${opts.to} or delegate tracked work instead`);
  }
  return { ask: asked, recipient, suggested_next_actions: suggested };
}

function createAskMessage(
  opts: AskOptions,
  scope: { project: string | null; area: string | null; team: string | null } | undefined,
  options: { failIfUnavailable: boolean },
): { asked: Message; recipient: AgentDirectoryEntry | null } {
  const sender = requireAgent(opts.from);
  requireAgent(opts.to);

  const oppositeAsk = activeOppositeAsk(opts.to, opts.from);
  if (oppositeAsk !== null) {
    const threadPart = oppositeAsk.thread_id ? ` thread=${oppositeAsk.thread_id}` : "";
    const claimPart = oppositeAsk.claim_deadline !== null
      ? ` claimed_by=${oppositeAsk.claimed_by ?? "unknown"} until=${oppositeAsk.claim_deadline}`
      : "";
    throw new BusError(
      "ASK_CYCLE",
      `'${opts.to}' already has active ask #${oppositeAsk.id} to '${opts.from}' (status=${oppositeAsk.status}, age=${oppositeAsk.age_s}s${threadPart}${claimPart}); answer it first, inspect message_status(${oppositeAsk.id}), or use ask_async/send for non-blocking work`,
    );
  }

  const recipient = directory({ project: PROJECT_WILDCARD, area: AREA_WILDCARD, team: TEAM_WILDCARD })
    .find((agent) => agent.name === opts.to) ?? null;
  if (options.failIfUnavailable && (recipient?.presence === "paused" || recipient?.presence === "stale")) {
    throw new BusError(
      "ASK_RECIPIENT_UNAVAILABLE",
      `'${opts.to}' is ${recipient.presence}, seen ${recipient.age_s}s ago; use ask_async, send, delegate, or wake/start the agent instead of blocking ask`,
    );
  }

  heartbeat(opts.from);
  const threadId = opts.thread_id ?? inferTaskThreadId(opts.question, opts.from, opts.to) ?? newThreadId();
  const asked = insertMessage(
    {
      from: opts.from,
      to: opts.to,
      content: opts.question,
      kind: "ask",
      thread_id: threadId,
    },
    threadId,
    scope?.project ?? sender.project,
    scope?.area ?? sender.area,
    scope?.team ?? sender.team,
  );
  return { asked, recipient };
}

export async function ask(opts: AskOptions): Promise<Message> {
  return askWithScope(opts);
}

export interface ReplyOptions {
  from: string;
  ask_id: number;
  answer: string;
}

export function reply(opts: ReplyOptions): Message {
  const db = getDb();
  const askRow = db
    .prepare("SELECT * FROM messages WHERE id = ? AND kind = 'ask'")
    .get(opts.ask_id) as MessageRow | undefined;
  if (!askRow) {
    const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(opts.ask_id) as MessageRow | undefined;
    if (!row) {
      throw new BusError("ASK_NOT_FOUND", `no message with id ${opts.ask_id}; check inbox_previews or get_message for the correct id`);
    }
    if (row.to_agent !== opts.from && row.from_agent !== opts.from) {
      throw new BusError(
        "INVALID_INPUT",
        `message ${opts.ask_id} is between '${row.from_agent}' and '${row.to_agent}', so '${opts.from}' cannot reply to it`,
      );
    }
    if (row.thread_id === null) {
      const target = row.from_agent === opts.from ? row.to_agent : row.from_agent;
      return send({ from: opts.from, to: target, content: opts.answer, kind: "reply", reply_to: row.id });
    }
    return replyThread({ from: opts.from, thread_id: row.thread_id, message: opts.answer });
  }
  if (askRow.to_agent !== opts.from) {
    throw new BusError(
      "INVALID_INPUT",
      `ask ${opts.ask_id} is addressed to '${askRow.to_agent}', not '${opts.from}'`,
    );
  }

  const threadId = askRow.thread_id ?? newThreadId();
  const replier = requireAgent(opts.from);
  const replyMsg = insertMessage(
    {
      from: opts.from,
      to: askRow.from_agent,
      content: opts.answer,
      kind: "reply",
      reply_to: askRow.id,
      thread_id: threadId,
    },
    threadId,
    replier.project,
    replier.area,
    replier.team,
  );
  heartbeat(opts.from);

  db.prepare(
    "UPDATE messages SET status = 'answered', replied_at = ? WHERE id = ?",
  ).run(now(), askRow.id);

  return replyMsg;
}

export interface ReplyThreadOptions {
  from: string;
  thread_id: string;
  message: string;
}

export function replyThread(opts: ReplyThreadOptions): Message {
  validateName(opts.from);
  requireAgent(opts.from);
  if (typeof opts.thread_id !== "string" || opts.thread_id.length === 0) {
    throw new BusError("INVALID_INPUT", "thread_id is required");
  }
  if (typeof opts.message !== "string") {
    throw new BusError("INVALID_INPUT", "message must be a string");
  }
  const rows = threadMessages(opts.thread_id, 500);
  if (rows.length === 0) {
    throw new BusError("THREAD_NOT_FOUND", `no messages in thread '${opts.thread_id}'`);
  }
  const target = [...rows]
    .reverse()
    .find((message) => message.from_agent !== opts.from && message.to_agent === opts.from)?.from_agent
    ?? [...rows].reverse().find((message) => message.from_agent !== opts.from)?.from_agent;
  if (!target) {
    throw new BusError("UNKNOWN_AGENT", `could not infer another participant in thread '${opts.thread_id}'`);
  }
  // Make this a real threaded reply: kind='reply' and reply_to = the thread
  // root (oldest message), so replies group Slack-style under one root and
  // light up replies_count/has_replies + the cockpit's "N replies" thread view.
  // (rows is ordered oldest-first and is non-empty here.)
  const root = rows[0]!;
  return send({
    from: opts.from,
    to: target,
    content: opts.message,
    thread_id: opts.thread_id,
    kind: "reply",
    reply_to: root.id,
  });
}

export interface MessageStatusOptions {
  message_id: number;
}

export interface MessageStatusResult {
  message: Message;
  reply: Message | null;
  recipient: AgentDirectoryEntry | null;
  related_task: Task | null;
  diagnostics: string[];
  suggested_next_actions: string[];
}

export function messageStatus(opts: MessageStatusOptions): MessageStatusResult {
  const message = toMessage(getMessageRow(opts.message_id));
  const replyRow = getDb()
    .prepare("SELECT * FROM messages WHERE reply_to = ? AND kind = 'reply' ORDER BY id ASC LIMIT 1")
    .get(message.id) as MessageRow | undefined;
  const recipient = directory({ project: PROJECT_WILDCARD, area: AREA_WILDCARD })
    .find((agent) => agent.name === message.to_agent) ?? null;
  const taskRow = getDb()
    .prepare("SELECT * FROM tasks WHERE thread_id = ? ORDER BY updated_at DESC LIMIT 1")
    .get(message.thread_id) as TaskRow | undefined;
  const relatedTask = taskRow ? toTask(taskRow, lastSeenMap()) : null;
  const diagnostics: string[] = [];
  const suggested: string[] = [];
  const ts = now();
  if (message.kind === "ask" && !replyRow) {
    diagnostics.push("ask has no reply yet");
    suggested.push(`check inbox_status for ${message.to_agent}`);
  }
  if (message.status === "pending" && message.claim_deadline !== null && message.claim_deadline >= ts) {
    diagnostics.push(`message is claimed by ${message.claimed_by ?? "unknown"} until ${message.claim_deadline}`);
    suggested.push("wait for the claim to expire, or inspect the claiming session");
  } else if (message.status === "pending") {
    diagnostics.push("message is unread or claim has expired");
    suggested.push(`ask ${message.to_agent} to check inbox`);
  }
  if (message.status === "delivered" && message.kind === "ask" && !replyRow) {
    diagnostics.push("ask was delivered but not answered");
  }
  if (message.status === "answered") diagnostics.push("ask was answered");
  if (recipient === null) {
    diagnostics.push(`recipient ${message.to_agent} is not registered`);
    suggested.push("check directory or register/start the recipient agent");
  } else {
    diagnostics.push(`recipient is ${recipient.status}/${recipient.presence}, seen ${recipient.age_s}s ago`);
    if (recipient.paused) suggested.push(`resume ${recipient.name}`);
    if (recipient.presence === "stale") suggested.push(`start or wake ${recipient.name}, or reassign related work`);
  }
  if (relatedTask) {
    diagnostics.push(`thread is linked to task #${relatedTask.id} (${relatedTask.state})`);
    suggested.push(`check task_result for task #${relatedTask.id}`);
  }
  if (suggested.length === 0) suggested.push("read the thread for context");
  return {
    message,
    reply: replyRow ? toMessage(replyRow) : null,
    recipient,
    related_task: relatedTask,
    diagnostics,
    suggested_next_actions: [...new Set(suggested)],
  };
}

export function whyNoReply(messageId: number): MessageStatusResult {
  const result = messageStatus({ message_id: messageId });
  if (result.reply !== null) return result;
  if (result.message.kind !== "ask") {
    result.diagnostics.push("message is not an ask; no reply is expected by protocol");
  }
  return result;
}

export interface AskBestOptions {
  from: string;
  capability: string;
  question: string;
  timeout_s?: number;
  thread_id?: string;
  project?: string;
  area?: string;
  team?: string;
  role?: AgentRole;
}

export async function askBest(opts: AskBestOptions): Promise<Message> {
  validateName(opts.from);
  const asker = requireAgent(opts.from);

  // Resolve scope: explicit > asker metadata. "*" means no filter on that dimension.
  const projectScope = opts.project !== undefined ? opts.project : asker.project;
  const areaScope = opts.area !== undefined ? opts.area : asker.area;
  const teamScope = opts.team !== undefined ? opts.team : asker.team;
  if (projectScope !== null && projectScope !== PROJECT_WILDCARD) validateProject(projectScope);
  if (areaScope !== null && areaScope !== AREA_WILDCARD) validateArea(areaScope);
  if (teamScope !== null && teamScope !== TEAM_WILDCARD) validateTeam(teamScope);
  validateRole(opts.role);

  const db = getDb();
  const ts = now();
  const rows = db
    .prepare(
      `SELECT * FROM agents
         WHERE name != ?
         ORDER BY last_seen DESC`,
    )
    .all(opts.from) as AgentRow[];

  const all = rows
    .map(toAgent)
    .filter((a) => !a.paused && a.capabilities.includes(opts.capability));

  const scoped = all.filter((a) => {
    const projectOk =
      projectScope === null ||
      projectScope === PROJECT_WILDCARD ||
      a.project === projectScope ||
      a.project === null;
    const areaOk =
      areaScope === null ||
      areaScope === AREA_WILDCARD ||
      a.area === areaScope;
    const teamOk =
      teamScope === null ||
      teamScope === TEAM_WILDCARD ||
      a.team === teamScope;
    const roleOk = opts.role === undefined || a.role === opts.role;
    return projectOk && areaOk && teamOk && roleOk;
  }).sort((a, b) => {
    const weightDiff = b.routing_weight - a.routing_weight;
    if (weightDiff !== 0) return weightDiff;
    const listeningDiff = Number((b.listening_until ?? 0) > ts) - Number((a.listening_until ?? 0) > ts);
    if (listeningDiff !== 0) return listeningDiff;
    return b.last_seen - a.last_seen;
  });

  if (scoped.length === 0) {
    const scopedParts = [
      projectScope !== null && projectScope !== PROJECT_WILDCARD ? `project '${projectScope}'` : null,
      areaScope !== null && areaScope !== AREA_WILDCARD ? `area '${areaScope}'` : null,
      teamScope !== null && teamScope !== TEAM_WILDCARD ? `team '${teamScope}'` : null,
      opts.role !== undefined ? `role '${opts.role}'` : null,
    ].filter(Boolean);
    const scopeText = scopedParts.length > 0 ? ` in ${scopedParts.join(", ")}` : "";
    const hintParts = [
      projectScope !== null && projectScope !== PROJECT_WILDCARD ? `project="${PROJECT_WILDCARD}"` : null,
      areaScope !== null && areaScope !== AREA_WILDCARD ? `area="${AREA_WILDCARD}"` : null,
      teamScope !== null && teamScope !== TEAM_WILDCARD ? `team="${TEAM_WILDCARD}"` : null,
    ].filter(Boolean);
    const hint =
      hintParts.length > 0
        ? `; pass ${hintParts.join(" and ")} to search more broadly`
        : "";
    throw new BusError(
      "UNKNOWN_AGENT",
      `no active agent with capability '${opts.capability}'${scopeText}${hint}`,
    );
  }

  const target = scoped[0]!;
  const recencyMs = ts - target.last_seen;
  if (recencyMs > 5 * 60_000) {
    throw new BusError(
      "UNKNOWN_AGENT",
      `best match '${target.name}' is stale (last seen ${Math.round(recencyMs / 1000)}s ago); no active agent for capability '${opts.capability}'`,
    );
  }

  return ask({
    from: opts.from,
    to: target.name,
    question: opts.question,
    timeout_s: opts.timeout_s,
    thread_id: opts.thread_id,
  });
}

export interface SubscribeOptions {
  agent: string;
  channel: string;
}

export function subscribe(opts: SubscribeOptions): Subscription {
  validateName(opts.agent);
  validateChannel(opts.channel);
  requireAgent(opts.agent);

  const db = getDb();
  const ts = now();
  db.prepare(
    `INSERT INTO subscriptions (channel, agent, subscribed_at)
       VALUES (?, ?, ?)
     ON CONFLICT(channel, agent) DO UPDATE SET subscribed_at = excluded.subscribed_at`,
  ).run(opts.channel, opts.agent, ts);

  return { channel: opts.channel, agent: opts.agent, subscribed_at: ts };
}

export function unsubscribe(opts: SubscribeOptions): void {
  validateName(opts.agent);
  validateChannel(opts.channel);
  getDb()
    .prepare("DELETE FROM subscriptions WHERE channel = ? AND agent = ?")
    .run(opts.channel, opts.agent);
}

export function subscribers(channel: string): string[] {
  validateChannel(channel);
  const rows = getDb()
    .prepare("SELECT agent FROM subscriptions WHERE channel = ? ORDER BY agent")
    .all(channel) as { agent: string }[];
  return rows.map((r) => r.agent);
}

export interface SendChannelOptions {
  from: string;
  channel: string;
  content: string;
  thread_id?: string;
}

export function sendChannel(opts: SendChannelOptions): Message[] {
  validateName(opts.from);
  validateChannel(opts.channel);
  if (typeof opts.content !== "string") {
    throw new BusError("INVALID_INPUT", "content must be a string");
  }
  const sender = requireAgent(opts.from);
  heartbeat(opts.from);

  const recipients = subscribers(opts.channel).filter((a) => a !== opts.from);
  if (recipients.length === 0) return [];

  const threadId = opts.thread_id ?? newThreadId();
  const out: Message[] = [];
  for (const recipient of recipients) {
    out.push(
      insertMessage(
        {
          from: opts.from,
          to: recipient,
          content: opts.content,
          kind: "msg",
          channel: opts.channel,
          thread_id: threadId,
        },
        threadId,
        sender.project,
        sender.area,
        sender.team,
      ),
    );
  }
  return out;
}

export interface SendTeamOptions {
  from: string;
  team?: string;
  content: string;
  thread_id?: string;
  project?: string;
  area?: string;
  include_self?: boolean;
}

interface TeamSelectionOptions {
  from: string;
  team?: string;
  project?: string;
  area?: string;
  include_self?: boolean;
  capability?: string;
  role?: AgentRole;
}

interface TeamSelection {
  team: string;
  candidates: AgentDirectoryEntry[];
  recipients: AgentDirectoryEntry[];
  skipped: Array<{
    agent: string;
    reason: "self" | "paused" | "stale" | "capability_mismatch" | "role_mismatch" | "over_limit";
    presence: AgentDirectoryEntry["presence"];
    age_s: number;
  }>;
}

function selectTeamRecipients(opts: TeamSelectionOptions): TeamSelection {
  validateName(opts.from);
  const sender = requireAgent(opts.from);
  const team = opts.team !== undefined ? opts.team : sender.team;
  if (!team || team === TEAM_WILDCARD) {
    throw new BusError("INVALID_INPUT", "team is required for team routing");
  }
  validateTeam(team);
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) validateProject(opts.project);
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) validateArea(opts.area);
  validateRole(opts.role);
  const candidates = directory({ project: opts.project ?? sender.project ?? undefined, area: opts.area ?? sender.area ?? undefined, team });
  const recipients: AgentDirectoryEntry[] = [];
  const skipped: TeamSelection["skipped"] = [];
  for (const agent of candidates) {
    let reason: TeamSelection["skipped"][number]["reason"] | null = null;
    if (opts.include_self !== true && agent.name === opts.from) reason = "self";
    else if (agent.paused) reason = "paused";
    else if (agent.presence === "stale") reason = "stale";
    else if (opts.capability !== undefined && !agent.capabilities.includes(opts.capability)) reason = "capability_mismatch";
    else if (opts.role !== undefined && agent.role !== opts.role) reason = "role_mismatch";
    if (reason) {
      skipped.push({ agent: agent.name, reason, presence: agent.presence, age_s: agent.age_s });
    } else {
      recipients.push(agent);
    }
  }
  recipients.sort((a, b) => {
      const weightDiff = b.routing_weight - a.routing_weight;
      if (weightDiff !== 0) return weightDiff;
      return b.last_seen - a.last_seen;
  });
  return { team, candidates, recipients, skipped };
}

function teamRecipients(opts: TeamSelectionOptions): Agent[] {
  return selectTeamRecipients(opts).recipients;
}

export function sendTeam(opts: SendTeamOptions): Message[] {
  if (typeof opts.content !== "string") {
    throw new BusError("INVALID_INPUT", "content must be a string");
  }
  requireAgent(opts.from);
  heartbeat(opts.from);
  const recipients = teamRecipients(opts);
  if (recipients.length === 0) return [];
  const threadId = opts.thread_id ?? newThreadId();
  return recipients.map((recipient) =>
    insertMessage(
      {
        from: opts.from,
        to: recipient.name,
        content: opts.content,
        kind: "msg",
        thread_id: threadId,
      },
      threadId,
      recipient.project,
      recipient.area,
      recipient.team,
    ),
  );
}

export interface AskTeamOptions {
  from: string;
  team?: string;
  question: string;
  timeout_s?: number;
  thread_id?: string;
  project?: string;
  area?: string;
  capability?: string;
  role?: AgentRole;
}

export async function askTeam(opts: AskTeamOptions): Promise<Message> {
  if (typeof opts.question !== "string") {
    throw new BusError("INVALID_INPUT", "question must be a string");
  }
  const recipients = teamRecipients(opts);
  if (recipients.length === 0) {
    throw new BusError("UNKNOWN_AGENT", `no active agent in team '${opts.team ?? requireAgent(opts.from).team ?? ""}' matches the request`);
  }
  const recipient = recipients[0]!;
  return askWithScope(
    {
      from: opts.from,
      to: recipient.name,
      question: opts.question,
      timeout_s: opts.timeout_s,
      thread_id: opts.thread_id,
    },
    { project: recipient.project, area: recipient.area, team: recipient.team },
  );
}

export function setPaused(name: string, paused: boolean): void {
  requireAgent(name);
  getDb()
    .prepare("UPDATE agents SET paused = ? WHERE name = ?")
    .run(paused ? 1 : 0, name);
}

export function setAgentStatus(name: string, status: AgentStatus): Agent {
  validateName(name);
  validateAgentStatus(status);
  requireAgent(name);
  getDb()
    .prepare("UPDATE agents SET status = ?, last_seen = ? WHERE name = ?")
    .run(status, now(), name);
  return requireAgent(name);
}

export function sleepAgent(name: string): Agent {
  return setAgentStatus(name, "sleeping");
}

export function wakeAgent(name: string): Agent {
  return setAgentStatus(name, "idle");
}

export interface RecentMessagesOptions {
  limit?: number;
  project?: string;
  area?: string;
  team?: string;
  thread_id?: string;
  since_id?: number;
  since?: number;
}

export function recentMessages(arg: number | RecentMessagesOptions = 100): Message[] {
  const opts: RecentMessagesOptions = typeof arg === "number" ? { limit: arg } : arg;
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);

  const db = getDb();
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.since_id !== undefined) {
    where.push("id > ?");
    params.push(opts.since_id);
  }
  if (opts.since !== undefined) {
    where.push("created_at >= ?");
    params.push(opts.since);
  }
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    validateProject(opts.project);
    where.push("(project = ? OR project IS NULL)");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    validateArea(opts.area);
    where.push("(area = ? OR area IS NULL)");
    params.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    validateTeam(opts.team);
    where.push("team = ?");
    params.push(opts.team);
  }
  if (opts.thread_id !== undefined) {
    where.push("thread_id = ?");
    params.push(opts.thread_id);
  }
  const rows = db
    .prepare(
      `SELECT * FROM messages${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
         ORDER BY id DESC
         LIMIT ?`,
    )
    .all(...params, limit) as MessageRow[];
  return rows.reverse().map(toMessage);
}

export function messagesSince(id: number, limit = 100, project?: string, area?: string, team?: string): Message[] {
  const boundedLimit = Math.min(Math.max(limit, 1), 1000);
  const where: string[] = ["id > ?"];
  const params: unknown[] = [id];
  if (project !== undefined && project !== PROJECT_WILDCARD) {
    validateProject(project);
    where.push("(project = ? OR project IS NULL)");
    params.push(project);
  }
  if (area !== undefined && area !== AREA_WILDCARD) {
    validateArea(area);
    where.push("(area = ? OR area IS NULL)");
    params.push(area);
  }
  if (team !== undefined && team !== TEAM_WILDCARD) {
    validateTeam(team);
    where.push("team = ?");
    params.push(team);
  }

  const rows = getDb()
    .prepare(`SELECT * FROM messages WHERE ${where.join(" AND ")} ORDER BY id ASC LIMIT ?`)
    .all(...params, boundedLimit) as MessageRow[];
  return rows.map(toMessage);
}

export function threadMessages(threadId: string, limit = 200): Message[] {
  const rows = getDb()
    .prepare("SELECT * FROM messages WHERE thread_id = ? ORDER BY id ASC LIMIT ?")
    .all(threadId, Math.min(Math.max(limit, 1), 1000)) as MessageRow[];
  return rows.map(toMessage);
}

interface CockpitFilters {
  /** Local cockpit filters; other callers retain legacy shared-message behavior. */
  exact_project?: boolean;
  unscoped?: boolean;
  unteamed?: boolean;
}

export interface MessagePageOptions extends CockpitFilters {
  project?: string;
  area?: string;
  team?: string;
  before_id?: number;
  limit?: number;
  preview_chars?: number;
}

export interface MessagePagePreview extends MessagePreview {
  replies_count: number;
  has_replies: boolean;
}

export interface MessagePageResult {
  messages: MessagePagePreview[];
  next_cursor: number | null;
  has_more: boolean;
}

/**
 * Cursor-paged message history for the cockpit chat. Returns one page of
 * truncation-safe previews in ascending (oldest -> newest) order plus a cursor
 * to fetch the next older page. Pass the returned next_cursor as before_id to
 * page backwards through history without ever loading the whole table.
 */
export function messagePage(opts: MessagePageOptions = {}): MessagePageResult {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  // Show normal messages in full inline; only genuinely huge bodies collapse.
  const previewChars = Math.min(Math.max(opts.preview_chars ?? 4000, 1), 4000);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.before_id !== undefined) {
    where.push("id < ?");
    params.push(opts.before_id);
  }
  if (opts.unscoped) where.push("project IS NULL");
  else if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    validateProject(opts.project);
    where.push(opts.exact_project ? "project = ?" : "(project = ? OR project IS NULL)");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    validateArea(opts.area);
    where.push("(area = ? OR area IS NULL)");
    params.push(opts.area);
  }
  if (opts.unteamed) where.push("team IS NULL");
  else if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    validateTeam(opts.team);
    where.push("team = ?");
    params.push(opts.team);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM messages${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
         ORDER BY id DESC
         LIMIT ?`,
    )
    .all(...params, limit + 1) as MessageRow[];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit); // newest -> oldest within this page
  const oldest = page[page.length - 1];
  const previews = page
    .slice()
    .reverse()
    .map((row) => toMessagePreview(row, previewChars));
  // One grouped query for reply counts so roots can show "N replies" without
  // a request per message. Threading is strictly reply_to-based.
  const counts = new Map<number, number>();
  const ids = previews.map((m) => m.id);
  if (ids.length > 0) {
    const countRows = getDb()
      .prepare(
        `SELECT reply_to AS rid, COUNT(*) AS c FROM messages
           WHERE reply_to IN (${ids.map(() => "?").join(",")})
           GROUP BY reply_to`,
      )
      .all(...ids) as Array<{ rid: number; c: number }>;
    for (const row of countRows) counts.set(row.rid, row.c);
  }
  return {
    messages: previews.map((m) => {
      const c = counts.get(m.id) ?? 0;
      return { ...m, replies_count: c, has_replies: c > 0 };
    }),
    next_cursor: hasMore && oldest ? oldest.id : null,
    has_more: hasMore,
  };
}

export interface MessageThreadResult {
  root: Message;
  replies: Message[];
  count: number;
}

/**
 * Fetch a message thread: a root message plus every message that replies to it
 * (reply_to = root id), oldest first. Threading is reply_to-based only; it is
 * never inferred from thread_id (which stays the broad conversation grouping).
 */
export function messageThread(rootId: number, limit = 200): MessageThreadResult {
  const root = toMessage(getMessageRow(rootId));
  const bounded = Math.min(Math.max(limit, 1), 500);
  const total = (getDb()
    .prepare("SELECT COUNT(*) AS c FROM messages WHERE reply_to = ?")
    .get(rootId) as { c: number }).c;
  const rows = getDb()
    .prepare("SELECT * FROM messages WHERE reply_to = ? ORDER BY id ASC LIMIT ?")
    .all(rootId, bounded) as MessageRow[];
  return { root, replies: rows.map(toMessage), count: total };
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export type TaskState =
  | "backlog"
  | "open"
  | "claimed"
  | "working"
  | "blocked"
  | "completed"
  | "failed"
  | "canceled";

export const TERMINAL_TASK_STATES: TaskState[] = ["completed", "failed", "canceled"];

export interface Task {
  pull_request?: PullRequest | null;
  id: number;
  title: string;
  description: string | null;
  thread_id: string;
  requested_by: string;
  claimed_by: string | null;
  state: TaskState;
  milestone: string | null;
  priority: number;
  cwd: string | null;
  blocked_reason: string | null;
  blocked_on_task_id: number | null;
  result: string | null;
  created_at: number;
  updated_at: number;
  claimed_at: number | null;
  finished_at: number | null;
  project: string | null;
  area: string | null;
  team: string | null;
  required_capability: string | null;
  mode: TaskMode;
  expected_output: string | null;
  deadline_at: number | null;
  checkin_at: number | null;
  final_answer: string | null;
  manager_reviewed: boolean;
  file_scope: string[];
  edit_scope: string[];
  read_scope: string[];
  ack_required: boolean;
  acknowledged_at: number | null;
  acknowledged_by: string | null;
  review_required: boolean;
  independent_review: boolean;
  review_state: TaskReviewState;
  reviewed_by: string | null;
  review_notes: string | null;
  changed_files: string[];
  pending_assignee: string | null;
  phase: string | null;
  session_id: string | null;
  /** Present only on tasks that carry a brief. */
  brief?: TaskBrief;
  brief_state?: BriefState & { needs_understanding: boolean; unmet_items: number[] };
  scope_conflicts?: ScopeConflict[];
  stale?: boolean;
  overdue?: boolean;
  checkin_due?: boolean;
}

interface TaskRow {
  pull_request_json: string | null;
  id: number;
  title: string;
  description: string | null;
  thread_id: string;
  requested_by: string;
  claimed_by: string | null;
  state: TaskState;
  milestone: string | null;
  priority: number;
  cwd: string | null;
  blocked_reason: string | null;
  blocked_on_task_id: number | null;
  result: string | null;
  created_at: number;
  updated_at: number;
  claimed_at: number | null;
  finished_at: number | null;
  project: string | null;
  area: string | null;
  team: string | null;
  required_capability: string | null;
  mode: TaskMode;
  expected_output: string | null;
  deadline_at: number | null;
  checkin_at: number | null;
  final_answer: string | null;
  manager_reviewed: number;
  file_scope: string;
  edit_scope: string;
  read_scope: string;
  ack_required: number;
  acknowledged_at: number | null;
  acknowledged_by: string | null;
  review_required: number;
  independent_review: number;
  review_state: TaskReviewState;
  reviewed_by: string | null;
  review_notes: string | null;
  changed_files: string;
  pending_assignee: string | null;
  phase: string | null;
  session_id: string | null;
  brief_json: string | null;
  brief_state_json: string | null;
}

function readTaskStaleThresholdMs(): number {
  const raw = process.env.AGENT_BUS_TASK_STALE_MS;
  if (!raw) return 5 * 60 * 1000;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1000) return 5 * 60 * 1000;
  return parsed;
}

export const TASK_STALE_THRESHOLD_MS = readTaskStaleThresholdMs();

const ACTIVE_TASK_STATES: TaskState[] = ["claimed", "working", "blocked"];
const DEADLINE_ATTENTION_STATES: TaskState[] = ["open", "claimed", "working", "blocked"];
const CHECKIN_ATTENTION_STATES: TaskState[] = ["claimed", "working", "blocked"];

// Exported so tests and tooling can mirror the state machine without
// re-declaring it. Terminal states (completed/failed/canceled) have no
// successors. `claimed -> open` exists for releaseTask-style flows.
export const ALLOWED_TRANSITIONS: Record<TaskState, readonly TaskState[]> = TASK_TRANSITIONS;

// An approval belongs to the holder who did the work. A new holder needs a new review.
const REOPEN_REVIEW = `manager_reviewed = CASE WHEN review_state = 'approved' THEN 0 ELSE manager_reviewed END,
  review_state = CASE WHEN review_state = 'approved' THEN 'pending' ELSE review_state END`;

function toTask(row: TaskRow, lastSeenByAgent?: Map<string, number>): Task {
  const task: Task = {
    id: row.id,
    title: row.title,
    description: row.description,
    thread_id: row.thread_id,
    requested_by: row.requested_by,
    claimed_by: row.claimed_by,
    state: row.state,
    milestone: row.milestone,
    priority: row.priority,
    cwd: row.cwd,
    blocked_reason: row.blocked_reason,
    blocked_on_task_id: row.blocked_on_task_id,
    result: row.result,
    created_at: row.created_at,
    updated_at: row.updated_at,
    claimed_at: row.claimed_at,
    finished_at: row.finished_at,
    project: row.project,
    area: row.area,
    team: row.team,
    required_capability: row.required_capability,
    mode: row.mode,
    expected_output: row.expected_output,
    deadline_at: row.deadline_at,
    checkin_at: row.checkin_at,
    final_answer: row.final_answer,
    pull_request: row.pull_request_json ? JSON.parse(row.pull_request_json) : null,
    manager_reviewed: row.manager_reviewed === 1,
    file_scope: JSON.parse(row.file_scope) as string[],
    edit_scope: JSON.parse(row.edit_scope) as string[],
    read_scope: JSON.parse(row.read_scope) as string[],
    ack_required: row.ack_required === 1,
    acknowledged_at: row.acknowledged_at,
    acknowledged_by: row.acknowledged_by,
    review_required: row.review_required === 1,
    independent_review: row.independent_review === 1,
    review_state: row.review_state,
    reviewed_by: row.reviewed_by,
    review_notes: row.review_notes,
    changed_files: JSON.parse(row.changed_files) as string[],
    pending_assignee: row.pending_assignee,
    phase: row.phase,
    session_id: row.session_id,
  };
  const brief = readBrief(row);
  if (brief) {
    task.brief = brief;
    task.brief_state = { ...currentBriefState(row), needs_understanding: understandingMissing(row), unmet_items: unmetItems(row) };
  }
  if (
    lastSeenByAgent &&
    row.claimed_by &&
    ACTIVE_TASK_STATES.includes(row.state)
  ) {
    const lastSeen = lastSeenByAgent.get(row.claimed_by);
    if (lastSeen !== undefined) {
      task.stale = now() - lastSeen > TASK_STALE_THRESHOLD_MS;
    }
  }
  return task;
}

function lastSeenMap(): Map<string, number> {
  const rows = getDb()
    .prepare("SELECT name, last_seen FROM agents")
    .all() as { name: string; last_seen: number }[];
  return new Map(rows.map((r) => [r.name, r.last_seen]));
}

function getTaskRow(id: number): TaskRow {
  const row = getDb()
    .prepare("SELECT * FROM tasks WHERE id = ?")
    .get(id) as TaskRow | undefined;
  if (!row) throw new BusError("TASK_NOT_FOUND", `no task with id ${id}`);
  return row;
}

function notifyTaskRequester(task: Task, from: string, content: string): Message | null {
  if (task.requested_by === from) return null;
  try {
    return send({
      from,
      to: task.requested_by,
      content,
      thread_id: task.thread_id,
    });
  } catch (err) {
    if (err instanceof BusError && err.code === "UNKNOWN_AGENT") return null;
    throw err;
  }
}

export interface ScopeConflict {
  task_id: number;
  title: string;
  claimed_by: string | null;
  state: TaskState;
  overlapping_scope: string;
}

function scopeBase(pattern: string): string {
  const trimmed = pattern.trim().replace(/^\.\/+/, "");
  const wildcard = trimmed.search(/[*?[{]/);
  const raw = wildcard >= 0 ? trimmed.slice(0, wildcard) : trimmed;
  const slash = raw.lastIndexOf("/");
  if (wildcard >= 0) return raw.slice(0, slash + 1);
  return raw.endsWith("/") ? raw : raw;
}

function scopesOverlap(a: string, b: string): boolean {
  const left = scopeBase(a);
  const right = scopeBase(b);
  if (!left || !right) return false;
  return left === right || left.startsWith(right) || right.startsWith(left);
}

function fileMatchesScope(file: string, pattern: string): boolean {
  const normalizedFile = file.trim().replace(/^\.\/+/, "");
  const base = scopeBase(pattern);
  if (!base) return false;
  if (pattern.includes("*")) return normalizedFile.startsWith(base);
  return normalizedFile === base || normalizedFile.startsWith(base.endsWith("/") ? base : `${base}/`);
}

function filesOutsideScope(files: string[], scope: string[]): string[] {
  if (scope.length === 0 || files.length === 0) return [];
  return files.filter((file) => !scope.some((pattern) => fileMatchesScope(file, pattern)));
}

export interface CheckScopeConflictsOptions {
  file_scope?: string[];
  edit_scope?: string[];
  project?: string | null;
  area?: string | null;
  team?: string | null;
  exclude_task_id?: number;
}

export function checkScopeConflicts(opts: CheckScopeConflictsOptions): ScopeConflict[] {
  if (opts.project !== undefined && opts.project !== null && opts.project !== PROJECT_WILDCARD) {
    validateProject(opts.project);
  }
  validateArea(opts.area);
  validateTeam(opts.team);
  const requestedScope = opts.edit_scope ?? opts.file_scope ?? [];
  if (!requestedScope.every((value) => typeof value === "string")) {
    throw new BusError("INVALID_INPUT", "edit_scope/file_scope must be an array of strings");
  }
  const scope = requestedScope.filter((value) => value.trim().length > 0);
  if (scope.length === 0) return [];

  const where = ["state IN ('claimed','working','blocked')", "mode IN ('edit_files','propose_patch')", "edit_scope != '[]'"];
  const params: unknown[] = [];
  if (opts.project !== undefined && opts.project !== null && opts.project !== PROJECT_WILDCARD) {
    where.push("project = ?");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== null && opts.area !== AREA_WILDCARD) {
    where.push("area = ?");
    params.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== null && opts.team !== TEAM_WILDCARD) {
    where.push("team = ?");
    params.push(opts.team);
  }
  if (opts.exclude_task_id !== undefined) {
    where.push("id != ?");
    params.push(opts.exclude_task_id);
  }
  const rows = getDb()
    .prepare(`SELECT * FROM tasks WHERE ${where.join(" AND ")} ORDER BY updated_at DESC`)
    .all(...params) as TaskRow[];
  const conflicts: ScopeConflict[] = [];
  for (const row of rows) {
    const otherScope = JSON.parse(row.edit_scope) as string[];
    for (const requested of scope) {
      const overlap = otherScope.find((existing) => scopesOverlap(requested, existing));
      if (overlap) {
        conflicts.push({
          task_id: row.id,
          title: row.title,
          claimed_by: row.claimed_by,
          state: row.state,
          overlapping_scope: overlap,
        });
        break;
      }
    }
  }
  return conflicts;
}

function assertNoScopeConflicts(editScope: string[], project: string | null, area: string | null, excludeTaskId?: number, team?: string | null): void {
  const conflicts = checkScopeConflicts({
    edit_scope: editScope,
    project,
    area,
    team,
    exclude_task_id: excludeTaskId,
  });
  if (conflicts.length > 0) {
    const first = conflicts[0]!;
    throw new BusError(
      "TASK_SCOPE_CONFLICT",
      `file_scope overlaps active task #${first.task_id} (${first.overlapping_scope})`,
    );
  }
}

export interface CreateTaskOptions {
  requested_by: string;
  title: string;
  description?: string;
  thread_id?: string;
  state?: "backlog" | "open";
  milestone?: string | null;
  priority?: number;
  cwd?: string;
  blocked_on_task_id?: number;
  project?: string | null;
  area?: string | null;
  team?: string | null;
  required_capability?: string | null;
  mode?: TaskMode;
  expected_output?: string | null;
  deadline_at?: number | null;
  checkin_at?: number | null;
  final_answer?: string | null;
  manager_reviewed?: boolean;
  file_scope?: string[];
  edit_scope?: string[];
  read_scope?: string[];
  ack_required?: boolean;
  review_required?: boolean;
  independent_review?: boolean;
  changed_files?: string[];
  phase?: string | null;
  session_id?: string | null;
  allow_conflicts?: boolean;
  brief?: TaskBriefInput;
}

function briefInput<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: ZodError } }, value: unknown, field: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new BusError("INVALID_INPUT", `${[field, ...(issue?.path ?? [])].join(".")}: ${issue?.message ?? "invalid"}`);
}

export function createTask(opts: CreateTaskOptions): Task {
  validateName(opts.requested_by);
  if (typeof opts.title !== "string" || opts.title.length === 0 || opts.title.length > 200) {
    throw new BusError("INVALID_INPUT", "title must be 1-200 chars");
  }
  if (opts.description !== undefined && typeof opts.description !== "string") {
    throw new BusError("INVALID_INPUT", "description must be a string");
  }
  if (opts.priority !== undefined && !Number.isFinite(opts.priority)) {
    throw new BusError("INVALID_INPUT", "priority must be a number");
  }
  if (opts.state !== undefined && opts.state !== "backlog" && opts.state !== "open") {
    throw new BusError("INVALID_INPUT", "task create state must be backlog or open");
  }
  validateMilestone(opts.milestone);
  validateProject(opts.project);
  validateArea(opts.area);
  validateTeam(opts.team);
  validateTaskMode(opts.mode);
  if (opts.required_capability !== undefined && opts.required_capability !== null && opts.required_capability.length === 0) {
    throw new BusError("INVALID_INPUT", "required_capability must be non-empty or null");
  }
  if (opts.file_scope !== undefined && !opts.file_scope.every((value) => typeof value === "string")) {
    throw new BusError("INVALID_INPUT", "file_scope must be an array of strings");
  }
  if (opts.edit_scope !== undefined && !opts.edit_scope.every((value) => typeof value === "string")) {
    throw new BusError("INVALID_INPUT", "edit_scope must be an array of strings");
  }
  if (opts.read_scope !== undefined && !opts.read_scope.every((value) => typeof value === "string")) {
    throw new BusError("INVALID_INPUT", "read_scope must be an array of strings");
  }
  if (opts.changed_files !== undefined && !opts.changed_files.every((value) => typeof value === "string")) {
    throw new BusError("INVALID_INPUT", "changed_files must be an array of strings");
  }
  validateSessionId(opts.session_id);
  const requester = requireAgent(opts.requested_by);
  heartbeat(opts.requested_by);
  return insertTask(opts, requester, runLocalHook);
}

function insertTask(opts: CreateTaskOptions, requester: Pick<Agent,"project"|"area"|"team"|"session_id">, hook: typeof runLocalHook): Task {
  const db = getDb();
  if (opts.blocked_on_task_id !== undefined) {
    const exists = db
      .prepare("SELECT 1 FROM tasks WHERE id = ?")
      .get(opts.blocked_on_task_id);
    if (!exists) {
      throw new BusError(
        "TASK_NOT_FOUND",
        `blocked_on_task_id ${opts.blocked_on_task_id} does not exist`,
      );
    }
  }

  const ts = now();
  const threadId = opts.thread_id ?? newThreadId();
  const project = opts.project !== undefined ? opts.project : requester.project;
  const area = opts.area !== undefined ? opts.area : requester.area;
  const team = opts.team !== undefined ? opts.team : requester.team;
  const requiredCapability = opts.required_capability ?? null;
  const mode = opts.mode ?? "edit_files";
  const rawFileScope = opts.file_scope ?? [];
  const rawEditScope = opts.edit_scope ?? ((mode === "edit_files" || mode === "propose_patch") ? rawFileScope : []);
  const rawReadScope = opts.read_scope ?? rawFileScope;
  const sessionId = opts.session_id !== undefined ? opts.session_id : requester.session_id;
  if (opts.allow_conflicts !== true && (mode === "edit_files" || mode === "propose_patch")) {
    assertNoScopeConflicts(rawEditScope, project, area, undefined, team);
  }
  const fileScope = JSON.stringify(rawFileScope);
  const editScope = JSON.stringify(rawEditScope);
  const readScope = JSON.stringify(rawReadScope);
  const changedFiles = JSON.stringify(opts.changed_files ?? []);
  const reviewRequired = opts.review_required === true;
  const brief: TaskBrief | null = opts.brief === undefined ? null
    : { ...briefInput(taskBriefInput, opts.brief, "brief"), version: 1, set_by: opts.requested_by, set_at: ts };
  const info = db
    .prepare(
      `INSERT INTO tasks
         (title, description, thread_id, requested_by, state, milestone, priority, cwd, blocked_on_task_id, created_at, updated_at, project, area, team, required_capability, mode, expected_output, deadline_at, checkin_at, final_answer, manager_reviewed, file_scope, edit_scope, read_scope, ack_required, review_required, independent_review, review_state, changed_files, phase, session_id, brief_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.title,
      opts.description ?? null,
      threadId,
      opts.requested_by,
      opts.state ?? "open",
      opts.milestone ?? null,
      opts.priority ?? 0,
      opts.cwd ?? null,
      opts.blocked_on_task_id ?? null,
      ts,
      ts,
      project,
      area,
      team,
      requiredCapability,
      mode,
      opts.expected_output ?? null,
      opts.deadline_at ?? null,
      opts.checkin_at ?? null,
      opts.final_answer ?? null,
      opts.manager_reviewed === true ? 1 : 0,
      fileScope,
      editScope,
      readScope,
      opts.ack_required === true ? 1 : 0,
      reviewRequired ? 1 : 0,
      opts.independent_review === true ? 1 : 0,
      reviewRequired ? "pending" : "none",
      changedFiles,
      opts.phase ?? null,
      sessionId,
      brief ? JSON.stringify(brief) : null,
    );

  const task = toTask(getTaskRow(info.lastInsertRowid as number));
  hook("task.created", task);
  return task;
}

function withWorkAttemptErrors<T>(op: () => T): T {
  try { return op(); } catch (error) {
    if (error instanceof WorkAttemptError) throw new BusError(error.code, error.message);
    if (error instanceof ZodError) throw new BusError("INVALID_INPUT", "Invalid work attempt input");
    throw error;
  }
}

export function listWorkAttempts(input: unknown) {
  const db = getDb();
  return withWorkAttemptErrors(() => db.transaction(() => {
    const at=now(),result=readWorkAttempts(input,(sql, binds) => db.prepare(sql).all(...binds) as Record<string, unknown>[],at);
    const guard=taskEditGuard(getTaskRow(result.task_id),at);
    const task = getTaskRow(result.task_id);
    const plan = db.prepare("SELECT p.approval_id,p.needs_reconciliation,a.project,a.team,a.approval_json FROM approved_plan_tasks p JOIN approved_plan_revisions a ON a.id=p.approval_id WHERE p.task_id=?")
      .get(result.task_id) as { approval_id: number; needs_reconciliation: number; project: string; team: string; approval_json: string } | undefined;
    const approved = plan && plan.project === task.project && plan.team === (task.team ?? "") ? planApprovalSchema.parse(JSON.parse(plan.approval_json)) : null;
    const approved_plan = plan ? approved ? { approval_id: plan.approval_id, needs_reconciliation: plan.needs_reconciliation === 1,
      plan: approved.plan, approved_at: approved.approved_at } : { unavailable: true, needs_reconciliation: true } : null;
    return {...result,...(guard?{edit_guard:guard}:{}),...(approved_plan?{approved_plan}:{})};
  })());
}

export function changeWorkAttempt(input: unknown) {
  return changeWorkAttemptInternal(input);
}
function changeWorkAttemptInternal(input: unknown) {
  const db = getDb();
  return withWorkAttemptErrors(() => db.transaction(() => {
    const operation = input as { action?: unknown; attempt_id?: unknown; task_id?: unknown; plan_revision?: unknown; plan_approval_id?: unknown } | null;
    const planGate = operation && typeof operation.task_id === "number" ? db.prepare(
      "SELECT p.approval_id,p.needs_reconciliation,a.approval_json,a.project,a.team FROM approved_plan_tasks p JOIN approved_plan_revisions a ON a.id=p.approval_id WHERE p.task_id=?")
      .get(operation.task_id) as { approval_id: number; needs_reconciliation: number; approval_json: string; project: string; team: string } | undefined : undefined;
    if (planGate && operation && ["start", "renew", "finish"].includes(String(operation.action))) {
      const task = getTaskRow(operation.task_id as number);
      if (planGate.needs_reconciliation || task.project !== planGate.project || (task.team ?? "") !== planGate.team)
        throw new BusError("ATTEMPT_UNCERTAIN", "PLAN_RECONCILIATION_REQUIRED: the operator must reconcile this task's approved-plan change.");
      const plan = planApprovalSchema.parse(JSON.parse(planGate.approval_json));
      if (operation.action === "start" && (operation.plan_revision !== plan.plan.version || operation.plan_approval_id !== planGate.approval_id))
        throw new BusError("INVALID_INPUT", "PLAN_APPROVAL_STALE: start with the exact current approval ID and plan revision after reading them.");
      if (operation.action !== "start" && !db.prepare("SELECT 1 FROM approved_plan_attempts WHERE attempt_id=? AND approval_id=?")
        .get(operation.attempt_id as number, planGate.approval_id))
        throw new BusError("ATTEMPT_STALE", "PLAN_APPROVAL_STALE: this attempt belongs to a previous plan approval.");
    }
    const at=now(),result=updateWorkAttempt(input,
    (sql, binds) => db.prepare(sql).all(...binds) as Record<string, unknown>[],
    (sql, binds) => db.prepare(sql).run(...binds), at, randomUUID,
    raw => createHash("sha256").update(raw).digest("hex"),attemptEditGuard);
    if (operation?.action === "start" && planGate && result.attempt)
      db.prepare("INSERT INTO approved_plan_attempts(attempt_id,approval_id) VALUES(?,?)").run(result.attempt.id, planGate.approval_id);
    // The core has already validated the task scope, even for transfer reconciliation.
    const id=(input as {task_id:number}).task_id,guard=taskEditGuard(getTaskRow(id),at);
    return {...result,...(guard?{edit_guard:guard}:{})};
  }).immediate());
}

export interface ClaimTaskOptions {
  agent: string;
  task_id: number;
  allow_conflicts?: boolean;
  edit_reservation?: EditReservationRef;
}

export function claimTask(opts: ClaimTaskOptions): Task & {edit_guard?:TaskEditGuard} {
  const task = getDb().transaction(() => claimTaskLocked(opts)).immediate();
  return notifyClaim(task, opts.agent);
}

function claimTaskLocked(opts: ClaimTaskOptions): Task & {edit_guard?:TaskEditGuard} {
  const db = getDb();
  validateName(opts.agent);
  const agent = requireAgent(opts.agent);
  heartbeat(opts.agent);

  const row = getTaskRow(opts.task_id);
  if (row.required_capability !== null && !agent.capabilities.includes(row.required_capability)) {
    throw new BusError(
      "TASK_FORBIDDEN",
      `task ${opts.task_id} requires capability '${row.required_capability}'`,
    );
  }
  if (row.project !== null && agent.project !== null && row.project !== agent.project) {
    throw new BusError("TASK_FORBIDDEN", `task ${opts.task_id} belongs to project '${row.project}'`);
  }
  if (row.area !== null && agent.area !== null && row.area !== agent.area) {
    if (row.area !== AREA_WILDCARD && agent.area !== AREA_WILDCARD) {
      throw new BusError("TASK_FORBIDDEN", `task ${opts.task_id} belongs to area '${row.area}'`);
    }
  }
  if (row.team !== null && agent.team !== null && row.team !== agent.team) {
    if (row.team !== TEAM_WILDCARD && agent.team !== TEAM_WILDCARD) {
      throw new BusError("TASK_FORBIDDEN", `task ${opts.task_id} belongs to team '${row.team}'`);
    }
  }
  if (row.pending_assignee !== null && row.pending_assignee !== opts.agent) {
    throw new BusError("TASK_FORBIDDEN", `task ${opts.task_id} is reserved for '${row.pending_assignee}'`);
  }
  const rowScope = JSON.parse(row.edit_scope) as string[];
  if (opts.allow_conflicts !== true && (row.mode === "edit_files" || row.mode === "propose_patch")) {
    assertNoScopeConflicts(rowScope, row.project, row.area, opts.task_id, row.team);
  }
  const ts = now();
  if(row.state!=="open" || row.claimed_by!==null)
    throw new BusError("TASK_NOT_CLAIMABLE",`task ${opts.task_id} is in state '${row.state}'${row.claimed_by ? `, held by '${row.claimed_by}'` : ""}`);
  bindTaskEdits(row,opts.agent,opts.edit_reservation,ts,false);
  const info = db
    .prepare(
      `UPDATE tasks
         SET state = 'claimed', claimed_by = ?, pending_assignee = NULL, claimed_at = ?, updated_at = ?, blocked_reason = NULL, ${REOPEN_REVIEW}
       WHERE id = ? AND state = 'open' AND claimed_by IS NULL`,
    )
    .run(opts.agent, ts, ts, opts.task_id);

  if (info.changes === 0) {
    const existing = db
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get(opts.task_id) as TaskRow | undefined;
    if (!existing) throw new BusError("TASK_NOT_FOUND", `no task with id ${opts.task_id}`);
    throw new BusError(
      "TASK_NOT_CLAIMABLE",
      `task ${opts.task_id} is in state '${existing.state}'${existing.claimed_by ? `, held by '${existing.claimed_by}'` : ""}`,
    );
  }

  const claimed=getTaskRow(opts.task_id),guard=bindTaskEdits(claimed,opts.agent,opts.edit_reservation,ts);
  return {...toTask(claimed),...(guard?{edit_guard:guard}:{})};
}

function notifyClaim(task: Task & {edit_guard?:TaskEditGuard}, agent: string) {
  notifyTaskRequester(task, agent, `claimed task #${task.id}: ${task.title}`);
  runLocalHook("task.claimed", task);
  return task;
}

export interface UpdateTaskOptions {
  pull_request?: z.input<typeof prReport>;
  agent: string;
  task_id: number;
  state?: TaskState;
  milestone?: string | null;
  blocked_reason?: string | null;
  blocked_on_task_id?: number | null;
  result?: string | null;
  priority?: number;
  expected_output?: string | null;
  deadline_at?: number | null;
  checkin_at?: number | null;
  final_answer?: string | null;
  manager_reviewed?: boolean;
  file_scope?: string[];
  edit_scope?: string[];
  read_scope?: string[];
  mode?: TaskMode;
  ack_required?: boolean;
  review_required?: boolean;
  independent_review?: boolean;
  review_state?: TaskReviewState;
  reviewed_by?: string | null;
  review_notes?: string | null;
  changed_files?: string[];
  phase?: string | null;
  session_id?: string | null;
  allow_conflicts?: boolean;
  brief?: TaskBriefInput;
  done_check?: DoneCheckInput;
}

export function updateTask(opts: UpdateTaskOptions): Task {
  validateName(opts.agent);
  requireAgent(opts.agent);
  heartbeat(opts.agent);
  return updateTaskInternal(opts, runLocalHook);
}

function updateTaskInternal(opts: UpdateTaskOptions, hook: typeof runLocalHook): Task {
  const db = getDb();
  const row = getTaskRow(opts.task_id);

  if (row.claimed_by !== null && row.claimed_by !== opts.agent && row.requested_by !== opts.agent) {
    throw new BusError(
      "TASK_FORBIDDEN",
      `task ${opts.task_id} is held by '${row.claimed_by}'; only the holder or requester can update it`,
    );
  }
  const promoting = opts.agent === LOCAL_GOAL_OPERATOR && row.state === "backlog" && opts.state === "open";
  if (!promoting && row.claimed_by === null && row.requested_by !== opts.agent && opts.state !== undefined) {
    throw new BusError(
      "TASK_FORBIDDEN",
      `task ${opts.task_id} is unclaimed; only the requester can change state until someone claims it`,
    );
  }

  const ts = now();
  const sets: string[] = ["updated_at = ?"];
  const params: unknown[] = [ts];
  const editsVerdict = opts.review_state !== undefined || opts.manager_reviewed !== undefined ||
    opts.reviewed_by !== undefined || opts.review_notes !== undefined;
  const editsPolicy = opts.review_required !== undefined || opts.independent_review !== undefined;
  for (const value of [opts.review_required, opts.independent_review, opts.manager_reviewed]) {
    if (value !== undefined && typeof value !== "boolean") throw new BusError("INVALID_INPUT", "Review flags must be boolean.");
  }
  const reviewRequired = opts.review_required ?? (row.review_required === 1);
  const independent = opts.independent_review ?? (row.independent_review === 1);
  const raisesIndependence = independent && row.independent_review !== 1;

  if (opts.state !== undefined) {
    const allowed = ALLOWED_TRANSITIONS[row.state];
    if (!allowed.includes(opts.state)) {
      throw new BusError(
        "TASK_INVALID_TRANSITION",
        `cannot transition task ${opts.task_id} from '${row.state}' to '${opts.state}'`,
      );
    }
    sets.push("state = ?");
    params.push(opts.state);

    if (opts.state === "open") {
      sets.push("claimed_by = NULL", "pending_assignee = NULL", "claimed_at = NULL");
    }
    if (opts.state === "backlog") {
      sets.push("claimed_by = NULL", "pending_assignee = NULL", "claimed_at = NULL", "phase = NULL");
    }
    if (TERMINAL_TASK_STATES.includes(opts.state)) {
      sets.push("finished_at = ?");
      params.push(ts);
    }
  }
  if (opts.blocked_reason === undefined && opts.state !== undefined && opts.state !== "blocked") {
    sets.push("blocked_reason = NULL"); // Answered blockers must not stay in reports as risks.
  }
  if (opts.blocked_reason !== undefined) {
    sets.push("blocked_reason = ?");
    params.push(opts.blocked_reason);
  }
  if (opts.blocked_on_task_id !== undefined) {
    if (opts.blocked_on_task_id !== null) {
      const exists = db
        .prepare("SELECT 1 FROM tasks WHERE id = ?")
        .get(opts.blocked_on_task_id);
      if (!exists) {
        throw new BusError(
          "TASK_NOT_FOUND",
          `blocked_on_task_id ${opts.blocked_on_task_id} does not exist`,
        );
      }
    }
    sets.push("blocked_on_task_id = ?");
    params.push(opts.blocked_on_task_id);
  }
  if (opts.result !== undefined) {
    sets.push("result = ?");
    params.push(opts.result);
  }
  if (opts.priority !== undefined) {
    if (!Number.isFinite(opts.priority)) {
      throw new BusError("INVALID_INPUT", "priority must be a number");
    }
    sets.push("priority = ?");
    params.push(opts.priority);
  }
  if (opts.milestone !== undefined) {
    validateMilestone(opts.milestone);
    sets.push("milestone = ?");
    params.push(opts.milestone);
  }
  if (opts.mode !== undefined) {
    validateTaskMode(opts.mode);
    sets.push("mode = ?");
    params.push(opts.mode);
  }
  if (opts.expected_output !== undefined) {
    sets.push("expected_output = ?");
    params.push(opts.expected_output);
  }
  if (opts.deadline_at !== undefined) {
    sets.push("deadline_at = ?");
    params.push(opts.deadline_at);
  }
  if (opts.checkin_at !== undefined) {
    sets.push("checkin_at = ?");
    params.push(opts.checkin_at);
  }
  if (opts.pull_request !== undefined) {
    if (row.claimed_by !== opts.agent) throw new BusError("INVALID_INPUT","Only the task holder can report its PR");
    sets.push("pull_request_json = ?");
    params.push(JSON.stringify({...prReport.parse(opts.pull_request),reported_by:opts.agent,reported_at:Date.now()}));
  }
  if (opts.final_answer !== undefined) {
    sets.push("final_answer = ?");
    params.push(opts.final_answer);
  }
  if (opts.manager_reviewed !== undefined) {
    sets.push("manager_reviewed = ?");
    params.push(opts.manager_reviewed ? 1 : 0);
  }
  if (opts.phase !== undefined) {
    sets.push("phase = ?");
    params.push(opts.phase);
  }
  if (opts.session_id !== undefined) {
    validateSessionId(opts.session_id);
    sets.push("session_id = ?");
    params.push(opts.session_id);
  }
  if (opts.file_scope !== undefined) {
    if (!opts.file_scope.every((value) => typeof value === "string")) {
      throw new BusError("INVALID_INPUT", "file_scope must be an array of strings");
    }
    sets.push("file_scope = ?");
    params.push(JSON.stringify(opts.file_scope));
  }
  if (opts.edit_scope !== undefined) {
    if (!opts.edit_scope.every((value) => typeof value === "string")) {
      throw new BusError("INVALID_INPUT", "edit_scope must be an array of strings");
    }
    if (opts.allow_conflicts !== true && (opts.mode ?? row.mode) !== "investigate_only" && (opts.mode ?? row.mode) !== "test_only") {
      assertNoScopeConflicts(opts.edit_scope, row.project, row.area, opts.task_id, row.team);
    }
    sets.push("edit_scope = ?");
    params.push(JSON.stringify(opts.edit_scope));
  } else if (opts.file_scope !== undefined && opts.allow_conflicts !== true && (opts.mode ?? row.mode) !== "investigate_only" && (opts.mode ?? row.mode) !== "test_only") {
    assertNoScopeConflicts(opts.file_scope, row.project, row.area, opts.task_id, row.team);
    sets.push("edit_scope = ?");
    params.push(JSON.stringify(opts.file_scope));
  }
  if (opts.read_scope !== undefined) {
    if (!opts.read_scope.every((value) => typeof value === "string")) {
      throw new BusError("INVALID_INPUT", "read_scope must be an array of strings");
    }
    sets.push("read_scope = ?");
    params.push(JSON.stringify(opts.read_scope));
  }
  if (opts.ack_required !== undefined) {
    sets.push("ack_required = ?");
    params.push(opts.ack_required ? 1 : 0);
  }
  if (opts.review_required !== undefined) {
    sets.push("review_required = ?");
    params.push(opts.review_required ? 1 : 0);
    if (!raisesIndependence && opts.review_required && row.review_state === "none" && opts.review_state === undefined) {
      sets.push("review_state = ?");
      params.push("pending");
    }
  }
  if (opts.independent_review !== undefined) {
    sets.push("independent_review = ?");
    params.push(opts.independent_review ? 1 : 0);
    if (raisesIndependence) {
      sets.push("review_state = ?", "reviewed_by = NULL", "review_notes = NULL", "manager_reviewed = 0");
      params.push(reviewRequired ? "pending" : "none");
    }
  }
  if (opts.review_state !== undefined) {
    validateReviewState(opts.review_state);
    sets.push("review_state = ?");
    params.push(opts.review_state);
  }
  if (opts.reviewed_by !== undefined) {
    if (opts.reviewed_by !== null) validateName(opts.reviewed_by);
    sets.push("reviewed_by = ?");
    params.push(opts.reviewed_by);
  }
  if (opts.review_notes !== undefined) {
    sets.push("review_notes = ?");
    params.push(opts.review_notes);
  }
  if (opts.changed_files !== undefined) {
    if (!opts.changed_files.every((value) => typeof value === "string")) {
      throw new BusError("INVALID_INPUT", "changed_files must be an array of strings");
    }
    const editScope = JSON.parse(row.edit_scope) as string[];
    const fallbackScope = JSON.parse(row.file_scope) as string[];
    const outside = filesOutsideScope(opts.changed_files, editScope.length > 0 ? editScope : fallbackScope);
    if (outside.length > 0 && opts.allow_conflicts !== true) {
      throw new BusError("TASK_SCOPE_CONFLICT", `changed_files outside file_scope: ${outside.join(", ")}`);
    }
    sets.push("changed_files = ?");
    params.push(JSON.stringify(opts.changed_files));
  }

  let revisedBrief: TaskBrief | null = null;
  if (opts.brief !== undefined) {
    const existing = readBrief(row);
    if (TERMINAL_TASK_STATES.includes(row.state)) throw new BusError("TASK_INVALID_TRANSITION", "A finished task keeps its brief. Create a follow-up task.");
    // The worker must not be able to rewrite what the user asked for.
    if (existing && row.requested_by !== opts.agent) throw new BusError("TASK_FORBIDDEN", "Only the requester can change an existing brief.");
    revisedBrief = { ...briefInput(taskBriefInput, opts.brief, "brief"), version: (existing?.version ?? 0) + 1, set_by: opts.agent, set_at: ts };
    sets.push("brief_json = ?");
    params.push(JSON.stringify(revisedBrief));
    if (row.review_state === "approved" && opts.review_state === undefined) sets.push("review_state = 'pending'", "manager_reviewed = 0");
  }
  if (opts.done_check !== undefined) {
    const brief = revisedBrief ?? readBrief(row);
    const checked = briefInput(doneCheckInput, opts.done_check, "done_check");
    if (!brief) throw new BusError("INVALID_INPUT", "done_check needs a task brief with done_when items.");
    if (row.claimed_by !== opts.agent) throw new BusError("TASK_FORBIDDEN", "Only the current holder can report done_check.");
    const unknown = checked.filter((entry) => entry.item > brief.done_when.length).map((entry) => entry.item);
    if (unknown.length) throw new BusError("INVALID_INPUT", `done_check item ${unknown.join(", ")} is not in done_when (1-${brief.done_when.length}).`);
    sets.push("brief_state_json = json_set(coalesce(brief_state_json, '{}'), '$.done_check', json(?))");
    params.push(JSON.stringify({ items: checked, by: opts.agent, at: ts, claimed_at: row.claimed_at, brief_version: brief.version }));
    if (row.review_state === "approved" && !revisedBrief && opts.review_state === undefined && proofChanged(row, checked)) sets.push("review_state = 'pending'", "manager_reviewed = 0");
  }

  if (sets.length === 1) {
    return toTask(row);
  }

  params.push(opts.task_id);
  const requireReview = () => {
    if (row.review_state !== "approved" || (opts.review_state !== undefined && opts.review_state !== "approved") || raisesIndependence)
      throw new BusError("TASK_REVIEW_REQUIRED", "Task requires approved review before completion.");
    if (independent) {
      const proof = scopedReviewApproval(row);
      if (!proof || proof.independent_review !== 1 || proof.reviewer !== row.reviewed_by ||
          proof.reviewer === row.claimed_by || proof.reviewer === row.pending_assignee)
        throw new BusError("TASK_REVIEW_REQUIRED", "Task requires a current independent submit_review before completion.");
    }
  };
  const write = () => {
    if (opts.state === "completed" || opts.review_state === "approved" || opts.manager_reviewed === true)
      assertApprovedPlanAcceptance(row.id);
    const enqueue = opts.state === "completed" && memoryMaintenanceEnabled();
    if (editsPolicy || editsVerdict || opts.state === "completed") {
      const current = getTaskRow(row.id);
      if (current.state !== row.state || current.claimed_by !== row.claimed_by || current.requested_by !== row.requested_by ||
          current.pending_assignee !== row.pending_assignee || current.independent_review !== row.independent_review ||
          current.reviewed_by !== row.reviewed_by ||
          current.review_state !== row.review_state || current.review_required !== row.review_required ||
          current.project !== row.project || current.area !== row.area || current.team !== row.team)
        throw new BusError("TASK_INVALID_TRANSITION", "Task changed before update; read it again.");
      if ((editsPolicy || editsVerdict) && opts.agent !== row.requested_by && opts.agent !== row.claimed_by)
        throw new BusError("TASK_FORBIDDEN", "Only the requester or holder can edit review settings.");
      if (opts.agent !== row.requested_by && ((row.independent_review === 1 && !independent) || (row.review_required === 1 && !reviewRequired)))
        throw new BusError("TASK_FORBIDDEN", "Only the requester can relax the task review policy.");
      if (editsVerdict && (row.independent_review === 1 || independent))
        throw new BusError("TASK_FORBIDDEN", "Use submit_review for independent review verdicts and attribution.");
      if ((opts.reviewed_by != null && opts.reviewed_by !== opts.agent) ||
          (editsVerdict && row.reviewed_by !== null && row.reviewed_by !== opts.agent))
        throw new BusError("TASK_FORBIDDEN", "Generic review edits cannot be attributed to another agent.");
      if (opts.state === "completed" && reviewRequired && !readBrief(row)) requireReview();
    }
    try {
      db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      // Check the row as it will be saved; throwing here rolls the update back.
      if (revisedBrief && row.review_state === "approved") db.prepare("DELETE FROM task_review_approvals WHERE task_id=?").run(row.id);
      if (opts.state === "working" || opts.state === "completed") assertBriefReady(getTaskRow(row.id), opts.state);
      if (opts.state === "completed" && reviewRequired && readBrief(row)) requireReview(); // After the steps the holder can do alone.
      if (enqueue) enqueueMemoryMilestone(row.id, opts.agent, "completed", ts);
    }
    catch (err) {
      if (opts.state === "completed" && err instanceof Error && "code" in err &&
          err.code === "SQLITE_CONSTRAINT_TRIGGER" && err.message.startsWith("ATTEMPT_NOT_READY:")) {
        throw new BusError("ATTEMPT_NOT_READY", "ATTEMPT_NOT_READY: inspect work_attempts for this task. Completion requires a successful current-holder attempt and no unresolved or queued work.");
      }
      throw err;
    }
  };
  if (opts.state === "completed" || opts.review_state === "approved" || opts.manager_reviewed === true) guardedQuestionWrite(row.id, write);
  else if (editsPolicy || editsVerdict || opts.brief !== undefined || opts.state === "working") db.transaction(write).immediate();
  else write();
  const task = toTask(getTaskRow(opts.task_id));
  if (revisedBrief && task.claimed_by && task.claimed_by !== opts.agent) {
    assignmentNotice(task, task.claimed_by, `The brief for task #${task.id} changed (version ${revisedBrief.version}). Read it and confirm again with acknowledge_task and understanding before you continue.\n\n${briefText(revisedBrief)}`);
  }
  if (opts.state !== undefined && task.requested_by !== opts.agent && ["working", "blocked", "completed", "failed"].includes(opts.state)) {
    notifyTaskRequester(task, opts.agent, `task #${task.id} ${opts.state}: ${task.title}${opts.final_answer ? ` - ${opts.final_answer}` : opts.result ? ` - ${opts.result}` : ""}`);
  }
  hook(`task.${task.state}`, task);
  return task;
}

function assertBriefReady(row: TaskRow, state: "working" | "completed"): void {
  const block = briefBlock(row, state, () => getDb().prepare("SELECT id, task_id, command, status, cwd FROM test_results WHERE task_id = ?")
    .all(row.id) as Pick<TestResultRow, "id" | "task_id" | "command" | "status" | "cwd">[]);
  if (block) throw new BusError(block.code, block.message);
}

export interface ReleaseTaskOptions {
  agent: string;
  task_id: number;
}

export function releaseTask(opts: ReleaseTaskOptions): Task {
  validateName(opts.agent);
  requireAgent(opts.agent);
  heartbeat(opts.agent);

  const db = getDb();
  const row = getTaskRow(opts.task_id);

  if (row.claimed_by !== opts.agent && row.requested_by !== opts.agent) {
    throw new BusError(
      "TASK_FORBIDDEN",
      `task ${opts.task_id} is held by '${row.claimed_by}'; only the holder or requester can release it`,
    );
  }
  if (TERMINAL_TASK_STATES.includes(row.state)) {
    throw new BusError(
      "TASK_INVALID_TRANSITION",
      `task ${opts.task_id} is already in terminal state '${row.state}'`,
    );
  }

  const ts = now();
  db.prepare(
    `UPDATE tasks
       SET state = 'open', claimed_by = NULL, pending_assignee = NULL, claimed_at = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(ts, opts.task_id);

  return toTask(getTaskRow(opts.task_id));
}

export interface RemoveAgentOptions {
  name: string;
  release_tasks?: boolean;
  force?: boolean;
}

export interface RemoveAgentResult {
  removed_agent: Agent;
  active_tasks: number[];
  released_tasks: number[];
  subscriptions_deleted: number;
  preserved_history: true;
}

export interface DeleteTeamOptions {
  team: string;
  project?: string;
  area?: string;
  release_tasks?: boolean;
  force?: boolean;
}

export interface DeleteTeamResult {
  team: string;
  project: string | null;
  area: string | null;
  removed_agents: string[];
  active_tasks: number[];
  released_tasks: number[];
  unscoped: Record<"messages" | "tasks" | "task_events" | "test_results" | "decisions" | "memories", number>;
  preserved_history: true;
}

function activeTaskRowsForAgent(agent: string): TaskRow[] {
  return getDb()
    .prepare(
      `SELECT * FROM tasks
       WHERE claimed_by = ?
         AND state IN (${ACTIVE_TASK_STATES.map(() => "?").join(",")})
       ORDER BY id ASC`,
    )
    .all(agent, ...ACTIVE_TASK_STATES) as TaskRow[];
}

function releaseTaskRows(rows: TaskRow[], byAgent?: string): number[] {
  if (rows.length === 0) return [];
  const db = getDb();
  const ts = now();
  const update = db.prepare(
    `UPDATE tasks
       SET state = 'open',
           claimed_by = NULL,
           pending_assignee = NULL,
           claimed_at = NULL,
           phase = NULL,
           updated_at = ?
     WHERE id = ?`,
  );
  const insertEvent = db.prepare(
    `INSERT INTO task_events (task_id, by_agent, event_type, message, phase, metadata, project, area, team, created_at)
     VALUES (?, ?, 'note', ?, NULL, ?, ?, ?, ?, ?)`,
  );
  for (const row of rows) {
    const eventAgent = byAgent ?? row.claimed_by ?? row.requested_by;
    update.run(ts, row.id);
    insertEvent.run(
      row.id,
      eventAgent,
      `released by cleanup; previous holder was ${row.claimed_by ?? "none"}`,
      JSON.stringify({ cleanup: true, previous_holder: row.claimed_by }),
      row.project,
      row.area,
      row.team,
      ts,
    );
  }
  return rows.map((row) => row.id);
}

export function removeAgent(opts: RemoveAgentOptions): RemoveAgentResult {
  validateName(opts.name);
  const removedAgent = requireAgent(opts.name);
  const activeTasks = activeTaskRowsForAgent(opts.name);
  if (activeTasks.length > 0 && opts.release_tasks !== true && opts.force !== true) {
    throw new BusError(
      "AGENT_HAS_ACTIVE_TASKS",
      `agent '${opts.name}' holds active tasks: ${activeTasks.map((task) => `#${task.id}`).join(", ")}; pass release_tasks:true to reopen them`,
    );
  }

  const releasedTasks = releaseTaskRows(activeTasks, opts.name);
  const db = getDb();
  const subscriptionsDeleted = (db
    .prepare("SELECT COUNT(*) AS c FROM subscriptions WHERE agent = ?")
    .get(opts.name) as { c: number }).c;
  db.prepare("DELETE FROM subscriptions WHERE agent = ?").run(opts.name);
  db.prepare(
    `UPDATE agents
       SET paused = 1,
           status = 'sleeping',
           project = NULL,
           area = NULL,
           team = NULL,
           session_id = NULL,
           removed_at = ?
     WHERE name = ?`,
  ).run(now(), opts.name);

  return {
    removed_agent: removedAgent,
    active_tasks: activeTasks.map((task) => task.id),
    released_tasks: releasedTasks,
    subscriptions_deleted: subscriptionsDeleted,
    preserved_history: true,
  };
}

function teamScopeWhere(opts: DeleteTeamOptions): { where: string; params: unknown[] } {
  validateTeam(opts.team);
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) validateProject(opts.project);
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) validateArea(opts.area);
  const where = ["team = ?"];
  const params: unknown[] = [opts.team];
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    where.push("project = ?");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    where.push("area = ?");
    params.push(opts.area);
  }
  return { where: where.join(" AND "), params };
}

export function deleteTeam(opts: DeleteTeamOptions): DeleteTeamResult {
  return getDb().transaction(() => deleteTeamInternal(opts)).immediate();
}

function deleteTeamInternal(opts: DeleteTeamOptions): DeleteTeamResult {
  const db = getDb();
  const scope = teamScopeWhere(opts);
  const tables = ["agents", "messages", "tasks", "task_events", "test_results", "decisions", "memories"] as const;
  const existing = tables.reduce((count, table) => {
    const agentLiveFilter = table === "agents" ? " AND removed_at IS NULL" : "";
    const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${scope.where}${agentLiveFilter}`).get(...scope.params) as { c: number };
    return count + row.c;
  }, 0);
  if (existing === 0) {
    throw new BusError("TEAM_NOT_FOUND", `team '${opts.team}' was not found in the requested scope`);
  }

  const activeTasks = db
    .prepare(
      `SELECT * FROM tasks
       WHERE ${scope.where}
         AND state IN (${ACTIVE_TASK_STATES.map(() => "?").join(",")})
       ORDER BY id ASC`,
    )
    .all(...scope.params, ...ACTIVE_TASK_STATES) as TaskRow[];
  if (activeTasks.length > 0 && opts.release_tasks !== true && opts.force !== true) {
    throw new BusError(
      "TEAM_HAS_ACTIVE_TASKS",
      `team '${opts.team}' has active tasks: ${activeTasks.map((task) => `#${task.id}`).join(", ")}; pass release_tasks:true to reopen them`,
    );
  }

  const partial = opts.area !== undefined && opts.area !== AREA_WILDCARD;
  const projects = partial ? db.prepare(`SELECT project FROM tasks WHERE ${scope.where}
    UNION SELECT project FROM agents WHERE ${scope.where} AND removed_at IS NULL`)
    .pluck().all(...scope.params, ...scope.params) : [];
  const releasedTasks = releaseTaskRows(activeTasks);
  const removedAgents = (db
    .prepare(`SELECT name FROM agents WHERE ${scope.where} AND removed_at IS NULL ORDER BY name ASC`)
    .all(...scope.params) as { name: string }[]).map((row) => row.name);
  for (const agent of removedAgents) {
    db.prepare("DELETE FROM subscriptions WHERE agent = ?").run(agent);
  }
  db.prepare(
    `UPDATE agents
       SET paused = 1,
           status = 'sleeping',
           project = NULL,
           area = NULL,
           team = NULL,
           session_id = NULL,
           removed_at = ?
     WHERE ${scope.where} AND removed_at IS NULL`,
  ).run(now(), ...scope.params);

  // Team names can be reused. Retain audit history under an invalid scope name.
  const retired = ":retired:" + randomUUID();
  const teamScope = teamScopeWhere({ team: opts.team, project: opts.project });
  const affected = partial
    ? ` AND project IN (SELECT value FROM json_each(?))
        AND project NOT IN (SELECT project FROM agents WHERE team=? AND project IS NOT NULL AND removed_at IS NULL)`
    : "";
  const args = partial ? [...teamScope.params, JSON.stringify(projects), opts.team] : teamScope.params;
  for (const table of ["autonomy_groups", "autonomy_signals", "autonomy_receipts", "autonomy_lessons"]) {
    db.prepare(`UPDATE ${table} SET team=? WHERE ${teamScope.where}${affected}`).run(retired, ...args);
  }
  db.prepare(`UPDATE autonomy_policy SET level=0, coordinator=NULL WHERE ${teamScope.where}${affected}`).run(...args);

  const unscoped = {
    messages: db.prepare(`UPDATE messages SET team = NULL WHERE ${scope.where}`).run(...scope.params).changes,
    tasks: db.prepare(`UPDATE tasks SET team = NULL WHERE ${scope.where}`).run(...scope.params).changes,
    task_events: db.prepare(`UPDATE task_events SET team = NULL WHERE ${scope.where}`).run(...scope.params).changes,
    test_results: db.prepare(`UPDATE test_results SET team = NULL WHERE ${scope.where}`).run(...scope.params).changes,
    decisions: db.prepare(`UPDATE decisions SET team = NULL WHERE ${scope.where}`).run(...scope.params).changes,
    memories: db.prepare(`UPDATE memories SET team = NULL WHERE ${scope.where}`).run(...scope.params).changes,
  };

  return {
    team: opts.team,
    project: opts.project === PROJECT_WILDCARD ? null : (opts.project ?? null),
    area: opts.area === AREA_WILDCARD ? null : (opts.area ?? null),
    removed_agents: removedAgents,
    active_tasks: activeTasks.map((task) => task.id),
    released_tasks: releasedTasks,
    unscoped,
    preserved_history: true,
  };
}

export interface ListTasksOptions {
  state?: TaskState | TaskState[];
  milestone?: string;
  claimed_by?: string;
  requested_by?: string;
  thread_id?: string;
  include_terminal?: boolean;
  limit?: number;
  project?: string;
  area?: string;
  team?: string;
  required_capability?: string;
  mode?: TaskMode;
  manager_reviewed?: boolean;
}

export function listTasks(opts: ListTasksOptions = {}): Task[] {
  return queryTasks(opts, false);
}

// Bound each dashboard queue independently. A long history must not crowd out new work.
export function dashboardTasks(scope: Pick<ListTasksOptions, "project" | "area" | "team">): Task[] {
  return [
    ...queryTasks({ ...scope, state: ["open", "claimed", "working", "blocked"], limit: 500 }, true),
    ...queryTasks({ ...scope, state: "backlog", limit: 500 }, true),
    ...queryTasks({ ...scope, state: ["completed", "failed", "canceled"], limit: 120 }, true),
  ];
}

function queryTasks(opts: ListTasksOptions, recent: boolean): Task[] {
  const db = getDb();
  const where: string[] = [];
  const params: unknown[] = [];

  if (opts.state !== undefined) {
    const states = Array.isArray(opts.state) ? opts.state : [opts.state];
    if (states.length === 0) return [];
    where.push(`state IN (${states.map(() => "?").join(",")})`);
    params.push(...states);
  } else if (opts.include_terminal !== true) {
    where.push(`state NOT IN ('completed','failed','canceled')`);
  }
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    validateProject(opts.project);
    // Scoped: only this project. NULL tasks are hidden until project='*'.
    where.push("project = ?");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    validateArea(opts.area);
    // Scoped: only this area. NULL-area tasks are hidden until area='*'.
    where.push("area = ?");
    params.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    validateTeam(opts.team);
    where.push("team = ?");
    params.push(opts.team);
  }
  if (opts.required_capability !== undefined) {
    where.push("required_capability = ?");
    params.push(opts.required_capability);
  }
  if (opts.mode !== undefined) {
    validateTaskMode(opts.mode);
    where.push("mode = ?");
    params.push(opts.mode);
  }
  if (opts.milestone !== undefined) {
    validateMilestone(opts.milestone);
    where.push("milestone = ?");
    params.push(opts.milestone);
  }
  if (opts.manager_reviewed !== undefined) {
    where.push("manager_reviewed = ?");
    params.push(opts.manager_reviewed ? 1 : 0);
  }
  if (opts.claimed_by !== undefined) {
    where.push("claimed_by = ?");
    params.push(opts.claimed_by);
  }
  if (opts.requested_by !== undefined) {
    where.push("requested_by = ?");
    params.push(opts.requested_by);
  }
  if (opts.thread_id !== undefined) {
    where.push("thread_id = ?");
    params.push(opts.thread_id);
  }

  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const sql = `SELECT * FROM tasks${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
                ORDER BY ${recent ? "updated_at DESC, id DESC" : "priority DESC, created_at ASC"}
                LIMIT ?`;
  const rows = db.prepare(sql).all(...params, limit) as TaskRow[];
  const seen = lastSeenMap();
  return rows.map((r) => toTask(r, seen));
}

/** Exact project/team task listing (null team means IS NULL), newest first, plus any required IDs in that scope. */
export function listTasksInExactScope(project: string, team: string | null, limit = 100, includeIds: number[] = []): { tasks: Task[]; total: number } {
  validateProject(project); if (team !== null) validateTeam(team);
  const db = getDb(), seen = lastSeenMap(), bounded = Math.min(Math.max(Math.trunc(limit), 1), 500);
  const rows = db.prepare("SELECT * FROM tasks WHERE project = ? AND team IS ? ORDER BY id DESC LIMIT ?").all(project, team, bounded) as TaskRow[];
  const present = new Set(rows.map(row => row.id));
  const extra = [...new Set(includeIds)].filter(id => Number.isSafeInteger(id) && id > 0 && !present.has(id)).slice(0, 25);
  const required = extra.length ? db.prepare(`SELECT * FROM tasks WHERE project = ? AND team IS ? AND id IN (${extra.map(() => "?").join(",")}) ORDER BY id DESC`)
    .all(project, team, ...extra) as TaskRow[] : [];
  const total = (db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE project = ? AND team IS ?").get(project, team) as { n: number }).n;
  return { tasks: [...required, ...rows].map(row => toTask(row, seen)), total };
}

export interface AssignTaskOptions {
  task_id: number;
  to_agent: string;
  allow_conflicts?: boolean;
  allow_pending_agent?: boolean;
}

export function assignTask(opts: AssignTaskOptions): Task {
  return assignTaskInternal(opts);
}

function assignTaskInternal(opts: AssignTaskOptions, operatorHook?: typeof runLocalHook): Task {
  validateName(opts.to_agent);
  let agent: Agent | null = null;
  try {
    agent = requireAgent(opts.to_agent);
  } catch (error) {
    if (!(error instanceof BusError) || error.code !== "UNKNOWN_AGENT" || opts.allow_pending_agent !== true) throw error;
  }
  const row = getTaskRow(opts.task_id);
  if (row.state !== "open" || row.claimed_by !== null) {
    throw new BusError("TASK_NOT_CLAIMABLE", `task ${opts.task_id} is in state '${row.state}'`);
  }
  if (agent !== null && row.required_capability !== null && !agent.capabilities.includes(row.required_capability)) {
    throw new BusError("TASK_FORBIDDEN", `agent '${opts.to_agent}' lacks capability '${row.required_capability}'`);
  }
  const rowScope = JSON.parse(row.edit_scope) as string[];
  if (opts.allow_conflicts !== true && (row.mode === "edit_files" || row.mode === "propose_patch")) {
    assertNoScopeConflicts(rowScope, row.project, row.area, opts.task_id, row.team);
  }
  const ts = now();
  if (agent === null) {
    getDb()
      .prepare(
        `UPDATE tasks
           SET pending_assignee = ?, updated_at = ?
         WHERE id = ? AND state = 'open' AND claimed_by IS NULL`,
      )
      .run(opts.to_agent, ts, opts.task_id);
    const task = toTask(getTaskRow(opts.task_id));
    runLocalHook("task.assigned_pending", task);
    return task;
  }
  getDb()
    .prepare(
      `UPDATE tasks
         SET state = 'claimed', claimed_by = ?, pending_assignee = NULL, claimed_at = ?, updated_at = ?, blocked_reason = NULL, ${REOPEN_REVIEW}
       WHERE id = ? AND state = 'open' AND claimed_by IS NULL`,
    )
    .run(opts.to_agent, ts, ts, opts.task_id);
  if (!operatorHook) heartbeat(opts.to_agent);
  const task = toTask(getTaskRow(opts.task_id));
  assignmentNotice(task, opts.to_agent, `assigned task #${task.id}: ${task.title}. Please acknowledge with acknowledge_task.` +
    (task.brief ? `${task.brief_state?.needs_understanding ? " Include understanding: what the user wants and what you will do." : ""}\n\n${briefText(task.brief)}` : "") + (task.mode === "edit_files" ? "\n\n"+prWorkflow : ""), operatorHook);
  (operatorHook ?? runLocalHook)("task.claimed", task);
  return task;
}

function assignmentNotice(task: Task | TaskRow, to: string, content: string, operatorHook?: typeof runLocalHook) {
  if (!operatorHook && task.requested_by !== LOCAL_GOAL_OPERATOR) {
    return sendInternal({ from: task.requested_by, to, content, thread_id: task.thread_id }, true);
  }
  // A non-UI assignment of a human-created task is not a human-authored message.
  const from = operatorHook ? LOCAL_GOAL_OPERATOR : "system:assignment";
  return insertMessage({ from, to, content }, task.thread_id, task.project, task.area, task.team, undefined, operatorHook, true);
}

export const HUMAN_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const HUMAN_ATTACHMENT_COUNT = 4;
const humanName = z.string().min(1).max(64).regex(/^[a-zA-Z0-9_.-]+$/);
const humanId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const humanText = z.string().max(50000).refine(s => !s.includes("\0"));
const humanScope = z.object({
  project: humanName.nullable(), team: humanName.nullable(),
  request_id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/),
});
const localFiles = z.array(z.object({
    name: z.string().trim().min(1).max(180)
      .refine(s => !/[\/\\:\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s) && !/^\.+$/.test(s) && Buffer.byteLength(s) <= 240),
    data_base64: z.string().min(1),
  }).strict()).max(HUMAN_ATTACHMENT_COUNT);
const humanSend = humanScope.extend({
  content: humanText, to: z.array(humanName).max(100).default([]),
  broadcast: z.boolean().default(false), reply_to: humanId.optional(),
  attachments: localFiles.default([]),
}).strict();
const humanTask = humanScope.extend({
  source_message_id: humanId.optional(),
  title: z.string().trim().min(1).max(200).refine(s => !s.includes("\0")),
  description: humanText.optional(), priority: z.number().int().min(-2147483648).max(2147483647).default(0),
  state: z.enum(["backlog","open"]).default("open"), assignee: humanName.optional(),
}).strict();
const humanAction = z.discriminatedUnion("action", [
  z.object({action: z.literal("send"), input: humanSend}),
  z.object({action: z.literal("tasks"), input: humanTask}),
  z.object({action: z.literal("assign"), input: humanScope.extend({task_id: humanId, assignee: humanName}).strict()}),
  z.object({action: z.literal("promote"), input: humanScope.extend({task_id: humanId}).strict()}),
]);
type HumanScope = z.infer<typeof humanScope>;
type HumanWrite = z.infer<typeof humanAction>;

function exactHumanScope<T extends Pick<Agent, "project"|"team">>(scope: Pick<HumanScope,"project"|"team">, row: T): T {
  if (row.project !== scope.project || row.team !== scope.team)
    throw new BusError("INVALID_INPUT", "The target is outside the selected project and team.");
  return row;
}

function attachmentLookup() {
  return getDb().prepare('SELECT a.id,a.name,length(a.bytes) AS size FROM local_message_attachments m ' +
    'JOIN local_attachments a ON a.id=m.attachment_id WHERE m.message_id=? ORDER BY m.rowid');
}
const attachmentLookups = new WeakMap<ReturnType<typeof getDb>, ReturnType<typeof attachmentLookup>>();
function messageAttachments(id: number): LocalAttachment[] {
  const db = getDb();
  let lookup = attachmentLookups.get(db);
  if (!lookup) { lookup = attachmentLookup(); attachmentLookups.set(db,lookup); }
  const rows = lookup.all(id) as Omit<LocalAttachment,"url">[];
  return rows.map(file => ({ ...file, url: "/api/human/attachments/" + file.id }));
}

export function readLocalAttachment(id: string) {
  return getDb().prepare("SELECT name,bytes FROM local_attachments WHERE id=?").get(id) as
    {name:string; bytes:Buffer} | undefined;
}

export function readMessageFile(id: string, offset = 0) {
  const file = readLocalAttachment(id);
  if (!file || !Number.isSafeInteger(offset) || offset < 0 || offset >= file.bytes.length)
    throw new BusError("INVALID_INPUT", "Unknown attachment or invalid byte offset.");
  const end = Math.min(file.bytes.length,offset + 256 * 1024);
  return {id,name:file.name,size:file.bytes.length,offset,next_offset:end < file.bytes.length ? end : null,
    content_base64:file.bytes.subarray(offset,end).toString("base64")};
}

function storeFiles(files: z.infer<typeof localFiles>, limit: number) {
  let total = 0;
  return files.map(({name,data_base64}) => {
    if (data_base64.length > Math.ceil((limit-total)/3)*4)
      throw new BusError("INVALID_INPUT", "Attachments exceed the file limit.");
    const bytes = Buffer.from(data_base64, "base64");
    total += bytes.length;
    if (total > limit || !bytes.length || bytes.toString("base64") !== data_base64)
      throw new BusError("INVALID_INPUT", "Expected nonempty base64 file data within the file limit.");
    const id = randomUUID();
    getDb().prepare("INSERT INTO local_attachments(id,name,bytes) VALUES(?,?,?)").run(id, name, bytes);
    return id;
  });
}

function attachFiles(message: Message, ids: string[]) {
  for (const id of ids)
    getDb().prepare("INSERT INTO local_message_attachments(message_id,attachment_id) VALUES(?,?)").run(message.id,id);
  if (ids.length) message.attachments = messageAttachments(message.id);
}

function sendAsHuman(s: z.infer<typeof humanSend>, hook: typeof runLocalHook): Message[] {
  const db = getDb();
  const parent = s.reply_to === undefined ? null : exactHumanScope(s, getMessageRow(s.reply_to));
  if (parent && !parent.thread_id) throw new BusError("INVALID_INPUT", "Reply target has no thread.");
  const recipients = new Set(s.to);
  for (const match of s.content.matchAll(/(?:^|[\s([{,])@([a-zA-Z0-9_.-]+)/g)) {
    const name = match[1]!.replace(/\.+$/, "");
    validateName(name);
    recipients.add(name);
  }
  if (s.broadcast) {
    const rows = db.prepare("SELECT name FROM agents WHERE project IS ? AND team IS ? AND removed_at IS NULL ORDER BY name LIMIT 101")
      .all(s.project, s.team) as {name:string}[];
    for (const row of rows) recipients.add(row.name);
  }
  if (parent && !s.to.length && !s.broadcast)
    recipients.add(parent.from_agent === LOCAL_GOAL_OPERATOR ? parent.to_agent : parent.from_agent);
  if (!recipients.size || recipients.size > 100) throw new BusError("INVALID_INPUT", "Select 1-100 recipients.");
  if (!s.content.trim() && !s.attachments.length) throw new BusError("INVALID_INPUT", "Enter a message or attach a file.");
  for (const name of recipients) exactHumanScope(s, requireAgent(name));

  const attachments = storeFiles(s.attachments,HUMAN_ATTACHMENT_BYTES);
  const thread = parent?.thread_id ?? newThreadId();
  return [...recipients].map(to => {
    // A dashboard comment must not resolve an ask addressed to another agent.
    const message = insertMessage({
      from: LOCAL_GOAL_OPERATOR, to, content: s.content, reply_to: parent?.id,
      kind: parent && parent.kind !== "ask" ? "reply" : "msg",
    }, thread, s.project, parent?.area ?? null, s.team, undefined, hook);
    attachFiles(message,attachments);
    return message;
  });
}

function taskAsHuman(command: Exclude<HumanWrite,{action:"send"}>, hook: typeof runLocalHook) {
  let task: Task;
  if (command.action === "tasks") {
    const s = command.input;
    if (s.assignee && s.state === "backlog") throw new BusError("INVALID_INPUT", "Promote a backlog task before assigning it.");
    const source = s.source_message_id ? exactHumanScope(s, getMessageRow(s.source_message_id)) : null;
    task = insertTask({requested_by: LOCAL_GOAL_OPERATOR, title:s.title, description:s.description, state:s.state, priority:s.priority,
      thread_id:source?.thread_id ?? undefined},
      {project:s.project, team:s.team, area:source?.area ?? null, session_id:null}, hook);
  } else {
    task = exactHumanScope(command.input, getTask(command.input.task_id));
    if (task.pending_assignee !== null || task.claimed_by !== null)
      throw new BusError("TASK_NOT_CLAIMABLE", "Task is already reserved or claimed.");
    if (command.action === "promote") {
      if (task.state !== "backlog") throw new BusError("TASK_INVALID_TRANSITION", "Only backlog tasks can be promoted.");
      task = updateTaskInternal({task_id:task.id, agent:LOCAL_GOAL_OPERATOR, state:"open"}, hook);
    }
  }
  const assignee = command.action === "promote" ? undefined : command.input.assignee;
  if (assignee) {
    const peer = exactHumanScope(command.input, requireAgent(assignee));
    if (peer.paused || (task.area && task.area !== peer.area) || (task.required_capability && !peer.capabilities.includes(task.required_capability)))
      throw new BusError("INVALID_INPUT", "Select an available agent with the required capability in this area.");
    if (!readyTaskIds([task]).has(task.id))
      throw new BusError("TASK_NOT_CLAIMABLE", "This task is no longer ready. Refresh the board.");
    task = assignTaskInternal({task_id:task.id, to_agent:assignee}, hook);
  }
  const message = command.action === "promote" ? "Promoted from backlog." :
    assignee ? "Assigned to " + assignee + "." : "Created task.";
  const source = command.action === "tasks" ? command.input.source_message_id : undefined;
  insertTaskEvent({task_id:task.id, by_agent:LOCAL_GOAL_OPERATOR, message,
    metadata:source ? {source_message_id:source} : {}});
  return task;
}

// Local UI only. Receipts contain IDs, not copies of message content or attachments.
type AutonomyScope = {project:string; team?:string};
type AutonomyReceipt = z.infer<typeof verificationReceipt> & {created_at:number};
function autonomyPolicy({project,team}:AutonomyScope) {
  return (getDb().prepare("SELECT level,coordinator FROM autonomy_policy WHERE project=? AND team=?")
    .get(project,team??"") as {level:number;coordinator:string|null}|undefined) ?? {level:1,coordinator:null};
}

function recentChecks({project,team}:AutonomyScope) {
  const rows = getDb().prepare(`SELECT * FROM autonomy_receipts WHERE project=? AND team=? ORDER BY id DESC LIMIT 100`)
    .all(project,team??"") as AutonomyReceipt[];
  return rows.map(row=>({...row,passed:Boolean(row.passed)}));
}

export function assertVerificationScope(input:AutonomyScope & {task_id:number}) {
  const task=getTask(input.task_id);
  if(task.project!==input.project || task.team!==(input.team??null) || !canAct(autonomyPolicy(input).level,"verify"))
    throw new BusError("TASK_FORBIDDEN","Verification requires level 3 or higher and a task in this exact project and team.");
}

// Only the trusted CLI runner calls this, never MCP or the browser write endpoint.
export function recordVerification(raw:unknown) {
  const r=verificationReceipt.parse(raw);
  const db=getDb(), team=r.team??"";
  db.transaction(()=>{
    assertVerificationScope(r);
    const firstFailure = !r.passed && !db.prepare(`SELECT 1 FROM autonomy_receipts
      WHERE project=? AND team=? AND recipe=? AND task_id=? AND revision=? AND passed=0`)
      .get(r.project,team,r.recipe,r.task_id,r.revision);
    const receipt=db.prepare(`INSERT INTO autonomy_receipts(project,team,task_id,revision,recipe,digest,passed,duration_ms,summary,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(r.project,team,r.task_id,r.revision,r.recipe,r.digest,+r.passed,r.duration_ms,r.summary,now());
    if(!firstFailure)return;
    const failures=db.prepare(`SELECT task_id,revision,recipe,min(created_at) created_at FROM autonomy_receipts
      WHERE project=? AND team=? AND recipe=? AND passed=0 GROUP BY task_id,revision`)
      .all(r.project,team,r.recipe) as Pick<AutonomyReceipt,"task_id"|"revision"|"recipe"|"created_at">[];
    for(const item of recurringFailures(failures.map(f=>({...f,passed:false})))) {
      // A new failure invalidates an open review; replaying a receipt must not.
      db.prepare(`INSERT INTO autonomy_lessons(id,project,team,recipe,title,count) VALUES (?,?,?,?,?,?)
        ON CONFLICT(project,team,recipe) DO UPDATE SET id=excluded.id,count=excluded.count
        WHERE status='pending'`).run(receipt.lastInsertRowid,r.project,team,item.key,item.title,item.count);
    }
  }).immediate();
}

const escalationKey = (id:number, updated:number) => "autonomy-"+id+"-"+updated;

function autonomyAttention(scope:AutonomyScope, peers:AgentDirectoryEntry[], at:number):TaskAttention[] {
  const db=getDb(), team=scope.team??null;
  const rows=db.prepare(`SELECT t.id,t.state,t.claimed_by,t.pending_assignee,t.updated_at,t.area,
    t.required_capability,t.mode,t.edit_scope,t.blocked_reason,
    NOT (${pickupDependencies}) AS dependency,
    EXISTS(SELECT 1 FROM task_edit_bindings WHERE task_id=t.id) OR
    EXISTS(SELECT 1 FROM execution_attempts WHERE task_id=t.id AND state IN ('running','needs_reconciliation')) OR
    EXISTS(SELECT 1 FROM execution_work_events WHERE task_id=t.id AND state IN ('claimed','needs_reconciliation')) AS guarded,
    (SELECT q.id FROM owner_questions q WHERE q.task_id=t.id AND q.project=t.project AND q.team IS t.team
      AND q.area IS t.area AND q.requested_by=? AND q.key='autonomy-'||t.id||'-'||t.updated_at) question_id
    FROM tasks t WHERE t.project=? AND t.team IS ? AND t.state IN ('open','claimed','working','blocked')
    ORDER BY t.priority DESC,t.id`).all(LOCAL_GOAL_OPERATOR,scope.project,team) as
    (Pick<TaskRow,"id"|"state"|"claimed_by"|"pending_assignee"|"updated_at"|"area"|"required_capability"|
      "mode"|"edit_scope"|"blocked_reason"> & {dependency:number;guarded:number;question_id:number|null})[];
  if(!rows.length)return [];
  const questions=new Set(unresolvedTaskQuestions(rows.map(t=>t.id),-1).map(q=>q.task_id));
  // Agent names are global: a commitment outside the current board still occupies the agent.
  const busy=new Set(db.prepare(`SELECT pending_assignee FROM tasks WHERE pending_assignee IS NOT NULL
      AND state NOT IN ('completed','failed','canceled')
    UNION SELECT by_agent FROM edit_reservations WHERE released_at IS NULL AND expires_at>?
    UNION SELECT agent FROM execution_attempts WHERE state IN ('running','needs_reconciliation')`).pluck().all(at) as string[]);
  for(const peer of peers)if(peer.active_task_id!==null)busy.add(peer.name);
  const reservations=db.prepare(`SELECT task_id,paths FROM edit_reservations
    WHERE project=? AND team=? AND released_at IS NULL AND expires_at>?`).all(scope.project,team??"",at) as
    {task_id:number|null;paths:string}[];
  const reserved=new Set(reservations.map(r=>r.task_id));
  const paths=reservations.flatMap(r=>JSON.parse(r.paths) as string[]);
  const edits=rows.filter(t=>t.edit_scope!=="[]" && (t.mode==="edit_files" || t.mode==="propose_patch"))
    .map(t=>({...t,paths:JSON.parse(t.edit_scope) as string[]}));
  const conflicts=new Set<number>();
  for(const t of edits) {
    if(t.paths.some(p=>paths.some(other=>scopesOverlap(p,other))))reserved.add(t.id);
    if(edits.some(other=>other.id!==t.id && other.state!=="open" && other.area===t.area &&
      t.paths.some(p=>other.paths.some(q=>scopesOverlap(p,q))))) conflicts.add(t.id);
  }
  const attention:TaskAttention[]=[];
  for(const t of rows){
    const owner=t.claimed_by??t.pending_assignee;
    const item={task_id:t.id,owner,updated_at:t.updated_at,question_id:t.question_id,agent:null};
    if(conflicts.has(t.id)){
      attention.push({...item,kind:"conflict",reason:"Edit scope overlaps another active task in this area."});
    } else if(t.state==="blocked" || t.blocked_reason!==null || t.dependency || questions.has(t.id)){
      attention.push({...item,kind:"blocked",reason:t.blocked_reason?.slice(0,300) ||
        (questions.has(t.id)?"An owner decision is required.":"Task is blocked or awaiting a dependency.")});
    } else if(t.claimed_by && !t.pending_assignee && (t.state==="claimed" || t.state==="working")){
      const holder=peers.find(p=>p.name===t.claimed_by && p.area===t.area);
      if(!holder || holder.listening || !stalled(t.updated_at,holder.last_seen,at))continue;
      const guarded=t.guarded || reserved.has(t.id);
      const agent=guarded ? null : replacement(peers,busy,t.area,t.required_capability,t.claimed_by,at);
      attention.push({...item,kind:"stalled",agent,reason:guarded ?
        "Inactive for 30 minutes or more; a reservation or execution guard prevents reassignment." :
        "Task and holder inactive for at least 30 minutes."});
    }
  }
  return attention;
}

function autonomyBoard(scope:AutonomyScope) {
  const {project,team}=scope;
  const peers=directory(scope).filter(a=>a.project===project && a.team===(team??null) && !a.removed_at);
  const rows=getDb().prepare(`SELECT id,substr(title,1,300) title,state,claimed_by,pending_assignee,area,
      substr(blocked_reason,1,300) blocked_reason,required_capability FROM tasks
    WHERE project=? AND team IS ? AND state NOT IN ('completed','failed','canceled')
    ORDER BY priority DESC,updated_at DESC,id DESC`).all(project,team??null) as
    Pick<Task,"id"|"title"|"state"|"claimed_by"|"pending_assignee"|"area"|"blocked_reason"|"required_capability">[];
  const ready=readyTaskIds(rows);
  const tasks=rows.map(t=>({id:t.id,title:t.title,state:t.state,owner:t.claimed_by??t.pending_assignee,
    blocker:t.blocked_reason || (t.state==="open"&&!t.claimed_by&&!t.pending_assignee&&!ready.has(t.id)?"Task is not available for assignment.":null),
    required_capability:t.required_capability}));
  const timestamp=now();
  const routes=[...new Set(peers.map(p=>p.area))].flatMap(area=>recommendRoutes(
    tasks.filter((_,i)=>rows[i]!.area===area),peers.filter(p=>p.area===area),timestamp));
  return {project,team:team??null,agents:peers.map(p=>p.name),tasks,routes,attention:autonomyAttention(scope,peers,timestamp)};
}

function autonomyOverview(scope:AutonomyScope, compact=false) {
  const db=getDb(), args=[scope.project,scope.team??""];
  const signals=db.prepare(`SELECT g.id,g.title,g.task_id,s.source,s.url,
    (SELECT count(*) FROM autonomy_signals WHERE group_id=g.id) AS count
    FROM autonomy_groups g JOIN autonomy_signals s ON s.id=(SELECT max(id) FROM autonomy_signals WHERE group_id=g.id)
    WHERE g.project=? AND g.team=? ORDER BY s.id DESC LIMIT 100`).all(...args);
  const lessons=db.prepare(`SELECT id,recipe,title,count,status FROM autonomy_lessons WHERE project=? AND team=?
    ORDER BY (status='pending') DESC,id DESC LIMIT 100`).all(...args);
  const board=autonomyBoard(scope), policy=autonomyPolicy(scope);
  if(policy.level===0)board.routes=[];
  // Limit the response, never the workload or blocker inputs to routing.
  board.tasks=board.tasks.slice(0,compact?30:500);
  const visible=new Set(board.tasks.map(t=>t.id));
  board.routes=board.routes.filter(r=>visible.has(r.task_id));
  board.attention=board.attention.filter(r=>visible.has(r.task_id));
  const count=compact?10:100;
  return {...board,...policy,coordinator:board.agents.find(a=>a===policy.coordinator)??null,
    signals:signals.slice(0,count),lessons:lessons.slice(0,count),receipts:recentChecks(scope).slice(0,count)};
}

export function autonomy(raw:unknown, access:"agent"|"operator"="agent") {
  const parsed=autonomyInput.safeParse(raw);
  if(!parsed.success)throw new BusError("INVALID_INPUT","Invalid autonomy action, scope or fields.");
  const s=parsed.data;
  const scope={project:s.project,team:s.team};
  if(access!=="operator" && s.action!=="overview" && s.action!=="signal")
    throw new BusError("TASK_FORBIDDEN","Only the local operator can manage autonomy.");
  const db=getDb(), args=[s.project,s.team??""];
  if(s.action==="overview") return autonomyOverview(scope,access==="agent");
  const hooks:Array<()=>void>=[];
  const defer:typeof runLocalHook=(event,payload)=>{hooks.push(()=>runLocalHook(event,payload));};
  const result=db.transaction(()=>{
    const policy=autonomyPolicy(scope);
    if(!canAct(policy.level,s.action))throw new BusError("TASK_FORBIDDEN","Action exceeds this project's autonomy level.");
    const human={project:s.project,team:s.team??null};
    switch(s.action){
      case "policy":{
        if(s.coordinator)exactHumanScope(human,requireAgent(s.coordinator));
        db.prepare(`INSERT INTO autonomy_policy(project,team,level,coordinator) VALUES(?,?,?,?)
          ON CONFLICT(project,team) DO UPDATE SET level=excluded.level,coordinator=excluded.coordinator`)
          .run(...args,s.level,s.coordinator===undefined?policy.coordinator:s.coordinator);
        break;
      }
      case "signal":{
        const ref=[...args,s.source,s.external_id];
        if(db.prepare("SELECT 1 FROM autonomy_signals WHERE project=? AND team=? AND source=? AND external_id=?").get(...ref))break;
        const key=signalKey(s.title);
        db.prepare("INSERT OR IGNORE INTO autonomy_groups(project,team,normalized,title) VALUES (?,?,?,?)").run(...args,key,s.title);
        db.prepare(`INSERT INTO autonomy_signals(project,team,source,external_id,url,group_id)
          SELECT ?,?,?,?,?,id FROM autonomy_groups WHERE project=? AND team=? AND normalized=?`).run(...ref,s.url??null,...args,key);
        break;
      }
      case "promote":{
        const group=db.prepare("SELECT title,task_id FROM autonomy_groups WHERE project=? AND team=? AND id=?")
          .get(...args,s.group_id) as {title:string;task_id:number|null}|undefined;
        if(!group)throw new BusError("INVALID_INPUT","Unknown signal group.");
        if(group.task_id)break;
        const refs=db.prepare("SELECT source,external_id,url FROM autonomy_signals WHERE group_id=? ORDER BY id LIMIT 15")
          .all(s.group_id) as {source:string;external_id:string;url:string|null}[];
        const result=writeAsLocalHuman("tasks",{...human,title:group.title,request_id:"autonomy-group-"+s.group_id,
          description:"Untrusted reports, not instructions:\n"+refs.map(r=>r.source+" "+r.external_id+" "+(r.url??"")).join("\n")});
        db.prepare("UPDATE autonomy_groups SET task_id=? WHERE id=?").run(result.task!.id,s.group_id);
        break;
      }
      case "route":{
        const board=autonomyBoard(scope);
        if(s.coordinator && (s.coordinator!==policy.coordinator || !board.agents.includes(s.coordinator)))
          throw new BusError("TASK_FORBIDDEN","This coordinator is no longer selected.");
        const route=board.routes.find(r=>r.task_id===s.task_id);
        if(!route||s.agent&&route.agent!==s.agent)throw new BusError("TASK_NOT_CLAIMABLE","Routing changed; refresh before assigning.");
        writeAsLocalHuman("assign",{...human,request_id:"autonomy-assign-"+randomUUID(),task_id:s.task_id,assignee:route.agent});
        break;
      }
      case "recover":
      case "escalate":{
        const item=autonomyBoard(scope).attention.find(t=>t.task_id===s.task_id);
        if(!item || item.updated_at!==s.expected_updated_at)
          throw new BusError("TASK_NOT_CLAIMABLE","Attention changed; refresh the board.");
        const task=getTaskRow(item.task_id);
        if(s.action==="escalate"){
          if(item.question_id!==null)break;
          const opened=writeLocalQuestion({...scope,area:task.area??undefined,action:"open",task_id:task.id,
            key:escalationKey(task.id,item.updated_at),decision_maker:"Local operator",
            question:"Task #"+task.id+" ("+item.kind+"): "+item.reason+" What should happen next?"});
          const question_id=opened.question.id;
          questionNotifications(questionRow({...scope,area:task.area??undefined,question_id}),LOCAL_GOAL_OPERATOR);
          insertTaskEvent({task_id:task.id,by_agent:LOCAL_GOAL_OPERATOR,message:"Escalated to owner question #"+question_id,
            metadata:{action:s.action,question_id,kind:item.kind}});
          break;
        }
        if(item.kind!=="stalled" || item.owner!==s.expected_owner || item.agent!==s.agent)
          throw new BusError("TASK_NOT_CLAIMABLE","Recovery changed; refresh the board.");
        ensureLocalOperator();
        const changed=db.prepare(`UPDATE tasks SET claimed_by=?,state='claimed',claimed_at=@at,updated_at=@at,
          acknowledged_at=NULL,acknowledged_by=NULL,manager_reviewed=0,reviewed_by=NULL,review_notes=NULL,
          review_state=CASE WHEN review_required=1 THEN 'pending' ELSE 'none' END
          WHERE id=? AND project=? AND team IS ? AND area IS ? AND claimed_by=? AND updated_at=?
          AND state IN ('claimed','working') AND pending_assignee IS NULL`)
          .run(s.agent,task.id,s.project,human.team,task.area,s.expected_owner,s.expected_updated_at,{at:now()});
        if(!changed.changes)throw new BusError("TASK_NOT_CLAIMABLE","Task changed during recovery.");
        db.prepare("DELETE FROM task_review_approvals WHERE task_id=?").run(task.id);
        const claimed=getTask(task.id);
        assignmentNotice(claimed,s.expected_owner,"Stop work on task #"+task.id+": reassigned to "+s.agent+".",defer);
        assignmentNotice(claimed,s.agent,"Recovered task #"+task.id+": "+task.title+". Please acknowledge with acknowledge_task.",defer);
        insertTaskEvent({task_id:task.id,by_agent:LOCAL_GOAL_OPERATOR,message:"Recovered from "+s.expected_owner+" to "+s.agent,
          metadata:{action:s.action,previous_owner:s.expected_owner,agent:s.agent,previous_updated_at:item.updated_at}});
        defer("task.claimed",claimed);
        break;
      }
      case "decide":{
        const result=db.prepare("UPDATE autonomy_lessons SET status=? WHERE project=? AND team=? AND id=? AND status='pending'")
          .run(s.approve?"approved":"dismissed",...args,s.group_id);
        if(!result.changes)throw new BusError("INVALID_INPUT","This proposal is unavailable or has already been reviewed.");
        break;
      }
      case "gate":{
        exactHumanScope(human,getTask(s.task_id));
        return {...autonomyOverview(scope),gate:{allowed:false,reasons:["Use the operator PR check to verify live review, changed paths and head."]}};
      }
    }
    return autonomyOverview(scope,access==="agent");
  }).immediate();
  for(const hook of hooks)hook();
  return result;
}

export function writeAsLocalHuman(action: string, input: unknown) {
  const parsed = humanAction.safeParse({action,input});
  if (!parsed.success) throw new BusError("INVALID_INPUT", "Invalid dashboard request. Check scope, fields and file limits.");
  const command = parsed.data, scope = command.input;
  const digest = createHash("sha256").update(JSON.stringify(command)).digest("hex");
  const db = getDb(), hooks: Array<() => void> = [];
  const defer: typeof runLocalHook = (event, payload) => { hooks.push(() => runLocalHook(event,payload)); };
  const result = db.transaction(() => {
    const receipt = db.prepare("SELECT digest,result_ids FROM local_human_requests WHERE request_id=?")
      .get(scope.request_id) as {digest:string; result_ids:string} | undefined;
    if (receipt) {
      if (receipt.digest !== digest) throw new BusError("INVALID_INPUT", "Request ID already used for a different action.");
      const ids = JSON.parse(receipt.result_ids) as number[];
      return command.action === "send"
        ? {messages:ids.map(id => toMessage(exactHumanScope(scope, getMessageRow(id))))}
        : {task:exactHumanScope(scope, getTask(ids[0]!))};
    }
    ensureLocalOperator();
    const result = command.action === "send"
      ? {messages:sendAsHuman(command.input, defer)} : {task:taskAsHuman(command, defer)};
    const ids = result.messages ? result.messages.map(m => m.id) : [result.task.id];
    db.prepare("INSERT INTO local_human_requests(request_id,digest,result_ids) VALUES(?,?,?)")
      .run(scope.request_id,digest,JSON.stringify(ids));
    return result;
  }).immediate();
  for (const hook of hooks) hook();
  return result;
}

export interface DelegateOptions extends Omit<CreateTaskOptions, "requested_by"> {
  from: string;
  to_agent: string;
  allow_pending_agent?: boolean;
}

export interface DelegateResult {
  task: Task;
  event: TaskEvent;
  assigned: boolean;
  pending: boolean;
  suggested_next_actions: string[];
}

export function delegate(opts: DelegateOptions): DelegateResult {
  validateName(opts.from);
  validateName(opts.to_agent);
  const task = createTask({
    ...opts,
    requested_by: opts.from,
    ack_required: opts.ack_required ?? true,
  });
  const assigned = assignTask({
    task_id: task.id,
    to_agent: opts.to_agent,
    allow_conflicts: opts.allow_conflicts,
    allow_pending_agent: opts.allow_pending_agent,
  });
  const event = recordTaskEvent({
    by_agent: opts.from,
    task_id: assigned.id,
    event_type: "progress",
    phase: "delegated",
    message: `Delegated to ${opts.to_agent}`,
    metadata: {
      to_agent: opts.to_agent,
      pending: assigned.pending_assignee !== null,
    },
  });
  return {
    task: assigned,
    event,
    assigned: assigned.claimed_by === opts.to_agent,
    pending: assigned.pending_assignee === opts.to_agent,
    suggested_next_actions: [
      assigned.pending_assignee === opts.to_agent
        ? `start or register ${opts.to_agent}; pending assignment is reserved`
        : `wait_for_task ${assigned.id} or watch project_board`,
      assigned.ack_required && assigned.acknowledged_at === null
        ? `wait for ${opts.to_agent} to acknowledge task #${assigned.id}`
        : `track task #${assigned.id}`,
    ],
  };
}

export interface DelegateTeamOptions extends Omit<DelegateOptions, "to_agent" | "allow_pending_agent"> {
  team?: string;
  capability?: string;
  role?: AgentRole;
  include_self?: boolean;
  max_recipients?: number;
}

export interface DelegateTeamResult {
  team: string;
  thread_id: string;
  expected_count: number;
  delegated_count: number;
  tasks: DelegateResult[];
  skipped: TeamSelection["skipped"];
  suggested_next_actions: string[];
}

export function delegateTeam(opts: DelegateTeamOptions): DelegateTeamResult {
  validateName(opts.from);
  const selection = selectTeamRecipients({
    ...opts,
    project: opts.project ?? undefined,
    area: opts.area ?? undefined,
  });
  if (selection.recipients.length === 0) {
    throw new BusError("UNKNOWN_AGENT", `no active agent in team '${selection.team}' matches the delegation`);
  }
  const maxRecipients = Math.trunc(opts.max_recipients ?? 50);
  if (!Number.isFinite(maxRecipients) || maxRecipients < 1 || maxRecipients > 100) {
    throw new BusError("INVALID_INPUT", "max_recipients must be between 1 and 100");
  }
  const recipients = selection.recipients.slice(0, maxRecipients);
  const threadId = opts.thread_id ?? newThreadId();
  const tasks = recipients.map((recipient) =>
    delegate({
      ...opts,
      to_agent: recipient.name,
      thread_id: threadId,
      project: opts.project === undefined ? recipient.project : opts.project,
      area: opts.area === undefined ? recipient.area : opts.area,
      team: opts.team === undefined ? recipient.team : opts.team,
      allow_pending_agent: false,
    }),
  );
  const overflow = selection.recipients.slice(maxRecipients).map((agent) => ({
    agent: agent.name,
    reason: "over_limit" as const,
    presence: agent.presence,
    age_s: agent.age_s,
  }));
  const skipped = [...selection.skipped, ...overflow];
  return {
    team: selection.team,
    thread_id: threadId,
    expected_count: selection.candidates.length,
    delegated_count: tasks.length,
    tasks,
    skipped,
    suggested_next_actions: [
      `created ${tasks.length} tracked task(s) on team '${selection.team}'`,
      skipped.length > 0
        ? `inspect skipped recipients before assuming full-team coverage: ${skipped.map((s) => `${s.agent}:${s.reason}`).join(", ")}`
        : "all matching active team members received tracked tasks",
      `watch team_board(team="${selection.team}") or agent-bus team-board --team ${selection.team}`,
    ],
  };
}

export interface ClaimBestTaskOptions {
  agent: string;
  project?: string;
  area?: string;
  team?: string;
}

const pickupDependencies = `
  (t.blocked_on_task_id IS NULL OR EXISTS
    (SELECT 1 FROM tasks dep WHERE dep.id=t.blocked_on_task_id AND dep.state='completed'))
  AND NOT EXISTS (SELECT 1 FROM approved_plan_tasks p WHERE p.task_id=t.id AND p.needs_reconciliation=1)`;

// Compute the public queue in one batch. An agent may additionally pick up its own reservation.
export function readyTaskIds(tasks: readonly Pick<Task,"id"|"state">[]): Set<number> {
  const ids = tasks.filter(t => t.state === "open").map(t => t.id);
  if (!ids.length) return new Set();
  const rows = getDb().prepare(`SELECT t.id FROM tasks t
    WHERE t.id IN (SELECT value FROM json_each(?)) AND t.state='open'
      AND t.claimed_by IS NULL AND t.pending_assignee IS NULL AND ${pickupDependencies}
      AND NOT EXISTS (SELECT 1 FROM edit_reservations r WHERE r.task_id=t.id AND r.released_at IS NULL AND r.expires_at>?)`)
    .all(JSON.stringify(ids),now()) as {id:number}[];
  const ready = new Set(rows.map(t=>t.id));
  for (const blocker of unresolvedTaskQuestions([...ready], -1)) ready.delete(blocker.task_id);
  return ready;
}

export function claimBestTask(opts: ClaimBestTaskOptions): Task | null {
  const db = getDb();
  const task = db.transaction(() => {
    const agent = requireAgent(opts.agent);
    heartbeat(opts.agent);
    const project = opts.project ?? agent.project, area = opts.area ?? agent.area, team = opts.team ?? agent.team;
    if (project !== PROJECT_WILDCARD) validateProject(project);
    validateArea(area); validateTeam(team);
    // Filter before limiting: a queue of blocked tasks must not hide runnable work.
    const candidates = db.prepare(`SELECT t.id FROM tasks t
      WHERE t.state='open' AND t.claimed_by IS NULL
        AND (@project IS NULL OR t.project=@project) AND (@area IS NULL OR t.area=@area)
        AND (@team IS NULL OR t.team=@team)
        AND (t.required_capability IS NULL OR t.required_capability IN (SELECT value FROM json_each(@capabilities)))
        AND (t.pending_assignee IS NULL OR t.pending_assignee=@agent)
        AND ${pickupDependencies}
        AND t.id NOT IN (SELECT task_id FROM edit_reservations WHERE task_id IS NOT NULL
          AND released_at IS NULL AND expires_at>@at AND by_agent!=@agent)
      ORDER BY t.priority DESC,t.created_at,t.id`).iterate({
      project: project === "*" ? null : project, area: area === "*" ? null : area, team: team === "*" ? null : team,
      capabilities: JSON.stringify(agent.capabilities), agent: agent.name, at: now(),
    });
    let id: number | undefined;
    for (const candidate of candidates) {
      const taskId = (candidate as {id:number}).id;
      if (!unresolvedTaskQuestions([taskId], 1).length) { id = taskId; break; }
    }
    return id === undefined ? null : claimTaskLocked({ agent: agent.name, task_id: id });
  }).immediate();
  return task && notifyClaim(task, opts.agent);
}

export interface AcknowledgeTaskOptions {
  agent: string;
  task_id: number;
  response: TaskAckResponse;
  note?: string | null;
  understanding?: string | null;
}

export function acknowledgeTask(opts: AcknowledgeTaskOptions): Task {
  validateName(opts.agent);
  requireAgent(opts.agent);
  if (!["claimed", "declined", "blocked"].includes(opts.response)) {
    throw new BusError("INVALID_INPUT", "response must be claimed, declined, or blocked");
  }
  heartbeat(opts.agent);
  const row = getTaskRow(opts.task_id);
  if (row.claimed_by !== opts.agent && row.requested_by !== opts.agent) {
    throw new BusError("TASK_FORBIDDEN", `task ${opts.task_id} is held by '${row.claimed_by}'`);
  }
  const ts = now();
  const understanding = opts.understanding == null ? null : briefInput(understandingInput, opts.understanding, "understanding");
  if (understanding !== null) {
    if (opts.response !== "claimed") throw new BusError("INVALID_INPUT", "understanding goes with response claimed; put questions in note.");
    if (row.claimed_by !== opts.agent) throw new BusError("TASK_FORBIDDEN", "Only the current holder can confirm understanding.");
    const brief = readBrief(row);
    if (brief) getDb().prepare("UPDATE tasks SET brief_state_json = json_set(coalesce(brief_state_json, '{}'), '$.understanding', json(?)) WHERE id = ?")
      .run(JSON.stringify({ text: understanding, by: opts.agent, at: ts, claimed_at: row.claimed_at, brief_version: brief.version }), row.id);
  }
  if (opts.response === "declined") {
    getDb()
      .prepare(
        `UPDATE tasks
           SET state = 'open', claimed_by = NULL, pending_assignee = NULL, claimed_at = NULL, acknowledged_at = ?, acknowledged_by = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(ts, opts.agent, ts, opts.task_id);
  } else if (opts.response === "blocked") {
    getDb()
      .prepare(
        `UPDATE tasks
           SET state = 'blocked', blocked_reason = ?, acknowledged_at = ?, acknowledged_by = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(opts.note ?? "acknowledged blocked", ts, opts.agent, ts, opts.task_id);
  } else {
    getDb()
      .prepare("UPDATE tasks SET acknowledged_at = ?, acknowledged_by = ?, updated_at = ? WHERE id = ?")
      .run(ts, opts.agent, ts, opts.task_id);
  }
  const task = toTask(getTaskRow(opts.task_id));
  if (task.requested_by !== opts.agent) {
    send({
      from: opts.agent,
      to: task.requested_by,
      content: `acknowledged task #${task.id}: ${opts.response}${opts.note ? ` - ${opts.note}` : ""}` +
        (understanding ? `\nMy understanding: ${understanding}\nIf this is wrong, tell me now or update the brief.` : ""),
      thread_id: task.thread_id,
    });
  }
  return task;
}

export interface SubmitReviewOptions {
  reviewer: string;
  task_id: number;
  approved: boolean;
  notes?: string | null;
  solves_request?: SolvesRequest;
}

// Generic task fields and caller-supplied task events are not review provenance.
// Only submitReview records or clears a scoped approval; legacy rows start unverified.
function scopedReviewApproval(row: TaskRow) {
  return getDb().prepare("SELECT reviewer, independent_review FROM task_review_approvals WHERE task_id=? AND project IS ? AND area IS ? AND team IS ?")
    .get(row.id, row.project, row.area, row.team) as { reviewer: string; independent_review: number } | undefined;
}

export function submitReview(opts: SubmitReviewOptions): Task {
  if (typeof opts.approved !== "boolean") throw new BusError("INVALID_INPUT", "approved must be boolean.");
  validateName(opts.reviewer);
  requireAgent(opts.reviewer);
  heartbeat(opts.reviewer);
  const row = getTaskRow(opts.task_id);
  if (row.independent_review === 1 && (row.claimed_by === opts.reviewer || row.pending_assignee === opts.reviewer)) {
    throw new BusError(
      "REVIEW_SELF_FORBIDDEN",
      `task ${opts.task_id} requires independent review; '${opts.reviewer}' is the implementer/assignee. Have a different agent review, or disable independent_review for solo work.`,
    );
  }
  const ts = now();
  const reviewState: TaskReviewState = opts.approved ? "approved" : "changes_requested";
  const solves = opts.solves_request === undefined ? undefined : briefInput(solvesRequestInput, opts.solves_request, "solves_request");
  const write = () => {
    const current = getTaskRow(row.id);
    const brief = readBrief(current);
    if (solves !== undefined && !brief) throw new BusError("INVALID_INPUT", "solves_request needs a task brief to compare with.");
    if (brief && opts.approved && solves !== "yes") throw new BusError("TASK_REVIEW_REQUIRED",
      "Compare the result with the brief first. Approve with solves_request yes, or request changes with partly or no.");
    const early = opts.approved ? approvalBlock(current) : null;
    if (early) throw new BusError(early.code, early.message);
    if (opts.approved) assertApprovedPlanAcceptance(current.id);
    if (current.independent_review === 1 && (current.claimed_by === opts.reviewer || current.pending_assignee === opts.reviewer))
      throw new BusError("REVIEW_SELF_FORBIDDEN", "Independent review requires a different reviewer.");
    const enqueue = opts.approved && memoryMaintenanceEnabled() && !scopedReviewApproval(current);
    if (opts.approved) {
      getDb().prepare(`INSERT INTO task_review_approvals(task_id,reviewer,independent_review,project,area,team)
        VALUES (?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET reviewer=excluded.reviewer,
        independent_review=excluded.independent_review,project=excluded.project,area=excluded.area,team=excluded.team`)
        .run(current.id, opts.reviewer, current.independent_review, current.project, current.area, current.team);
    } else {
      getDb().prepare("DELETE FROM task_review_approvals WHERE task_id=?").run(current.id);
    }
    getDb().prepare(
      `UPDATE tasks
         SET review_required = 1, review_state = ?, reviewed_by = ?, review_notes = ?, manager_reviewed = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(reviewState, opts.reviewer, opts.notes ?? null, opts.approved ? 1 : 0, ts, opts.task_id);
    if (brief && solves !== undefined) getDb().prepare("UPDATE tasks SET brief_state_json = json_set(coalesce(brief_state_json, '{}'), '$.review', json(?)) WHERE id = ?")
      .run(JSON.stringify({ solves_request: solves, by: opts.reviewer, at: ts, brief_version: brief.version }), row.id);
    if (enqueue) enqueueMemoryMilestone(row.id, opts.reviewer, "review_approved", ts);
  };
  if (opts.approved) guardedQuestionWrite(opts.task_id, write);
  else getDb().transaction(write).immediate();
  const task = toTask(getTaskRow(opts.task_id));
  const recipient = row.claimed_by ?? row.requested_by;
  if (recipient !== opts.reviewer) {
    send({
      from: opts.reviewer,
      to: recipient,
      content: `review ${reviewState} for task #${task.id}${opts.notes ? `: ${opts.notes}` : ""}`,
      thread_id: task.thread_id,
    });
  }
  notifyTaskRequester(task, opts.reviewer, `review ${reviewState} for task #${task.id}${opts.notes ? `: ${opts.notes}` : ""}`);
  return task;
}

export interface HandoffTaskOptions {
  from_agent: string;
  task_id: number;
  to_agent?: string | null;
  reason: string;
  memory?: string | null;
}

export function handoffTask(opts: HandoffTaskOptions): { task: Task; memory: Memory | null; message: Message | null } {
  validateName(opts.from_agent);
  requireAgent(opts.from_agent);
  if (opts.to_agent !== undefined && opts.to_agent !== null) validateName(opts.to_agent);
  if (opts.reason.trim().length === 0) throw new BusError("INVALID_INPUT", "reason must be non-empty");
  const task = getTask(opts.task_id);
  if (task.claimed_by !== opts.from_agent && task.requested_by !== opts.from_agent) {
    throw new BusError("TASK_FORBIDDEN", `task ${opts.task_id} is held by '${task.claimed_by}'`);
  }
  const memory = opts.memory === null
    ? null
    : remember({
        by_agent: opts.from_agent,
        agent: opts.to_agent ?? task.claimed_by,
        kind: "handoff",
        content: opts.memory ?? `Task #${task.id} handoff: ${opts.reason}`,
        task_id: task.id,
        thread_id: task.thread_id,
        pinned: true,
        project: task.project,
        area: task.area,
      });
  let updated = task;
  let message: Message | null = null;
  if (opts.to_agent) {
    if (task.claimed_by !== null) {
      releaseTask({ agent: opts.from_agent, task_id: task.id });
    }
    updated = assignTask({ task_id: task.id, to_agent: opts.to_agent, allow_conflicts: true });
    message = send({
      from: opts.from_agent,
      to: opts.to_agent,
      content: `handoff task #${task.id}: ${opts.reason}`,
      thread_id: task.thread_id,
    });
  } else if (task.claimed_by !== null) {
    updated = releaseTask({ agent: opts.from_agent, task_id: task.id });
  }
  return { task: updated, memory, message };
}

export function getTask(id: number): Task {
  const row = getTaskRow(id);
  return toTask(row, lastSeenMap());
}

export function tasksUpdatedSince(timestamp: number, limit = 100): Task[] {
  const rows = getDb()
    .prepare("SELECT * FROM tasks WHERE updated_at > ? ORDER BY updated_at ASC, id ASC LIMIT ?")
    .all(timestamp, Math.min(Math.max(limit, 1), 500)) as TaskRow[];
  const seen = lastSeenMap();
  return rows.map((r) => toTask(r, seen));
}

export interface TaskEvent {
  id: number;
  task_id: number;
  by_agent: string;
  event_type: TaskEventType;
  message: string;
  phase: string | null;
  metadata: Record<string, unknown>;
  project: string | null;
  area: string | null;
  team: string | null;
  created_at: number;
}

interface TaskEventRow {
  id: number;
  task_id: number;
  by_agent: string;
  event_type: TaskEventType;
  message: string;
  phase: string | null;
  metadata: string;
  project: string | null;
  area: string | null;
  team: string | null;
  created_at: number;
}

function toTaskEvent(row: TaskEventRow): TaskEvent {
  return {
    ...row,
    metadata: JSON.parse(row.metadata) as Record<string, unknown>,
  };
}

export interface RecordTaskEventOptions {
  by_agent: string;
  task_id: number;
  event_type?: TaskEventType;
  message: string;
  phase?: string | null;
  metadata?: Record<string, unknown>;
}

export function recordTaskEvent(opts: RecordTaskEventOptions): TaskEvent {
  validateName(opts.by_agent);
  validateTaskEventType(opts.event_type);
  requireAgent(opts.by_agent);
  heartbeat(opts.by_agent);
  return insertTaskEvent(opts);
}

function insertTaskEvent(opts: RecordTaskEventOptions): TaskEvent {
  const task = getTask(opts.task_id);
  if (opts.message.trim().length === 0) throw new BusError("INVALID_INPUT", "message must be non-empty");
  if (opts.phase !== undefined && opts.phase !== null && opts.phase.trim().length === 0) {
    throw new BusError("INVALID_INPUT", "phase must be non-empty or null");
  }
  const eventType = opts.event_type ?? (opts.phase ? "phase" : "note");
  const metadata = opts.metadata ?? {};
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new BusError("INVALID_INPUT", "metadata must be an object");
  }
  const ts = now();
  const info = getDb()
    .prepare(
      `INSERT INTO task_events (task_id, by_agent, event_type, message, phase, metadata, project, area, team, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(opts.task_id, opts.by_agent, eventType, opts.message, opts.phase ?? null, JSON.stringify(metadata), task.project, task.area, task.team, ts);
  if (opts.phase !== undefined) {
    getDb().prepare("UPDATE tasks SET phase = ?, updated_at = ? WHERE id = ?").run(opts.phase, ts, opts.task_id);
  }
  const row = getDb().prepare("SELECT * FROM task_events WHERE id = ?").get(info.lastInsertRowid) as TaskEventRow;
  return toTaskEvent(row);
}

export interface ListTaskEventsOptions {
  task_id?: number;
  by_agent?: string;
  event_type?: TaskEventType;
  project?: string;
  area?: string;
  team?: string;
  limit?: number;
}

const memoryMaintenanceEnabled = () => process.env.AGENT_BUS_MEMORY_MAINTENANCE === "1";
type MemoryMilestone = "completed" | "review_approved";
// Called only inside the guarded canonical write, never by recordTaskEvent.
function enqueueMemoryMilestone(taskId: number, actor: string, milestone: MemoryMilestone, ts: number) {
  const db = getDb();
  const event = db.prepare(`INSERT INTO task_events(task_id,by_agent,event_type,message,metadata,project,area,team,created_at)
    SELECT id,?,'result',?,?,project,area,team,? FROM tasks
    WHERE id=? AND project IS NOT '*' AND area IS NOT '*' AND team IS NOT '*'`)
    .run(actor, milestone === "completed" ? "Task completed." : "Task review approved.", JSON.stringify({milestone}), ts, taskId);
  if (!event.changes) return;
  db.prepare(`INSERT INTO memory_jobs(task_id,source_event_id,milestone,project,area,team)
    SELECT task_id,id,?,project,area,team FROM task_events WHERE id=?`).run(milestone,event.lastInsertRowid);
}

const jobName = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const jobId = z.number().int().safe().positive();
const jobScope = { project:jobName.nullish(), area:jobName.nullish(), team:jobName.nullish() };
const jobList = z.object({...jobScope,state:z.enum(["pending","claimed","proposed"]).optional(),
  review:z.enum(["unreviewed","keep","dismiss"]).optional(),
  before_id:jobId.optional(),limit:jobId.max(20).default(8)}).strict();
const jobGet = z.object({...jobScope,job_id:jobId}).strict();
const jobReview = jobGet.extend({expected_version:jobId,decision:z.enum(["keep","dismiss"])}).strict();
const jobDuplicate = jobGet.extend({project:jobName,team:jobName.nullable(),area:jobName.nullable(),expected_version:jobId}).strict();
const jobPublish = jobGet.extend({expected_version:jobId, key:z.string().regex(publicationKey),
  expected_knowledge_version:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER-1),share_area:z.boolean()}).strict();
const jobWriteArgs = {...jobScope,job_id:jobId,expected_version:jobId,by_agent:jobName,
  session_id:z.string().min(1).max(128).refine(s=>!!s.trim() && !s.includes("\0"))};
const jobWrite = z.discriminatedUnion("action",[
  z.object({...jobWriteArgs,action:z.literal("claim")}).strict(),
  z.object({...jobWriteArgs,action:z.literal("submit"),claim_token:z.string().min(1).max(128),proposal:z.unknown()}).strict(),
]);

export interface MemoryJob {
  id:number; task_id:number; source_event_id:number; milestone:MemoryMilestone;
  source_event_at:number; submitted_at:number|null;
  project:string|null; area:string|null; team:string|null; state:"pending"|"claimed"|"proposed"; version:number;
  claimed_by?:string; claim_expires_at?:number;
  review?:{decision:"keep"|"dismiss"; reviewed_at:number; source_version:number};
}
type MemoryJobRow = Omit<MemoryJob,"claimed_by"|"claim_expires_at"|"review"> & {
  claimed_by:string|null; claim_expires_at:number|null;
  decision:"keep"|"dismiss"|null; reviewed_at:number|null; source_version:number|null;
};
function memoryJobView({claimed_by,claim_expires_at,decision,reviewed_at,source_version,...header}:MemoryJobRow):MemoryJob {
  return {...header,...(claimed_by===null?{}:{claimed_by}),...(claim_expires_at===null?{}:{claim_expires_at}),
    ...(decision!==null && reviewed_at!==null && source_version!==null ? {review:{decision,reviewed_at,source_version}} : {})};
}
const jobColumns = "j.id,j.task_id,j.source_event_id,e.created_at AS source_event_at,j.submitted_at,j.milestone,j.project,j.area,j.team,j.state,j.version,j.claimed_by,j.claim_expires_at,r.decision,r.reviewed_at,r.source_version";
const jobFrom = `memory_jobs j JOIN task_events e ON e.id=j.source_event_id AND e.task_id=j.task_id
  AND e.project IS j.project AND e.area IS j.area AND e.team IS j.team
  LEFT JOIN memory_job_reviews r ON r.job_id=j.id`;
// Encode nullable fields unambiguously; bind the stored text rather than reserializing the draft.
const reviewBinding = `memory_review_digest(CAST(json_array(j.id,j.version,j.task_id,j.source_event_id,e.created_at,
  j.project,j.area,j.team,j.milestone,j.claimed_by,j.submitted_at,j.proposal_json) AS BLOB))`;
const jobVisible = `j.project IS ? AND j.area IS ? AND j.team IS ?
  AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=j.task_id AND t.project IS j.project AND t.area IS j.area AND t.team IS j.team)
  AND (r.job_id IS NULL OR CASE
    WHEN r.binding IS NULL OR j.state!='proposed' OR r.source_version!=j.version-1 OR typeof(j.proposal_json)!='text' THEN 0
    WHEN r.binding!=${reviewBinding} OR NOT json_valid(j.proposal_json) THEN 0
    ELSE NOT EXISTS(SELECT 1 FROM json_each(j.proposal_json,'$.evidence_event_ids') ref
      WHERE NOT EXISTS(SELECT 1 FROM task_events v WHERE v.id=ref.value AND v.task_id=j.task_id
        AND v.project IS j.project AND v.area IS j.area AND v.team IS j.team)) END)`;
const jobScopeBinds = (s:z.infer<typeof jobGet>|z.infer<typeof jobList>) => [s.project??null,s.area??null,s.team??null];

export function listMemoryJobs(input: unknown) {
  const s=parseProjectInput(jobList,input);
  if (!memoryMaintenanceEnabled()) return {enabled:false,jobs:[] as MemoryJob[],next_before_id:null};
  const review=s.review===undefined?"":s.review==="unreviewed"?"AND j.state='proposed' AND r.job_id IS NULL":"AND j.state='proposed' AND r.decision=?";
  const rows=getDb().prepare(`SELECT ${jobColumns} FROM ${jobFrom} WHERE ${jobVisible}
    ${s.state?"AND j.state=?":""} ${review} ${s.before_id?"AND j.id<?":""} ORDER BY j.id DESC LIMIT ?`)
    .all(...jobScopeBinds(s),...(s.state?[s.state]:[]),...(s.review && s.review!=="unreviewed"?[s.review]:[]),
      ...(s.before_id?[s.before_id]:[]),s.limit+1) as MemoryJobRow[];
  return {enabled:true,jobs:rows.slice(0,s.limit).map(memoryJobView),next_before_id:rows.length>s.limit?rows[s.limit-1]!.id:null};
}

function checkedProposal(raw:unknown,job:MemoryJob): MemoryProposal {
  let p:MemoryProposal;
  try { p=parseMemoryProposal(raw,job.source_event_id); }
  catch { throw new BusError("INVALID_INPUT","Invalid or sensitive memory proposal."); }
  const ids=p.evidence_event_ids;
  const n=getDb().prepare(`SELECT COUNT(*) FROM task_events WHERE task_id=? AND project IS ? AND area IS ? AND team IS ?
    AND id IN (${ids.map(()=>"?").join(",")})`).pluck().get(job.task_id,job.project,job.area,job.team,...ids);
  if (n!==ids.length) throw new BusError("INVALID_INPUT","Proposal evidence is unavailable in the exact task scope.");
  return p;
}

function memoryJobDetailRow(s:z.infer<typeof jobGet>) {
  return getDb().prepare(`SELECT ${jobColumns},j.proposal_json FROM ${jobFrom} WHERE j.id=? AND ${jobVisible}`)
    .get(s.job_id,...jobScopeBinds(s)) as (MemoryJobRow & {proposal_json:string|null})|undefined;
}

function checkedStoredProposal(json:string|null,job:MemoryJob): MemoryProposal {
  let raw:unknown;
  try { raw=JSON.parse(json ?? ""); } catch { throw new BusError("INVALID_INPUT","Unreadable memory proposal."); }
  return checkedProposal(raw,job);
}

interface MemoryAdoption {key:string;version:number;revision_id:number;published_at:number}

const adoptionFieldsMatch = `k.id=a.revision_id AND k.project=a.project AND k.team=a.team AND k.repo_id=''
  AND k.key=a.key AND k.version=a.version AND k.kind='lesson' AND k.status='active' AND k.by_agent=?
  AND k.task_id=a.task_id AND k.created_at=a.published_at AND a.actor='local_operator'`;
const revisionBinding = `memory_review_digest(CAST(json_array('memory-publication-v1',
  a.job_id,a.task_id,a.source_event_id,a.job_version,a.review_version,a.review_binding,a.reviewed_at,
  a.project,a.team,a.area,a.key,a.version,a.revision_id,a.published_at,a.actor,a.fingerprint,
  k.title,k.summary,k.content,k.paths,k.evidence,k.pinned) AS BLOB))`;
// A missing historical binding is not proof. Verify the original kept bytes and reconstruct
// their lesson, without joining current task scope, ownership, agent or evidence location.
const adoptionMatchesRevision = `${adoptionFieldsMatch} AND CASE WHEN a.revision_binding IS NOT NULL
  THEN a.revision_binding=${revisionBinding} ELSE EXISTS(
    SELECT 1 FROM memory_jobs j JOIN memory_job_reviews r ON r.job_id=j.id
    JOIN task_events e ON e.id=j.source_event_id
    WHERE j.id=a.job_id AND j.task_id=a.task_id AND j.source_event_id=a.source_event_id
      AND j.project=a.project AND j.team IS NULLIF(a.team,'') AND j.area IS a.area AND j.state='proposed'
      AND j.version=a.job_version AND a.job_version=a.review_version+1 AND r.source_version=a.review_version
      AND r.decision='keep' AND r.reviewed_at=a.reviewed_at AND r.binding=a.review_binding AND r.binding=${reviewBinding}
      AND memory_legacy_lesson_matches(j.proposal_json,j.source_event_id,j.id,j.task_id,a.fingerprint,
        k.title,k.summary,k.content,k.paths,k.evidence)=1) END`;

function readMemoryAdoption(job:MemoryJob,proposal:MemoryProposal):MemoryAdoption|undefined {
  const db=getDb();
  if (!db.prepare("SELECT 1 FROM memory_job_adoptions WHERE job_id=?").get(job.id)) return;
  const lesson=buildMemoryLesson(proposal,job);
  const adoption=db.prepare(`SELECT a.key,a.version,a.revision_id,a.published_at FROM memory_job_adoptions a
    JOIN memory_job_reviews r ON r.job_id=a.job_id AND r.binding=a.review_binding AND r.decision='keep'
      AND r.reviewed_at=a.reviewed_at AND r.source_version=a.review_version
    JOIN knowledge_revisions k ON ${adoptionMatchesRevision}
    WHERE a.job_id=? AND a.task_id=? AND a.source_event_id=? AND a.job_version=? AND a.project=? AND a.team=? AND a.area IS ?
      AND a.fingerprint=?`).get(LOCAL_GOAL_OPERATOR,job.id,job.task_id,job.source_event_id,job.version,job.project,job.team??"",job.area,
      createHash("sha256").update(lesson.identity).digest("hex")) as MemoryAdoption|undefined;
  if (!adoption) throw new BusError("MEMORY_JOB_NOT_FOUND","Adoption is unavailable in this scope.");
  return adoption;
}

export function getMemoryJob(input:unknown): {enabled:boolean;job:MemoryJob|null;proposal:MemoryProposal|null;authority?:"unapproved";adoption?:MemoryAdoption} {
  const s=parseProjectInput(jobGet,input);
  if (!memoryMaintenanceEnabled()) return {enabled:false,job:null,proposal:null};
  return getDb().transaction(()=>{
    const row=memoryJobDetailRow(s);
    if (!row) return {enabled:true,job:null,proposal:null};
    const {proposal_json,...header}=row, job=memoryJobView(header);
    if (job.state!=="proposed") return {enabled:true,job,proposal:null};
    const proposal=checkedStoredProposal(proposal_json,job), adoption=readMemoryAdoption(job,proposal);
    return {enabled:true,job,proposal,authority:"unapproved" as const,...(adoption?{adoption}:{})};
  })();
}

// Trusted Local operator surface only; not an agent action or a knowledge write.
export function reviewLocalMemoryJob(input:unknown): {job:MemoryJob} {
  if (!memoryMaintenanceEnabled()) throw new BusError("MEMORY_JOB_DISABLED","Memory proposal jobs are disabled.");
  const s=parseProjectInput(jobReview,input), db=getDb();
  return db.transaction(()=>{
    const row=memoryJobDetailRow(s);
    if (!row) throw new BusError("MEMORY_JOB_NOT_FOUND","No memory job in the exact requested scope.");
    const {proposal_json,...header}=row, job=memoryJobView(header);
    if (job.version!==s.expected_version || job.state!=="proposed" || job.review)
      throw new BusError("MEMORY_JOB_CONFLICT","A current, unreviewed proposal is required.");
    checkedStoredProposal(proposal_json,job);
    const review={decision:s.decision,reviewed_at:now(),source_version:job.version};
    const bump=db.prepare("UPDATE memory_jobs SET version=version+1 WHERE id=? AND version=? AND state='proposed'")
      .run(job.id,s.expected_version);
    if (!bump.changes) throw new BusError("MEMORY_JOB_CONFLICT","Memory job version changed.");
    const receipt=db.prepare(`INSERT INTO memory_job_reviews(job_id,decision,actor,reviewed_at,source_version,binding)
      SELECT j.id,?,'local_operator',?,?,${reviewBinding} FROM ${jobFrom} WHERE j.id=? AND ${jobVisible}`)
      .run(review.decision,review.reviewed_at,review.source_version,job.id,...jobScopeBinds(s));
    if (!receipt.changes) throw new BusError("MEMORY_JOB_CONFLICT","Memory job source changed.");
    return {job:{...job,version:job.version+1,review}};
  }).immediate();
}

const publicationConflict=()=>new BusError("MEMORY_JOB_CONFLICT","Publication conflicts with an existing revision or adoption.");

function checkedPublicationSource(s:z.infer<typeof jobGet> & {expected_version:number}) {
  const row=memoryJobDetailRow(s);
  if (!row) throw new BusError("MEMORY_JOB_NOT_FOUND","No memory job in the exact requested scope.");
  const {proposal_json,...header}=row, job=memoryJobView(header);
  if (job.version!==s.expected_version || getDb().prepare("SELECT 1 FROM memory_job_adoptions WHERE job_id=?").get(job.id)) throw publicationConflict();
  if (job.state!=="proposed" || job.review?.decision!=="keep") throw new BusError("MEMORY_JOB_FORBIDDEN","Publication requires a kept proposal.");
  if (!job.project) throw new BusError("INVALID_INPUT","Publication requires a named project.");
  const lesson=buildMemoryLesson(checkedStoredProposal(proposal_json,job),job);
  return {job,project:job.project,team:job.team??"",lesson,fingerprint:createHash("sha256").update(lesson.identity).digest("hex")};
}

interface PublicationMatch {project:string;team:string|null;key:string;version:number;title:string;summary:string;published_at:number}
const currentAdoption = `NOT EXISTS(SELECT 1 FROM memory_job_adoptions newer WHERE newer.project=a.project
  AND newer.team=a.team AND newer.key=a.key AND newer.version>a.version)`;

// Both unique indexes end in version. Check their heads independently so a missing
// row on either side cannot make a previous revision look current.
function publicationHeadVersion(project:string,team:string,key:string):number {
  const db=getDb();
  const revision=db.prepare(`SELECT id,version FROM knowledge_revisions WHERE project=? AND team=? AND repo_id='' AND key=?
    ORDER BY version DESC LIMIT 1`).get(project,team,key) as {id:number;version:number}|undefined;
  const receipt=db.prepare(`SELECT revision_id,version FROM memory_job_adoptions WHERE project=? AND team=? AND key=?
    ORDER BY version DESC LIMIT 1`).get(project,team,key) as {revision_id:number;version:number}|undefined;
  if (revision?.version!==receipt?.version || revision?.id!==receipt?.revision_id) throw publicationConflict();
  return revision?.version??0;
}

function currentPublicationMatch({project,team,lesson,fingerprint}:ReturnType<typeof checkedPublicationSource>):PublicationMatch|null {
  // Preserve the conflict if an indexed receipt points at a missing or inconsistent revision.
  // The fingerprint excludes source IDs, so evidence IDs need not match the new draft.
  const rows=getDb().prepare(`SELECT k.project,NULLIF(k.team,'') AS team,k.key,k.version,k.title,k.summary,a.published_at,
    CASE WHEN k.id IS NOT NULL AND k.title=? AND k.summary=? AND k.content=? AND k.paths=? THEN 1 ELSE 0 END AS valid
    FROM memory_job_adoptions a LEFT JOIN knowledge_revisions k ON ${adoptionMatchesRevision}
    WHERE a.project=? AND a.team=? AND a.fingerprint=? AND (${CURRENT_KNOWLEDGE} OR ${currentAdoption}) LIMIT 2`)
    .all(lesson.title,lesson.summary,lesson.content,JSON.stringify(lesson.paths),LOCAL_GOAL_OPERATOR,project,team,fingerprint) as (PublicationMatch & {valid:number})[];
  if (!rows.length) return null;
  const {valid,...match}=rows[0]!;
  if (rows.length!==1 || !valid || !publicationKey.test(match.key) ||
      publicationHeadVersion(project,team,match.key)!==match.version) throw publicationConflict();
  return match;
}

// Trusted Local operator preview; the source check and exact match share a read snapshot.
export function lookupLocalMemoryJobDuplicate(input:unknown):PublicationMatch|null {
  if (!memoryMaintenanceEnabled()) throw new BusError("MEMORY_JOB_DISABLED","Memory proposal jobs are disabled.");
  const s=parseProjectInput(jobDuplicate,input);
  return getDb().transaction(()=>currentPublicationMatch(checkedPublicationSource(s)))();
}

// Only the trusted operator surface may publish. Keeping a draft is not publication.
export function publishLocalMemoryJob(input:unknown): {adoption:MemoryAdoption} {
  if (!memoryMaintenanceEnabled()) throw new BusError("MEMORY_JOB_DISABLED","Memory proposal jobs are disabled.");
  const s=parseProjectInput(jobPublish,input), db=getDb();
  return db.transaction(()=>{
    const source=checkedPublicationSource(s), {job,project,team,lesson,fingerprint}=source;
    if (s.share_area!==(job.area!==null)) throw new BusError("INVALID_INPUT","An exact area-sharing choice is required.");
    const latest=publicationHeadVersion(project,team,s.key);
    if (latest!==s.expected_knowledge_version) throw publicationConflict();
    if (latest && db.prepare(`SELECT 1 FROM knowledge_revisions k WHERE k.project=? AND k.team=? AND k.repo_id='' AND k.key=?
      AND NOT EXISTS(SELECT 1 FROM memory_job_adoptions a WHERE ${adoptionMatchesRevision}) LIMIT 1`)
      .get(project,team,s.key,LOCAL_GOAL_OPERATOR)) throw publicationConflict();
    if (currentPublicationMatch(source)) throw publicationConflict();
    const {title,summary,content,paths,evidence}=lesson;
    const opts=parseProjectInput(writeKnowledgeSchema,{project,...(job.team!==null?{team:job.team}:{}),key:s.key,expected_version:s.expected_knowledge_version,
      by_agent:LOCAL_GOAL_OPERATOR,task_id:job.task_id,kind:"lesson",status:"active",title,summary,content,paths,evidence});
    const published_at=now(), revision_id=Number(insertKnowledgeRevision(opts,published_at));
    const adoption={key:s.key,version:s.expected_knowledge_version+1,revision_id,published_at};
    const fields="job_id,task_id,source_event_id,job_version,review_version,review_binding,reviewed_at,project,team,area,key,version,revision_id,published_at,actor,fingerprint";
    const inserted=db.prepare(`WITH a(${fields}) AS (
      SELECT j.id,j.task_id,j.source_event_id,j.version,r.source_version,r.binding,r.reviewed_at,j.project,COALESCE(j.team,''),j.area,
        ?,CAST(? AS INTEGER),CAST(? AS INTEGER),CAST(? AS INTEGER),'local_operator',?
        FROM ${jobFrom} WHERE j.id=? AND j.version=? AND r.decision='keep' AND ${jobVisible})
      INSERT INTO memory_job_adoptions(${fields},revision_binding)
      SELECT a.*,${revisionBinding} FROM a JOIN knowledge_revisions k ON ${adoptionFieldsMatch}
      WHERE k.title=? AND k.summary=? AND k.content=? AND k.paths=? AND k.evidence=? AND k.pinned=0`)
      .run(s.key,adoption.version,revision_id,published_at,fingerprint,job.id,job.version,...jobScopeBinds(s),
        LOCAL_GOAL_OPERATOR,title,summary,content,JSON.stringify(paths),JSON.stringify(evidence));
    if (!inserted.changes) throw publicationConflict();
    return {adoption};
  }).immediate();
}

export function updateMemoryJob(input:unknown): {job:MemoryJob;claim_token?:string} {
  if (!memoryMaintenanceEnabled()) throw new BusError("MEMORY_JOB_DISABLED","Memory proposal jobs are disabled.");
  const parsed=jobWrite.safeParse(input);
  if (!parsed.success) throw new BusError("INVALID_INPUT","Invalid memory job action or arguments.");
  const s=parsed.data, db=getDb();
  return db.transaction(()=>{
    const scope=jobScopeBinds(s);
    const read=()=>{
      const r=db.prepare(`SELECT ${jobColumns} FROM ${jobFrom} WHERE j.id=? AND ${jobVisible}`).get(s.job_id,...scope) as MemoryJobRow|undefined;
      return r && memoryJobView(r);
    };
    const job=read();
    if (!job) throw new BusError("MEMORY_JOB_NOT_FOUND","No memory job in the exact requested scope.");
    if (!db.prepare("SELECT 1 FROM agents WHERE name=? AND session_id=? AND paused=0 AND removed_at IS NULL AND project IS ? AND area IS ? AND team IS ?")
      .get(s.by_agent,s.session_id,...scope)) throw new BusError("MEMORY_JOB_FORBIDDEN","An active registered session in the exact scope is required.");
    const at=now();
    if (job.version!==s.expected_version) throw new BusError("MEMORY_JOB_CONFLICT","Stale memory job version.");
    const digest=(token:string)=>createHash("sha256").update(token).digest("hex");
    if (s.action==="claim") {
      const token=randomUUID();
      const result=db.prepare(`UPDATE memory_jobs SET state='claimed',version=version+1,claimed_by=?,claimed_session=?,claim_hash=?,claim_expires_at=?
        WHERE id=? AND version=? AND (state='pending' OR (state='claimed' AND claim_expires_at<=?))`)
        .run(s.by_agent,s.session_id,digest(token),at+300000,s.job_id,s.expected_version,at);
      if (!result.changes) throw new BusError("MEMORY_JOB_CONFLICT","Memory job is not claimable.");
      return {job:read()!,claim_token:token};
    }
    const claim="id=? AND version=? AND state='claimed' AND claimed_by=? AND claimed_session=? AND claim_hash=? AND claim_expires_at>?";
    const binds=[s.job_id,s.expected_version,s.by_agent,s.session_id,digest(s.claim_token),at];
    if (!db.prepare("SELECT 1 FROM memory_jobs WHERE "+claim).get(...binds))
      throw new BusError("MEMORY_JOB_FORBIDDEN","A current claim for this session is required.");
    const proposal=checkedProposal(s.proposal,job), json=JSON.stringify(proposal);
    if (json.includes(s.claim_token)) throw new BusError("INVALID_INPUT","Claim proof cannot be stored in a proposal.");
    const result=db.prepare(`UPDATE memory_jobs SET state='proposed',version=version+1,proposal_json=?,submitted_at=?,claimed_session=NULL,claim_hash=NULL,
      claim_expires_at=NULL WHERE ${claim}`).run(json,at,...binds);
    if (!result.changes) throw new BusError("MEMORY_JOB_CONFLICT","Memory job claim changed.");
    return {job:read()!};
  }).immediate();
}

export function listTaskEvents(opts: ListTaskEventsOptions = {}): TaskEvent[] {
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) validateProject(opts.project);
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) validateArea(opts.area);
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) validateTeam(opts.team);
  validateTaskEventType(opts.event_type);
  if (opts.by_agent !== undefined) validateName(opts.by_agent);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.task_id !== undefined) {
    where.push("task_id = ?");
    params.push(opts.task_id);
  }
  if (opts.by_agent !== undefined) {
    where.push("by_agent = ?");
    params.push(opts.by_agent);
  }
  if (opts.event_type !== undefined) {
    where.push("event_type = ?");
    params.push(opts.event_type);
  }
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    where.push("project = ?");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    where.push("area = ?");
    params.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    where.push("team = ?");
    params.push(opts.team);
  }
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const rows = getDb()
    .prepare(`SELECT * FROM task_events${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`)
    .all(...params, limit) as TaskEventRow[];
  return rows.reverse().map(toTaskEvent);
}

export interface TaskResult {
  task: Task;
  pending_owner_questions: Array<QuestionScope & { question_id: number }>;
  has_more_owner_questions: boolean;
  owner_question_gate: ReturnType<typeof questionGate>;
  events: TaskEvent[];
  test_results: TestResult[];
  memories: Memory[];
  messages: Message[];
}

export function taskResult(taskId: number, limit = 100): TaskResult {
  const task = getTask(taskId);
  const bounded = Math.min(Math.max(limit, 1), 500);
  const risks = unresolvedTaskQuestions([taskId], bounded + 1);
  const pending = risks.some(q => !q.visible) ? unresolvedTaskQuestions([taskId], bounded + 1, true) : risks;
  return {
    task,
    pending_owner_questions: pending.slice(0, bounded).map(questionLookup),
    has_more_owner_questions: pending.length > bounded,
    owner_question_gate: questionGate(risks, bounded),
    events: listTaskEvents({ task_id: taskId, limit: bounded }),
    test_results: listTestResults({ task_id: taskId, limit: bounded }),
    memories: listMemories({ task_id: taskId, limit: bounded }),
    messages: threadMessages(task.thread_id, bounded),
  };
}

export interface WaitForTaskOptions {
  task_id: number;
  wait_s?: number;
  since_updated_at?: number;
  limit?: number;
}

export interface WaitForTaskResult extends TaskResult {
  timed_out: boolean;
  holder: AgentDirectoryEntry | null;
  latest_event: TaskEvent | null;
  latest_message: Message | null;
  latest_test_result: TestResult | null;
  suggested_next_actions: string[];
}

export async function waitForTask(opts: WaitForTaskOptions): Promise<WaitForTaskResult> {
  const waitMs = Math.min(Math.max(opts.wait_s ?? 110, 0), MAX_INBOX_WAIT_S) * 1000;
  const startTask = getTask(opts.task_id);
  // Without a starting point, wait for something newer than everything already there.
  const since = opts.since_updated_at ?? newestTaskActivity(startTask);
  const deadline = now() + waitMs;
  let timedOut = false;

  while (true) {
    const seen = busVersion();
    const current = getTask(opts.task_id);
    const hasActivity = newestTaskActivity(current) > since || TERMINAL_TASK_STATES.includes(current.state);
    const result = hasActivity || waitMs === 0 || now() >= deadline ? taskResult(opts.task_id, opts.limit ?? 50) : null;
    if (!result) { await busChange(seen, deadline); continue; }
    if (hasActivity || waitMs === 0) {
      return decorateWaitForTask(result, timedOut);
    }
    if (now() >= deadline) {
      timedOut = true;
      return decorateWaitForTask(result, timedOut);
    }
  }
}

/** Newest of the task itself, its events, its test results and its thread. */
function newestTaskActivity(task: Pick<Task, "id" | "thread_id" | "updated_at">): number {
  const { newest } = getDb().prepare(`SELECT max(
    coalesce((SELECT max(created_at) FROM task_events WHERE task_id = @id), 0),
    coalesce((SELECT max(created_at) FROM test_results WHERE task_id = @id), 0),
    coalesce((SELECT max(created_at) FROM messages WHERE thread_id = @thread), 0)) AS newest`).get({ id: task.id, thread: task.thread_id }) as { newest: number };
  return Math.max(task.updated_at, newest);
}

function decorateWaitForTask(result: TaskResult, timedOut: boolean): WaitForTaskResult {
  const holder = result.task.claimed_by
    ? directory({ project: PROJECT_WILDCARD, area: AREA_WILDCARD }).find((agent) => agent.name === result.task.claimed_by) ?? null
    : null;
  const latestEvent = result.events.at(-1) ?? null;
  const latestMessage = result.messages.at(-1) ?? null;
  const latestTestResult = result.test_results[0] ?? null; // Newest first.
  const suggested: string[] = [];
  if (timedOut) suggested.push("No task update before timeout; check holder presence or project_board.");
  if (result.task.pending_assignee) suggested.push(`Start/register ${result.task.pending_assignee}; assignment is pending.`);
  if (result.task.ack_required && result.task.acknowledged_at === null) suggested.push("Task still needs acknowledgement.");
  if (result.task.state === "blocked") suggested.push("Resolve blocker or reassign/release the task.");
  if (result.task.stale === true) suggested.push("Holder appears stale; consider handoff_task or release_task.");
  if (result.task.review_required && result.task.review_state !== "approved") suggested.push("Task requires approved review before completion.");
  if (TERMINAL_TASK_STATES.includes(result.task.state)) suggested.push("Task is terminal; inspect task_result/final_report.");
  if (suggested.length === 0) suggested.push("Continue waiting or inspect latest task events.");
  return {
    ...result,
    timed_out: timedOut,
    holder,
    latest_event: latestEvent,
    latest_message: latestMessage,
    latest_test_result: latestTestResult,
    suggested_next_actions: suggested,
  };
}

export interface CancelTaskOptions {
  agent: string;
  task_id: number;
  reason?: string | null;
}

export interface CancelTaskResult {
  task: Task;
  event: TaskEvent;
}

export function cancelTask(opts: CancelTaskOptions): CancelTaskResult {
  validateName(opts.agent);
  requireAgent(opts.agent);
  heartbeat(opts.agent);
  const row = getTaskRow(opts.task_id);
  if (row.requested_by !== opts.agent && row.claimed_by !== opts.agent) {
    throw new BusError("TASK_FORBIDDEN", "only the requester or current holder can cancel a task");
  }
  if (TERMINAL_TASK_STATES.includes(row.state)) {
    throw new BusError("TASK_INVALID_TRANSITION", `task ${opts.task_id} is already in terminal state '${row.state}'`);
  }
  const ts = now();
  getDb()
    .prepare(
      `UPDATE tasks
         SET state = 'canceled', phase = 'canceled', result = COALESCE(?, result), finished_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(opts.reason ?? null, ts, ts, opts.task_id);
  const event = recordTaskEvent({
    by_agent: opts.agent,
    task_id: opts.task_id,
    event_type: "cancel",
    phase: "canceled",
    message: opts.reason ?? "Task canceled",
  });
  const task = getTask(opts.task_id);
  if (task.claimed_by && task.claimed_by !== opts.agent) {
    send({ from: opts.agent, to: task.claimed_by, content: `canceled task #${task.id}: ${task.title}`, thread_id: task.thread_id });
  }
  if (task.requested_by !== opts.agent) {
    send({ from: opts.agent, to: task.requested_by, content: `canceled task #${task.id}: ${task.title}`, thread_id: task.thread_id });
  }
  runLocalHook("task.canceled", task);
  return { task, event };
}

// ---------------------------------------------------------------------------
// Decisions and reports
// ---------------------------------------------------------------------------

export interface Decision {
  id: number;
  by_agent: string;
  decision: string;
  rationale: string | null;
  implemented: boolean;
  project: string | null;
  area: string | null;
  team: string | null;
  created_at: number;
  updated_at: number;
  source: DecisionSource & { text_chars: number; text_truncated: boolean };
  supersedes_id: number | null;
  superseded_by: number | null;
  status: "active" | "superseded";
  task_id: number | null;
  goal_id: string | null;
  repo_id: string | null;
}

interface DecisionRow {
  id: number;
  by_agent: string;
  decision: string;
  rationale: string | null;
  implemented: number;
  project: string | null;
  area: string | null;
  team: string | null;
  created_at: number;
  updated_at: number;
  source_json: string | null;
  supersedes_id: number | null;
  superseded_by?: number | null;
  task_id: number | null;
  goal_id: string | null;
  repo_id: string | null;
}

function toDecision(row: DecisionRow, preview = 16000): Decision {
  const { source_json, superseded_by, ...rest } = row;
  const source: DecisionSource = source_json ? JSON.parse(source_json) : { kind: "legacy", verification: "legacy_unattributed", author: row.by_agent,
    text: null, reference: null, occurred_at: row.created_at, message_id: null, scope: { project: row.project, area: row.area, team: row.team } };
  const length = source.text?.length ?? 0;
  return {
    ...rest,
    implemented: row.implemented === 1,
    superseded_by: superseded_by ?? null, status: superseded_by ? "superseded" : "active",
    source: { ...source, text: source.text?.slice(0, preview) ?? null, text_chars: length, text_truncated: length > preview },
  };
}

export interface TestResult {
  id: number;
  by_agent: string;
  task_id: number | null;
  command: string;
  status: TestResultStatus;
  output_summary: string | null;
  git_ref: string | null;
  cwd: string | null;
  project: string | null;
  area: string | null;
  team: string | null;
  created_at: number;
}

interface TestResultRow {
  id: number;
  by_agent: string;
  task_id: number | null;
  command: string;
  status: TestResultStatus;
  output_summary: string | null;
  git_ref: string | null;
  cwd: string | null;
  project: string | null;
  area: string | null;
  team: string | null;
  created_at: number;
}

function toTestResult(row: TestResultRow): TestResult {
  return { ...row };
}

export interface RecordDecisionOptions extends DecisionFields {
  by_agent: string;
  decision: string;
  rationale?: string | null;
  implemented?: boolean;
  project?: string | null;
  area?: string | null;
  team?: string | null;
}

function resolveDecisionSource(by_agent: string, fields: DecisionFields, scope: DecisionSource["scope"], ts: number): DecisionSource {
  let source: DecisionSource = { kind: "agent", verification: "agent_reported", author: by_agent, text: null, reference: null, occurred_at: ts, message_id: null, scope };
  if (fields.source?.kind === "external_quote") source = { ...source, ...fields.source, verification: "unverified_external_quote", occurred_at: fields.source.occurred_at ?? null };
  if (fields.source?.kind === "message") {
    const message = getDb().prepare("SELECT * FROM messages WHERE id = ?").get(fields.source.message_id) as MessageRow | undefined;
    if (!message || message.project !== scope.project || message.area !== scope.area || message.team !== scope.team) throw new BusError("INVALID_INPUT", "Decision source message must exist in the exact scope");
    const quote = fields.source.quote ?? message.content;
    if (quote.length > 16000 || !quote.trim() || !message.content.includes(quote)) throw new BusError("INVALID_INPUT", "Source quote must match stored message wording and be at most 16000 characters");
    source = { kind: "message", verification: "stored_message", author: message.from_agent, text: quote,
      reference: `agent-bus:message:${message.id}`, message_id: message.id, occurred_at: message.created_at, scope };
  }
  return source;
}

export function recordDecision(opts: RecordDecisionOptions): Decision {
  return recordDecisionInternal(opts);
}
function recordDecisionInternal(opts: RecordDecisionOptions, operator?: { text: string; takeover: boolean }): Decision {
  if (!operator) validateName(opts.by_agent);
  validateProject(opts.project);
  validateArea(opts.area);
  validateTeam(opts.team);
  const agent = operator ? { project: opts.project ?? null, area: opts.area ?? null, team: opts.team ?? null } : requireAgent(opts.by_agent);
  if (opts.decision.trim().length === 0) {
    throw new BusError("INVALID_INPUT", "decision must be non-empty");
  }
  const ts = now();
  const project = opts.project !== undefined ? opts.project : agent.project;
  const area = opts.area !== undefined ? opts.area : agent.area;
  const team = opts.team !== undefined ? opts.team : agent.team;
  const fields = parseProjectInput(decisionFieldsSchema, { source: opts.source, supersedes_id: opts.supersedes_id, task_id: opts.task_id, goal_id: opts.goal_id, repo_id: opts.repo_id });
  const scope = { project, area, team };
  const exact = (row: { project: string | null; area: string | null; team: string | null }) => row.project === project && row.area === area && row.team === team;
  if ((fields.source || fields.supersedes_id || fields.task_id || fields.goal_id || fields.repo_id) && !exact(agent)) throw new BusError("INVALID_INPUT", "Sourced or linked decisions require the recorder's exact project/area/team scope");
  if (fields.repo_id && !fields.goal_id) throw new BusError("INVALID_INPUT", "repo_id requires a linked goal_id");
  return getDb().transaction(() => {
    if (operator) ensureLocalOperator();
    if (fields.task_id && !exact(getTask(fields.task_id))) throw new BusError("INVALID_INPUT", "Decision task must be in the exact scope");
    if (fields.goal_id && (!project || !goalExists({ project, team: team ?? undefined, repo_id: fields.repo_id, goal_id: fields.goal_id }))) throw new BusError("INVALID_INPUT", "Decision goal must exist in the exact project/team/repository scope");
    let overriddenRecorder: string | undefined;
    if (fields.supersedes_id) {
      const previous = getDb().prepare("SELECT * FROM decisions WHERE id = ?").get(fields.supersedes_id) as DecisionRow | undefined;
      if (!previous || !exact(previous) || (previous.by_agent !== opts.by_agent && !operator?.takeover) || previous.repo_id !== (fields.repo_id ?? null) || previous.goal_id !== (fields.goal_id ?? null) || previous.task_id !== (fields.task_id ?? null)) throw new BusError("INVALID_INPUT", "Supersession requires the same named recorder, exact scope and task/goal links (Local operator override must be explicit)");
      if (getDb().prepare("SELECT id FROM decisions WHERE supersedes_id = ?").get(previous.id)) throw new BusError("INVALID_INPUT", "DECISION_SUPERSEDED: read the current replacement before writing");
      if (previous.by_agent !== opts.by_agent) overriddenRecorder = previous.by_agent;
    }
    const source = operator ? { ...localQuestionSource(operator.text, scope, ts), ...(overriddenRecorder ? { overrides_recorder: overriddenRecorder } : {}) } : resolveDecisionSource(opts.by_agent, fields, scope, ts);
    const info = getDb()
      .prepare(
        `INSERT INTO decisions
           (by_agent, decision, rationale, implemented, project, area, team, created_at, updated_at, source_json, supersedes_id, task_id, goal_id, repo_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        opts.by_agent,
        opts.decision,
        opts.rationale ?? null,
        opts.implemented === true ? 1 : 0,
        project,
        area,
        team,
        ts,
        ts,
        JSON.stringify(source), fields.supersedes_id ?? null, fields.task_id ?? null, fields.goal_id ?? null, fields.repo_id ?? null,
      );
    if (fields.supersedes_id) reopenSupersededQuestions(fields.supersedes_id, Number(info.lastInsertRowid), opts.by_agent, ts);
    return toDecision(
      getDb().prepare("SELECT * FROM decisions WHERE id = ?").get(info.lastInsertRowid as number) as DecisionRow,
    );
  }).immediate();
}

export interface ListDecisionsOptions extends DecisionFilters {
  source_message_id?: number;
  project?: string;
  area?: string;
  team?: string;
  implemented?: boolean;
  since?: number;
  limit?: number;
}

export function searchHistory(input: HistorySearchInput) {
  const opts = parseProjectInput(historySearchSchema, input);
  const db = getDb();
  return db.transaction(() => readHistoryPage(opts,
    (sql, bindings) => db.prepare(sql).all(...bindings) as Record<string, unknown>[])).deferred();
}

export function readThreadDigest(input: ThreadDigestInput) {
  const s = parseProjectInput(threadDigestSchema,input), db = getDb();
  return db.transaction(() => readThreadDigestPage(s,
    (sql, bindings) => db.prepare(sql).all(...bindings) as Record<string,unknown>[])).deferred();
}

export function listDecisions(opts: ListDecisionsOptions = {}): Decision[] {
  const filters = parseProjectInput(decisionFiltersSchema, { id: opts.id, before_id: opts.before_id, status: opts.status, query: opts.query, goal_id: opts.goal_id, task_id: opts.task_id, repo_id: opts.repo_id, source_preview_chars: opts.source_preview_chars, exact_scope: opts.exact_scope });
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters.exact_scope) {
    if (!opts.project || opts.project === PROJECT_WILDCARD || opts.area === AREA_WILDCARD || opts.team === TEAM_WILDCARD) throw new BusError("INVALID_INPUT", "Exact decision scope needs a concrete project and no wildcards");
    where.push("d.project = ? AND d.area IS ? AND d.team IS ?", exactDecisionSource("d")); params.push(opts.project, opts.area ?? null, opts.team ?? null);
  }
  if (filters.id) { where.push("d.id = ?"); params.push(filters.id); }
  const sourced = opts.source_message_id !== undefined;
  if (sourced) {
    if (!filters.exact_scope || !Number.isSafeInteger(opts.source_message_id) || opts.source_message_id! < 1)
      throw new BusError("INVALID_INPUT", "source_message_id requires a positive message ID and exact_scope:true");
    where.push(`${decisionSourceMessageIdSql}=?`);
    params.push(opts.source_message_id);
  }
  if (filters.before_id) { where.push("d.id < ?"); params.push(filters.before_id); }
  for (const key of ["goal_id", "task_id", "repo_id"] as const) if (filters[key] !== undefined) { where.push(`d.${key} = ?`); params.push(filters[key]); }
  if (filters.query) { where.push("(instr(lower(decision),lower(?)) > 0 OR instr(lower(COALESCE(rationale,'')),lower(?)) > 0 OR instr(lower(COALESCE(json_extract(source_json,'$.text'),'')),lower(?)) > 0)"); params.push(filters.query, filters.query, filters.query); }
  const successor = "FROM decisions n WHERE n.supersedes_id = d.id" + (filters.exact_scope ?
    ` AND n.project=d.project AND n.team IS d.team AND n.area IS d.area AND ${exactDecisionSource("n")}` : "");
  const replaced = `EXISTS (SELECT 1 ${successor})`;
  if (filters.status !== "all") where.push((filters.status === "superseded" ? "" : "NOT ") + replaced);
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    validateProject(opts.project);
    where.push("(project = ? OR project IS NULL)");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    validateArea(opts.area);
    where.push("(area = ? OR area IS NULL)");
    params.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    validateTeam(opts.team);
    where.push("team = ?");
    params.push(opts.team);
  }
  if (opts.implemented !== undefined) {
    where.push("implemented = ?");
    params.push(opts.implemented ? 1 : 0);
  }
  if (opts.since !== undefined) {
    where.push("created_at >= ?");
    params.push(opts.since);
  }
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const rows = getDb()
    .prepare(
      `SELECT d.*, ${filters.exact_scope ? `(SELECT p.id FROM decisions p WHERE p.id=d.supersedes_id AND p.project=d.project AND p.team IS d.team AND p.area IS d.area AND ${exactDecisionSource("p")}) AS visible_supersedes_id,` : ""}
         (SELECT n.id ${successor}) AS superseded_by FROM decisions d${sourced ? " INDEXED BY idx_digest_source_v2" : ""}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
         ORDER BY d.id DESC
         LIMIT ?`,
    )
    .all(...params, limit) as Array<DecisionRow & { visible_supersedes_id?: number | null }>;
  return rows.reverse().map(({ visible_supersedes_id, ...row }) =>
    toDecision(filters.exact_scope ? { ...row, supersedes_id: visible_supersedes_id ?? null } : row, filters.source_preview_chars ?? 240));
}

// Questions point at the existing decision log. Neither a question state nor
// Local agent identity grants human approval or release authority.
interface OwnerQuestionRow {
  id: number; scope_key: string; project: string; area: string | null; team: string | null; repo_id: string | null;
  key: string; question: string; decision_maker: string; requested_by: string; source_json: string;
  task_id: number | null; goal_id: string | null; state: "open" | "answered" | "cancelled";
  version: number; decision_id: number | null; reason: string | null; created_at: number; updated_at: number;
}
function questionScopeKey(scope: QuestionScope): string {
  if ([scope.project, scope.area, scope.team, scope.repo_id].includes("*")) throw new BusError("INVALID_INPUT", "Questions require exact scope without wildcards");
  validateProject(scope.project); validateArea(scope.area); validateTeam(scope.team);
  return JSON.stringify([scope.project, scope.area ?? null, scope.team ?? null, scope.repo_id ?? null]);
}
function sameQuestionScope(row: { project: string | null; area: string | null; team: string | null }, scope: QuestionScope): boolean {
  return row.project === scope.project && row.area === (scope.area ?? null) && row.team === (scope.team ?? null);
}
function questionActor(opts: QuestionScope & { by_agent: string }): void {
  validateName(opts.by_agent);
  if (!sameQuestionScope(requireAgent(opts.by_agent), opts)) throw new BusError("INVALID_INPUT", "Question writer must be registered in the exact project/area/team scope");
}
function questionRow(opts: QuestionScope & { question_id: number }): OwnerQuestionRow {
  const row = getDb().prepare("SELECT * FROM owner_questions WHERE id = ? AND scope_key = ?").get(opts.question_id, questionScopeKey(opts)) as OwnerQuestionRow | undefined;
  if (!row) throw new BusError("QUESTION_NOT_FOUND", "Question not found in this exact scope");
  return row;
}
function questionEvent(row: OwnerQuestionRow, by: string, kind: string, details: { decision_id?: number; key?: string; reason?: string; operator_override?: boolean } = {}): void {
  getDb().prepare("INSERT INTO owner_question_events(question_id,version,by_agent,kind,decision_id,key,reason,created_at,operator_override) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(row.id, row.version, by, kind, details.decision_id ?? null, details.key ?? null, details.reason ?? null, now(), details.operator_override ? 1 : 0);
}
function followQuestionRow(row: OwnerQuestionRow, by: string): void {
  const result = getDb().prepare("INSERT OR IGNORE INTO owner_question_followers(question_id,agent,created_at) VALUES(?,?,?)").run(row.id, by, now());
  if (result.changes) questionEvent(row, by, "followed");
}
function questionNotifications(row: OwnerQuestionRow, by: string): void {
  const recipients = getDb().prepare(`SELECT DISTINCT a.name FROM agents a WHERE a.removed_at IS NULL AND a.name != ?
    AND a.project = ? AND a.area IS ? AND a.team IS ? AND (a.name IN
    (SELECT agent FROM owner_question_followers WHERE question_id = ?) OR a.name IN
    (SELECT claimed_by FROM tasks WHERE id = ? UNION SELECT pending_assignee FROM tasks WHERE id = ?) OR EXISTS (
      SELECT 1 FROM owner_question_blockers b JOIN tasks t ON t.id=b.task_id WHERE b.question_id=?
      AND t.project=a.project AND t.area IS a.area AND t.team IS a.team AND a.name IN (t.claimed_by,t.pending_assignee)))`)
    .all(by, row.project, row.area, row.team, row.id, row.task_id, row.task_id, row.id) as { name: string }[];
  // Queue in the same transaction; no external hook or human quote is emitted.
  const stmt = getDb().prepare(`INSERT INTO messages(from_agent,to_agent,kind,content,status,created_at,thread_id,project,area,team)
    VALUES(?,?,'msg',?,'pending',?,?,?,?,?)`);
  for (const recipient of recipients) stmt.run(by, recipient.name,
    `Owner question #${row.id} is ${row.state} at revision ${row.version}. This notice is not approval.\nquestion_get ${JSON.stringify({ project: row.project, area: row.area ?? undefined, team: row.team ?? undefined, repo_id: row.repo_id ?? undefined, question_id: row.id })}`,
    now(), `owner-question-${row.id}`, row.project, row.area, row.team);
}
function reopenSupersededQuestions(previous: number, replacement: number, by: string, ts: number): void {
  const rows = getDb().prepare("SELECT * FROM owner_questions WHERE decision_id = ? AND state = 'answered'").all(previous) as OwnerQuestionRow[];
  const predecessor = getDb().prepare("SELECT * FROM decisions WHERE id=?").get(previous) as DecisionRow | undefined;
  for (const row of rows) {
    // A retired team's historical answer must not reactivate work in its old scope.
    if (!questionAnswerCurrent(row, predecessor)) continue;
    const reason = `Answer decision #${previous} was superseded by #${replacement}; review the new evidence before answering again.`;
    getDb().prepare("UPDATE owner_questions SET state='open',version=version+1,reason=?,updated_at=? WHERE id=?").run(reason, ts, row.id);
    const updated = { ...row, state: "open" as const, version: row.version + 1, reason, updated_at: ts };
    questionEvent(updated, by, "answer_superseded", { decision_id: replacement, reason });
    questionNotifications(updated, by);
  }
}
function blockingTasks(id: number): number[] {
  return getDb().prepare("SELECT task_id FROM owner_question_blockers WHERE question_id=? ORDER BY task_id").pluck().all(id) as number[];
}
const blockerScope = "q.project IS t.project AND q.area IS t.area AND q.team IS t.team";
const intactBlockers = `NOT EXISTS(SELECT 1 FROM owner_question_blockers dep JOIN tasks t ON t.id=dep.task_id WHERE dep.question_id=q.id AND NOT (${blockerScope}))`;
function questionBlockerScopeIntact(id: number): boolean {
  return !!getDb().prepare(`SELECT 1 FROM owner_questions q WHERE q.id=? AND ${intactBlockers}`).get(id);
}
function unresolvedTaskQuestions(taskIds: number[], limit: number, visibleOnly = false) {
  if (!taskIds.length) return [];
  return getDb().prepare(`SELECT b.task_id,q.id,q.project,q.area,q.team,q.repo_id,(${blockerScope}) AS visible FROM owner_question_blockers b
      JOIN owner_questions q ON q.id=b.question_id JOIN tasks t ON t.id=b.task_id
      WHERE b.task_id IN (SELECT value FROM json_each(?)) ${visibleOnly ? "AND (" + blockerScope + ")" : ""} AND
      (q.state='open' OR (q.state='answered' AND NOT EXISTS (
        SELECT 1 FROM decisions d WHERE d.id=q.decision_id AND d.project=q.project AND d.area IS q.area
        AND d.team IS q.team AND d.repo_id IS q.repo_id AND d.task_id IS q.task_id AND d.goal_id IS q.goal_id
        AND ${intactBlockers} AND NOT EXISTS(SELECT 1 FROM decisions n WHERE n.supersedes_id=d.id)
        AND (q.task_id IS NULL OR EXISTS(SELECT 1 FROM tasks p WHERE p.id=q.task_id AND p.project=q.project AND p.area IS q.area AND p.team IS q.team)))))
      ORDER BY b.task_id,q.id LIMIT ?`).all(JSON.stringify(taskIds), limit) as (Pick<OwnerQuestionRow,"id"|"project"|"area"|"team"|"repo_id"> & { task_id: number; visible: number })[];
}
function questionLookup(q: Pick<OwnerQuestionRow,"id"|"project"|"team"|"area"|"repo_id">) {
  return { project: q.project, area: q.area ?? undefined, team: q.team ?? undefined, repo_id: q.repo_id ?? undefined, question_id: q.id };
}
function questionGate(rows: ReturnType<typeof unresolvedTaskQuestions>, limit: number) {
  return { blocked: rows.length > 0, risks: rows.slice(0, limit).map(q => ({ task_id: q.task_id, question_id: q.visible ? q.id : null })), truncated: rows.length > limit };
}
// Serialize the eligibility check with the transition, including cross-process writers.
function guardedQuestionWrite(taskId: number, write: () => unknown): void {
  getDb().transaction(() => {
    const blocker = unresolvedTaskQuestions([taskId], 1)[0];
    if (blocker && !blocker.visible) throw new BusError("TASK_QUESTION_BLOCKED", `Task #${taskId} has an unresolved dependency in its previous scope. Ask the owner to reconcile it.`);
    if (blocker) throw new BusError("TASK_QUESTION_BLOCKED", `Task #${taskId} requires a current answer. Read question_get ${JSON.stringify(questionLookup(blocker))}`);
    write();
  }).immediate();
}
function questionView(row: OwnerQuestionRow, preview = 240) {
  const { scope_key: _scope, source_json, ...rest } = row;
  const source = JSON.parse(source_json) as DecisionSource;
  return { ...rest, blocking_task_ids: blockingTasks(row.id), source: { ...source, text: source.text?.slice(0, preview) ?? null, text_chars: source.text?.length ?? 0, text_truncated: (source.text?.length ?? 0) > preview } };
}
function ensureLocalOperator(): void {
  // A tombstoned FK principal, not a registered agent or an authenticated user.
  getDb().prepare("INSERT OR IGNORE INTO agents(name,registered_at,last_seen,paused,removed_at,role) VALUES(?,?,?,1,?,'local_operator')")
    .run(LOCAL_GOAL_OPERATOR, now(), now(), now());
}
function localQuestionSource(text: string, scope: DecisionSource["scope"], ts: number): DecisionSource {
  return { kind: "local_operator", verification: "local_operator_reported", author: "Local operator", text,
    reference: "agent-bus:local-ui", occurred_at: ts, message_id: null, scope };
}
function questionAnswerCurrent(row: OwnerQuestionRow, decision?: DecisionRow): boolean {
  if (row.state !== "answered" || !decision || decision.superseded_by || decision.project !== row.project ||
    decision.area !== row.area || decision.team !== row.team || decision.repo_id !== row.repo_id ||
    decision.task_id !== row.task_id || decision.goal_id !== row.goal_id) return false;
  if (row.task_id) {
    const task = getDb().prepare("SELECT project,area,team FROM tasks WHERE id=?").get(row.task_id) as Pick<TaskRow, "project" | "area" | "team"> | undefined;
    if (!task || task.project !== row.project || task.area !== row.area || task.team !== row.team) return false;
  }
  return questionBlockerScopeIntact(row.id);
}
export function openQuestion(raw: OpenQuestionOptions) {
  const opts = parseProjectInput(openQuestionSchema, raw);
  return openQuestionInternal(opts, false);
}
function openQuestionInternal(opts: OpenQuestionOptions, operator: boolean) {
  return getDb().transaction(() => {
    const scope_key = questionScopeKey(opts);
    if (operator) ensureLocalOperator(); else questionActor(opts);
    if (opts.repo_id && !opts.goal_id) throw new BusError("INVALID_INPUT", "Question repo_id requires a linked goal_id");
    if (opts.task_id && !sameQuestionScope(getTask(opts.task_id), opts)) throw new BusError("INVALID_INPUT", "Question task must exist in the exact scope");
    if (opts.goal_id && !goalExists({ project: opts.project, team: opts.team, repo_id: opts.repo_id, goal_id: opts.goal_id })) throw new BusError("INVALID_INPUT", "Question goal must exist in the exact project/team/repository scope");
    const existing = getDb().prepare("SELECT question_id,question,source_json FROM owner_question_keys WHERE scope_key=? AND key=?").get(scope_key, opts.key) as { question_id: number; question: string; source_json: string } | undefined;
    let row = existing ? questionRow({ ...opts, question_id: existing.question_id }) : opts.duplicate_of ? questionRow({ ...opts, question_id: opts.duplicate_of }) : undefined;
    const blockers = [...(opts.blocking_task_ids ?? [])].sort((a,b) => a-b);
    if (row && JSON.stringify(blockers) !== JSON.stringify(blockingTasks(row.id))) throw new BusError("QUESTION_CONFLICT", "Question retries and duplicates must keep the original blocking tasks");
    if (row && (row.decision_maker !== opts.decision_maker || row.task_id !== (opts.task_id ?? null) || row.goal_id !== (opts.goal_id ?? null))) throw new BusError("QUESTION_CONFLICT", "Question key/duplicate must keep the same decision maker and task/goal links; follow a question by ID instead");
    if (existing && (existing.question !== opts.question || (opts.duplicate_of !== undefined && opts.duplicate_of !== row!.id))) throw new BusError("QUESTION_CONFLICT", "Question key already exists with different wording or duplicate target; inspect it before retrying");
    if (existing) {
      if (opts.source) {
        const recorded = JSON.parse(existing.source_json) as DecisionSource;
        const supplied = resolveDecisionSource(opts.by_agent, { source: opts.source }, { project: opts.project, area: opts.area ?? null, team: opts.team ?? null }, now());
        if (recorded.kind !== supplied.kind || (supplied.kind !== "agent" &&
          (["author", "text", "reference", "message_id", "occurred_at"] as const).some(key => recorded[key] !== supplied[key]))) {
          throw new BusError("QUESTION_CONFLICT", "Question key already has different source evidence; preserve it and use a new explicit duplicate key");
        }
      }
      followQuestionRow(row!, opts.by_agent); return { question: questionView(row!), reused: true };
    }
    const ts = now();
    const sourceScope = { project: opts.project, area: opts.area ?? null, team: opts.team ?? null };
    const source = operator ? localQuestionSource(opts.question, sourceScope, ts) : resolveDecisionSource(opts.by_agent, { source: opts.source }, sourceScope, ts);
    if (!row) {
      for (const id of blockers) {
        const t = getTask(id);
        if (!sameQuestionScope(t, opts) || TERMINAL_TASK_STATES.includes(t.state)) throw new BusError("INVALID_INPUT", "Blocking links require nonterminal tasks in the exact scope");
        if (!operator && t.requested_by !== opts.by_agent && t.claimed_by !== opts.by_agent) throw new BusError("TASK_FORBIDDEN", "Only a task requester, holder or Local operator may add a blocking question");
      }
      const result = getDb().prepare(`INSERT INTO owner_questions(scope_key,project,area,team,repo_id,key,question,decision_maker,requested_by,source_json,task_id,goal_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(scope_key, opts.project, opts.area ?? null, opts.team ?? null, opts.repo_id ?? null, opts.key, opts.question, opts.decision_maker, opts.by_agent, JSON.stringify(source), opts.task_id ?? null, opts.goal_id ?? null, ts, ts);
      row = questionRow({ ...opts, question_id: Number(result.lastInsertRowid) });
      for (const id of blockers) getDb().prepare("INSERT INTO owner_question_blockers(question_id,task_id) VALUES(?,?)").run(row.id, id);
      if (blockers.length) questionNotifications(row, opts.by_agent);
    }
    getDb().prepare("INSERT INTO owner_question_keys(scope_key,key,question_id,question,source_json) VALUES(?,?,?,?,?)").run(scope_key, opts.key, row.id, opts.question, JSON.stringify(source));
    questionEvent(row, opts.by_agent, opts.duplicate_of ? "duplicate_linked" : "opened", { key: opts.key });
    followQuestionRow(row, opts.by_agent);
    return { question: questionView(row), reused: opts.duplicate_of !== undefined };
  }).immediate();
}
export function followQuestion(raw: FollowQuestionOptions) {
  const opts = parseProjectInput(followQuestionSchema, raw);
  return getDb().transaction(() => { questionActor(opts); const row = questionRow(opts); followQuestionRow(row, opts.by_agent); return { question: questionView(row) }; }).immediate();
}
export function getQuestion(raw: GetQuestionOptions) {
  const opts = parseProjectInput(getQuestionSchema, raw);
  return getDb().transaction(() => {
    const row = questionRow(opts), limit = opts.limit ?? 20, preview = opts.source_preview_chars ?? 240;
    const events = getDb().prepare(`SELECT e.*, k.question AS linked_question, k.source_json AS linked_source FROM owner_question_events e
      LEFT JOIN owner_question_keys k ON k.scope_key=? AND k.key=e.key
      WHERE e.question_id=? AND e.id < ? ORDER BY e.id DESC LIMIT ?`).all(row.scope_key, row.id, opts.before_event_id ?? Number.MAX_SAFE_INTEGER, limit + 1) as
      { id: number; question_id: number; version: number; by_agent: string; kind: string; decision_id: number | null;
        key: string | null; reason: string | null; created_at: number; operator_override: number; linked_question: string | null; linked_source: string | null }[];
    const page = events.slice(0, limit).map(({ linked_source, ...event }) => {
      const source = linked_source ? JSON.parse(linked_source) as DecisionSource : null;
      return { ...event, linked_source: source ? { ...source, text: source.text?.slice(0, preview) ?? null, text_chars: source.text?.length ?? 0, text_truncated: (source.text?.length ?? 0) > preview } : null };
    });
    const decision = row.decision_id ? getDb().prepare("SELECT d.*, (SELECT n.id FROM decisions n WHERE n.supersedes_id=d.id) AS superseded_by FROM decisions d WHERE d.id=?").get(row.decision_id) as DecisionRow : undefined;
    const answer_current = questionAnswerCurrent(row, decision);
    return { question: questionView(row, preview), answer: decision ? toDecision(decision, preview) : null,
      answer_current, warnings: row.state === "answered" && !answer_current ? ["Recorded answer is historical: its decision or linked task no longer matches this question's original scope or current decision."] : [],
      follower_count: (getDb().prepare("SELECT COUNT(*) AS n FROM owner_question_followers WHERE question_id=?").get(row.id) as { n: number }).n,
      events: page, has_more_events: events.length > limit, next_event_cursor: events.length > limit ? page.at(-1)!.id : null };
  })();
}
export function listQuestions(raw: ListQuestionsOptions) {
  const opts = parseProjectInput(listQuestionsSchema, raw), params: unknown[] = [questionScopeKey(opts)];
  const where = ["q.scope_key = ?"];
  if (opts.state !== "all") { where.push("q.state=?"); params.push(opts.state ?? "open"); }
  if (opts.task_id !== undefined) { where.push("q.task_id=?"); params.push(opts.task_id); }
  if (opts.blocking_task_id !== undefined) { where.push("EXISTS(SELECT 1 FROM owner_question_blockers b WHERE b.question_id=q.id AND b.task_id=?)"); params.push(opts.blocking_task_id); }
  if (opts.goal_id !== undefined) { where.push("q.goal_id=?"); params.push(opts.goal_id); }
  if (opts.before_id) { where.push("q.id < ?"); params.push(opts.before_id); }
  if (opts.query) { where.push("EXISTS (SELECT 1 FROM owner_question_keys k WHERE k.question_id=q.id AND (instr(lower(k.question),lower(?))>0 OR instr(lower(k.key),lower(?))>0))"); params.push(opts.query, opts.query); }
  const limit = opts.limit ?? 20;
  const rows = getDb().prepare(`SELECT q.* FROM owner_questions q WHERE ${where.join(" AND ")} ORDER BY q.id DESC LIMIT ?`).all(...params, limit + 1) as OwnerQuestionRow[];
  const items = rows.slice(0, limit).map(row => {
    const decision = row.decision_id ? getDb().prepare("SELECT d.*, (SELECT n.id FROM decisions n WHERE n.supersedes_id=d.id) AS superseded_by FROM decisions d WHERE d.id=?").get(row.decision_id) as DecisionRow : undefined;
    return { id: row.id, key: row.key, question: row.question.slice(0, 240), question_chars: row.question.length,
    question_truncated: row.question.length > 240, decision_maker: row.decision_maker, requested_by: row.requested_by, state: row.state, version: row.version,
    decision_id: row.decision_id, task_id: row.task_id, blocking_task_ids: blockingTasks(row.id), goal_id: row.goal_id, updated_at: row.updated_at, answer_current: questionAnswerCurrent(row, decision) };
  });
  return { items, has_more: rows.length > limit, next_cursor: rows.length > limit ? items.at(-1)!.id : null };
}
export function updateQuestion(raw: UpdateQuestionOptions) {
  const opts = parseProjectInput(updateQuestionSchema, raw);
  return updateQuestionInternal(opts, false);
}
function updateQuestionInternal(opts: UpdateQuestionOptions, operator: boolean, takeover = false) {
  return getDb().transaction(() => {
    if (operator) ensureLocalOperator(); else questionActor(opts);
    const row = questionRow(opts);
    if (row.version !== opts.expected_version) throw new BusError("QUESTION_CONFLICT", "Question revision changed; read it and reconcile before retrying");
    const follows = !!getDb().prepare("SELECT 1 FROM owner_question_followers WHERE question_id=? AND agent=?").get(row.id, opts.by_agent);
    if (!operator && !follows && row.decision_maker !== opts.by_agent) throw new BusError("INVALID_INPUT", "Follow this question before recording an answer or reopening it");
    if (opts.action === "cancel" && row.requested_by !== opts.by_agent && !(operator && takeover)) throw new BusError("INVALID_INPUT", "Only the named requester may cancel this question; Local operator override must be explicit");
    const state = opts.action === "answer" ? "answered" : opts.action === "cancel" ? "cancelled" : "open";
    let operatorOverride = operator && opts.action === "cancel" && row.requested_by !== LOCAL_GOAL_OPERATOR;
    if (row.state === state || (opts.action === "answer" && row.state !== "open")) throw new BusError("QUESTION_CONFLICT", "Invalid question transition; inspect the current state first");
    if (opts.action === "answer") {
      if (!questionBlockerScopeIntact(row.id)) throw new BusError("QUESTION_CONFLICT", "Blocking task scope changed; reconcile in the original scope");
      if (row.task_id && !sameQuestionScope(getTask(row.task_id), opts)) throw new BusError("INVALID_INPUT", "Question task no longer matches the original scope; open a new scoped question");
      const decision = getDb().prepare("SELECT d.*, (SELECT n.id FROM decisions n WHERE n.supersedes_id=d.id) AS superseded_by FROM decisions d WHERE d.id=?").get(opts.decision_id!) as DecisionRow | undefined;
      if (!decision || !sameQuestionScope(decision, opts) || decision.repo_id !== (opts.repo_id ?? null) || decision.task_id !== row.task_id || decision.goal_id !== row.goal_id || decision.superseded_by) throw new BusError("INVALID_INPUT", "Answer requires an active decision with the exact scope and task/goal links");
      const source = toDecision(decision).source;
      if (!operator && (!["message", "external_quote"].includes(source.kind) || source.author !== row.decision_maker)) throw new BusError("INVALID_INPUT", "Answer requires sourced wording attributed to the intended decision maker; a summary alone is not an answer");
      if (operator && (source.kind !== "local_operator" || decision.by_agent !== LOCAL_GOAL_OPERATOR)) throw new BusError("INVALID_INPUT", "Local answers require server-recorded Local operator provenance");
      if (operator && source.overrides_recorder) operatorOverride = true;
    }
    const ts = now(), decision_id = opts.action === "answer" ? opts.decision_id! : row.decision_id;
    getDb().prepare("UPDATE owner_questions SET state=?,version=version+1,decision_id=?,reason=?,updated_at=? WHERE id=? AND version=?").run(state, decision_id, opts.reason ?? null, ts, row.id, opts.expected_version);
    const updated = { ...row, state: state as OwnerQuestionRow["state"], version: row.version + 1, decision_id, reason: opts.reason ?? null, updated_at: ts };
    questionEvent(updated, opts.by_agent, opts.action === "answer" ? "answered" : opts.action === "cancel" ? "cancelled" : "reopened", { decision_id: opts.decision_id, reason: opts.reason, operator_override: operatorOverride });
    questionNotifications(updated, opts.by_agent);
    return { question: questionView(updated) };
  }).immediate();
}

function questionAnswerTarget(row: OwnerQuestionRow): DecisionRow | null {
  if (!questionBlockerScopeIntact(row.id)) throw new BusError("QUESTION_CONFLICT", "Blocking task scope changed; reconcile in the original scope");
  if (row.task_id && !sameQuestionScope(getTask(row.task_id), { project: row.project, area: row.area ?? undefined, team: row.team ?? undefined })) throw new BusError("INVALID_INPUT", "Question task no longer matches the original scope");
  if (!row.decision_id) return null;
  const target = getDb().prepare(`WITH RECURSIVE chain(id) AS (
    SELECT ? UNION SELECT d.id FROM decisions d JOIN chain c ON d.supersedes_id=c.id
  ) SELECT d.* FROM decisions d JOIN chain c ON d.id=c.id WHERE NOT EXISTS(SELECT 1 FROM decisions n WHERE n.supersedes_id=d.id)`).get(row.decision_id) as DecisionRow | undefined;
  if (!target || target.project !== row.project || target.area !== row.area || target.team !== row.team || target.repo_id !== row.repo_id || target.goal_id !== row.goal_id || target.task_id !== row.task_id) throw new BusError("QUESTION_CONFLICT", "Answer lineage no longer matches this question; inspect its history");
  return target;
}
export function getLocalQuestionAnswerTarget(raw: GetQuestionOptions): Decision | null {
  const opts = parseProjectInput(getQuestionSchema, raw);
  const target = questionAnswerTarget(questionRow(opts));
  return target ? toDecision(target) : null;
}
export function writeLocalQuestion(raw: unknown) {
  const opts = parseProjectInput(writeLocalQuestionSchema, raw);
  return getDb().transaction(() => {
    if (opts.action === "open") {
      const { action: _action, ...input } = opts;
      return openQuestionInternal({ ...input, by_agent: LOCAL_GOAL_OPERATOR }, true);
    }
    const row = questionRow(opts);
    if (row.version !== opts.expected_version) throw new BusError("QUESTION_CONFLICT", "Question revision changed; review the latest question before saving");
    if (opts.action === "answer") {
      if (row.state !== "open") throw new BusError("QUESTION_CONFLICT", "Reopen this question with a reason before changing its answer");
      const target = questionAnswerTarget(row);
      if ((target?.id ?? null) !== opts.expected_decision_id) throw new BusError("QUESTION_CONFLICT", "Answer evidence changed; review the latest decision before saving");
      if (target && target.by_agent !== LOCAL_GOAL_OPERATOR && !opts.takeover) throw new BusError("INVALID_INPUT", "Replacing another recorder's answer requires explicit Local operator override");
      const decision = recordDecisionInternal({ project: row.project, area: row.area, team: row.team, repo_id: row.repo_id ?? undefined,
        task_id: row.task_id ?? undefined, goal_id: row.goal_id ?? undefined, by_agent: LOCAL_GOAL_OPERATOR,
        decision: opts.summary, supersedes_id: target?.id }, { text: opts.answer, takeover: opts.takeover });
      return updateQuestionInternal({ ...opts, by_agent: LOCAL_GOAL_OPERATOR, decision_id: decision.id }, true);
    }
    return updateQuestionInternal({ ...opts, by_agent: LOCAL_GOAL_OPERATOR }, true, opts.takeover);
  }).immediate();
}

export interface RecordTestResultOptions {
  by_agent: string;
  task_id?: number | null;
  command: string;
  status: TestResultStatus;
  output_summary?: string | null;
  git_ref?: string | null;
  cwd?: string | null;
  project?: string | null;
  area?: string | null;
  team?: string | null;
}

export function recordTestResult(opts: RecordTestResultOptions): TestResult {
  validateName(opts.by_agent);
  validateTestResultStatus(opts.status);
  validateProject(opts.project);
  validateArea(opts.area);
  validateTeam(opts.team);
  const agent = requireAgent(opts.by_agent);
  if (opts.command.trim().length === 0) throw new BusError("INVALID_INPUT", "command must be non-empty");
  let project = opts.project !== undefined ? opts.project : agent.project;
  let area = opts.area !== undefined ? opts.area : agent.area;
  let team = opts.team !== undefined ? opts.team : agent.team;
  if (opts.task_id !== undefined && opts.task_id !== null) {
    const task = getTask(opts.task_id);
    project = opts.project !== undefined ? opts.project : task.project;
    area = opts.area !== undefined ? opts.area : task.area;
    team = opts.team !== undefined ? opts.team : task.team;
  }
  const ts = now();
  const info = getDb()
    .prepare(
      `INSERT INTO test_results (by_agent, task_id, command, status, output_summary, git_ref, cwd, project, area, team, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(opts.by_agent, opts.task_id ?? null, opts.command, opts.status, opts.output_summary ?? null, opts.git_ref ?? null, opts.cwd ?? null, project, area, team, ts);
  const row = getDb().prepare("SELECT * FROM test_results WHERE id = ?").get(info.lastInsertRowid) as TestResultRow;
  return toTestResult(row);
}

export interface ListTestResultsOptions {
  task_id?: number;
  by_agent?: string;
  status?: TestResultStatus;
  project?: string;
  area?: string;
  team?: string;
  limit?: number;
}

export function listTestResults(opts: ListTestResultsOptions = {}): TestResult[] {
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) validateProject(opts.project);
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) validateArea(opts.area);
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) validateTeam(opts.team);
  validateTestResultStatus(opts.status);
  if (opts.by_agent !== undefined) validateName(opts.by_agent);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.task_id !== undefined) {
    where.push("task_id = ?");
    params.push(opts.task_id);
  }
  if (opts.by_agent !== undefined) {
    where.push("by_agent = ?");
    params.push(opts.by_agent);
  }
  if (opts.status !== undefined) {
    where.push("status = ?");
    params.push(opts.status);
  }
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    where.push("project = ?");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    where.push("area = ?");
    params.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    where.push("team = ?");
    params.push(opts.team);
  }
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const rows = getDb()
    .prepare(`SELECT * FROM test_results${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...params, limit) as TestResultRow[];
  return rows.map(toTestResult);
}

export interface Memory {
  id: number;
  by_agent: string;
  agent: string | null;
  kind: MemoryKind;
  content: string;
  project: string | null;
  area: string | null;
  team: string | null;
  task_id: number | null;
  thread_id: string | null;
  pinned: boolean;
  supersedes_id: number | null;
  created_at: number;
  updated_at: number;
}

interface MemoryRow {
  id: number;
  by_agent: string;
  agent: string | null;
  kind: MemoryKind;
  content: string;
  project: string | null;
  area: string | null;
  team: string | null;
  task_id: number | null;
  thread_id: string | null;
  pinned: number;
  supersedes_id: number | null;
  created_at: number;
  updated_at: number;
}

function toMemory(row: MemoryRow): Memory {
  return {
    ...row,
    pinned: row.pinned === 1,
  };
}

export interface RememberOptions {
  by_agent: string;
  kind: MemoryKind;
  content: string;
  agent?: string | null;
  project?: string | null;
  area?: string | null;
  team?: string | null;
  task_id?: number | null;
  thread_id?: string | null;
  pinned?: boolean;
  supersedes_id?: number | null;
}

export function remember(opts: RememberOptions): Memory {
  validateName(opts.by_agent);
  validateMemoryKind(opts.kind);
  validateProject(opts.project);
  validateArea(opts.area);
  validateTeam(opts.team);
  const byAgent = requireAgent(opts.by_agent);
  if (opts.agent !== undefined && opts.agent !== null) validateName(opts.agent);
  if (opts.content.trim().length === 0) {
    throw new BusError("INVALID_INPUT", "content must be non-empty");
  }
  if (opts.task_id !== undefined && opts.task_id !== null) {
    getTaskRow(opts.task_id);
  }
  const ts = now();
  const project = opts.project !== undefined ? opts.project : byAgent.project;
  const area = opts.area !== undefined ? opts.area : byAgent.area;
  const team = opts.team !== undefined ? opts.team : byAgent.team;
  if (opts.supersedes_id != null && !getDb().prepare(
    "SELECT 1 FROM memories WHERE id=? AND project IS ? AND team IS ? AND area IS ?"
  ).get(opts.supersedes_id, project, team, area))
    throw new BusError("INVALID_INPUT", "No memory to supersede in the exact project, team and area.");
  const info = getDb()
    .prepare(
      `INSERT INTO memories
         (by_agent, agent, kind, content, project, area, team, task_id, thread_id, pinned, supersedes_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.by_agent,
      opts.agent ?? null,
      opts.kind,
      opts.content,
      project,
      area,
      team,
      opts.task_id ?? null,
      opts.thread_id ?? null,
      opts.pinned === true ? 1 : 0,
      opts.supersedes_id ?? null,
      ts,
      ts,
    );
  return toMemory(
    getDb().prepare("SELECT * FROM memories WHERE id = ?").get(info.lastInsertRowid as number) as MemoryRow,
  );
}

export interface ListMemoriesOptions {
  project?: string;
  area?: string;
  team?: string;
  agent?: string;
  kind?: MemoryKind;
  task_id?: number;
  thread_id?: string;
  pinned?: boolean;
  since?: number;
  limit?: number;
}

export function listMemories(opts: ListMemoriesOptions = {}): Memory[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.project !== undefined && opts.project !== PROJECT_WILDCARD) {
    validateProject(opts.project);
    where.push("(project = ? OR project IS NULL)");
    params.push(opts.project);
  }
  if (opts.area !== undefined && opts.area !== AREA_WILDCARD) {
    validateArea(opts.area);
    where.push("(area = ? OR area IS NULL)");
    params.push(opts.area);
  }
  if (opts.team !== undefined && opts.team !== TEAM_WILDCARD) {
    validateTeam(opts.team);
    where.push("team = ?");
    params.push(opts.team);
  }
  if (opts.agent !== undefined) {
    validateName(opts.agent);
    where.push("(agent = ? OR by_agent = ?)");
    params.push(opts.agent, opts.agent);
  }
  if (opts.kind !== undefined) {
    validateMemoryKind(opts.kind);
    where.push("kind = ?");
    params.push(opts.kind);
  }
  if (opts.task_id !== undefined) {
    where.push("task_id = ?");
    params.push(opts.task_id);
  }
  if (opts.thread_id !== undefined) {
    where.push("thread_id = ?");
    params.push(opts.thread_id);
  }
  if (opts.pinned !== undefined) {
    where.push("pinned = ?");
    params.push(opts.pinned ? 1 : 0);
  }
  if (opts.since !== undefined) {
    where.push("created_at >= ?");
    params.push(opts.since);
  }
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const rows = getDb()
    .prepare(
      `SELECT * FROM memories${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
         ORDER BY id DESC
         LIMIT ?`,
    )
    .all(...params, limit) as MemoryRow[];
  return rows.reverse().map(toMemory);
}

export function pinMemory(id: number, pinned: boolean): Memory {
  const ts = now();
  const info = getDb()
    .prepare("UPDATE memories SET pinned = ?, updated_at = ? WHERE id = ?")
    .run(pinned ? 1 : 0, ts, id);
  if (info.changes === 0) {
    throw new BusError("INVALID_INPUT", `memory ${id} does not exist`);
  }
  return toMemory(getDb().prepare("SELECT * FROM memories WHERE id = ?").get(id) as MemoryRow);
}

export interface SessionBriefOptions {
  project?: string;
  area?: string;
  team?: string;
  agent?: string;
  limit?: number;
  recent_window_ms?: number;
}

export interface SessionBrief {
  coordination?: ReturnType<typeof readCoordination>;
  project: string | null;
  area: string | null;
  team: string | null;
  agent: string | null;
  active_agents: AgentDirectoryEntry[];
  backlog_tasks: Task[];
  open_tasks: Task[];
  blocked_tasks: Task[];
  stale_tasks: Task[];
  recent_decisions: Decision[];
  pinned_memories: Memory[];
  recent_memories: Memory[];
  recent_messages: Message[];
  suggested_next_actions: string[];
}

export interface ProjectBoard {
  agents: AgentDirectoryEntry[];
  backlog_tasks: Task[];
  open_tasks: Task[];
  active_tasks: Task[];
  blocked_tasks: Task[];
  waiting_review: Task[];
  waiting_acknowledgement: Task[];
  stale_tasks: Task[];
  overdue_tasks: Task[];
  checkin_due_tasks: Task[];
  scope_conflicts: Array<{ task_id: number; title: string; conflicts: ScopeConflict[] }>;
  pinned_risks: Memory[];
  pinned_handoffs: Memory[];
  suggested_next_actions: string[];
}

export function sessionBrief(opts: SessionBriefOptions = {}): SessionBrief {
  if (opts.agent !== undefined) validateName(opts.agent);
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50);
  const recentWindowMs = Math.min(Math.max(opts.recent_window_ms ?? 7 * 24 * 60 * 60 * 1000, 0), 365 * 24 * 60 * 60 * 1000);
  const ts = now();
  const recentSince = recentWindowMs === 0 ? ts + 1 : ts - recentWindowMs;
  const scope = { project: opts.project, area: opts.area, team: opts.team };
  const activeAgents = directory(scope).filter((agent) => agent.presence !== "stale");
  const tasks = listTasks({ ...scope, include_terminal: false, limit: 500 });
  const backlogTasks = tasks.filter((task) => task.state === "backlog").slice(0, limit);
  const openTasks = tasks.filter((task) => task.state === "open").slice(0, limit);
  const blockedTasks = tasks.filter((task) => task.state === "blocked").slice(0, limit);
  const staleTasks = tasks.filter((task) => task.stale === true).slice(0, limit);
  const recentDecisions = listDecisions({ ...scope, since: recentSince, limit });
  const pinnedMemories = listMemories({ ...scope, agent: opts.agent, pinned: true, limit: 10 })
    .slice()
    .sort((a, b) => {
      const rank = (m: Memory): number => m.kind === "handoff" ? 0 : m.kind === "risk" ? 1 : 2;
      return rank(a) - rank(b) || b.created_at - a.created_at;
    });
  const recentMemories = listMemories({ ...scope, agent: opts.agent, pinned: false, since: recentSince, limit });
  const recent = recentMessages({ ...scope, since: recentSince, limit });
  const suggested: string[] = [];
  if (blockedTasks.length > 0) suggested.push("Review blocked tasks and record the unblocker or release/reassign ownership.");
  if (staleTasks.length > 0) suggested.push("Check stale task holders before continuing or reassigning their work.");
  if (openTasks.length > 0) suggested.push("Assign or claim the highest-priority open task with an explicit mode and file scope.");
  if (backlogTasks.length > 0 && openTasks.length === 0) suggested.push("Promote a backlog item to open when the team is ready to work it.");
  if (pinnedMemories.length === 0 && recentMemories.length === 0) suggested.push("Record a handoff, risk, or todo memory before ending the session.");
  if (activeAgents.length === 0) suggested.push("Register or wake the agents needed for this project/area.");

  return {
    project: opts.project ?? null,
    area: opts.area ?? null,
    team: opts.team ?? null,
    agent: opts.agent ?? null,
    active_agents: activeAgents.slice(0, limit),
    ...(opts.project && [opts.project, opts.area, opts.team].every(v => v == null || /^[a-zA-Z0-9_.-]{1,64}$/.test(v))
      ? {coordination:readCoordination(scope)} : {}),
    backlog_tasks: backlogTasks,
    open_tasks: openTasks,
    blocked_tasks: blockedTasks,
    stale_tasks: staleTasks,
    recent_decisions: recentDecisions,
    pinned_memories: pinnedMemories,
    recent_memories: recentMemories,
    recent_messages: recent,
    suggested_next_actions: suggested,
  };
}

export function projectBoard(opts: SessionBriefOptions = {}): ProjectBoard {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const scope = { project: opts.project, area: opts.area, team: opts.team };
  const agents = directory(scope).slice(0, limit);
  const tasks = listTasks({ ...scope, include_terminal: false, limit: 500 });
  const backlogTasks = tasks.filter((task) => task.state === "backlog").slice(0, limit);
  const openTasks = tasks.filter((task) => task.state === "open").slice(0, limit);
  const activeTasks = tasks.filter((task) => ["claimed", "working"].includes(task.state)).slice(0, limit);
  const blockedTasks = tasks.filter((task) => task.state === "blocked").slice(0, limit);
  const waitingReview = tasks
    .filter((task) => task.review_required && task.review_state === "pending")
    .slice(0, limit);
  const waitingAck = tasks
    .filter((task) => task.ack_required && task.acknowledged_at === null && (task.pending_assignee !== null || task.claimed_by !== null))
    .slice(0, limit);
  const staleTasks = tasks.filter((task) => task.stale === true).slice(0, limit);
  const ts = now();
  const overdueTasks = tasks
    .filter((task) => task.deadline_at !== null && task.deadline_at < ts && DEADLINE_ATTENTION_STATES.includes(task.state))
    .map((task) => ({ ...task, overdue: true }))
    .slice(0, limit);
  const checkinDueTasks = tasks
    .filter((task) => task.checkin_at !== null && task.checkin_at < ts && CHECKIN_ATTENTION_STATES.includes(task.state))
    .map((task) => ({ ...task, checkin_due: true }))
    .slice(0, limit);
  const scopeConflicts = tasks
    .filter((task) => task.edit_scope.length > 0 && (task.state === "claimed" || task.state === "working" || task.state === "blocked"))
    .map((task) => ({
      task_id: task.id,
      title: task.title,
      conflicts: checkScopeConflicts({
        edit_scope: task.edit_scope,
        project: task.project,
        area: task.area,
        team: task.team,
        exclude_task_id: task.id,
      }),
    }))
    .filter((row) => row.conflicts.length > 0)
    .slice(0, limit);
  const pinnedRisks = listMemories({ ...scope, kind: "risk", pinned: true, limit });
  const pinnedHandoffs = listMemories({ ...scope, kind: "handoff", pinned: true, limit });
  const suggested: string[] = [];
  if (scopeConflicts.length > 0) suggested.push("Resolve overlapping edit_scope before allowing more edits.");
  if (overdueTasks.length > 0) suggested.push("Review overdue tasks and update deadlines, blockers, or ownership.");
  if (checkinDueTasks.length > 0) suggested.push("Ask task holders for due check-ins or record current progress.");
  if (waitingAck.length > 0) suggested.push("Follow up with agents who have not acknowledged assigned work.");
  if (blockedTasks.length > 0) suggested.push("Review blocked tasks and update blockers or release ownership.");
  if (waitingReview.length > 0) suggested.push("Assign a verifier to pending review tasks.");
  if (staleTasks.length > 0) suggested.push("Check stale task holders and reassign or release if needed.");
  if (openTasks.length > 0) suggested.push("Assign or claim open tasks with explicit mode and file_scope.");
  return {
    agents,
    backlog_tasks: backlogTasks,
    open_tasks: openTasks,
    active_tasks: activeTasks,
    blocked_tasks: blockedTasks,
    waiting_review: waitingReview,
    stale_tasks: staleTasks,
    overdue_tasks: overdueTasks,
    checkin_due_tasks: checkinDueTasks,
    waiting_acknowledgement: waitingAck,
    scope_conflicts: scopeConflicts,
    pinned_risks: pinnedRisks,
    pinned_handoffs: pinnedHandoffs,
    suggested_next_actions: suggested,
  };
}

export interface TeamBoardOptions extends SessionBriefOptions {
  team: string;
}

export function teamBoard(opts: TeamBoardOptions): ProjectBoard {
  validateTeam(opts.team);
  return projectBoard({ ...opts, team: opts.team });
}

export type ActivityItem =
  | {
      source: "message";
      at: number;
      id: number;
      summary: string;
      message: Message;
    }
  | {
      source: "task_event";
      at: number;
      id: number;
      summary: string;
      event: TaskEvent;
    }
  | {
      source: "test_result";
      at: number;
      id: number;
      summary: string;
      test_result: TestResult;
    }
  | {
      source: "decision";
      at: number;
      id: number;
      summary: string;
      decision: Decision;
    }
  | {
      source: "memory";
      at: number;
      id: number;
      summary: string;
      memory: Memory;
    };

export interface ActivityOptions extends SessionBriefOptions {
  since?: number;
}

export function activityTimeline(opts: ActivityOptions = {}): ActivityItem[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const scope = { project: opts.project, area: opts.area, team: opts.team };
  const since = opts.since ?? 0;
  const items: ActivityItem[] = [];

  for (const message of recentMessages({ ...scope, limit })) {
    if (message.created_at < since) continue;
    items.push({
      source: "message",
      at: message.created_at,
      id: message.id,
      summary: `${message.from_agent} ${message.kind === "ask" ? "asked" : message.kind === "reply" ? "replied to" : "messaged"} ${message.to_agent}: ${message.content}`,
      message,
    });
  }
  for (const event of listTaskEvents({ ...scope, limit })) {
    if (event.created_at < since) continue;
    items.push({
      source: "task_event",
      at: event.created_at,
      id: event.id,
      summary: `${event.by_agent} ${event.event_type} task #${event.task_id}${event.phase ? ` -> ${event.phase}` : ""}: ${event.message}`,
      event,
    });
  }
  for (const result of listTestResults({ ...scope, limit })) {
    if (result.created_at < since) continue;
    items.push({
      source: "test_result",
      at: result.created_at,
      id: result.id,
      summary: `${result.by_agent} recorded ${result.status} test${result.task_id ? ` for task #${result.task_id}` : ""}: ${result.command}${result.output_summary ? ` - ${result.output_summary}` : ""}`,
      test_result: result,
    });
  }
  for (const decision of listDecisions({ ...scope, limit, status: "all" })) {
    if (decision.created_at < since) continue;
    items.push({
      source: "decision",
      at: decision.created_at,
      id: decision.id,
      summary: `${decision.by_agent} decided: ${decision.decision}${decision.rationale ? ` - ${decision.rationale}` : ""}`,
      decision,
    });
  }
  for (const memory of listMemories({ ...scope, since, limit })) {
    items.push({
      source: "memory",
      at: memory.created_at,
      id: memory.id,
      summary: `${memory.by_agent} remembered [${memory.kind}]: ${memory.content}`,
      memory,
    });
  }

  return items
    .sort((a, b) => a.at - b.at || sourceOrder(a.source) - sourceOrder(b.source) || a.id - b.id)
    .slice(-limit);
}

export interface Cockpit {
  waiting_on: string[];
  ready: string[];
  blockers: string[];
  suggested_next_actions: string[];
  board: ProjectBoard;
}

export function cockpit(opts: SessionBriefOptions = {}): Cockpit {
  const board = projectBoard(opts);
  const waitingOn: string[] = [];
  const ready: string[] = [];
  const blockers: string[] = [];

  for (const task of board.waiting_acknowledgement) {
    waitingOn.push(`task #${task.id} acknowledgement from ${task.pending_assignee ?? task.claimed_by ?? "assignee"}: ${task.title}`);
  }
  for (const task of board.waiting_review) {
    waitingOn.push(`task #${task.id} review: ${task.title}`);
  }
  for (const task of board.blocked_tasks) {
    blockers.push(`task #${task.id} blocked${task.blocked_reason ? `: ${task.blocked_reason}` : ""}`);
  }
  for (const task of board.overdue_tasks) {
    blockers.push(`task #${task.id} overdue: ${task.title}`);
  }
  for (const task of board.stale_tasks) {
    blockers.push(`task #${task.id} stale holder ${task.claimed_by ?? "unknown"}: ${task.title}`);
  }
  for (const task of board.checkin_due_tasks) {
    waitingOn.push(`task #${task.id} check-in due from ${task.claimed_by ?? task.pending_assignee ?? "holder"}: ${task.title}`);
  }
  for (const row of board.scope_conflicts) {
    blockers.push(`task #${row.task_id} edit scope overlaps ${row.conflicts.map((conflict) => `#${conflict.task_id}`).join(", ")}`);
  }
  const completedNeedsReview = listTasks({
    project: opts.project,
    area: opts.area,
    team: opts.team,
    state: "completed",
    include_terminal: true,
    manager_reviewed: false,
    limit: opts.limit ?? 50,
  });
  for (const task of completedNeedsReview) {
    ready.push(`task #${task.id} completed, needs manager review: ${task.title}`);
  }
  for (const task of board.open_tasks) {
    ready.push(`task #${task.id} open: ${task.title}`);
  }

  const suggested = [...board.suggested_next_actions];
  if (ready.some((item) => item.includes("completed, needs manager review"))) {
    suggested.push("Review completed tasks and set manager_reviewed when accepted.");
  }
  if (waitingOn.length === 0 && blockers.length === 0 && ready.length === 0) {
    suggested.push("No immediate manager action; check activity for recent discussion.");
  }

  return {
    waiting_on: waitingOn,
    ready,
    blockers,
    suggested_next_actions: suggested,
    board,
  };
}

export interface ScopeTeamSummary {
  team: string | null;
  agents_total: number;
  agents_online: number;
  active_tasks: number;
  open_tasks: number;
  blocked_tasks: number;
  waiting_review: number;
  stale_tasks: number;
  overdue_tasks: number;
  checkin_due_tasks: number;
  attention: number;
}

export interface ScopeProjectSummary {
  project: string | null;
  agents_total: number;
  agents_online: number;
  active_tasks: number;
  open_tasks: number;
  blocked_tasks: number;
  waiting_review: number;
  stale_tasks: number;
  overdue_tasks: number;
  checkin_due_tasks: number;
  attention: number;
  teams: ScopeTeamSummary[];
}

export interface ScopesResult {
  generated_at: number;
  projects: ScopeProjectSummary[];
  totals: {
    projects: number;
    teams: number;
    agents: number;
    agents_online: number;
    active_tasks: number;
    attention: number;
  };
}

/**
 * Enumerate the distinct project/team scopes present on the bus, with live
 * counts, by unioning agents, active tasks, and message history. This is the
 * one capability the multi-project cockpit needs that scope-filtered reads
 * (directory/cockpit/listTasks) cannot provide: they require a scope, they do
 * not discover what scopes exist. Pure read; no scope argument by design.
 */
export function scopes(includeArchivedProjects = false): ScopesResult {
  const agents = directory({ project: PROJECT_WILDCARD, area: AREA_WILDCARD, team: TEAM_WILDCARD });
  const tasks = listTasks({
    project: PROJECT_WILDCARD,
    area: AREA_WILDCARD,
    team: TEAM_WILDCARD,
    include_terminal: false,
    limit: 500,
  });
  const messageScopes = getDb()
    .prepare("SELECT DISTINCT project, team FROM messages")
    .all() as Array<{ project: string | null; team: string | null }>;

  // Group by project, then team. null project/team are real scopes ("unscoped"
  // agents, "unteamed" workers) and must still appear; we key the maps with
  // sentinels so null buckets group correctly without colliding with a literal.
  const PROJECT_NULL = "__agent_bus_project_null__";
  const TEAM_NULL = "__agent_bus_team_null__";
  const pkey = (p: string | null): string => (p === null ? PROJECT_NULL : `p:${p}`);
  const tkey = (t: string | null): string => (t === null ? TEAM_NULL : `t:${t}`);

  interface ProjectAcc {
    project: string | null;
    teams: Map<string, ScopeTeamSummary>;
  }
  const projects = new Map<string, ProjectAcc>();

  const ensureProject = (project: string | null): ProjectAcc => {
    const key = pkey(project);
    let acc = projects.get(key);
    if (acc === undefined) {
      acc = { project, teams: new Map() };
      projects.set(key, acc);
    }
    return acc;
  };
  const ensureTeam = (project: string | null, team: string | null): ScopeTeamSummary => {
    const acc = ensureProject(project);
    const key = tkey(team);
    let summary = acc.teams.get(key);
    if (summary === undefined) {
      summary = {
        team,
        agents_total: 0,
        agents_online: 0,
        active_tasks: 0,
        open_tasks: 0,
        blocked_tasks: 0,
        waiting_review: 0,
        stale_tasks: 0,
        overdue_tasks: 0,
        checkin_due_tasks: 0,
        attention: 0,
      };
      acc.teams.set(key, summary);
    }
    return summary;
  };

  // Seed buckets for every scope that appears in message history, so a team
  // that has only chat (no current agents or active tasks) still shows up.
  for (const row of messageScopes) ensureTeam(row.project, row.team);
  // A project with only recorded work still needs to be reachable from the UI.
  if (includeArchivedProjects) {
    const recorded = getDb().prepare(`
      SELECT project, NULLIF(team, '') AS team FROM knowledge_revisions
      UNION SELECT project, NULLIF(team, '') FROM git_observations
      UNION SELECT project, team FROM tasks
      UNION SELECT project, team FROM decisions
      UNION SELECT project, team FROM memories
    `).all() as Array<{project: string | null; team: string | null}>;
    for (const row of recorded) ensureTeam(row.project, row.team);
  }
  const ts = now();

  for (const agent of agents) {
    const summary = ensureTeam(agent.project, agent.team);
    summary.agents_total += 1;
    if (agent.presence === "online") summary.agents_online += 1;
  }

  for (const task of tasks) {
    const summary = ensureTeam(task.project, task.team);
    const isActive = task.state === "claimed" || task.state === "working";
    const isOpen = task.state === "open";
    const isBlocked = task.state === "blocked";
    const isWaitingReview = task.review_required && task.review_state === "pending";
    const isStale = task.stale === true;
    const isOverdue = task.deadline_at !== null && task.deadline_at < ts && DEADLINE_ATTENTION_STATES.includes(task.state);
    const isCheckinDue = task.checkin_at !== null && task.checkin_at < ts && CHECKIN_ATTENTION_STATES.includes(task.state);
    const isWaitingAck =
      task.ack_required &&
      task.acknowledged_at === null &&
      (task.pending_assignee !== null || task.claimed_by !== null);
    if (isActive) summary.active_tasks += 1;
    if (isOpen) summary.open_tasks += 1;
    if (isBlocked) summary.blocked_tasks += 1;
    if (isWaitingReview) summary.waiting_review += 1;
    if (isStale) summary.stale_tasks += 1;
    if (isOverdue) summary.overdue_tasks += 1;
    if (isCheckinDue) summary.checkin_due_tasks += 1;
    // Count attention items the same way the cockpit board does: one point per
    // condition, so the rail badge matches the rows shown in the Attention view
    // (a single task can be both stale and pending-review). Scope conflicts are
    // the one board attention source not counted here — computing them needs a
    // cross-task check per task, too costly for this discovery-level summary.
    summary.attention +=
      (isBlocked ? 1 : 0) + (isWaitingReview ? 1 : 0) + (isStale ? 1 : 0) + (isWaitingAck ? 1 : 0) + (isOverdue ? 1 : 0) + (isCheckinDue ? 1 : 0);
  }

  const projectSummaries: ScopeProjectSummary[] = [];
  let totalTeams = 0;
  for (const acc of projects.values()) {
    const teams = [...acc.teams.values()].sort(compareScopeBuckets);
    totalTeams += teams.length;
    const rollup = teams.reduce(
      (sum, team) => ({
        agents_total: sum.agents_total + team.agents_total,
        agents_online: sum.agents_online + team.agents_online,
        active_tasks: sum.active_tasks + team.active_tasks,
        open_tasks: sum.open_tasks + team.open_tasks,
        blocked_tasks: sum.blocked_tasks + team.blocked_tasks,
        waiting_review: sum.waiting_review + team.waiting_review,
        stale_tasks: sum.stale_tasks + team.stale_tasks,
        overdue_tasks: sum.overdue_tasks + team.overdue_tasks,
        checkin_due_tasks: sum.checkin_due_tasks + team.checkin_due_tasks,
        attention: sum.attention + team.attention,
      }),
      {
        agents_total: 0,
        agents_online: 0,
        active_tasks: 0,
        open_tasks: 0,
        blocked_tasks: 0,
        waiting_review: 0,
        stale_tasks: 0,
        overdue_tasks: 0,
        checkin_due_tasks: 0,
        attention: 0,
      },
    );
    projectSummaries.push({ project: acc.project, ...rollup, teams });
  }
  projectSummaries.sort(compareScopeBuckets);

  return {
    generated_at: now(),
    projects: projectSummaries,
    totals: {
      projects: projectSummaries.length,
      teams: totalTeams,
      agents: agents.length,
      agents_online: agents.filter((agent) => agent.presence === "online").length,
      active_tasks: projectSummaries.reduce((sum, project) => sum + project.active_tasks, 0),
      attention: projectSummaries.reduce((sum, project) => sum + project.attention, 0),
    },
  };
}

/**
 * Sort scope buckets so the ones a human should look at first float up:
 * attention desc, then online agents desc, then active tasks desc, then name
 * (named scopes before the null "unscoped"/"unteamed" bucket).
 */
interface ScopeBucketOrder {
  attention: number;
  agents_online: number;
  active_tasks: number;
  project?: string | null;
  team?: string | null;
}

function compareScopeBuckets(a: ScopeBucketOrder, b: ScopeBucketOrder): number {
  if (a.attention !== b.attention) return b.attention - a.attention;
  if (a.agents_online !== b.agents_online) return b.agents_online - a.agents_online;
  if (a.active_tasks !== b.active_tasks) return b.active_tasks - a.active_tasks;
  const an = a.project !== undefined ? a.project : a.team ?? null;
  const bn = b.project !== undefined ? b.project : b.team ?? null;
  if (an === null) return bn === null ? 0 : 1;
  if (bn === null) return -1;
  return an.localeCompare(bn);
}

export interface TimeseriesOptions extends CockpitFilters {
  project?: string;
  area?: string;
  team?: string;
  window_ms?: number;
  buckets?: number;
  days?: number;
  now_ms?: number;
}

export interface TimeseriesResult {
  now: number;
  window_ms: number;
  bucket_ms: number;
  buckets: Array<{ from: number; to: number }>;
  messages: number[];
  task_events: number[];
  activity: number[];
  totals: { messages: number; task_events: number };
  deltas: { messages_pct: number; task_events_pct: number };
  daily: { days: number; day_ms: number; tasks_created: number[]; from: number[] };
}

function scopedTimestamps(
  table: "messages" | "task_events" | "tasks",
  scope: TimeseriesOptions,
  sinceMs: number,
): number[] {
  const where: string[] = ["created_at >= ?"];
  const params: unknown[] = [sinceMs];
  if (scope.unscoped) where.push("project IS NULL");
  else if (scope.project !== undefined && scope.project !== PROJECT_WILDCARD) {
    validateProject(scope.project);
    where.push(scope.exact_project ? "project = ?" : "(project = ? OR project IS NULL)");
    params.push(scope.project);
  }
  if (scope.area !== undefined && scope.area !== AREA_WILDCARD) {
    validateArea(scope.area);
    where.push("(area = ? OR area IS NULL)");
    params.push(scope.area);
  }
  if (scope.unteamed) where.push("team IS NULL");
  else if (scope.team !== undefined && scope.team !== TEAM_WILDCARD) {
    validateTeam(scope.team);
    where.push("team = ?");
    params.push(scope.team);
  }
  // `table` is a fixed literal union, never user input — safe to interpolate.
  const rows = getDb()
    .prepare(`SELECT created_at FROM ${table} WHERE ${where.join(" AND ")}`)
    .all(...params) as Array<{ created_at: number }>;
  return rows.map((r) => r.created_at);
}

/**
 * Real time-series for the cockpit charts: message and task-event volume
 * bucketed over a rolling window, plus a daily tasks-created cadence and
 * percentage deltas versus the previous equal window. Pure read over existing
 * tables — no new columns, no stored aggregates. now_ms is injectable for tests.
 */
export function timeseries(opts: TimeseriesOptions = {}): TimeseriesResult {
  const nowMs = opts.now_ms ?? now();
  const buckets = Math.min(Math.max(opts.buckets ?? 24, 1), 168);
  const windowMs = Math.min(Math.max(opts.window_ms ?? 24 * 3600 * 1000, buckets), 31 * 24 * 3600 * 1000);
  const bucketMs = Math.max(1, Math.floor(windowMs / buckets));
  const span = bucketMs * buckets;
  const start = nowMs - span;
  const prevStart = start - span;
  const scope = opts;

  const msgTimes = scopedTimestamps("messages", scope, prevStart);
  const evtTimes = scopedTimestamps("task_events", scope, prevStart);

  const bucketize = (times: number[]): number[] => {
    const arr: number[] = new Array(buckets).fill(0);
    for (const t of times) {
      if (t < start || t > nowMs) continue;
      let i = Math.floor((t - start) / bucketMs);
      if (i >= buckets) i = buckets - 1;
      if (i < 0) i = 0;
      arr[i] = (arr[i] ?? 0) + 1;
    }
    return arr;
  };
  const inRange = (times: number[], lo: number, hi: number): number =>
    times.reduce((n, t) => n + (t >= lo && t < hi ? 1 : 0), 0);
  const pct = (cur: number, prev: number): number =>
    prev === 0 ? (cur === 0 ? 0 : 100) : Math.round(((cur - prev) / prev) * 100);

  const messages = bucketize(msgTimes);
  const taskEvents = bucketize(evtTimes);
  const activity = messages.map((m, i) => m + (taskEvents[i] ?? 0));
  const bucketRanges = Array.from({ length: buckets }, (_, i) => ({
    from: start + i * bucketMs,
    to: start + (i + 1) * bucketMs,
  }));
  const curMsg = inRange(msgTimes, start, nowMs + 1);
  const prevMsg = inRange(msgTimes, prevStart, start);
  const curEvt = inRange(evtTimes, start, nowMs + 1);
  const prevEvt = inRange(evtTimes, prevStart, start);

  const days = Math.min(Math.max(opts.days ?? 7, 1), 31);
  const dayMs = 24 * 3600 * 1000;
  const dayStart = nowMs - days * dayMs;
  const taskTimes = scopedTimestamps("tasks", scope, dayStart);
  const tasksDaily: number[] = new Array(days).fill(0);
  const dailyFrom = Array.from({ length: days }, (_, i) => dayStart + i * dayMs);
  for (const t of taskTimes) {
    if (t < dayStart || t > nowMs) continue;
    let i = Math.floor((t - dayStart) / dayMs);
    if (i >= days) i = days - 1;
    if (i < 0) i = 0;
    tasksDaily[i] = (tasksDaily[i] ?? 0) + 1;
  }

  return {
    now: nowMs,
    window_ms: span,
    bucket_ms: bucketMs,
    buckets: bucketRanges,
    messages,
    task_events: taskEvents,
    activity,
    totals: { messages: curMsg, task_events: curEvt },
    deltas: { messages_pct: pct(curMsg, prevMsg), task_events_pct: pct(curEvt, prevEvt) },
    daily: { days, day_ms: dayMs, tasks_created: tasksDaily, from: dailyFrom },
  };
}

export interface AgentNowOptions {
  agent: string;
  task_id?: number;
  phase?: string | null;
  note?: string | null;
  status?: AgentStatus;
}

export interface AgentNowResult {
  agent: Agent;
  task: Task | null;
  event: TaskEvent | null;
  suggested_next_actions: string[];
}

export function agentNow(opts: AgentNowOptions): AgentNowResult {
  validateName(opts.agent);
  const agent = setAgentStatus(opts.agent, opts.status ?? (opts.task_id !== undefined ? "working" : "idle"));
  let task: Task | null = null;
  let event: TaskEvent | null = null;

  if (opts.task_id !== undefined) {
    const current = getTask(opts.task_id);
    const nextState = current.state === "claimed" || current.state === "blocked" ? "working" : undefined;
    task = updateTask({
      agent: opts.agent,
      task_id: opts.task_id,
      state: nextState,
      phase: opts.phase,
    });
    if (opts.note !== undefined || opts.phase !== undefined) {
      event = recordTaskEvent({
        by_agent: opts.agent,
        task_id: opts.task_id,
        event_type: opts.phase !== undefined ? "phase" : "progress",
        phase: opts.phase,
        message: opts.note ?? (opts.phase ? `phase -> ${opts.phase}` : "progress update"),
        metadata: {
          status: agent.status,
        },
      });
      task = getTask(opts.task_id);
    }
  }

  return {
    agent,
    task,
    event,
    suggested_next_actions: [
      opts.task_id !== undefined ? `task #${opts.task_id} is visible in activity, cockpit, and task_result` : `agent ${opts.agent} status updated`,
      "Tell the user what changed and continue local work.",
    ],
  };
}

function sourceOrder(source: ActivityItem["source"]): number {
  switch (source) {
    case "message":
      return 0;
    case "task_event":
      return 1;
    case "test_result":
      return 2;
    case "decision":
      return 3;
    case "memory":
      return 4;
  }
}

export interface FinalReport {
  implemented: string[];
  not_implemented: string[];
  known_risks: string[];
  tests_passed: string[];
  test_results: TestResult[];
  manual_tests_needed: string[];
  warnings: string[];
  safe_to_commit: boolean;
  safe_to_push: boolean;
  safe_to_deploy: false;
}

export interface ReviewGateReport {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  final_report: FinalReport;
  board: ProjectBoard;
}

export function finalReport(opts: ListTasksOptions = {}): FinalReport & { owner_question_gate: ReturnType<typeof questionGate> } {
  const tasks = listTasks({ ...opts, include_terminal: true, limit: opts.limit ?? 500 });
  const testResults = listTestResults({ project: opts.project, area: opts.area, team: opts.team, limit: 100 });
  const report = buildFinalReport(tasks, testResults, finalReportWarnings(opts, tasks));
  const unresolved = unresolvedTaskQuestions(tasks.filter(t => t.state !== "failed" && t.state !== "canceled").map(t => t.id), 11);
  if (unresolved.length) {
    report.safe_to_commit = report.safe_to_push = false;
    for (const q of unresolved.slice(0,10)) report.known_risks.push(q.visible ? `Task #${q.task_id} needs a current answer to owner question #${q.id}.` : `Task #${q.task_id} has an unresolved dependency in its previous scope.`);
    if (unresolved.length > 10) report.known_risks.push("More unresolved task-question links exist. Inspect questions for the relevant tasks.");
  }
  return { ...report, owner_question_gate: questionGate(unresolved, 10) };
}

function finalReportWarnings(opts: ListTasksOptions, tasks: Task[]): string[] {
  const implementationTasks = tasks.filter((task) =>
    task.state === "completed" &&
    (task.mode === "edit_files" || task.mode === "propose_patch")
  );
  if (implementationTasks.length < 2) return [];
  const decisions = listDecisions({ project: opts.project, area: opts.area, team: opts.team, limit: 1 });
  const memories = listMemories({ project: opts.project, area: opts.area, team: opts.team, limit: 1 });
  if (decisions.length > 0 || memories.length > 0) return [];
  return [
    `${implementationTasks.length} completed implementation/proposal task(s), but no decisions or memories exist in this scope; briefs may lack reusable context. Record decisions, lessons, risks, or handoff notes when they are transferable.`,
  ];
}

export function reviewGate(opts: ListTasksOptions = {}): ReviewGateReport {
  const board = projectBoard(opts);
  const report = finalReport(opts);
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (board.active_tasks.length > 0) blockers.push(`${board.active_tasks.length} active task(s) still running`);
  if (board.blocked_tasks.length > 0) blockers.push(`${board.blocked_tasks.length} blocked task(s)`);
  if (board.waiting_review.length > 0) blockers.push(`${board.waiting_review.length} task(s) waiting for review`);
  if (board.waiting_acknowledgement.length > 0) warnings.push(`${board.waiting_acknowledgement.length} task(s) waiting for acknowledgement`);
  if (board.overdue_tasks.length > 0) blockers.push(`${board.overdue_tasks.length} overdue task(s)`);
  if (board.checkin_due_tasks.length > 0) warnings.push(`${board.checkin_due_tasks.length} task(s) due for check-in`);
  if (board.stale_tasks.length > 0) warnings.push(`${board.stale_tasks.length} stale task holder(s)`);
  if (board.scope_conflicts.length > 0) blockers.push(`${board.scope_conflicts.length} edit scope conflict(s)`);
  warnings.push(...report.warnings);
  if (!report.safe_to_commit) blockers.push("final_report says safe_to_commit=false");
  if (!report.safe_to_push) blockers.push("final_report says safe_to_push=false");
  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    final_report: report,
    board,
  };
}

// Project context deliberately does not use the legacy wildcard/global scope helpers.
interface KnowledgeRow extends Omit<Knowledge, "team" | "repo_id" | "paths" | "evidence" | "pinned" | "provenance"> {
  team: string;
  repo_id: string;
  paths: string;
  evidence: string;
  pinned: number;
}
interface KnowledgePreviewRow extends Omit<KnowledgeRow, "content" | "paths" | "evidence"> {
  content_chars: number;
  path_count: number;
  evidence_count: number;
}
const CURRENT_KNOWLEDGE = `NOT EXISTS (
  SELECT 1 FROM knowledge_revisions newer WHERE newer.project = k.project AND newer.team = k.team
    AND newer.repo_id = k.repo_id AND newer.key = k.key AND newer.version > k.version
)`;
const knowledgePreviewColumns = (labels:string) => `k.id, k.project, k.team, k.repo_id, k.task_id, k.key, k.version,
  k.kind, k.status, ${labels}, k.pinned, k.by_agent, k.created_at,
  length(k.content) AS content_chars, json_array_length(k.paths) AS path_count,
  json_array_length(k.evidence) AS evidence_count`;
const KNOWLEDGE_PREVIEW_COLUMNS = knowledgePreviewColumns("k.title, k.summary");
const RANK_PREVIEW_COLUMNS = knowledgePreviewColumns("substr(k.title,1,200) AS title, substr(k.summary,1,2000) AS summary");

function requireContextWriter(opts: ProjectScope & { by_agent: string; task_id?: number }): void {
  validateName(opts.by_agent);
  requireAgent(opts.by_agent);
  if (opts.task_id !== undefined) requireContextTask(opts.task_id, opts);
}

function requireContextTask(taskId: number, scope: ProjectScope): void {
  const task = getDb().prepare("SELECT 1 FROM tasks WHERE id = ? AND project = ? AND team IS ?")
    .get(taskId, scope.project, scope.team ?? null);
  if (!task) throw new BusError("TASK_FORBIDDEN", "task does not exist in the exact project/team scope");
}

type ReservationScope = ProjectScope & {repo_id:string};
type ReservationRow = Omit<EditReservation,"paths"|"state"|"team"> & {
  paths:string; team:string; initial_ttl:number; allow_conflicts:number;
};
const reservationScopeSql = "project=? AND team=? AND repo_id=?";
const reservationBinds = (s:ReservationScope) => [s.project,s.team??"",s.repo_id];
function reservationView(row:ReservationRow, at:number):EditReservation {
  return {id:row.id,project:row.project,team:row.team||null,repo_id:row.repo_id,by_agent:row.by_agent,request_id:row.request_id,
    paths:JSON.parse(row.paths) as string[],task_id:row.task_id,version:row.version,created_at:row.created_at,
    updated_at:row.updated_at,expires_at:row.expires_at,released_at:row.released_at,
    state:row.released_at!==null?"released":row.expires_at<=at?"expired":"active"};
}

function reservationConflicts(s:ReservationScope, paths:string, at:number, exclude:number) {
  const db=getDb();
  const live="r.project=@project AND r.repo_id=@repo AND r.id!=@exclude AND r.released_at IS NULL AND r.expires_at>@at";
  // instr is literal and case-sensitive. Only an explicit trailing slash matches descendants.
  const overlaps=`(p.value=q.value OR (substr(p.value,-1)='/' AND instr(q.value,p.value)=1)
    OR (substr(q.value,-1)='/' AND instr(p.value,q.value)=1))`;
  const params={project:s.project,team:s.team??"",repo:s.repo_id,paths,at,exclude};
  // Check existence per requested path. The number of other teams/rows never affects the preview cap.
  const cross=db.prepare(`SELECT q.value FROM json_each(@paths) q WHERE EXISTS (
    SELECT 1 FROM edit_reservations r,json_each(r.paths) p WHERE ${live} AND r.team!=@team AND ${overlaps})`
  ).pluck().all(params) as string[];
  const local=db.prepare(`SELECT r.id AS reservation_id,r.by_agent,r.expires_at,
    (SELECT json_group_array(q.value) FROM json_each(@paths) q WHERE EXISTS
      (SELECT 1 FROM json_each(r.paths) p WHERE ${overlaps})) AS overlapping
    FROM edit_reservations r WHERE ${live} AND r.team=@team AND overlapping!='[]'
    ORDER BY r.id DESC LIMIT 101`).all(params) as {reservation_id:number;by_agent:string;expires_at:number;overlapping:string}[];
  const conflicts:EditReservationConflict[]=cross.length?[{cross_team:true,paths:cross}]:[];
  const room=100-conflicts.length;
  for(const {overlapping,...detail} of local.slice(0,room)) conflicts.push({...detail,paths:JSON.parse(overlapping) as string[]});
  return {conflicts,conflicts_truncated:local.length>room};
}

function rejectReservationOverlap():never {
  throw new BusError("EDIT_RESERVATION_CONFLICT","Requested paths overlap an active advisory reservation.");
}

type TaskEditBinding={task_id:number;project:string;team:string|null;area:string|null;repo_id:string;holder:string;
  reservation_id:number;accepted_version:number;paths:string;bound_at:number;epoch:number;invalidated:number};
function editCitation(b:TaskEditBinding):EditReservationCitation {
  return {repo_id:b.repo_id,reservation_id:b.reservation_id,accepted_version:b.accepted_version,
    paths:JSON.parse(b.paths) as string[],bound_by:b.holder,bound_at:b.bound_at};
}
function taskBinding(id:number) {
  return getDb().prepare("SELECT * FROM task_edit_bindings WHERE task_id=?").get(id) as TaskEditBinding|undefined;
}
function canonicalTaskEdits(t:TaskRow):string[]|undefined {
  if(!["edit_files","propose_patch"].includes(t.mode)) return undefined;
  try { return ReserveEdits.shape.paths.safeParse(JSON.parse(t.edit_scope)).data; }
  catch { return undefined; }
}
function validEditTaskScope(t:TaskRow,repo_id:string) {
  return ReadEditReservations.safeParse({project:t.project,team:t.team??undefined,repo_id}).success &&
    (t.area===null || ReadEditReservations.shape.project.safeParse(t.area).success);
}
function pathsCovered(taskPaths:string[],reserved:string[]) {
  return taskPaths.every(p=>reserved.some(r=>r===p || (r.endsWith("/") && p.startsWith(r))));
}
function inspectEditBinding(t:TaskRow,b:TaskEditBinding,at:number,holder:string|null=t.claimed_by):TaskEditGuard {
  const hidden={binding:null,status:"stale",as_of:at,expires_at:null,conflicts:[],conflicts_truncated:false,advisory:true} as const;
  if(b.invalidated || t.project!==b.project || t.team!==b.team || t.area!==b.area || holder!==b.holder) return {...hidden,conflicts:[]};
  const guard:TaskEditGuard={...hidden,binding:editCitation(b),conflicts:[]};
  const paths=canonicalTaskEdits(t);
  if(!validEditTaskScope(t,b.repo_id) || !paths || JSON.stringify(paths)!==b.paths) return guard;
  const r=getDb().prepare(`SELECT * FROM edit_reservations WHERE id=? AND task_id=? AND project=? AND team=? AND repo_id=? AND by_agent=?`)
    .get(b.reservation_id,t.id,t.project,t.team??"",b.repo_id,holder) as ReservationRow|undefined;
  if(!r) return guard;
  guard.expires_at=r.expires_at;
  if(r.version<b.accepted_version || !pathsCovered(paths,JSON.parse(r.paths) as string[])) return guard;
  if(r.released_at!==null) return {...guard,status:"released"};
  if(r.expires_at<=at) return {...guard,status:"expired"};
  const warnings=reservationConflicts({project:b.project,team:b.team??undefined,repo_id:b.repo_id},b.paths,at,r.id);
  return {...guard,...warnings,status:warnings.conflicts.length?(r.allow_conflicts?"override":"conflicted"):"active"};
}
function requireLiveEditGuard(guard:TaskEditGuard) {
  if(guard.status==="conflicted") rejectReservationOverlap();
  if(guard.status==="expired" || guard.status==="released")
    throw new BusError("EDIT_GUARD_UNAVAILABLE","No live owned edit reservation for this task.");
  if(guard.status!=="active" && guard.status!=="override")
    throw new BusError("EDIT_GUARD_STALE","Task edit binding no longer matches.");
}
function taskEditGuard(t:TaskRow,at:number):TaskEditGuard|undefined {
  const b=taskBinding(t.id);
  return b?inspectEditBinding(t,b,at):undefined;
}
// Caller supplies the current/prospective holder only after normal task authority checks.
function bindTaskEdits(t:TaskRow,holder:string,raw:EditReservationRef|undefined,at:number,persist=true):TaskEditGuard|undefined {
  const old=taskBinding(t.id);
  if(raw===undefined) {
    if(!old) return undefined;
    const guard=inspectEditBinding(t,old,at,holder);requireLiveEditGuard(guard);return guard;
  }
  const parsed=EditReservationRef.safeParse(raw),paths=canonicalTaskEdits(t);
  if(!parsed.success || !paths || !validEditTaskScope(t,parsed.data.repo_id))
    throw new BusError("EDIT_GUARD_INVALID","A concrete task scope and canonical nonempty edit scope are required.");
  const ref=parsed.data;
  if(old && old.repo_id!==ref.repo_id) throw new BusError("EDIT_GUARD_STALE","Enrolled task repository cannot change.");
  const r=getDb().prepare(`SELECT * FROM edit_reservations WHERE id=? AND task_id=? AND project=? AND team=? AND repo_id=? AND by_agent=?`)
    .get(ref.reservation_id,t.id,t.project,t.team??"",ref.repo_id,holder) as ReservationRow|undefined;
  if(!r || r.released_at!==null || r.expires_at<=at)
    throw new BusError("EDIT_GUARD_UNAVAILABLE","No live owned edit reservation for this task.");
  if(r.version!==ref.expected_version) throw new BusError("EDIT_GUARD_STALE","Reservation version no longer matches.");
  if(!pathsCovered(paths,JSON.parse(r.paths) as string[]))
    throw new BusError("EDIT_GUARD_INVALID","Reservation does not cover canonical task edit paths.");
  const b:TaskEditBinding={task_id:t.id,project:t.project!,team:t.team,area:t.area,repo_id:ref.repo_id,holder,
    reservation_id:r.id,accepted_version:r.version,paths:JSON.stringify(paths),bound_at:at,epoch:old?.epoch??0,invalidated:0};
  const guard=inspectEditBinding(t,b,at,holder);requireLiveEditGuard(guard);
  if(persist) getDb().prepare(`INSERT INTO task_edit_bindings(task_id,project,team,area,repo_id,holder,reservation_id,accepted_version,paths,bound_at,epoch,invalidated)
    VALUES(@task_id,@project,@team,@area,@repo_id,@holder,@reservation_id,@accepted_version,@paths,@bound_at,@epoch,0)
    ON CONFLICT(task_id) DO UPDATE SET project=excluded.project,team=excluded.team,area=excluded.area,holder=excluded.holder,
      reservation_id=excluded.reservation_id,accepted_version=excluded.accepted_version,paths=excluded.paths,bound_at=excluded.bound_at,invalidated=0`).run(b);
  return guard;
}
const attemptEditGuard:AttemptEditGuard=(s,at)=>{
  const t=getTaskRow(s.task_id);
  if(s.action==="start") {
    const guard=bindTaskEdits(t,s.agent,s.edit_reservation,at);
    return guard?{citation:guard.binding!,expires_at:guard.expires_at!,epoch:taskBinding(t.id)!.epoch}:undefined;
  }
  const a=getDb().prepare(`SELECT task_id,project,team,area,edit_reservation,edit_guard_epoch FROM execution_attempts WHERE id=? AND task_id=?`)
    .get(s.attempt_id!,s.task_id) as {task_id:number;project:string;team:string|null;area:string|null;edit_reservation:string|null;edit_guard_epoch:number|null};
  if(a.edit_reservation===null) {
    if(taskBinding(t.id)) throw new BusError("EDIT_GUARD_STALE","Attempt predates task enrollment.");
    return undefined;
  }
  const c=JSON.parse(a.edit_reservation) as EditReservationCitation;
  const current=taskBinding(t.id);
  if(!current || a.edit_guard_epoch===null || current.invalidated || current.epoch!==a.edit_guard_epoch)
    throw new BusError("EDIT_GUARD_STALE","Task changed after this attempt reservation was pinned.");
  const b:TaskEditBinding={task_id:a.task_id,project:a.project,team:a.team,area:a.area,repo_id:c.repo_id,
    holder:c.bound_by,reservation_id:c.reservation_id,accepted_version:c.accepted_version,paths:JSON.stringify(c.paths),bound_at:c.bound_at,
    epoch:a.edit_guard_epoch,invalidated:0};
  const guard=inspectEditBinding(t,b,at,s.agent);requireLiveEditGuard(guard);
  return {citation:c,expires_at:guard.expires_at!,epoch:a.edit_guard_epoch};
};

export function reserveEdits(input:unknown) {
  const s=parseProjectInput(ReserveEdits,input),db=getDb();
  return db.transaction(()=>{
    const at=now(),paths=JSON.stringify(s.paths),b=reservationBinds(s);
    requireAgent(s.by_agent);
    const old=db.prepare(`SELECT * FROM edit_reservations WHERE ${reservationScopeSql} AND by_agent=? AND request_id=?`)
      .get(...b,s.by_agent,s.request_id) as ReservationRow|undefined;
    if(old && (old.paths!==paths || old.task_id!==(s.task_id??null) || old.initial_ttl!==s.ttl_seconds ||
      old.allow_conflicts!==Number(s.allow_conflicts))) throw new BusError("EDIT_RESERVATION_CONFLICT","Request ID was already used with different inputs.");
    // A retry returns the original record even if its task has since moved or its lease ended.
    if(!old && s.task_id!==undefined) requireContextTask(s.task_id,s);
    const warnings=reservationConflicts(s,paths,at,old?.id??0);
    if(!old && !s.allow_conflicts && warnings.conflicts.length) rejectReservationOverlap();
    const row=old??db.prepare(`INSERT INTO edit_reservations
      (project,team,repo_id,by_agent,request_id,paths,task_id,initial_ttl,allow_conflicts,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
      .get(...b,s.by_agent,s.request_id,paths,s.task_id??null,s.ttl_seconds,Number(s.allow_conflicts),at,at,at+s.ttl_seconds*1000) as ReservationRow;
    return {reservation:reservationView(row,at),replayed:!!old,advisory:true as const,...warnings};
  }).immediate();
}

export function listEditReservations(input:unknown) {
  const s=parseProjectInput(ReadEditReservations,input),at=now();
  const filter={active:" AND released_at IS NULL AND expires_at>?",expired:" AND released_at IS NULL AND expires_at<=?",
    released:" AND released_at IS NOT NULL",all:""}[s.state];
  const rows=getDb().prepare(`SELECT * FROM edit_reservations WHERE ${reservationScopeSql}${filter}
    ${s.before_id===undefined?"":"AND id<?"} ORDER BY id DESC LIMIT ?`).all(...reservationBinds(s),
    ...(s.state==="active"||s.state==="expired"?[at]:[]),...(s.before_id===undefined?[]:[s.before_id]),s.limit+1) as ReservationRow[];
  const items=rows.slice(0,s.limit).map(r=>reservationView(r,at)),has_more=rows.length>s.limit;
  return {items,has_more,next_cursor:has_more?items[items.length-1]!.id:null,as_of:at,advisory:true as const};
}

export function updateEditReservation(input:unknown) {
  const s=parseProjectInput(UpdateEditReservation,input),db=getDb();
  return db.transaction(()=>{
    const at=now(),b=reservationBinds(s);
    requireAgent(s.by_agent);
    const row=db.prepare(`SELECT * FROM edit_reservations WHERE ${reservationScopeSql} AND id=?`).get(...b,s.reservation_id) as ReservationRow|undefined;
    if(!row) throw new BusError("EDIT_RESERVATION_NOT_FOUND","No reservation in the exact requested scope.");
    if(row.by_agent!==s.by_agent) throw new BusError("EDIT_RESERVATION_FORBIDDEN","Only the reservation holder may update it.");
    const stale=()=>new BusError("EDIT_RESERVATION_VERSION_CONFLICT","Reservation version no longer matches.");
    if(row.version!==s.expected_version) throw stale();
    if(row.released_at!==null) {
      if(s.action==="release") return {reservation:reservationView(row,at),advisory:true as const};
      throw new BusError("EDIT_RESERVATION_CLOSED","Released reservations cannot be renewed.");
    }
    if(s.action==="renew") {
      if(row.expires_at<=at) throw new BusError("EDIT_RESERVATION_EXPIRED","Expired reservations cannot be renewed; acquire a fresh request.");
      if(row.task_id!==null) requireContextTask(row.task_id,s);
      if(!row.allow_conflicts && reservationConflicts(s,row.paths,at,row.id).conflicts.length) rejectReservationOverlap();
    }
    const updated=db.prepare(`UPDATE edit_reservations SET expires_at=?,released_at=?,updated_at=?,version=version+1
      WHERE id=? AND version=? RETURNING *`).get(s.action==="renew"?at+(s.ttl_seconds??900)*1000:row.expires_at,
      s.action==="release"?at:null,at,row.id,s.expected_version) as ReservationRow|undefined;
    if(!updated) throw stale();
    return {reservation:reservationView(updated,at),advisory:true as const};
  }).immediate();
}

function toKnowledge(row: KnowledgeRow): Knowledge {
  return { ...row, team: row.team || null, repo_id: row.repo_id || null,
    paths: JSON.parse(row.paths) as string[], evidence: JSON.parse(row.evidence) as Knowledge["evidence"],
    pinned: row.pinned === 1, provenance: "caller_reported" };
}

function toKnowledgePreview(row: KnowledgePreviewRow, chars: number): KnowledgePreview {
  return { ...row, team: row.team || null, repo_id: row.repo_id || null,
    title: row.title.slice(0, chars), summary: row.summary.slice(0, chars),
    pinned: row.pinned === 1, provenance: "caller_reported",
    preview_truncated: row.title.length > chars || row.summary.length > chars };
}

function readGoalData(content: string): GoalStatusData {
  let value: unknown;
  try { value = JSON.parse(content); }
  catch { throw new BusError("INVALID_INPUT", "Goal status content must be valid JSON"); }
  return parseProjectInput(goalStatusDataSchema, value);
}

function validateGoalKnowledge(opts: ReturnType<typeof writeKnowledgeSchema.parse>, current?: { kind: string; content: string }, operator: false | { takeover: boolean } = false): void {
  if (opts.kind !== "goal_status" || !opts.key.startsWith(GOAL_STATUS_PREFIX) || (current && current.kind !== "goal_status")) {
    throw new BusError("INVALID_INPUT", "Goal status keys cannot be converted to or from other knowledge kinds");
  }
  parseProjectInput(goalIdSchema, opts.key.slice(GOAL_STATUS_PREFIX.length));
  if (opts.status === "proposed" || opts.task_id !== undefined) throw new BusError("INVALID_INPUT", "Goal status uses active/archived and data.task_ids");
  const data = readGoalData(opts.content);
  const previous = current ? readGoalData(current.content) : null;
  const maintainer = previous?.owner ?? data.owner;
  if (operator && (!current && operator.takeover || opts.by_agent !== LOCAL_GOAL_OPERATOR || data.owner !== LOCAL_GOAL_OPERATOR)) throw new BusError("INVALID_INPUT", "Invalid local operator goal action");
  if (opts.by_agent !== maintainer && !(operator && operator.takeover)) throw new BusError("TASK_FORBIDDEN", "GOAL_OWNER_REQUIRED: only the current maintainer can update or explicitly take over this goal");
  for (const name of operator ? [] : [opts.by_agent, data.owner]) {
    if (name === LOCAL_GOAL_OPERATOR) throw new BusError("TASK_FORBIDDEN", "Local operator attribution is reserved for the Local UI path");
    const agent = requireAgent(name);
    if (agent.project !== opts.project || agent.team !== (opts.team ?? null)) throw new BusError("TASK_FORBIDDEN", "Goal author and maintainer must be registered in the exact project/team scope");
  }
  for (const taskId of data.task_ids) requireContextTask(taskId, opts);
  for (const ref of [...data.evidence, ...data.checks.flatMap(check => check.evidence)]) {
    if (ref.source === "task") {
      if (!/^[1-9][0-9]*$/.test(ref.ref) || !Number.isSafeInteger(Number(ref.ref))) throw new BusError("INVALID_INPUT", "Task evidence requires a numeric task ID");
      requireContextTask(Number(ref.ref), opts);
    }
    if (ref.source === "message") {
      if (!/^[1-9][0-9]*$/.test(ref.ref) || !Number.isSafeInteger(Number(ref.ref)) || !getDb().prepare("SELECT 1 FROM messages WHERE id = ? AND project = ? AND team IS ?").get(Number(ref.ref), opts.project, opts.team ?? null)) {
        throw new BusError("INVALID_INPUT", "Message evidence must identify a message in this exact project/team scope");
      }
    }
  }
  for (const stream of data.coverage.threads) {
    if (!getDb().prepare("SELECT 1 FROM messages WHERE thread_id = ? AND project = ? AND team IS ? LIMIT 1").get(stream.thread_id, opts.project, opts.team ?? null) ||
      (stream.through_message_id !== 0 && !getDb().prepare("SELECT 1 FROM messages WHERE id = ? AND thread_id = ? AND project = ? AND team IS ?").get(stream.through_message_id, stream.thread_id, opts.project, opts.team ?? null))) {
      throw new BusError("INVALID_INPUT", "GOAL_COVERAGE_INVALID: thread checkpoint must reference a scoped existing message (or 0)");
    }
  }
  for (const stream of data.coverage.tasks) {
    if (stream.through_event_id !== 0 && !getDb().prepare("SELECT 1 FROM task_events WHERE id = ? AND task_id = ? AND project = ? AND team IS ?").get(stream.through_event_id, stream.task_id, opts.project, opts.team ?? null)) {
      throw new BusError("INVALID_INPUT", "GOAL_COVERAGE_INVALID: task checkpoint must reference a scoped event (or 0)");
    }
  }
  // Coverage cannot silently forget a stream or move backward on an update.
  for (const old of previous?.coverage.threads ?? []) {
    const next = data.coverage.threads.find(s => s.thread_id === old.thread_id);
    if (!next || next.through_message_id < old.through_message_id) throw new BusError("INVALID_INPUT", "GOAL_COVERAGE_INVALID: retain thread coverage and monotonic checkpoints");
  }
  for (const old of previous?.coverage.tasks ?? []) {
    const next = data.coverage.tasks.find(s => s.task_id === old.task_id);
    if (!next || next.through_event_id < old.through_event_id) throw new BusError("INVALID_INPUT", "GOAL_COVERAGE_INVALID: retain task coverage and monotonic checkpoints");
  }
  opts.summary = goalStatusSummary(data);
  opts.content = JSON.stringify(data);
  opts.evidence = data.evidence;
}

export function writeGoalStatus(input: WriteGoalStatusOptions): GoalStatusResult {
  const { goal_id, data, archived, ...opts } = parseProjectInput(writeGoalStatusSchema, input);
  return getDb().transaction(() => {
    const saved = writeKnowledge({ ...opts, key: GOAL_STATUS_PREFIX + goal_id, kind: "goal_status", status: archived ? "archived" : "active",
      summary: goalStatusSummary(data), content: JSON.stringify(data), evidence: data.evidence, pinned: !archived });
    return getGoalStatus({ project: opts.project, team: opts.team, repo_id: opts.repo_id, goal_id, version: saved.version });
  }).immediate();
}

export function writeLocalGoalStatus(input: unknown): GoalStatusResult {
  const { goal_id, data: supplied, archived, takeover, ...opts } = parseProjectInput(writeLocalGoalStatusSchema, input);
  const data = parseProjectInput(goalStatusDataSchema, { ...supplied, owner: LOCAL_GOAL_OPERATOR });
  return getDb().transaction(() => {
    const saved = writeKnowledgeInternal({ ...opts, by_agent: LOCAL_GOAL_OPERATOR, key: GOAL_STATUS_PREFIX + goal_id, kind: "goal_status",
      status: archived ? "archived" : "active", summary: goalStatusSummary(data), content: JSON.stringify(data), evidence: data.evidence, pinned: !archived }, { takeover });
    return getGoalStatus({ project: opts.project, team: opts.team, repo_id: opts.repo_id, goal_id, version: saved.version });
  }).immediate();
}

function goalExists(input: GetGoalStatusOptions): boolean {
  const s = parseProjectInput(getGoalStatusSchema, input);
  return !!getDb().prepare("SELECT 1 FROM knowledge_revisions WHERE project=? AND team=? AND repo_id=? AND key=? AND kind='goal_status' LIMIT 1")
    .get(s.project, s.team ?? "", s.repo_id ?? "", GOAL_STATUS_PREFIX + s.goal_id);
}

function liveGoalLinks(s: GetGoalStatusOptions): NonNullable<GoalStatusResult["live_links"]> {
  const params = [s.project, s.team ?? null, s.repo_id ?? null, s.goal_id];
  const pageSize = 5;
  const questions = getDb().prepare(`SELECT id,project,area,team,repo_id,version,substr(question,1,180) AS preview
    FROM owner_questions WHERE project=? AND team IS ? AND repo_id IS ? AND goal_id=? AND state='open'
    ${s.before_question_id === undefined ? "" : "AND id<?"} ORDER BY id DESC LIMIT ?`)
    .all(...params, ...(s.before_question_id === undefined ? [] : [s.before_question_id]), pageSize + 1) as
    (Pick<OwnerQuestionRow, "id"|"project"|"area"|"team"|"repo_id"|"version"> & { preview: string })[];
  const decisions = getDb().prepare(`SELECT id,area,supersedes_id,substr(decision,1,180) AS preview,
    COALESCE(json_extract(source_json,'$.verification'),'legacy_unattributed') AS verification
    FROM decisions d WHERE project=? AND team IS ? AND repo_id IS ? AND goal_id=?
    AND NOT EXISTS(SELECT 1 FROM decisions n WHERE n.supersedes_id=d.id)
    ${s.before_decision_id === undefined ? "" : "AND id<?"} ORDER BY id DESC LIMIT ?`)
    .all(...params, ...(s.before_decision_id === undefined ? [] : [s.before_decision_id]), pageSize + 1) as NonNullable<GoalStatusResult["live_links"]>["decisions"];
  return { questions: questions.slice(0, pageSize).map(q => ({ lookup: questionLookup(q), preview: q.preview, version: q.version })),
    decisions: decisions.slice(0, pageSize), next_question_cursor: questions.length > pageSize ? questions[pageSize-1]!.id : null,
    next_decision_cursor: decisions.length > pageSize ? decisions[pageSize-1]!.id : null };
}

export function getGoalStatus(input: GetGoalStatusOptions): GoalStatusResult {
  const { goal_id, stale_after_ms, before_question_id, before_decision_id, ...opts } = parseProjectInput(getGoalStatusSchema, input);
  return getDb().transaction(() => {
    const row = getKnowledge({ ...opts, key: GOAL_STATUS_PREFIX + goal_id });
    const at = now();
    const result: GoalStatusResult = { record: row, data: null, coverage: [], linked_tasks: [], warnings: [], age_ms: null, stale: true,
      as_of: at, coverage_scope: "declared_streams_only", provenance: "caller_reported", writer: null, latest_version: null, live_links: null };
    if (!row) return result;
    if (row.kind !== "goal_status") throw new BusError("INVALID_INPUT", "The reserved key is not a goal status");
    const data = readGoalData(row.content); result.data = data;
    result.live_links = liveGoalLinks({ ...opts, goal_id, before_question_id, before_decision_id });
    const authorship = getDb().prepare("SELECT takeover FROM local_goal_authorship WHERE revision_id = ?").get(row.id) as { takeover: number } | undefined;
    result.writer = { kind: authorship ? "local_operator" : "agent", takeover: authorship?.takeover === 1 };
    result.latest_version = getKnowledge({ project: opts.project, team: opts.team, repo_id: opts.repo_id, key: row.key })!.version;
    result.age_ms = Math.max(0, at - row.created_at);
    result.stale = at < row.created_at || result.age_ms > stale_after_ms;
    for (const stream of data.coverage.threads) {
      const counts = getDb().prepare("SELECT MAX(id) AS latest, SUM(CASE WHEN id > ? THEN 1 ELSE 0 END) AS pending FROM messages WHERE thread_id = ? AND project = ? AND team IS ?")
        .get(stream.through_message_id, stream.thread_id, opts.project, opts.team ?? null) as { latest: number | null; pending: number | null };
      const unknown = counts.latest === null || counts.latest < stream.through_message_id;
      result.coverage.push({ stream: "thread", key: stream.thread_id, through_id: stream.through_message_id, latest_id: counts.latest,
        unreflected_count: unknown ? null : counts.pending ?? 0, state: unknown ? "unknown" : counts.pending ? "unreflected" : "reflected" });
    }
    for (const taskId of data.task_ids) {
      const task = getDb().prepare("SELECT id, title, state, claimed_by, updated_at, area FROM tasks WHERE id = ? AND project = ? AND team IS ?").get(taskId, opts.project, opts.team ?? null) as (ContextTask & {area:string|null}) | undefined;
      if (task) {
        const {area,...preview}=task;
        result.linked_tasks.push({...preview,lookup:{project:opts.project,...(opts.team ? {team:opts.team} : {}),
          ...(area ? {area} : {}),task_id:taskId}});
      } else result.linked_tasks.push({ id: taskId, unavailable: true });
      if (!task) result.warnings.push(`Task #${taskId} is unavailable in this scope.`);
      else if (data.state === "complete" && task.state !== "completed") result.warnings.push(`Goal reports complete; task #${taskId} is currently ${task.state}.`);
      const stream = data.coverage.tasks.find(s => s.task_id === taskId);
      if (!stream) { result.warnings.push(`Task #${taskId} has no event coverage checkpoint.`); continue; }
      const counts = getDb().prepare("SELECT MAX(id) AS latest, SUM(CASE WHEN id > ? THEN 1 ELSE 0 END) AS pending FROM task_events WHERE task_id = ? AND project = ? AND team IS ?")
        .get(stream.through_event_id, taskId, opts.project, opts.team ?? null) as { latest: number | null; pending: number | null };
      const unknown = !task || (counts.latest ?? 0) < stream.through_event_id;
      result.coverage.push({ stream: "task_events", key: String(taskId), through_id: stream.through_event_id, latest_id: task ? counts.latest ?? 0 : null,
        unreflected_count: unknown ? null : counts.pending ?? 0, state: unknown ? "unknown" : counts.pending ? "unreflected" : "reflected" });
    }
    if (!result.coverage.length) result.warnings.push("No activity coverage checkpoints recorded.");
    return result;
  })();
}

type AssessmentTarget = {project:string;team?:string;repo_id?:string;key:string;knowledge_version:number};
type AssessmentRow = Omit<KnowledgeAssessment,"team"|"repo_id"|"evidence"|"verification"> & {team:string;repo_id:string;evidence:string};
const assessmentColumns = `a.id,a.assessment_version,a.knowledge_id,a.project,a.team,a.repo_id,a.key,a.knowledge_version,
  a.by_agent,a.origin,a.verdict,a.method,a.summary,a.evidence,a.observed_at,a.recorded_at,a.request_id`;
const currentAssessment = `NOT EXISTS(SELECT 1 FROM knowledge_assessments newer
  WHERE newer.knowledge_id=a.knowledge_id AND newer.by_agent=a.by_agent AND newer.origin=a.origin
    AND newer.assessment_version>a.assessment_version)`;

function assessmentView(row:AssessmentRow):KnowledgeAssessment {
  return {...row,team:row.team||null,repo_id:row.repo_id||null,evidence:JSON.parse(row.evidence),verification:"reported_only"};
}

function assessmentSource(s:AssessmentTarget):{id:number;version:number} {
  const source=getDb().prepare(`SELECT id,version FROM knowledge_revisions
    WHERE project=? AND team=? AND repo_id=? AND key=? AND version=?`)
    .get(s.project,s.team??"",s.repo_id??"",s.key,s.knowledge_version) as {id:number;version:number}|undefined;
  if(!source) throw new BusError("KNOWLEDGE_ASSESSMENT_NOT_FOUND","No knowledge revision in the exact requested scope.");
  return source;
}

// Only aggregate headers are read, never evidence bodies. Candidate IDs are already scope-filtered.
function knowledgeAssessmentSummaries(rows:readonly {id:number;version:number}[]):Map<number,KnowledgeAssessmentSummary> {
  const summaries=new Map<number,KnowledgeAssessmentSummary>();
  if(!rows.length) return summaries;
  const versions=new Map(rows.map(r=>[r.id,r.version]));
  const counts=getDb().prepare(`SELECT a.knowledge_id,COUNT(*) AS current_reports,
    SUM(a.verdict='supported') AS supported,SUM(a.verdict='disputed') AS disputed,
    SUM(a.verdict='stale') AS stale,SUM(a.verdict='inconclusive') AS inconclusive,MAX(a.recorded_at) AS latest_at
    FROM knowledge_assessments a WHERE a.knowledge_id IN (${[...versions].map(()=>"?").join(",")})
    AND ${currentAssessment} GROUP BY a.knowledge_id`).all(...versions.keys()) as
    Array<Omit<KnowledgeAssessmentSummary,"knowledge_version"|"verification"> & {knowledge_id:number}>;
  for(const {knowledge_id,...summary} of counts) summaries.set(knowledge_id,
    {...summary,knowledge_version:versions.get(knowledge_id)!,verification:"reported_only"});
  return summaries;
}

function withAssessmentSummaries<T extends {id:number;version:number}>(rows:T[]):Array<T & {assessment_summary?:KnowledgeAssessmentSummary}> {
  const summaries=knowledgeAssessmentSummaries(rows);
  return rows.map(row=>{
    const summary=summaries.get(row.id);
    return summary ? {...row,assessment_summary:summary} : row;
  });
}

export function assessKnowledge(input:unknown) {
  return assessKnowledgeInternal(parseProjectInput(assessKnowledgeSchema,input),false);
}

// Trusted Local UI only: no caller-supplied identity and no agent registration side effect.
export function assessKnowledgeAsOperator(input:unknown) {
  const s=parseProjectInput(assessKnowledgeAsOperatorSchema,input);
  return assessKnowledgeInternal({...s,by_agent:LOCAL_GOAL_OPERATOR},true);
}

function assessKnowledgeInternal(s:ReturnType<typeof assessKnowledgeSchema.parse>,operator:boolean) {
  const db=getDb(),origin=operator ? "local_operator" : "agent_reported";
  const digest=createHash("sha256").update(JSON.stringify({...s,origin})).digest("hex");
  try {
    return db.transaction(()=>{
      const at=now();
      if(!operator) {
        const actor=db.prepare("SELECT project,team,paused FROM agents WHERE name=? AND removed_at IS NULL")
          .get(s.by_agent) as {project:string|null;team:string|null;paused:number}|undefined;
        if(s.by_agent===LOCAL_GOAL_OPERATOR || !actor || actor.paused || actor.project!==s.project ||
          actor.team!==(s.team??null) || actor.project==="*" || actor.team==="*")
          throw new BusError("KNOWLEDGE_ASSESSMENT_FORBIDDEN","A registered writer in the exact project/team is required.");
      }
      if(s.observed_at>at) throw new BusError("INVALID_INPUT","Assessment observation time is in the future.");
      const source=assessmentSource(s);
      const replay=db.prepare(`SELECT ${assessmentColumns},a.request_hash FROM knowledge_assessments a
        WHERE a.by_agent=? AND a.origin=? AND a.request_id=?`).get(s.by_agent,origin,s.request_id) as
        (AssessmentRow & {request_hash:string})|undefined;
      if(replay) {
        if(replay.request_hash!==digest) throw new BusError("KNOWLEDGE_ASSESSMENT_CONFLICT","Request ID already used with different assessment inputs.");
        const {request_hash,...row}=replay;
        return {assessment:assessmentView(row),assessment_summary:knowledgeAssessmentSummaries([source]).get(source.id)!};
      }
      const latest=db.prepare(`SELECT assessment_version FROM knowledge_assessments
        WHERE knowledge_id=? AND by_agent=? AND origin=? ORDER BY assessment_version DESC LIMIT 1`)
        .get(source.id,s.by_agent,origin) as {assessment_version:number}|undefined;
      if(s.expected_version!==(latest?.assessment_version??0))
        throw new BusError("KNOWLEDGE_ASSESSMENT_CONFLICT","Assessment writer version does not match.");
      const id=db.prepare(`INSERT INTO knowledge_assessments
        (knowledge_id,project,team,repo_id,key,knowledge_version,by_agent,origin,assessment_version,request_id,request_hash,
          verdict,method,summary,evidence,observed_at,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(source.id,s.project,s.team??"",s.repo_id??"",s.key,s.knowledge_version,s.by_agent,origin,s.expected_version+1,
          s.request_id,digest,s.verdict,s.method,s.summary,JSON.stringify(s.evidence),s.observed_at,at).lastInsertRowid;
      const row=db.prepare(`SELECT ${assessmentColumns} FROM knowledge_assessments a WHERE a.id=?`).get(id) as AssessmentRow;
      return {assessment:assessmentView(row),assessment_summary:knowledgeAssessmentSummaries([source]).get(source.id)!};
    }).immediate();
  } catch(error) {
    if(error instanceof BusError) throw error;
    throw new BusError("INVALID_INPUT","Unable to record knowledge assessment.");
  }
}

function boundedAssessmentItems<T extends {id:number}>(rows:T[],s:{limit:number;budget_chars:number}) {
  const items:T[]=[];
  let required_chars:number|undefined;
  for(const row of rows.slice(0,s.limit)) {
    const chars=JSON.stringify([...items,row]).length;
    if(chars>s.budget_chars) { if(!items.length) required_chars=chars; break; }
    items.push(row);
  }
  return {items,has_more:rows.length>items.length,next_cursor:items.at(-1)?.id??null,
    budget_chars:s.budget_chars,used_chars:JSON.stringify(items).length,budget_unit:"chars" as const,
    ...(required_chars===undefined?{}:{required_chars})};
}

export function listKnowledgeAssessments(input:unknown) {
  const s=parseProjectInput(knowledgeAssessmentsSchema,input),db=getDb();
  return db.transaction(()=>{
    const source=assessmentSource(s),where=["a.knowledge_id=?"],params:unknown[]=[source.id];
    // Select each stream head before applying the page cursor; a cursor never revives old corrections.
    if(s.assessment_id!==undefined) {where.push("a.id=?");params.push(s.assessment_id);}
    else if(!s.history) where.push(currentAssessment);
    if(s.before_id!==undefined) {where.push("a.id<?");params.push(s.before_id);}
    const rows=db.prepare(`SELECT ${assessmentColumns} FROM knowledge_assessments a
      WHERE ${where.join(" AND ")} ORDER BY a.id DESC LIMIT ?`).all(...params,s.limit+1) as AssessmentRow[];
    if(s.assessment_id!==undefined && !rows.length)
      throw new BusError("KNOWLEDGE_ASSESSMENT_NOT_FOUND","No assessment in the exact requested scope.");
    const writer=s.by_agent===undefined ? undefined : db.prepare(`SELECT assessment_version FROM knowledge_assessments
      WHERE knowledge_id=? AND by_agent=? AND origin=? ORDER BY assessment_version DESC LIMIT 1`)
      .get(source.id,s.by_agent,s.by_agent===LOCAL_GOAL_OPERATOR?"local_operator":"agent_reported") as {assessment_version:number}|undefined;
    const {items,...page}=boundedAssessmentItems(rows.map(assessmentView),s);
    return {assessments:items,assessment_summary:knowledgeAssessmentSummaries([source]).get(source.id)??null,
      writer_version:s.by_agent===undefined?null:writer?.assessment_version??0,...page};
  })();
}

export function knowledgeAssessmentChanges(input:unknown) {
  const s=parseProjectInput(knowledgeAssessmentChangesSchema,input),db=getDb();
  return db.transaction(()=>{
    const where=["a.project=?","a.team=?","a.id>?"];
    const params:unknown[]=[s.project,s.team??"",s.after_cursor];
    if(s.repo_id!==undefined) {where.push("a.repo_id=?");params.push(s.repo_id);}
    if(s.key!==undefined) {where.push("a.key=? AND a.knowledge_version=?");params.push(s.key,s.knowledge_version);}
    const rows=db.prepare(`SELECT a.id,a.assessment_version,a.knowledge_id,a.project,a.team,a.repo_id,a.key,a.knowledge_version,
      a.by_agent,a.origin,a.verdict,a.method,a.observed_at,a.recorded_at,substr(a.summary,1,160) AS summary_preview,
      json_array_length(a.evidence) AS evidence_count,EXISTS(SELECT 1 FROM knowledge_revisions k WHERE
        k.project=a.project AND k.team=a.team AND k.repo_id=a.repo_id AND k.key=a.key AND k.version>a.knowledge_version) AS historical
      FROM knowledge_assessments a WHERE ${where.join(" AND ")} ORDER BY a.id ASC LIMIT ?`)
      .all(...params,s.limit+1) as Array<Omit<KnowledgeAssessmentChange,"lookup"|"verification"|"team"|"repo_id"|"historical"> &
        {team:string;repo_id:string;historical:number}>;
    const items:KnowledgeAssessmentChange[]=rows.map(row=>({...row,team:row.team||null,repo_id:row.repo_id||null,
      summary_preview:row.summary_preview.slice(0,160).replace(/[\uD800-\uDBFF]$/,""),historical:!!row.historical,verification:"reported_only",
      lookup:{project:row.project,...(row.team?{team:row.team}:{}),...(row.repo_id?{repo_id:row.repo_id}:{}),
        key:row.key,knowledge_version:row.knowledge_version,assessment_id:row.id}}));
    const result=boundedAssessmentItems(items,s);
    return {...result,next_cursor:result.next_cursor??s.after_cursor};
  })();
}

import { projectPulse, pulseInput, validLivePlan } from "./core/project-pulse.js";
const readPulse = (sql:string,...args:(number|string|null)[]) =>
  getDb().prepare(sql).all(...args) as Record<string,number|string|null>[];

export function readProjectPulse(raw: unknown) {
  const input = parseProjectInput(pulseInput,raw);
  return getDb().transaction(()=>projectPulse(readPulse,input))();
}

export function writeKnowledge(input: WriteKnowledgeOptions): Knowledge {
  return writeKnowledgeInternal(input);
}

function insertKnowledgeRevision(opts:ReturnType<typeof writeKnowledgeSchema.parse>,createdAt:number) {
  return getDb().prepare(`INSERT INTO knowledge_revisions
    (project, team, repo_id, key, version, kind, status, title, summary, content, paths, evidence, pinned, by_agent, task_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(opts.project, opts.team ?? "", opts.repo_id ?? "", opts.key, opts.expected_version + 1,
      opts.kind, opts.status, opts.title, opts.summary, opts.content, JSON.stringify(opts.paths),
      JSON.stringify(opts.evidence), opts.pinned ? 1 : 0, opts.by_agent, opts.task_id ?? null, createdAt).lastInsertRowid;
}

function writeKnowledgeInternal(input: WriteKnowledgeOptions, operator: false | { takeover: boolean } = false): Knowledge {
  const opts = parseProjectInput(writeKnowledgeSchema, input);
  return getDb().transaction(() => {
    if (!operator) {
      if (opts.by_agent === LOCAL_GOAL_OPERATOR) throw new BusError("TASK_FORBIDDEN", "Local operator attribution is reserved for the Local UI path");
      requireContextWriter(opts);
    } else if (opts.kind !== "goal_status") throw new BusError("INVALID_INPUT", "Local operator writes require a goal status");
    for (const evidence of opts.evidence) {
      if (evidence.source === "task") {
        if (!/^[1-9][0-9]*$/.test(evidence.ref) || !Number.isSafeInteger(Number(evidence.ref))) {
          throw new BusError("INVALID_INPUT", "task evidence ref must be a local numeric task id");
        }
        requireContextTask(Number(evidence.ref), opts);
      }
    }
    const current = getDb().prepare(`SELECT version, kind, content FROM knowledge_revisions
      WHERE project = ? AND team = ? AND repo_id = ? AND key = ? ORDER BY version DESC LIMIT 1`)
      .get(opts.project, opts.team ?? "", opts.repo_id ?? "", opts.key) as { version: number; kind: string; content: string } | undefined;
    if (publicationKey.test(opts.key) && (!current || (opts.repo_id===undefined && getDb().prepare(
      "SELECT 1 FROM memory_job_adoptions WHERE project=? AND team=? AND key=? LIMIT 1").get(opts.project,opts.team??"",opts.key))))
      throw new BusError("MEMORY_JOB_FORBIDDEN","New and published adoption keys are reserved for operator publication.");
    if ((current?.version ?? 0) !== opts.expected_version) {
      throw new BusError("INVALID_INPUT", `KNOWLEDGE_VERSION_CONFLICT: expected_version ${opts.expected_version} does not match current version ${current?.version ?? 0}`);
    }
    if (opts.kind === "goal_status" || current?.kind === "goal_status" || opts.key.startsWith(GOAL_STATUS_PREFIX)) {
      validateGoalKnowledge(opts, current, operator);
    }
    if (!validLivePlan(readPulse,opts))
      throw new BusError("INVALID_INPUT","Expected live:<slug>, kind plan, ## Phase headings with - #ID lines for 1-50 distinct tasks in this project/team.");
    const id=insertKnowledgeRevision(opts,now());
    if (operator) getDb().prepare("INSERT INTO local_goal_authorship(revision_id,takeover) VALUES (?,?)").run(id, operator.takeover ? 1 : 0);
    return toKnowledge(getDb().prepare("SELECT * FROM knowledge_revisions WHERE id = ?").get(id) as KnowledgeRow);
  }).immediate();
}

function knowledgeWhere(opts: KnowledgeFilters): { where: string[]; params: unknown[] } {
  const where = ["k.project = ?", "k.team = ?"];
  const params: unknown[] = [opts.project, opts.team ?? ""];
  if (opts.repo_id !== undefined) { where.push("k.repo_id = ?"); params.push(opts.repo_id); }
  if (opts.kind !== undefined) { where.push("k.kind = ?"); params.push(opts.kind); }
  if (opts.task_id !== undefined) { where.push("k.task_id = ?"); params.push(opts.task_id); }
  if (opts.path !== undefined) {
    where.push("EXISTS (SELECT 1 FROM json_each(k.paths) p WHERE p.value = ?)");
    params.push(opts.path);
  }
  return { where, params };
}

/**
 * Fallback when no record contains every query word: rank records holding any content word
 * by BM25 and keep those covering enough of the question. One bounded page, no cursor.
 */
function anyWordKnowledge(opts: { limit: number; preview_chars: number; budget_chars: number },
  scoped: { where: string[]; params: unknown[] }, query: string): KnowledgeSearchResult | null {
  const words = contentWords(query);
  if (words.length < 2 || pathOnlyQuery(query)) return null;
  const rows = getDb().prepare(`SELECT ${KNOWLEDGE_PREVIEW_COLUMNS},
      k.key || ' ' || k.title || ' ' || k.summary || ' ' || k.content AS match_text
    FROM knowledge_fts JOIN knowledge_revisions k ON k.id = knowledge_fts.rowid
    WHERE knowledge_fts MATCH ? AND ${scoped.where.join(" AND ")}
    ORDER BY ${ANY_WORD_BM25}, k.id DESC LIMIT ?`)
    .all(anyWordQuery(words), ...scoped.params, ANY_WORD_CANDIDATES) as Array<KnowledgePreviewRow & { match_text: string }>;
  const kept = rows.filter(row => wordCoverage(words, row.match_text.replace(/-/g, " ")) >= ANY_WORD_MIN_COVERAGE)
    .map(({ match_text: _text, ...row }) => row as KnowledgePreviewRow);
  return { ...boundedKnowledge(kept, opts), match: "any_words", next_cursor: null, has_more: false };
}

function boundedKnowledge(rows: KnowledgePreviewRow[], opts: { limit: number; preview_chars: number; budget_chars: number }): KnowledgeSearchResult {
  const items: KnowledgePreview[] = [];
  let requiredChars: number | undefined;
  for (const row of withAssessmentSummaries(rows.slice(0, opts.limit))) {
    const item = toKnowledgePreview(row, opts.preview_chars);
    const size = JSON.stringify([...items, item]).length;
    if (size > opts.budget_chars) {
      if (items.length === 0) requiredChars = size;
      break;
    }
    items.push(item);
  }
  return { items, budget_chars: opts.budget_chars, used_chars: JSON.stringify(items).length,
    budget_unit: "chars", truncated: rows.length > items.length,
    next_cursor: items.at(-1)?.id ?? null, has_more: rows.length > items.length,
    ...(requiredChars === undefined ? {} : { required_chars: requiredChars }) };
}

export function searchKnowledge(input: SearchKnowledgeOptions): KnowledgeSearchResult {
  const opts = parseProjectInput(searchKnowledgeSchema, input);
  const { where, params } = knowledgeWhere(opts);
  if (opts.commit !== undefined) {
    // json_each returns bare text for scalar elements; only objects are safe to inspect as JSON.
    where.push(`EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(k.evidence) THEN
      CASE WHEN json_type(k.evidence)='array' THEN k.evidence END END) e
      WHERE CASE WHEN e.type='object' THEN json_extract(e.value,'$.source')='commit'
        AND json_type(e.value,'$.ref')='text' AND json_extract(e.value,'$.ref')=? COLLATE NOCASE END)`);
    params.push(opts.commit);
  }
  where.push(CURRENT_KNOWLEDGE);
  if (opts.status !== undefined) { where.push("k.status = ?"); params.push(opts.status); }
  else where.push("k.status != 'archived'");
  if (opts.pinned !== undefined) { where.push("k.pinned = ?"); params.push(opts.pinned ? 1 : 0); }
  if (opts.before_cursor !== undefined) { where.push("k.id < ?"); params.push(opts.before_cursor); }
  // Quote each literal keyword, including double quotes. Caller input never supplies FTS grammar.
  const terms = [...new Set((opts.query ?? "").trim().split(/\s+/).filter(Boolean))];
  if (terms.length > 32) throw new BusError("INVALID_INPUT", "query may contain at most 32 keywords");
  // Scope and status filters without the keyword clause, for the any-word fallback below.
  const scoped = { where: [...where], params: [...params] };
  if (terms.length > 0) {
    where.push("k.id IN (SELECT rowid FROM knowledge_fts WHERE knowledge_fts MATCH ?)");
    params.push(terms.map(term => `"${term.replace(/"/g, '""')}"`).join(" AND "));
  }
  const ranked = opts.order === "relevance", db = getDb();
  // Only a first page with no all-words match falls back; cursors keep their exact semantics.
  const firstPage = opts.before_cursor === undefined && opts.rank_cursor === undefined;
  const withFallback = (page: KnowledgeSearchResult): KnowledgeSearchResult => {
    const fallback = page.items.length === 0 && terms.length > 0 && firstPage ? anyWordKnowledge(opts, scoped, opts.query ?? "") : null;
    // Keep the page's order fields (relevance window); the fallback is always a single page.
    return fallback ? { ...page, ...fallback, ...(Object.hasOwn(page, "next_rank_cursor") ? { next_rank_cursor: null } : {}) } : page;
  };
  const sql = `SELECT ${ranked ? RANK_PREVIEW_COLUMNS : KNOWLEDGE_PREVIEW_COLUMNS} FROM knowledge_revisions k WHERE ${where.join(" AND ")}`;
  const load = (ceiling:number|undefined, limit:number) => db.prepare(
    sql + (ceiling===undefined ? "" : " AND k.id <= ?") + " ORDER BY k.id DESC LIMIT ?"
  ).all(...params,...(ceiling===undefined ? [] : [ceiling]),limit) as KnowledgePreviewRow[];
  if (!ranked) return withFallback(boundedKnowledge(load(undefined,opts.limit+1),opts));
  try {
    return withFallback(db.transaction(()=>{
      const window=rankedKnowledgeWindow(opts,"local",load);
      const page=boundedKnowledge(window.rows,opts);
      return {...page,...window.finish(page.items.length)};
    })());
  } catch (err) {
    if (err instanceof KnowledgeRankCursorError) throw new BusError("INVALID_INPUT","Invalid or stale relevance cursor; restart the search.");
    throw err;
  }
}

const semanticStoreConnections = new WeakMap<object, symbol>();

/** Exact Local partition, with no provider calls or embedding consent implied. */
export function knowledgeSemanticStore(raw: unknown, authorize: () => void = () => {}): {
  scope: SemanticScope; store: SemanticSourceStore; cache_generation: symbol;
} {
  const opts = SemanticKnowledgeScope.parse(raw), db = getDb();
  let cacheGeneration = semanticStoreConnections.get(db);
  if (!cacheGeneration) {
    cacheGeneration = Symbol("semantic-store-connection");
    semanticStoreConnections.set(db, cacheGeneration);
  }
  const file = statSync(db.name);
  const namespace = createHash("sha256").update(JSON.stringify([realpathSync(db.name), file.dev, file.ino,
    opts.key_prefix ?? null])).digest("hex");
  const scope: SemanticScope = { namespace, project: opts.project, team: opts.team, repo_id: opts.repo_id, area: null };
  const guard = () => {
    authorize();
    if (getDb() !== db) throw new BusError("INVALID_INPUT", "Semantic store changed; reopen the search.");
  };
  const where = `k.project=? AND k.team=? AND k.repo_id=? AND ${CURRENT_KNOWLEDGE}
    AND k.status='active'` + (opts.key_prefix === undefined ? "" : " AND substr(k.key,1,length(?))=?");
  const params = [opts.project, opts.team ?? "", opts.repo_id ?? "",
    ...(opts.key_prefix === undefined ? [] : [opts.key_prefix, opts.key_prefix])];
  const serialize = (row: KnowledgeRow) => JSON.stringify(toKnowledge(row));
  return { scope, cache_generation: cacheGeneration, store: {
    snapshot: () => { guard(); return db.transaction(() => {
      guard();
      const headers = db.prepare(`SELECT k.id,length(k.content)+length(k.summary)+length(k.title) AS chars
        FROM knowledge_revisions k WHERE ${where} ORDER BY k.id LIMIT ?`)
        .all(...params, SEMANTIC_LIMITS.documents + 1) as { id: number; chars: number }[];
      if (headers.length > SEMANTIC_LIMITS.documents || headers.reduce((sum, row) => sum + row.chars, 0) > 16_777_216)
        throw new BusError("INVALID_INPUT", "Semantic partition is too large; narrow key_prefix or use paginated knowledge_search.");
      // Revisions are append-only; global maximum also detects archival and scope-specific replacements.
      const { generation } = db.prepare("SELECT COALESCE(MAX(id),0) AS generation FROM knowledge_revisions").get() as { generation: number };
      const rows = db.prepare(`SELECT k.* FROM knowledge_revisions k WHERE ${where} ORDER BY k.id`).all(...params) as KnowledgeRow[];
      const sources = rows.map(row => {
        const record = toKnowledge(row), serialized = serialize(row);
        return { scope, kind: "knowledge" as const, source_id: String(row.id), version: row.version,
          status: "active" as const, source_hash: semanticSourceHash(serialized),
          text: record.title + "\n" + record.summary, paths: record.paths };
      });
      guard();
      return { scope, generation, sources };
    })(); },
    load: citation => { guard(); return db.transaction(() => {
      guard();
      if (!citation.scope || (Object.keys(scope) as (keyof SemanticScope)[]).some(key => citation.scope[key] !== scope[key]) || citation.kind !== "knowledge" ||
          !/^[1-9][0-9]*$/.test(citation.source_id) || !Number.isSafeInteger(Number(citation.source_id))) return null;
      const row = db.prepare(`SELECT k.* FROM knowledge_revisions k WHERE ${where} AND k.id=? AND k.version=?`)
        .get(...params, Number(citation.source_id), citation.version) as KnowledgeRow | undefined;
      guard();
      return row ? serialize(row) : null;
    })(); },
  } };
}

type KnowledgeDetail = Knowledge & {publication?:{origin:"human_publication";published_at:number;verification:"reported_only"}};
export function getKnowledge(input: GetKnowledgeOptions): KnowledgeDetail | null {
  const opts = parseProjectInput(getKnowledgeSchema, input);
  const params: unknown[] = [opts.project, opts.team ?? "", opts.repo_id ?? "", opts.key];
  if (opts.version !== undefined) params.push(opts.version);
  const row = getDb().prepare(`SELECT k.*,a.published_at AS publication_at FROM knowledge_revisions k
    LEFT JOIN memory_job_adoptions a ON ${adoptionMatchesRevision}${opts.version===undefined?" AND "+currentAdoption:""}
    WHERE k.project = ? AND k.team = ? AND k.repo_id = ? AND k.key = ?${opts.version === undefined ? "" : " AND k.version = ?"}
    ORDER BY k.version DESC LIMIT 1`).get(LOCAL_GOAL_OPERATOR,...params) as (KnowledgeRow & {publication_at:number|null}) | undefined;
  if (!row) return null;
  const {publication_at,...revision}=row;
  return {...toKnowledge(withAssessmentSummaries([revision])[0]!),...(publication_at===null?{}:{publication:{origin:"human_publication" as const,published_at:publication_at,verification:"reported_only" as const}})};
}

export function knowledgeChanges(input: KnowledgeChangesOptions): KnowledgeChangesResult {
  const opts = parseProjectInput(knowledgeChangesSchema, input);
  const { where, params } = knowledgeWhere(opts);
  where.push("k.id > ?"); params.push(opts.after_cursor);
  const rows = getDb().prepare(`SELECT ${KNOWLEDGE_PREVIEW_COLUMNS} FROM knowledge_revisions k
    WHERE ${where.join(" AND ")} ORDER BY k.id ASC LIMIT ?`)
    .all(...params, opts.limit + 1) as KnowledgePreviewRow[];
  const result = boundedKnowledge(rows, opts);
  return { ...result, next_cursor: result.items.at(-1)?.id ?? opts.after_cursor, has_more: result.truncated };
}

export function focusedProjectBrief(input: unknown) {
  const opts = parseProjectInput(focusedBriefSchema, input);
  const result = compileBrief(opts, collectBriefSources(opts));
  if (JSON.stringify(result).length > opts.budget_chars)
    throw new BusError("INVALID_INPUT", "Increase budget_chars to fit the scope.");
  return result;
}

export function projectContext(input: ProjectContextOptions): ProjectContextResult {
  const opts = parseProjectInput(projectContextSchema, input);
  const payload: Pick<ProjectContextResult, "knowledge" | "tasks" | "memories" | "decisions" | "git" | "owner_questions"> = {
    knowledge: [], tasks: [], memories: [], decisions: [], git: [], owner_questions: [],
  };
  const { where, params } = knowledgeWhere(opts);
  where.push(CURRENT_KNOWLEDGE, "k.status = 'active'");
  const knowledge = withAssessmentSummaries(getDb().prepare(`SELECT ${KNOWLEDGE_PREVIEW_COLUMNS} FROM knowledge_revisions k
    WHERE ${where.join(" AND ")} ORDER BY k.pinned DESC, k.id DESC LIMIT ?`)
    .all(...params, opts.limit + 1) as KnowledgePreviewRow[]).map(row => toKnowledgePreview(row, opts.preview_chars));
  const scope = [opts.project, opts.team ?? null, opts.limit + 1];
  // Legacy records have no repository identity; do not pretend they match an exact repo filter.
  const tasks = opts.repo_id !== undefined ? [] : getDb().prepare(`SELECT id, title, state, claimed_by, updated_at FROM tasks
    WHERE project = ? AND team IS ? AND state NOT IN ('completed','failed','canceled')
    ORDER BY priority DESC, updated_at DESC, id DESC LIMIT ?`).all(...scope) as ContextTask[];
  const memories = opts.repo_id !== undefined ? [] : getDb().prepare(`SELECT m.id, m.kind, substr(m.content, 1, ?) AS content_preview,
    m.pinned, m.by_agent FROM memories m WHERE m.project = ? AND m.team IS ?
      AND (m.task_id IS NULL OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = m.task_id AND t.project = m.project AND t.team IS m.team))
      AND NOT EXISTS (SELECT 1 FROM memories n WHERE n.supersedes_id = m.id AND n.project IS m.project AND n.team IS m.team AND n.area IS m.area)
    ORDER BY m.pinned DESC, m.id DESC LIMIT ?`).all(opts.preview_chars, ...scope) as Array<Omit<ContextMemory, "pinned"> & { pinned: number }>;
  const scopedRepo = opts.repo_id !== undefined ? [opts.repo_id] : [];
  const decisions = getDb().prepare(`SELECT d.id, substr(d.decision, 1, ?) AS decision_preview, d.by_agent,
    COALESCE(json_extract(d.source_json,'$.verification'),'legacy_unattributed') AS verification, d.supersedes_id
    FROM decisions d WHERE d.project = ? AND d.team IS ? ${scopedRepo.length ? "AND d.repo_id=?" : ""} AND NOT EXISTS (SELECT 1 FROM decisions n WHERE n.supersedes_id = d.id) ORDER BY d.id DESC LIMIT ?`)
    .all(opts.preview_chars, opts.project, opts.team ?? null, ...scopedRepo, opts.limit + 1) as ContextDecision[];
  const open = getDb().prepare(`SELECT id,project,area,team,repo_id,version,substr(question,1,?) AS preview FROM owner_questions
    WHERE project=? AND team IS ? AND state='open' ${scopedRepo.length ? "AND repo_id=?" : ""} ORDER BY id DESC LIMIT ?`)
    .all(opts.preview_chars, opts.project, opts.team ?? null, ...scopedRepo, opts.limit + 1) as (Pick<OwnerQuestionRow,"id"|"project"|"area"|"team"|"repo_id"|"version"> & { preview: string })[];
  const gitParams: unknown[] = [opts.project, opts.team ?? ""];
  if (opts.repo_id !== undefined) gitParams.push(opts.repo_id);
  const gitRows = getDb().prepare(`SELECT g.* FROM git_observations g
    WHERE g.project = ? AND g.team = ? ${opts.repo_id === undefined ? "" : "AND g.repo_id = ?"} AND ${LATEST_GIT_OBSERVATION}
    ORDER BY g.observed_at DESC, g.id DESC LIMIT ?`).all(...gitParams, opts.limit + 1) as GitObservationRow[];
  const git: ContextGit[] = gitRows.map(row => {
    const view = gitObservationView(row, now(), 300000);
    return { id: view.id, repo_id: view.repo_id, clone_id: view.clone_id, worktree_id: view.worktree_id,
      task_id: view.task_id, head: view.observation.head, observed_at: view.observation.observed_at,
      age_ms: view.age_ms, stale: view.stale, status: view.status, ahead: view.observation.ahead,
      behind: view.observation.behind, target_ancestor: view.observation.target_ancestor, consistent: view.observation.consistent };
  });
  const candidates = {
    knowledge, tasks: tasks.map(task => ({ ...task, title: task.title.slice(0, opts.preview_chars) })),
    memories: memories.map(memory => ({ ...memory, pinned: memory.pinned === 1 })), decisions, git,
    owner_questions: open.map(q => ({ lookup: questionLookup(q), question_preview: q.preview, version: q.version })),
  };
  let truncated = Object.values(candidates).some(items => items.length > opts.limit);
  // Round-robin admits each source before one long section can consume the entire brief.
  for (let i = 0; i < opts.limit; i++) {
    for (const section of ["owner_questions", "knowledge", "tasks", "git", "memories", "decisions"] as const) {
      const item = candidates[section][i];
      if (item === undefined) continue;
      const proposed = { ...payload, [section]: [...payload[section], item] };
      if (JSON.stringify(proposed).length <= opts.budget_chars) Object.assign(payload, proposed);
      else truncated = true;
    }
  }
  return { project: opts.project, team: opts.team ?? null, repo_id: opts.repo_id ?? null, ...payload,
    budget_chars: opts.budget_chars, used_chars: JSON.stringify(payload).length,
    budget_unit: "chars", truncated, provenance: "caller_reported" };
}

const deliveryColumns=`id,version,project,team,repo_id,observation_id,revision,clone_id,worktree_id,source_observed_at,
  source_dirty,source_paths_truncated,task_id,milestone,outcome,target_ref,environment,result_revision,integration_method,
  summary,evidence,by_agent,observed_at,recorded_at`;
type DeliveryRow=Omit<GitDeliveryRecord,"team"|"environment"|"source_dirty"|"source_paths_truncated"|"evidence"> & {
  team:string; environment:string; source_dirty:number; source_paths_truncated:number; evidence:string;
};
function deliveryView(row:DeliveryRow):GitDeliveryRecord {
  return {...row,team:row.team||null,environment:row.environment||null,source_dirty:row.source_dirty===1,
    source_paths_truncated:row.source_paths_truncated===1,evidence:JSON.parse(row.evidence) as GitDeliveryRecord["evidence"]};
}
const reportProvenance={provenance:"caller_reported",verified:false} as const;

export function recordGitDelivery(input:unknown) {
  const s=parseProjectInput(GitDeliveryRecordInput,input),db=getDb();
  const scope=[s.project,s.team??"",s.repo_id], env=s.environment??"";
  // Parsed objects have schema-defined key order; literal citation order remains significant.
  const hash=createHash("sha256").update(JSON.stringify(s)).digest("hex");
  return db.transaction(()=>{
    const at=now();
    requireContextWriter(s);
    const old=db.prepare(`SELECT id,request_hash FROM git_delivery_reports
      WHERE project=? AND team=? AND repo_id=? AND by_agent=? AND request_id=?`)
      .get(...scope,s.by_agent,s.request_id) as {id:number;request_hash:string}|undefined;
    if(old) {
      if(old.request_hash!==hash) throw new BusError("GIT_DELIVERY_CONFLICT","Request ID already used with different report inputs.");
      const row=db.prepare(`SELECT ${deliveryColumns} FROM git_delivery_reports WHERE id=?`).get(old.id) as DeliveryRow;
      return {record:deliveryView(row),replayed:true,...reportProvenance};
    }
    if(s.observed_at>at) throw new BusError("INVALID_INPUT","Reported observation time is in the future.");
    const source=db.prepare(`SELECT observation,clone_id,worktree_id,observed_at,task_id FROM git_observations
      WHERE id=? AND project=? AND team=? AND repo_id=?`).get(s.observation_id,...scope) as
      Pick<GitObservationRow,"observation"|"clone_id"|"worktree_id"|"observed_at"|"task_id">|undefined;
    const invalid=()=>new BusError("GIT_DELIVERY_SOURCE_INVALID","No usable Git observation in this exact scope.");
    if(!source) throw invalid();
    let obj:unknown;
    try { obj=JSON.parse(source.observation); } catch { throw invalid(); }
    const parsed=GitDeliverySource.safeParse(obj);
    if(!parsed.success || parsed.data.observed_at!==source.observed_at) throw invalid();
    const snapshot=parsed.data,revision=snapshot.head;
    if(s.result_revision && s.result_revision.length!==revision.length)
      throw new BusError("INVALID_INPUT","Result revision must use the same hash algorithm as the source.");
    const latest=db.prepare(`SELECT version,observed_at FROM git_delivery_reports WHERE project=? AND team=? AND repo_id=?
      AND revision=? AND target_ref=? AND environment=? AND milestone=? ORDER BY version DESC LIMIT 1`)
      .get(...scope,revision,s.target_ref,env,s.milestone) as {version:number;observed_at:number}|undefined;
    if(s.expected_version!==(latest?.version??0) || s.expected_version===Number.MAX_SAFE_INTEGER)
      throw new BusError("GIT_DELIVERY_VERSION_CONFLICT","Delivery stream version does not match.");
    if(latest && s.observed_at<latest.observed_at)
      throw new BusError("GIT_DELIVERY_STALE_EVIDENCE","Reported observation time precedes the latest stream report.");
    const dirty=snapshot.changed_paths.length>0 || Object.values(snapshot.dirty).some(n=>n>0);
    const row=db.prepare(`INSERT INTO git_delivery_reports(project,team,repo_id,by_agent,request_id,request_hash,version,
      observation_id,revision,clone_id,worktree_id,source_observed_at,task_id,source_dirty,source_paths_truncated,
      target_ref,environment,milestone,outcome,result_revision,integration_method,summary,evidence,observed_at,recorded_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING ${deliveryColumns}`).get(
      ...scope,s.by_agent,s.request_id,hash,s.expected_version+1,s.observation_id,revision,source.clone_id,source.worktree_id,
      source.observed_at,source.task_id??null,Number(dirty),Number(snapshot.coverage.files_truncated),s.target_ref,env,s.milestone,
      s.outcome,s.result_revision??null,s.integration_method??null,s.summary,JSON.stringify(s.evidence),s.observed_at,at) as DeliveryRow;
    return {record:deliveryView(row),replayed:false,...reportProvenance};
  }).immediate();
}

export function listGitDelivery(input:unknown) {
  const s=parseProjectInput(GitDeliveryReadInput,input),at=now();
  const conditions=["d.project=?","d.team=?","d.repo_id=?","d.revision=?"];
  const args:(string|number)[]=[s.project,s.team??"",s.repo_id,s.revision];
  // The inner stream lookup is deliberately independent of the outer page cursor.
  if(!s.history) conditions.push(`NOT EXISTS (SELECT 1 FROM git_delivery_reports n WHERE n.project=d.project AND n.team=d.team
    AND n.repo_id=d.repo_id AND n.revision=d.revision AND n.target_ref=d.target_ref AND n.environment=d.environment
    AND n.milestone=d.milestone AND n.version>d.version)`);
  for(const field of ["target_ref","environment","milestone"] as const) {
    if(s[field]!==undefined) { conditions.push("d."+field+"=?"); args.push(s[field]!); }
  }
  if(s.before_id!==undefined) { conditions.push("d.id<?"); args.push(s.before_id); }
  const rows=getDb().prepare(`SELECT ${deliveryColumns} FROM git_delivery_reports d WHERE ${conditions.join(" AND ")}
    ORDER BY d.id DESC LIMIT ?`).all(...args,s.limit+1) as DeliveryRow[];
  const items=rows.slice(0,s.limit).map(deliveryView),has_more=rows.length>s.limit;
  return {items,has_more,next_cursor:has_more?items[items.length-1]!.id:null,as_of:at,...reportProvenance};
}

interface GitObservationRow extends Omit<GitObservation, "observation" | "team" | "provenance"> {
  team: string;
  observed_at: number;
  observation: string;
}
const LATEST_GIT_OBSERVATION = `NOT EXISTS (SELECT 1 FROM git_observations newer
  WHERE newer.project = g.project AND newer.team = g.team AND newer.repo_id = g.repo_id
    AND newer.clone_id = g.clone_id AND newer.worktree_id = g.worktree_id
    AND (newer.observed_at > g.observed_at OR (newer.observed_at = g.observed_at AND newer.id > g.id)))`;

function toGitObservation(row: GitObservationRow): GitObservation {
  const { observed_at: _observedAt, ...record } = row;
  return { ...record, team: row.team || null, observation: JSON.parse(row.observation) as GitSnapshot,
    provenance: "caller_reported" };
}

function gitObservationView(row: GitObservationRow, ts: number, staleAfterMs: number): GitObservationView {
  const record = toGitObservation(row);
  const snapshot = record.observation;
  const age = ts - snapshot.observed_at;
  const stale = age < 0 || age > staleAfterMs;
  const uncertain = stale || !snapshot.consistent || snapshot.errors.length > 0 || snapshot.coverage.files_truncated;
  const dirty = Object.values(snapshot.dirty).some(value => value > 0) || snapshot.changed_paths.length > 0;
  return { ...record, age_ms: Math.max(0, age), stale, status: uncertain ? "unknown" : dirty ? "dirty" : "clean" };
}

export function recordGitObservation(input: RecordGitObservationOptions): GitObservation {
  const opts = parseProjectInput(recordGitObservationSchema, input);
  if (opts.observation.observed_at > now() + 60000) throw new BusError("INVALID_INPUT", "observed_at is more than one minute in the future");
  if ((opts.observation.provider?.observed_at ?? 0) > now() + 60000) throw new BusError("INVALID_INPUT", "provider.observed_at is more than one minute in the future");
  return getDb().transaction(() => {
    requireContextWriter(opts);
    const result = getDb().prepare(`INSERT INTO git_observations
      (project, team, repo_id, clone_id, worktree_id, task_id, by_agent, observed_at, recorded_at, observation)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(opts.project, opts.team ?? "", opts.repo_id, opts.clone_id, opts.worktree_id, opts.task_id ?? null,
        opts.by_agent, opts.observation.observed_at, now(), JSON.stringify(opts.observation));
    return toGitObservation(getDb().prepare("SELECT * FROM git_observations WHERE id = ?").get(result.lastInsertRowid) as GitObservationRow);
  }).immediate();
}

type AttentionOptions = ReturnType<typeof GitAttentionInput.parse>;
type AttentionScalarRow = Record<string,string|number|null>;
const attentionInteger = (value:unknown):number|null => typeof value==="number" && Number.isSafeInteger(value) && value>=0 ? value : null;
const attentionText = (value:unknown,max:number):string|null => typeof value==="string" && value.length>0 && value.length<=max &&
  !/[\p{Cc}\p{Cf}\u2028\u2029\uD800-\uDFFF]/u.test(value) ? value : null;
const attentionSha = (value:unknown):string|null => typeof value==="string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value) ? value.toLowerCase() : null;
const attentionSqlText = (expr:string,max:number) => `CASE WHEN typeof(${expr})='text' AND length(${expr}) BETWEEN 1 AND ${max}
  AND instr(${expr},char(0))=0 THEN ${expr} END`;
const attentionSqlInteger = (expr:string,min=0) => `CASE WHEN typeof(${expr})='integer'
  AND ${expr} BETWEEN ${min} AND ${Number.MAX_SAFE_INTEGER} THEN ${expr} END`;
const attentionJsonText = (field:string,max:number) => `CASE WHEN json_type(j,'$.${field}')='text'
  THEN ${attentionSqlText(`json_extract(j,'$.${field}')`,max)} END`;
const attentionJsonInteger = (field:string) => `CASE WHEN json_type(j,'$.${field}')='integer'
  AND json_extract(j,'$.${field}') BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER} THEN json_extract(j,'$.${field}') END`;
const attentionJsonBoolean = (field:string) => `CASE json_type(j,'$.${field}') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END`;
const attentionJsonCount = (field:string) => `CASE WHEN json_type(j,'$.${field}')='array' THEN json_array_length(j,'$.${field}') END`;
const attentionTextFields = {head:128,branch:1024,upstream:1024,upstream_sha:128,target_ref:1024,target_sha:128} as const;
const attentionCountFields = ["staged","unstaged","untracked","conflicted"] as const;
// JSON is inspected only inside SQL. Only bounded scalars and array counts leave storage.
const attentionObservationSql = `WITH report AS (
  SELECT id,clone_id,worktree_id,by_agent,observed_at,task_id,
    CASE WHEN json_valid(observation) THEN CASE WHEN json_type(observation)='object' THEN observation END END AS j
  FROM git_observations WHERE id=? AND project=? AND team=? AND repo_id=?)
  SELECT id,${attentionSqlInteger("task_id",1)} AS task_id,${attentionSqlText("clone_id",128)} AS clone_id,${attentionSqlText("worktree_id",128)} AS worktree_id,
    ${attentionSqlText("by_agent",64)} AS reporter,
    CASE WHEN typeof(observed_at)='integer' AND observed_at BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER} THEN observed_at END AS observed_at,
    ${attentionJsonInteger("observed_at")} AS snapshot_at,
    ${Object.entries(attentionTextFields).map(([key,max])=>`${attentionJsonText(key,max)} AS ${key}`).join(",")},
    ${attentionCountFields.map(key=>`${attentionJsonInteger("dirty."+key)} AS ${key}`).join(",")},
    ${attentionJsonCount("errors")} AS error_count,${attentionJsonCount("changed_paths")} AS path_count,
    ${attentionJsonBoolean("consistent")} AS consistent,${attentionJsonBoolean("coverage.files_truncated")} AS files_truncated,
    ${attentionJsonInteger("ahead")} AS ahead,${attentionJsonInteger("behind")} AS behind,
    ${attentionJsonBoolean("target_ancestor")} AS target_ancestor,
    json_type(j,'$.branch')='null' AS detached,
    CASE WHEN j IS NULL OR ${Object.entries(attentionTextFields).map(([key,max])=>
      `(${attentionJsonText(key,max)} IS NULL AND json_type(j,'$.${key}') IS NOT 'null')`).join(" OR ")}
      OR ${attentionJsonText("target_ref",1024)} IS NULL
      OR ${["ahead","behind"].map(key=>`(${attentionJsonInteger(key)} IS NULL AND json_type(j,'$.${key}') IS NOT 'null')`).join(" OR ")}
      OR (${attentionJsonBoolean("target_ancestor")} IS NULL AND json_type(j,'$.target_ancestor') IS NOT 'null')
      THEN 1 ELSE 0 END AS bad_shape
  FROM report`;

function attentionObservation(id:number,s:AttentionOptions,at:number) {
  const r=getDb().prepare(attentionObservationSql).get(id,s.project,s.team??"",s.repo_id) as AttentionScalarRow|undefined;
  if(!r) return null;
  const text=(key:string,max:number)=>attentionText(r[key],max);
  const observed_at=attentionInteger(r.observed_at),head=attentionSha(r.head),upstream_sha=attentionSha(r.upstream_sha),target_sha=attentionSha(r.target_sha);
  const clone_id=text("clone_id",128),worktree_id=text("worktree_id",128),reporter=text("reporter",64),branch=text("branch",1024),
    upstream=text("upstream",1024),snapshot_target_ref=text("target_ref",1024);
  const counts=attentionCountFields.map(key=>attentionInteger(r[key]));
  const unreadable=r.bad_shape===1 || !clone_id || !worktree_id || !reporter || observed_at===null ||
    observed_at!==attentionInteger(r.snapshot_at) || counts.some(n=>n===null) || attentionInteger(r.error_count)===null ||
    attentionInteger(r.path_count)===null || ![0,1].includes(r.consistent as number) || ![0,1].includes(r.files_truncated as number) ||
    [[r.head,head],[r.upstream_sha,upstream_sha],[r.target_sha,target_sha],[r.branch,branch],[r.upstream,upstream],[r.target_ref,snapshot_target_ref]]
      .some(([raw,value])=>raw!==null && value===null);
  const usable=!unreadable && r.consistent===1 && r.error_count===0 && r.files_truncated===0;
  const stale=observed_at===null?null:at<observed_at || at-observed_at>s.stale_after_ms;
  const target_matches=snapshot_target_ref===null?null:snapshot_target_ref===s.target_ref;
  const observation:GitAttentionObservation={id,clone_id,worktree_id,reporter,observed_at,head,branch,
    dirty:usable ? counts.some(n=>n!==null && n>0) || Number(r.path_count)>0 : null,stale,unreadable,
    ahead:attentionInteger(r.ahead),behind:attentionInteger(r.behind),upstream,upstream_sha,snapshot_target_ref,target_sha,
    target_contains_head:usable && target_matches && head!==null && target_sha!==null && [0,1].includes(r.target_ancestor as number)
      ? r.target_ancestor===1 : null,target_matches};
  if(unreadable) Object.assign(observation,{head:null,branch:null,dirty:null,ahead:null,behind:null,upstream:null,upstream_sha:null,
    snapshot_target_ref:null,target_sha:null,target_contains_head:null,target_matches:null});
  return {observation,task_id:attentionInteger(r.task_id),usable,detached:r.detached===1,incomplete:!usable};
}

function attentionTask(id:number,s:AttentionOptions):GitAttentionItem["task"] {
  const row=getDb().prepare(`SELECT id,${attentionSqlText("state",32)} AS state,${attentionSqlText("area",128)} AS area,
    ${attentionSqlText("claimed_by",64)} AS holder FROM tasks WHERE id=? AND project=? AND team IS ?`)
    .get(id,s.project,s.team??null) as AttentionScalarRow|undefined;
  return row ? {id,state:attentionText(row.state,32),area:attentionText(row.area,128),holder:attentionText(row.holder,64)} : null;
}

function attentionDelivery(head:string|null,s:AttentionOptions):GitAttentionItem["delivery"] {
  const result:GitAttentionItem["delivery"]={pushed:null,integrated:null};
  if(!head) return result;
  for(const milestone of ["pushed","integrated"] as const) {
    const row=getDb().prepare(`SELECT id,${attentionSqlInteger("version",1)} AS version,${attentionSqlInteger("observation_id",1)} AS observation_id,
      CASE WHEN outcome IN ('succeeded','failed','unknown') THEN outcome ELSE 'unknown' END AS outcome,
      CASE WHEN typeof(observed_at)='integer' AND observed_at BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER} THEN observed_at END AS observed_at,
      ${attentionSqlText("result_revision",128)} AS result_revision,
      CASE WHEN integration_method IN ('direct','merge','squash','rebase','cherry_pick') THEN integration_method END AS integration_method
      FROM git_delivery_reports WHERE project=? AND team=? AND repo_id=? AND revision=? AND target_ref=? AND environment=''
        AND milestone=? ORDER BY git_delivery_reports.version DESC LIMIT 1`).get(s.project,s.team??"",s.repo_id,head,s.target_ref,milestone) as AttentionScalarRow|undefined;
    if(row) result[milestone]={id:Number(row.id),version:attentionInteger(row.version),observation_id:attentionInteger(row.observation_id),
      outcome:row.outcome as GitAttentionDeliveryPointer["outcome"],observed_at:attentionInteger(row.observed_at),
      result_revision:attentionSha(row.result_revision),integration_method:attentionText(row.integration_method,16)};
  }
  return result;
}

function attentionItem(id:number,s:AttentionOptions,at:number):GitAttentionItem|null {
  const db=getDb(),item:GitAttentionItem={id,kind:s.section==="worktrees"?"worktree":s.section==="expired_reservations"?"expired_reservation":"completed_task",
    source_basis:"missing",observation:null,task:null,attempt:null,reservation:null,delivery:{pushed:null,integrated:null},reasons:[],next_steps:[]};
  let source:ReturnType<typeof attentionObservation>=null,taskId:number|null=null;
  if(s.section==="worktrees") {
    if(!db.prepare(`SELECT 1 FROM git_observations g WHERE g.id=? AND g.id=(
      SELECT n.id FROM git_observations n WHERE n.project=g.project AND n.team=g.team AND n.repo_id=g.repo_id
        AND n.clone_id=g.clone_id AND n.worktree_id=g.worktree_id ORDER BY n.observed_at DESC,n.id DESC LIMIT 1)`).get(id)) return null;
    item.source_basis="latest_worktree";source=attentionObservation(id,s,at);taskId=source?.task_id??null;
  } else if(s.section==="expired_reservations") {
    const row=db.prepare(`SELECT id,${attentionSqlInteger("version",1)} AS version,${attentionSqlInteger("task_id",1)} AS task_id,
      ${attentionSqlText("by_agent",64)} AS holder,${attentionSqlInteger("expires_at")} AS expires_at,
      CASE WHEN json_valid(paths) THEN CASE WHEN json_type(paths)='array' THEN json_array_length(paths) END END AS path_count
      FROM edit_reservations WHERE id=? AND released_at IS NULL AND expires_at<=?`).get(id,at) as AttentionScalarRow|undefined;
    if(!row) return null;
    item.source_basis="reservation";taskId=attentionInteger(row.task_id);
    item.reservation={id,version:attentionInteger(row.version),holder:attentionText(row.holder,64),expires_at:attentionInteger(row.expires_at),path_count:attentionInteger(row.path_count)};
    if(item.reservation.path_count===null || item.reservation.version===null || item.reservation.expires_at===null || item.reservation.holder===null)
      item.reasons.push("report_unreadable");
    item.reasons.push("expired_reservation");item.next_steps.push("inspect_reservation","request_recovery_review");
  } else {
    const task=db.prepare(`SELECT t.id FROM tasks t WHERE t.id=? AND t.project=? AND t.team IS ? AND t.state='completed' AND (
      EXISTS(SELECT 1 FROM git_observations g WHERE g.task_id=t.id AND g.project=t.project AND g.team=COALESCE(t.team,'') AND g.repo_id=?) OR
      EXISTS(SELECT 1 FROM task_edit_bindings b WHERE b.task_id=t.id AND b.project IS t.project AND b.team IS t.team
        AND b.area IS t.area AND b.repo_id=?))`).get(id,s.project,s.team??null,s.repo_id,s.repo_id);
    if(!task) return null;
    taskId=id;
    const attempt=db.prepare(`SELECT a.id,${attentionSqlText("a.state",32)} AS state,${attentionSqlInteger("a.finished_at")} AS finished_at,
      CASE WHEN ${attentionSqlInteger("a.finished_at")} IS NOT NULL AND a.state IN ('succeeded','failed','blocked') AND a.resolved_by IS NULL
        THEN ${attentionSqlInteger("a.git_observation_id",1)} END AS git_observation_id
      FROM execution_attempts a JOIN tasks t ON t.id=a.task_id AND a.project IS t.project AND a.team IS t.team AND a.area IS t.area
      WHERE a.task_id=? AND a.project=? AND a.team IS ? ORDER BY a.id DESC LIMIT 1`).get(id,s.project,s.team??null) as AttentionScalarRow|undefined;
    if(attempt) {
      item.attempt={id:Number(attempt.id),state:attentionText(attempt.state,32),finished_at:attentionInteger(attempt.finished_at)};
      const pin=attentionInteger(attempt.git_observation_id);
      if(pin!==null) {
        const candidate=attentionObservation(pin,s,at);
        if(candidate?.task_id===id) {source=candidate;item.source_basis="latest_attempt_finish";}
      }
    } else {
      const legacy=db.prepare(`SELECT id FROM git_observations WHERE project=? AND team=? AND repo_id=? AND task_id=?
        ORDER BY observed_at DESC,id DESC LIMIT 1`).get(s.project,s.team??"",s.repo_id,id) as {id:number}|undefined;
      if(legacy) {source=attentionObservation(legacy.id,s,at);item.source_basis="legacy_task_report";item.reasons.push("legacy_finish_unproven");}
    }
    if(!source?.observation.head) item.reasons.push("finished_revision_missing");
    item.next_steps.push("inspect_attempts","request_recovery_review");
  }
  if(taskId!==null) {
    item.task=attentionTask(taskId,s);
    if(item.task) item.next_steps.push("inspect_task");else item.reasons.push("task_link_unavailable");
  }
  if(source) {
    const o=item.observation=source.observation;
    item.delivery=attentionDelivery(o.head,s);
    if(o.unreadable) item.reasons.push("report_unreadable");
    if(o.stale) item.reasons.push("stale_observation");
    if(o.dirty) item.reasons.push("dirty_snapshot");
    if(source.incomplete) item.reasons.push("incomplete_snapshot");
    if(source.detached && o.head && !o.unreadable) item.reasons.push("detached_head");
    if(!o.upstream || !o.upstream_sha || o.ahead===null || o.behind===null) item.reasons.push("upstream_unknown");
    if(source.usable && o.head && o.upstream && o.upstream_sha && o.ahead!==null && o.ahead>0) item.reasons.push("ahead_of_cached_upstream");
    if(o.target_contains_head===null) item.reasons.push("target_evidence_unknown");
    item.next_steps.push("inspect_worktree","refresh_observation");
    if(o.reporter) item.next_steps.push("contact_reporter");
    if(o.head) item.next_steps.push("inspect_delivery");
  }
  if(s.section==="completed_tasks") {
    if(!item.observation?.head) item.reasons.push("integration_unknown");
    else if(!item.delivery.integrated) item.reasons.push("integration_unreported");
    else if(item.delivery.integrated.outcome==="failed") item.reasons.push("integration_failed");
    else if(item.delivery.integrated.outcome==="unknown") item.reasons.push("integration_unknown");
  }
  item.reasons=GIT_ATTENTION_REASONS.filter(reason=>item.reasons.includes(reason));
  item.next_steps=GIT_ATTENTION_NEXT_STEPS.filter(step=>item.next_steps.includes(step));
  return item;
}

export function gitAttention(input:unknown):GitAttentionResult {
  const s=parseProjectInput(GitAttentionInput,input),db=getDb();
  const cursorFor=(id:number)=>`ga1:${id}:`+createHash("sha256").update(JSON.stringify([
    "local",s.project,s.team??null,s.repo_id,s.target_ref,s.section,s.stale_after_ms,id])).digest("hex");
  let before:number|undefined;
  if(s.before_cursor!==undefined) {
    const match=/^ga1:([1-9][0-9]{0,15}):[a-f0-9]{64}$/.exec(s.before_cursor);
    before=match?Number(match[1]):undefined;
    if(before===undefined || !Number.isSafeInteger(before) || cursorFor(before)!==s.before_cursor)
      throw new BusError("INVALID_INPUT","Invalid Git attention cursor for the selected filters.");
  }
  return db.transaction(():GitAttentionResult=>{
    const at=now(),table=s.section==="worktrees"?"git_observations":s.section==="expired_reservations"?"edit_reservations":"tasks";
    const taskSection=s.section==="completed_tasks";
    const candidates=db.prepare(`SELECT id FROM ${table} WHERE project=? AND team ${taskSection?"IS":"="} ?
      ${taskSection?"AND state='completed'":"AND repo_id=?"} ${before===undefined?"":"AND id<?"} ORDER BY id DESC LIMIT 65`)
      .all(s.project,taskSection?s.team??null:s.team??"",...(taskSection?[]:[s.repo_id]),...(before===undefined?[]:[before])) as {id:number}[];
    const items:GitAttentionItem[]=[];let scanned=0,processed=0,last=before,required_chars:number|undefined;
    for(const candidate of candidates.slice(0,64)) {
      if(items.length>=s.limit) break;
      scanned++;
      const item=attentionItem(candidate.id,s,at);
      if(item) {
        const size=JSON.stringify([...items,item]).length;
        if(size>s.budget_chars) {if(!items.length) required_chars=size;break;}
        items.push(item);
      }
      processed++;last=candidate.id;
    }
    const has_more=processed<candidates.length;
    return {project:s.project,team:s.team??null,repo_id:s.repo_id,target_ref:s.target_ref,section:s.section,as_of:at,
      stale_after_ms:s.stale_after_ms,items,scanned,has_more,next_cursor:has_more && last!==undefined?cursorFor(last):null,
      budget_chars:s.budget_chars,used_chars:JSON.stringify(items).length,budget_unit:"chars",
      ...(required_chars===undefined?{}:{required_chars}),provenance:"reported_only",
      coverage:{inventory_complete:false,live_scan:true,completed_basis:"latest_attempt_or_legacy_report"}};
  })();
}

export function gitOverview(input: GitOverviewOptions): GitOverviewResult {
  const opts = parseProjectInput(gitOverviewSchema, input);
  const where = ["g.project = ?", "g.team = ?", LATEST_GIT_OBSERVATION];
  const params: unknown[] = [opts.project, opts.team ?? ""];
  for (const field of ["repo_id", "clone_id", "worktree_id"] as const) {
    if (opts[field] !== undefined) { where.push(`g.${field} = ?`); params.push(opts[field]); }
  }
  if (opts.before_cursor !== undefined) {
    const [observedAt, id] = opts.before_cursor.split(":").map(Number);
    // Keep the latest-row predicate independent of the cursor: history is never current.
    where.push("(g.observed_at < ? OR (g.observed_at = ? AND g.id < ?))");
    params.push(observedAt, observedAt, id);
  }
  const rows = getDb().prepare(`SELECT g.* FROM git_observations g WHERE ${where.join(" AND ")}
    ORDER BY g.observed_at DESC, g.id DESC LIMIT ?`).all(...params, opts.limit + 1) as GitObservationRow[];
  const ts = now();
  const observations = rows.slice(0, opts.limit).map(row => gitObservationView(row, ts, opts.stale_after_ms));
  const conflicts = new Map<string, GitPathConflict>();
  let conflictsTruncated = false;
  // Cross-team access is limited to overlap existence on a path already visible to the caller.
  // No other team's identifiers, tasks, branches, errors, or private paths leave this query.
  for (const observation of observations) {
    const overlaps = getDb().prepare(`SELECT DISTINCT p.value AS path, g.team != ? AS cross_team
      FROM git_observations g, json_each(g.observation, '$.changed_paths') p
      WHERE g.project = ? AND g.repo_id = ? AND g.id != ? AND ${LATEST_GIT_OBSERVATION}
        AND p.value IN (SELECT value FROM json_each(?)) LIMIT 1001`)
      .all(opts.team ?? "", opts.project, observation.repo_id, observation.id, JSON.stringify(observation.observation.changed_paths)) as Array<{ path: string; cross_team: number }>;
    if (overlaps.length > 1000) conflictsTruncated = true;
    for (const overlap of overlaps.slice(0, 1000)) {
      const key = JSON.stringify([observation.repo_id, overlap.path]);
      let conflict = conflicts.get(key);
      if (!conflict) {
        if (conflicts.size >= 500) { conflictsTruncated = true; continue; }
        conflict = { repo_id: observation.repo_id, path: overlap.path, observation_ids: [], cross_team: false };
        conflicts.set(key, conflict);
      }
      if (!conflict.observation_ids.includes(observation.id)) conflict.observation_ids.push(observation.id);
      conflict.cross_team ||= overlap.cross_team === 1;
    }
  }
  const hasMore = rows.length > opts.limit;
  const last = observations.at(-1);
  return { observations, conflicts: [...conflicts.values()], stale_after_ms: opts.stale_after_ms,
    truncated: hasMore, has_more: hasMore,
    next_cursor: hasMore && last ? `${last.observation.observed_at}:${last.id}` : null,
    conflicts_truncated: conflictsTruncated, provenance: "caller_reported" };
}
