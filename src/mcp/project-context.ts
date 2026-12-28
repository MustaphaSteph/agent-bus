import { livePlanInstructions,planPath } from "../core/project-pulse.js";
import { autonomy } from "../bus.js";
import { autonomyTool } from "../core/autonomy-input.js";
import { writeKnowledge, searchKnowledge, getKnowledge, knowledgeChanges, projectContext, focusedProjectBrief, recordGitObservation, gitOverview, writeGoalStatus, getGoalStatus, getApprovedPlan } from "../bus.js";
import { goalStatusTools, writeGoalStatusSchema, getGoalStatusSchema } from "../core/goal-status.js";
import { writeKnowledgeSchema, searchKnowledgeSchema, getKnowledgeSchema, knowledgeChangesSchema, projectContextSchema, recordGitObservationSchema, gitOverviewSchema, parseProjectInput } from "../core/project-context.js";
import { collectGit, collectGitHistory, assertGitHubRepository, assertCurrentGitHeads } from "../git/collect.js";
import { collectGitHub } from "../git/github.js";
import { checkRunUrl, checkStates, submittedReviewStates } from "../core/project-context.js";
import { z } from "zod";
import { readThreadDigest } from "../bus.js";
import { threadDigestJsonSchema, threadDigestSchema } from "../core/thread-digest.js";
import { openQuestion, getQuestion, listQuestions, followQuestion, updateQuestion } from "../bus.js";
import { openQuestionSchema, getQuestionSchema, listQuestionsSchema, followQuestionSchema, updateQuestionSchema } from "../core/owner-questions.js";
import { ownerQuestionTools } from "./owner-questions.js";
import { searchHistory } from "../bus.js";
import { historySearchJsonSchema, historySearchSchema } from "../core/history-search.js";
import { listWorkAttempts, changeWorkAttempt } from "../bus.js";
import { WorkAttemptRead, WorkAttemptUpdate, workAttemptReadJson, workAttemptUpdateJson } from "../core/work-attempt.js";
import { getMemoryJob, listMemoryJobs, updateMemoryJob } from "../bus.js";
import { memoryJobTools } from "./memory-jobs.js";
import { reserveEdits, listEditReservations, updateEditReservation } from "../bus.js";
import { ReserveEdits, ReadEditReservations, UpdateEditReservation } from "../core/edit-reservations.js";
import { recordGitDelivery, listGitDelivery } from "../bus.js";
import { GitDeliveryRecordInput, GitDeliveryReadInput } from "../core/git-delivery.js";
import { assessKnowledge, listKnowledgeAssessments, knowledgeAssessmentChanges } from "../bus.js";
import { assessKnowledgeSchema, knowledgeAssessmentsSchema, knowledgeAssessmentChangesSchema } from "../core/knowledge-assessment.js";
import { knowledgeAssessmentTools } from "./knowledge-assessments.js";
import { gitAttention } from "../bus.js";
import { GitAttentionInput } from "../core/git-attention.js";
import { gitAttentionTool } from "./git-attention.js";
import { receiverCheckStart, receiverCheckGet } from "../bus.js";
import { ReceiverCheckStart, ReceiverCheckGet } from "../core/receiver-check.js";
import { receiverCheckTools } from "./receiver-check.js";
import { searchSemanticKnowledge, expandSemanticKnowledge } from "../semantic.js";

const string = { type: "string" };
const integer = { type: "integer", minimum: 0 };
const scope = { project: { ...string, description: "Required exact project; wildcard not supported" }, team: { ...string, description: "Exact team; omission means unteamed" }, repo_id: string };
const preview = { limit: { ...integer, minimum: 1, maximum: 100 }, preview_chars: { ...integer, maximum: 1000 }, budget_chars: { ...integer, minimum: 256, maximum: 64000, description: "JSON payload character budget, not tokens" } };
const filters = { ...scope, path: string, kind: { enum: ["plan", "decision", "file", "lesson", "risk", "handoff", "goal_status"] }, task_id: integer };
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required, additionalProperties: false });
const nullable = { type: ["string", "null"] };
const fullRevision = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;
const reservationScope = { ...scope, repo_id: { ...string, description: "Required logical repository ID shared across clones" } };
const reservationTtl = { type: "integer", minimum: 60, maximum: 3600, default: 900 };
const deliveryMilestone = { enum: ["implemented", "tested", "reviewed", "pushed", "integrated", "deployed"] };
const deliverySha = { ...string, pattern: fullRevision.source };
const snapshot = object({
  observed_at: integer, head: nullable, branch: nullable, target_ref: string, target_sha: nullable, upstream: nullable, upstream_sha: nullable,
  dirty: object({ staged: integer, unstaged: integer, untracked: integer, conflicted: integer }, ["staged", "unstaged", "untracked", "conflicted"]),
  dirty_fingerprint: string, changed_paths: { type: "array", items: string, maxItems: 500 },
  ahead: { type: ["integer", "null"] }, behind: { type: ["integer", "null"] }, target_ancestor: { type: ["boolean", "null"] },
  consistent: { type: "boolean" }, errors: { type: "array", items: string },
  coverage: object({ files_truncated: { type: "boolean" }, ignored_files: { const: false }, remote: { enum: ["cached", "unavailable"] } }, ["files_truncated", "ignored_files", "remote"]),
  provider: object({ source: { const: "github_api" }, repository: string, observed_at: integer, target_branch: string, target_sha: nullable, truncated: { type: "boolean" },
    revision_comparison: object({revision:string,target_sha:string,status:{enum:["ahead","behind","diverged","identical"]},
      ahead_by:integer,behind_by:integer,target_contains_revision:{type:"boolean"}},
      ["revision","target_sha","status","ahead_by","behind_by","target_contains_revision"]),
    pull_requests: { type: "array", maxItems: 100, items: object({
      number: integer, url: string, state: { enum: ["open", "closed"] }, head_sha: string, base_ref: string, merged_at: nullable, merge_commit_sha: nullable,
      checks: object({
        state: { enum: checkStates },
        failed: { type: "array", maxItems: 5, items: object({
          name: { ...string, minLength: 1, maxLength: 160 }, url: { ...string, maxLength: 512, pattern: checkRunUrl.source },
        }, ["name", "url"]) },
      }, ["state", "failed"]),
      reviews: object({
        state: { enum: ["unknown", "none", "observed"] },
        states: { type: "array", uniqueItems: true, maxItems: 4, items: { enum: submittedReviewStates } },
      }, ["state", "states"]),
    }, ["number", "url", "state", "head_sha", "base_ref", "merged_at", "merge_commit_sha"]) },
  }, ["source", "repository", "observed_at", "target_branch", "target_sha", "pull_requests", "truncated"]),
}, ["observed_at", "head", "branch", "target_ref", "target_sha", "upstream", "upstream_sha", "dirty", "changed_paths", "ahead", "behind", "target_ancestor", "consistent", "errors", "coverage"]);

export const projectContextTools = [
  autonomyTool,
  { name: "knowledge_recall", description: "Optional hybrid summary recall in a bounded exact Local partition. Disabled unless the operator configured a local embedding service and approved this exact scope. No models or services start automatically. Read-only sources; refresh_index updates only an ephemeral vector cache.", inputSchema: object({
    project: string, team: nullable, repo_id: nullable, key_prefix: string, query: { ...string, maxLength: 2048 }, path: string,
    limit: { ...integer, minimum: 1, maximum: 100 }, preview_chars: { ...integer, maximum: 1000 },
    budget_chars: { ...integer, minimum: 512, maximum: 131072 }, refresh_index: { type: "boolean", default: false },
  }, ["project", "team", "repo_id", "query"]) },
  { name: "knowledge_recall_expand", description: "Expand an exact knowledge_recall citation after checking current scope, version and source hash. Rejects obsolete citations; never silently returns a newer revision. Does not contact an embedding service.", annotations: { readOnlyHint: true }, inputSchema: object({
    project: string, team: nullable, repo_id: nullable, key_prefix: string,
    citation: object({ scope: object({ namespace: string, project: string, team: nullable, area: { type: "null" }, repo_id: nullable }, ["namespace", "project", "team", "area", "repo_id"]),
      kind: { const: "knowledge" }, source_id: string, version: { ...integer, minimum: 1 }, source_hash: string, projection_hash: string,
    }, ["scope", "kind", "source_id", "version", "source_hash", "projection_hash"]),
    budget_chars: { ...integer, minimum: 512, maximum: 131072 },
  }, ["project", "team", "repo_id", "citation"]) },
  { name: "approved_plan_get", description: "Before starting a task bound to an operator-approved plan, read its exact project/team/repository approval and reconciliation gates. Read the referenced knowledge revision. Start with its plan version, not a goal-status version. Agents cannot approve or clear these gates; ask the operator. No current plan means none is enrolled, not permission to ignore user instructions.", annotations: { readOnlyHint: true }, inputSchema: object(scope, ["project"]) },
  ...receiverCheckTools,
  gitAttentionTool,
  ...knowledgeAssessmentTools,
  { name: "git_delivery_record", description: "Record one independent, evidence-cited Git delivery milestone against an exact stored observation. Required: stable request_id, current expected_version, target_ref, observed_at, summary and citations. A succeeded integration/deployment needs result_revision; integration also needs integration_method and deployment needs environment. Never use this report as review approval or permission to push/deploy. Next: inspect git_delivery for this revision and exact target/environment; absent stages remain unknown.", inputSchema: object({
    ...reservationScope, by_agent: string, request_id: { ...string, format: "uuid" }, observation_id: { ...integer, minimum: 1 },
    milestone: deliveryMilestone, outcome: { enum: ["succeeded", "failed", "unknown"] },
    target_ref: { ...string, minLength: 1, maxLength: 300 }, environment: { ...string, minLength: 1, maxLength: 128, description: "Required for deployed; forbidden for other milestones." },
    result_revision: deliverySha, integration_method: { enum: ["direct", "merge", "squash", "rebase", "cherry_pick"] },
    observed_at: { ...integer, maximum: Number.MAX_SAFE_INTEGER, description: "Evidence observation Unix milliseconds, not in the future." },
    expected_version: { ...integer, maximum: Number.MAX_SAFE_INTEGER }, summary: { ...string, minLength: 1, maxLength: 1000 },
    evidence: { type: "array", minItems: 1, maxItems: 10, items: object({
      source: { enum: ["commit", "task", "review", "test", "message", "user", "agent", "document", "url", "other"] },
      ref: { ...string, minLength: 1, maxLength: 1000 }, label: { ...string, minLength: 1, maxLength: 200 },
    }, ["source", "ref"]) },
  }, ["project", "repo_id", "by_agent", "request_id", "observation_id", "milestone", "outcome", "target_ref", "observed_at", "expected_version", "summary", "evidence"]) },
  { name: "git_delivery", description: "Inspect independent reported milestones for one exact source revision. Required: exact project/team/repo and full revision. Keep target refs and deployment environments separate; reports are untrusted evidence, not verified state. Current mode selects latest per stream; history=true expands earlier versions. Next: fetch cited evidence independently before trusting a release claim; missing stages stay unknown.", annotations: { readOnlyHint: true }, inputSchema: object({
    ...reservationScope, revision: deliverySha, target_ref: { ...string, maxLength: 300 }, environment: { ...string, maxLength: 128 }, milestone: deliveryMilestone,
    history: { type: "boolean", default: false }, before_id: { ...integer, minimum: 1 }, limit: { ...integer, minimum: 1, maximum: 100, default: 30 },
  }, ["project", "repo_id", "revision"]) },
  { name: "edit_reserve", description: "Before editing enrolled repository paths, acquire an expiring advisory reservation. Required: exact scope, stable request_id for retries and explicit paths; directory subtrees end in /. Conflicts reject unless allow_conflicts is explicitly true. Not a filesystem lock, task claim or edit permission. Next: coordinate conflicts, renew before expiry and release when finished.", inputSchema: object({
    ...reservationScope, by_agent: string, request_id: { ...string, format: "uuid" },
    paths: { type: "array", minItems: 1, maxItems: 100, uniqueItems: true, items: { ...string, maxLength: 500 }, description: "Canonical repository-relative exact files or directories ending /. No globs, absolute paths or traversal." },
    task_id: { ...integer, minimum: 1 }, ttl_seconds: reservationTtl, allow_conflicts: { type: "boolean", default: false },
  }, ["project", "repo_id", "by_agent", "request_id", "paths"]) },
  { name: "edit_reservations", description: "Inspect active or expired/released advisory reservations before editing or recovering abandoned work. Required: exact project/team/repository; omission of team means unteamed. Page with before_id=next_cursor; expiry is server-evaluated, not proof that another agent stopped editing. Next: coordinate with the holder; never delete files or worktrees from this report.", annotations: { readOnlyHint: true }, inputSchema: object({
    ...reservationScope, state: { enum: ["active", "expired", "released", "all"], default: "active" }, before_id: { ...integer, minimum: 1 }, limit: { ...integer, minimum: 1, maximum: 100, default: 30 },
  }, ["project", "repo_id"]) },
  { name: "edit_reservation_update", description: "Renew a live advisory reservation before expiry or release it after editing. Required: holder identity, exact scope, reservation_id and current expected_version. ttl_seconds is only for renew. Expired reservations cannot renew; acquire a fresh request. Next: inspect conflicts after rejection; never assume expiry locks or unlocks files.", inputSchema: object({
    ...reservationScope, by_agent: string, reservation_id: { ...integer, minimum: 1 }, expected_version: { ...integer, minimum: 1 }, action: { enum: ["renew", "release"] }, ttl_seconds: { type: "integer", minimum: 60, maximum: 3600, description: "Renew only; omitted renew TTL is 900 seconds. Omit for release." },
  }, ["project", "repo_id", "by_agent", "reservation_id", "expected_version", "action"]) },
  ...memoryJobTools,
  { name: "work_attempts", description: "Read a bounded exact-scope task work timeline. Attempt outcomes are holder reports, not independent review.", inputSchema: workAttemptReadJson, annotations: { readOnlyHint: true } },
  { name: "work_attempt_update", description: "Explicitly start, renew, finish or reconcile a task attempt as the current holder/session. Only start returns the private lease token.", inputSchema: workAttemptUpdateJson },
  { name: "thread_digest", description: "Read an ascending page of derived thread evidence in an exact project/team/area. Omitted team and area mean NULL. Request states and sourced decisions describe this page's messages, not a complete backlog, verified outcome, or approval. Older requests outside the page are not covered. Read-only; no receipts or model calls.", inputSchema: threadDigestJsonSchema },
  ...goalStatusTools,
  ...ownerQuestionTools,
  { name: "history_search", description: "Find a past message or decision using literal text, entity or creation-time filters. Returns bounded excerpts and source lookups, not approvals. An empty page may have a continuation cursor.", inputSchema: historySearchJsonSchema },
  { name: "knowledge_write", description: "Append a versioned project plan/decision/file summary. expected_version=0 creates; updates require the exact current version. Evidence is caller-reported, not approval. Never put secrets in memory. " + livePlanInstructions, inputSchema: object({
    ...scope, by_agent: string, task_id: integer, key: string, expected_version: integer, kind: filters.kind,
    status: { enum: ["proposed", "active", "archived"] }, title: string, summary: string, content: string,
    paths: { type: "array", items: string }, pinned: { type: "boolean" },
    evidence: { type: "array", items: object({ source: { enum: ["commit", "task", "review", "test", "message", "user", "agent", "document", "url", "other"] }, ref: string, label: string }, ["source", "ref"]) },
  }, ["project", "by_agent", "key", "expected_version", "kind", "status", "title", "summary", "content"]) },
  { name: "knowledge_search", description: "Find bounded previews of current knowledge. A query matches records containing every word; if none do, the first page instead returns records containing enough of the question's words, best match first, marked match=\"any_words\" with no cursor. Recent order uses before_cursor=next_cursor; relevance order uses rank_cursor=next_rank_cursor. Preserve filters on continuation. Expand selected keys with knowledge_get.", inputSchema: object({ ...filters, ...preview, query: string,
    order: { enum:["recent","relevance"],description:"Default recent uses before_cursor. Relevance requires a nonblank query and uses only rank_cursor; ranks within windows of 64 matches." },
    rank_cursor: { type:"string",minLength:1,maxLength:120,description:"Opaque next_rank_cursor from a relevance page. Keep the same scope, filters and query. If required_chars is returned, retry the same input with a larger budget." },
    commit: { type: "string", pattern: "^[0-9a-fA-F]{7,64}$", description: "Entire reported commit evidence ref, case-insensitive. Does not resolve prefixes or verify a commit." },
    before_cursor: integer, status: { enum: ["proposed", "active", "archived"] }, pinned: { type: "boolean" } }, ["project"]) },
  { name: "knowledge_get", description: "Read one exact knowledge key, optionally its historical version, after inspecting search/brief previews.", inputSchema: object({ ...scope, key: string, version: integer }, ["project", "key"]) },
  { name: "knowledge_changes", description: "Read bounded revision previews after a handled cursor, including archival. Save next_cursor only after handling the returned items. Preserve the same filters when resuming.", inputSchema: object({ ...filters, ...preview, after_cursor: integer }, ["project"]) },
  { name: "project_context", description: "Start here: bounded project knowledge, active work and legacy memory/decision previews. For focused evidence use query without view, limit or preview_chars (1024-32000 chars; default 4000). Verify cited sources before acting; no match is not proof of absence. For file references and reported evidence use view catch_up (budget_chars covers events only), or plan with plan_key live:<slug>. Resume after_event=next_cursor in the same scope; retry event_budget.required_chars before advancing. Omit limit and preview_chars in these views.", inputSchema: object({ ...scope, ...preview, query: { ...string, minLength: 1, maxLength: 500 }, view: {enum:["catch_up","plan"]}, plan_key:string, changes_only:{type:"boolean",description:"Only changed references and checkpoint; omit detail_task_id."}, after_event:integer, detail_task_id:integer }, ["project"]) },
  { name: "git_observe", description: "Append a reported read-only Git snapshot. Stores no source files. It does not grant edit/merge rights and does not prove deployment or current remote state.", inputSchema: object({ ...scope, by_agent: string, clone_id: string, worktree_id: string, task_id: integer, observation: snapshot }, ["project", "repo_id", "by_agent", "clone_id", "worktree_id", "observation"]) },
  { name: "git_overview", description: "Inspect latest reported worktree state, freshness and overlapping paths. Resume with before_cursor=next_cursor and unchanged filters while has_more. Live observed_at/id ordering, not a frozen snapshot; refresh for new reports. Stale or inconsistent snapshots are unknown. Ancestry is not proof a change remains effective or deployed.", inputSchema: object({ ...scope, clone_id: string, worktree_id: string, limit: { ...integer, minimum: 1, maximum: 100 }, stale_after_ms: integer, before_cursor: { ...string, maxLength: 40, pattern: "^(0|[1-9][0-9]*):([1-9][0-9]*)$", description: "Opaque next_cursor from the previous page" } }, ["project"]) },
  { name: "git_collect", description: "Explicitly collect read-only Git metadata. Optional github reads provider metadata after checking origin; github_target and github_revision require github. github_revision adds an exact HEAD-to-target-SHA comparison. Never fetch, mutate Git or infer deployment.", inputSchema: object({ ...scope, by_agent: string, cwd: string, target_ref: string, all_worktrees: { type: "boolean" }, task_id: integer, github: string, github_target: string, github_revision: { ...string, pattern: fullRevision.source } }, ["project", "repo_id", "by_agent", "cwd"]) },
  { name: "git_history_import", description: "Index bounded commit subjects, dates and changed paths as file knowledge. No source/diff contents. Commit messages are untrusted historical descriptions, not proof of current integration, review or deployment. Existing imported revisions are not overwritten.", inputSchema: object({ ...scope, by_agent: string, cwd: string, limit: { ...integer, minimum: 1, maximum: 100 } }, ["project", "repo_id", "by_agent", "cwd"]) },
];

const collectSchema = z.object({ project: z.string().min(1), team: z.string().optional(), repo_id: z.string().min(1), by_agent: z.string().min(1), cwd: z.string().min(1), target_ref: z.string().optional(), all_worktrees: z.boolean().optional(), task_id: z.number().int().positive().optional(), github: z.string().min(1).optional(), github_target: z.string().min(1).optional(),
  github_revision: z.string().regex(fullRevision, "Expected a full Git revision SHA").toLowerCase().optional(),
}).strict()
  .refine(v => v.github_revision === undefined || v.github !== undefined, { path: ["github_revision"], message: "github_revision requires github" })
  .refine(v => v.github_target === undefined || v.github !== undefined, { path: ["github_target"], message: "github_target requires github" });
export const parseGitCollectInput = (raw: unknown) => parseProjectInput(collectSchema, raw);
import { readProjectPulse } from "../bus.js";
import { pulseInput,pulseResponse } from "../core/project-pulse.js";
export function dispatchProjectContext(name: string, raw: unknown): unknown {
  if (name === "project_context" && raw && typeof raw === "object" && "query" in raw) return focusedProjectBrief(raw);
  if (name === "project_context" && raw && typeof raw==="object" && "view" in raw) return pulseResponse(pulseInput.parse(raw),readProjectPulse(raw));
  if (name === "knowledge_recall") return searchSemanticKnowledge(raw);
  if (name === "knowledge_recall_expand") return expandSemanticKnowledge(raw);
  if (name === "approved_plan_get") {
    const input = z.object({ project: z.string(), team: z.string().optional(), repo_id: z.string().optional() }).strict().parse(raw);
    return getApprovedPlan({ project: input.project, team: input.team ?? null, repo_id: input.repo_id ?? null });
  }
  switch (name) {
    case "autonomy": return autonomy(raw);
    case "receiver_check_start": return receiverCheckStart(parseProjectInput(ReceiverCheckStart, raw));
    case "receiver_check_get": return receiverCheckGet(parseProjectInput(ReceiverCheckGet, raw));
    case "git_attention": return gitAttention(parseProjectInput(GitAttentionInput, raw));
    case "knowledge_assess": return assessKnowledge(parseProjectInput(assessKnowledgeSchema, raw));
    case "knowledge_assessments": return listKnowledgeAssessments(parseProjectInput(knowledgeAssessmentsSchema, raw));
    case "knowledge_assessment_changes": return knowledgeAssessmentChanges(parseProjectInput(knowledgeAssessmentChangesSchema, raw));
    case "git_delivery_record": return recordGitDelivery(parseProjectInput(GitDeliveryRecordInput, raw));
    case "git_delivery": return listGitDelivery(parseProjectInput(GitDeliveryReadInput, raw));
    case "edit_reserve": return reserveEdits(parseProjectInput(ReserveEdits, raw));
    case "edit_reservations": return listEditReservations(parseProjectInput(ReadEditReservations, raw));
    case "edit_reservation_update": return updateEditReservation(parseProjectInput(UpdateEditReservation, raw));
    case "memory_jobs": return listMemoryJobs(raw);
    case "memory_job_get": return getMemoryJob(raw);
    case "memory_job_update": return updateMemoryJob(raw);
    case "work_attempts": return listWorkAttempts(parseProjectInput(WorkAttemptRead, raw));
    case "work_attempt_update": return changeWorkAttempt(parseProjectInput(WorkAttemptUpdate, raw));
    case "thread_digest": return readThreadDigest(parseProjectInput(threadDigestSchema, raw));
    case "history_search": return searchHistory(parseProjectInput(historySearchSchema, raw));
    case "question_open": return openQuestion(parseProjectInput(openQuestionSchema, raw));
    case "question_get": return getQuestion(parseProjectInput(getQuestionSchema, raw));
    case "question_list": return listQuestions(parseProjectInput(listQuestionsSchema, raw));
    case "question_follow": return followQuestion(parseProjectInput(followQuestionSchema, raw));
    case "question_update": return updateQuestion(parseProjectInput(updateQuestionSchema, raw));
    case "goal_status_write": return writeGoalStatus(parseProjectInput(writeGoalStatusSchema, raw));
    case "goal_status_get": return getGoalStatus(parseProjectInput(getGoalStatusSchema, raw));
    case "knowledge_write": {
      const input=parseProjectInput(writeKnowledgeSchema, raw);
      const saved=writeKnowledge(input);
      return input.key.startsWith("live:")?{...saved,view_path:planPath(input,input.key)}:saved;
    }
    case "knowledge_search": return searchKnowledge(parseProjectInput(searchKnowledgeSchema, raw));
    case "knowledge_get": return getKnowledge(parseProjectInput(getKnowledgeSchema, raw));
    case "knowledge_changes": return knowledgeChanges(parseProjectInput(knowledgeChangesSchema, raw));
    case "project_context": return projectContext(parseProjectInput(projectContextSchema, raw));
    case "git_observe": return recordGitObservation(parseProjectInput(recordGitObservationSchema, raw));
    case "git_overview": return gitOverview(parseProjectInput(gitOverviewSchema, raw));
    case "git_collect": {
      const { cwd, target_ref, all_worktrees, github, github_target, github_revision, ...input } = parseGitCollectInput(raw);
      if (github) assertGitHubRepository(cwd, github);
      const collected = collectGit(cwd,target_ref,all_worktrees);
      if (github_revision && collected.some(row=>row.observation.head!==github_revision))
        throw new Error("Every selected worktree HEAD must match github_revision; select one worktree.");
      const provider = github ? collectGitHub(github, github_target,undefined,github_revision) : undefined;
      if (provider) assertCurrentGitHeads(cwd, collected);
      return { observations: collected.map(row => recordGitObservation({ ...input, ...row, observation: { ...row.observation, ...(provider ? { provider } : {}) } })) };
    }
    case "git_history_import": {
      const opts = parseProjectInput(z.object({ project: z.string().min(1), team: z.string().optional(), repo_id: z.string().min(1), by_agent: z.string().min(1), cwd: z.string().min(1), limit: z.number().int().min(1).max(100).optional() }).strict(), raw);
      let imported = 0;
      let existing = 0;
      for (const commit of collectGitHistory(opts.cwd, opts.limit)) {
        const scope = { project: opts.project, team: opts.team, repo_id: opts.repo_id, key: "git:" + commit.sha };
        if (getKnowledge(scope)) { existing++; continue; }
        writeKnowledge({ ...scope, by_agent: opts.by_agent, expected_version: 0, kind: "file", status: "active",
          title: (commit.sha.slice(0, 8) + " " + commit.subject).slice(0, 200),
          summary: "Observed commit: " + commit.subject,
          content: JSON.stringify({ ...commit, integration: "unverified", deployment: "unverified", notice: "Historical commit metadata; the subject is not independently verified and does not describe current file state." }),
          paths: commit.paths, evidence: [{ source: "commit", ref: commit.sha }],
        });
        imported++;
      }
      return { imported, existing };
    }
    default: throw new Error("Unknown project context tool");
  }
}
