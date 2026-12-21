import { z } from "zod";
import { BusError } from "../util/errors.js";
import type { KnowledgeAssessmentSummary } from "./knowledge-assessment.js";

export const KNOWLEDGE_KINDS = ["plan", "decision", "file", "lesson", "risk", "handoff", "goal_status"] as const;
export const KNOWLEDGE_STATUSES = ["proposed", "active", "archived"] as const;
// A reference records caller-supplied provenance, not verification or approval.
export const EVIDENCE_SOURCES = ["commit", "task", "review", "test", "message", "user", "agent", "document", "url", "other"] as const;
export type KnowledgeKind = typeof KNOWLEDGE_KINDS[number];
export type KnowledgeStatus = typeof KNOWLEDGE_STATUSES[number];
export interface KnowledgeEvidence {
  source: typeof EVIDENCE_SOURCES[number];
  ref: string;
  label?: string;
}
export interface ProjectScope {
  project: string;
  // Omission means unteamed, never a wildcard.
  team?: string;
}
export interface WriteKnowledgeOptions extends ProjectScope {
  by_agent: string;
  repo_id?: string;
  task_id?: number;
  key: string;
  expected_version: number;
  kind: KnowledgeKind;
  status: KnowledgeStatus;
  title: string;
  summary: string;
  content: string;
  paths?: string[];
  evidence?: KnowledgeEvidence[];
  pinned?: boolean;
}
export interface Knowledge {
  assessment_summary?: KnowledgeAssessmentSummary;
  id: number;
  project: string;
  team: string | null;
  repo_id: string | null;
  task_id: number | null;
  key: string;
  version: number;
  kind: KnowledgeKind;
  status: KnowledgeStatus;
  title: string;
  summary: string;
  content: string;
  paths: string[];
  evidence: KnowledgeEvidence[];
  pinned: boolean;
  by_agent: string;
  created_at: number;
  provenance: "caller_reported";
}
export interface KnowledgePreview extends Omit<Knowledge, "content" | "paths" | "evidence"> {
  // SQLite length(): Unicode code points, not token estimates.
  content_chars: number;
  path_count: number;
  evidence_count: number;
  preview_truncated: boolean;
}
export interface KnowledgeFilters extends ProjectScope {
  repo_id?: string;
  path?: string;
  kind?: KnowledgeKind;
  task_id?: number;
}
export interface PreviewOptions {
  limit?: number;
  preview_chars?: number;
  // Budget covers JSON.stringify(items), measured in JS string characters, not tokens.
  budget_chars?: number;
}
export interface SearchKnowledgeOptions extends KnowledgeFilters, PreviewOptions {
  commit?: string;
  order?: "recent" | "relevance";
  rank_cursor?: string;
  before_cursor?: number;
  query?: string;
  status?: KnowledgeStatus;
  pinned?: boolean;
}
export interface GetKnowledgeOptions extends ProjectScope {
  key: string;
  repo_id?: string;
  version?: number;
}
export interface KnowledgeChangesOptions extends KnowledgeFilters, PreviewOptions {
  after_cursor?: number;
}
interface KnowledgePreviewPage {
  items: KnowledgePreview[];
  budget_chars: number;
  used_chars: number;
  budget_unit: "chars";
  truncated: boolean;
  next_cursor: number | null;
  has_more: boolean;
  // Present when the first item cannot fit. Retry with at least this budget.
  required_chars?: number;
}
export interface KnowledgeSearchResult extends KnowledgePreviewPage {
  /** "any_words" when no record held every word and the ranked any-word fallback answered. */
  match?: "any_words";
  order?: "relevance";
  rank_window?: number;
  next_rank_cursor?: string|null;
}
export interface KnowledgeChangesResult extends KnowledgePreviewPage {
  next_cursor: number;
  has_more: boolean;
}
export interface ProjectContextOptions extends ProjectScope, PreviewOptions {
  repo_id?: string;
}
export interface ContextTask {
  id: number;
  title: string;
  state: string;
  claimed_by: string | null;
  updated_at: number;
}
export interface ContextMemory {
  id: number;
  kind: string;
  content_preview: string;
  pinned: boolean;
  by_agent: string;
}
export interface ContextDecision {
  id: number;
  decision_preview: string;
  by_agent: string;
  verification?: string;
  supersedes_id?: number | null;
}
export interface ContextGit {
  id: number;
  repo_id: string;
  clone_id: string;
  worktree_id: string;
  task_id: number | null;
  head: string | null;
  observed_at: number;
  age_ms: number;
  stale: boolean;
  status: "clean" | "dirty" | "unknown";
  ahead: number | null;
  behind: number | null;
  target_ancestor: boolean | null;
  consistent: boolean;
}
export interface ProjectContextResult {
  project: string;
  team: string | null;
  repo_id: string | null;
  knowledge: KnowledgePreview[];
  tasks: ContextTask[];
  memories: ContextMemory[];
  decisions: ContextDecision[];
  owner_questions: Array<{ lookup: { project: string; area?: string; team?: string; repo_id?: string; question_id: number }; question_preview: string; version: number }>;
  git: ContextGit[];
  budget_chars: number;
  // Serialized length of the six result sections, not a token count.
  used_chars: number;
  budget_unit: "chars";
  truncated: boolean;
  provenance: "caller_reported";
}
export const checkStates = ["unknown", "none", "pending", "failed", "passed", "other"] as const;
export const submittedReviewStates = ["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"] as const;
export const checkRunUrl = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:runs\/\d+|actions\/runs\/\d+(?:\/job\/\d+)?)$/;
export function matchesCheckRun(url: string, repository: string): boolean {
  return url.length <= 512 && checkRunUrl.test(url) && url.startsWith("https://github.com/" + repository + "/")
    && !repository.split("/").some(part => part === "." || part === "..");
}
const prChecks = z.object({
  state: z.enum(checkStates),
  failed: z.array(z.object({
    name: z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f\x7f]+$/),
    url: z.string().max(512).regex(checkRunUrl),
  }).strict()).max(5),
}).strict().refine(c => c.state === "failed" || !c.failed.length, "Only failed checks can have failure links");
const prReviews = z.object({
  state: z.enum(["unknown", "none", "observed"]),
  states: z.array(z.enum(submittedReviewStates)).max(4),
}).strict().refine(r => (r.state === "observed") === (r.states.length > 0) && new Set(r.states).size === r.states.length,
  "Expected distinct observed review states");
export interface GitProviderObservation {
  revision_comparison?: {revision:string;target_sha:string;status:"ahead"|"behind"|"diverged"|"identical";
    ahead_by:number;behind_by:number;target_contains_revision:boolean};
  source: "github_api";
  repository: string;
  observed_at: number;
  target_branch: string;
  target_sha: string | null;
  pull_requests: Array<{
    number: number;
    url: string;
    state: "open" | "closed";
    head_sha: string;
    base_ref: string;
    merged_at: string | null;
    merge_commit_sha: string | null;
    checks?: z.infer<typeof prChecks>;
    reviews?: z.infer<typeof prReviews>;
  }>;
  truncated: boolean;
}
export interface GitSnapshot {
  observed_at: number;
  head: string | null;
  branch: string | null;
  target_ref: string;
  target_sha: string | null;
  upstream: string | null;
  upstream_sha: string | null;
  dirty: { staged: number; unstaged: number; untracked: number; conflicted: number };
  changed_paths: string[];
  // Relative to upstream, not target_ref.
  ahead: number | null;
  behind: number | null;
  target_ancestor: boolean | null;
  consistent: boolean;
  errors: string[];
  dirty_fingerprint?: string;
  provider?: GitProviderObservation;
  coverage: { files_truncated: boolean; ignored_files: false; remote: "cached" | "unavailable" };
}
export interface RecordGitObservationOptions extends ProjectScope {
  by_agent: string;
  repo_id: string;
  clone_id: string;
  worktree_id: string;
  task_id?: number;
  observation: GitSnapshot;
}
export interface GitObservation extends Omit<RecordGitObservationOptions, "team" | "task_id"> {
  id: number;
  team: string | null;
  task_id: number | null;
  recorded_at: number;
  provenance: "caller_reported";
}
export interface GitOverviewOptions extends ProjectScope {
  repo_id?: string;
  clone_id?: string;
  worktree_id?: string;
  stale_after_ms?: number;
  limit?: number;
  // Opaque observed_at:id keyset; resume with the same scope and filters.
  before_cursor?: string;
}
export interface GitObservationView extends GitObservation {
  age_ms: number;
  stale: boolean;
  // Only describes the snapshot. Never implies merged, deployed, or current disk state.
  status: "clean" | "dirty" | "unknown";
}
export interface GitPathConflict {
  repo_id: string;
  path: string;
  observation_ids: number[];
  // Cross-team details remain private; only an overlap warning is exposed.
  cross_team: boolean;
}
export interface GitOverviewResult {
  observations: GitObservationView[];
  conflicts: GitPathConflict[];
  stale_after_ms: number;
  truncated: boolean;
  has_more: boolean;
  next_cursor: string | null;
  conflicts_truncated: boolean;
  provenance: "caller_reported";
}

const text = (max: number) => z.string().min(1).max(max).refine(s => s.trim().length > 0 && !s.includes("\0"), "must be nonblank without NUL");
const scopeName = text(128).refine(s => s !== "*", "wildcard scope is not supported");
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const path = text(1024).refine(s => !s.startsWith("/") && !/^[A-Za-z]:/.test(s) && !s.includes("\\") && !s.split("/").some(p => p === ".." || p === "." || p === ""), "must be a canonical repo-relative path");
const paths = z.array(path).max(500).refine(a => new Set(a).size === a.length, "duplicate paths");
const scope = { project: scopeName, team: scopeName.optional() };
const preview = {
  limit: z.number().int().min(1).max(100).default(20),
  preview_chars: z.number().int().min(0).max(1000).default(280),
  budget_chars: z.number().int().min(256).max(64000).default(12000),
};
const filters = {
  ...scope, repo_id: scopeName.optional(), path: path.optional(),
  kind: z.enum(KNOWLEDGE_KINDS).optional(), task_id: count.min(1).optional(),
};
export const writeKnowledgeSchema = z.object({
  ...scope, by_agent: text(64), repo_id: scopeName.optional(), task_id: count.min(1).optional(),
  key: text(128), expected_version: count.max(Number.MAX_SAFE_INTEGER - 1),
  kind: z.enum(KNOWLEDGE_KINDS), status: z.enum(KNOWLEDGE_STATUSES),
  title: text(200), summary: text(2000), content: z.string().max(64000).refine(s => !s.includes("\0"), "content must not contain NUL"),
  paths: paths.default([]),
  evidence: z.array(z.object({ source: z.enum(EVIDENCE_SOURCES), ref: text(1024), label: text(200).optional() }).strict()).max(50).default([]),
  pinned: z.boolean().default(false),
}).strict().refine(o => JSON.stringify(o).length <= 128000, "knowledge revision exceeds 128000 chars");
export const searchKnowledgeSchema = z.object({
  order: z.enum(["recent","relevance"]).optional(), rank_cursor: z.string().min(1).max(120).optional(),
  commit: z.string().regex(/^[0-9a-f]{7,64}$/i, "expected 7 to 64 hexadecimal characters").optional(),
  ...filters, ...preview, query: z.string().max(512).refine(s => !s.includes("\0")).optional(),
  status: z.enum(KNOWLEDGE_STATUSES).optional(), pinned: z.boolean().optional(),
  before_cursor: count.min(1).optional(),
}).strict().superRefine((s,ctx)=>{
  if(s.order==="relevance"){
    if(!s.query?.trim())ctx.addIssue({code:"custom",path:["query"],message:"relevance order requires a nonblank query"});
    if(s.before_cursor!==undefined)ctx.addIssue({code:"custom",path:["before_cursor"],message:"use rank_cursor for relevance order"});
  } else if(s.rank_cursor!==undefined)ctx.addIssue({code:"custom",path:["rank_cursor"],message:"rank_cursor requires relevance order"});
});
export const getKnowledgeSchema = z.object({ ...scope, key: text(128), repo_id: scopeName.optional(), version: count.min(1).optional() }).strict();
export const knowledgeChangesSchema = z.object({ ...filters, ...preview, after_cursor: count.default(0) }).strict();
export const focusedBriefSchema = z.object({
  ...scope, repo_id: scopeName.optional(), query: text(500),
  budget_chars: z.number().int().min(1024).max(32000).default(4000),
}).strict();
export const projectContextSchema = z.object({ ...scope, ...preview, repo_id: scopeName.optional() }).strict();
export const gitSnapshotSchema = z.object({
  observed_at: count, head: text(128).nullable(), branch: text(1024).nullable(),
  target_ref: text(1024), target_sha: text(128).nullable(), upstream: text(1024).nullable(), upstream_sha: text(128).nullable(),
  dirty: z.object({ staged: count, unstaged: count, untracked: count, conflicted: count }).strict(),
  changed_paths: paths, ahead: count.nullable(), behind: count.nullable(), target_ancestor: z.boolean().nullable(),
  consistent: z.boolean(), errors: z.array(text(1000)).max(50),
  dirty_fingerprint: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  provider: z.object({
    revision_comparison: z.object({
      revision:z.string().regex(/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/),
      target_sha:z.string().regex(/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/),
      status:z.enum(["ahead","behind","diverged","identical"]),ahead_by:count,behind_by:count,target_contains_revision:z.boolean(),
    }).strict().refine(c=> c.revision.length===c.target_sha.length && (
      c.status==="identical" ? c.revision.toLowerCase()===c.target_sha.toLowerCase() && c.ahead_by===0 && c.behind_by===0 && c.target_contains_revision :
      c.revision.toLowerCase()!==c.target_sha.toLowerCase() && (c.status==="ahead" ? c.ahead_by>0 && c.behind_by===0 && c.target_contains_revision :
      c.status==="behind" ? c.ahead_by===0 && c.behind_by>0 && !c.target_contains_revision :
      c.ahead_by>0 && c.behind_by>0 && !c.target_contains_revision)),"Inconsistent revision comparison").optional(),
    source: z.literal("github_api"), repository: z.string().max(200).regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    observed_at: count, target_branch: text(1024), target_sha: text(128).nullable(),
    pull_requests: z.array(z.object({
      number: count.min(1), url: z.string().max(2048).url().refine(s => /^https:\/\//i.test(s), "PR URL must use HTTPS"),
      state: z.enum(["open", "closed"]), head_sha: text(128), base_ref: text(1024),
      merged_at: z.string().max(64).datetime({ offset: true }).nullable(), merge_commit_sha: text(128).nullable(),
      checks: prChecks.optional(), reviews: prReviews.optional(),
    }).strict().refine(pr => !(pr.checks || pr.reviews) || /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(pr.head_sha),
      "Check and review observations require a full PR head SHA")).max(100), truncated: z.boolean(),
  }).strict().refine(provider => provider.pull_requests.every(pr => !(pr.checks || pr.reviews) ||
    (pr.url === `https://github.com/${provider.repository}/pull/${pr.number}` &&
      pr.checks?.failed.every(link => matchesCheckRun(link.url, provider.repository)) !== false)),
    "PR and check links must match the provider repository").optional(),
  coverage: z.object({ files_truncated: z.boolean(), ignored_files: z.literal(false), remote: z.enum(["cached", "unavailable"]) }).strict(),
}).strict().refine(o => JSON.stringify(o).length <= 128000, "snapshot exceeds 128000 chars")
  .refine(o=>!o.provider?.revision_comparison ||
    (o.provider.revision_comparison.revision===o.head && o.provider.revision_comparison.target_sha===o.provider.target_sha),
    "Comparison must match the snapshot HEAD and provider target SHA");
export const recordGitObservationSchema = z.object({
  ...scope, by_agent: text(64), repo_id: scopeName, clone_id: scopeName, worktree_id: scopeName,
  task_id: count.min(1).optional(), observation: gitSnapshotSchema,
}).strict();
export const gitOverviewSchema = z.object({
  ...scope, repo_id: scopeName.optional(), clone_id: scopeName.optional(), worktree_id: scopeName.optional(),
  stale_after_ms: count.max(86400000).default(300000), limit: z.number().int().min(1).max(100).default(50),
  before_cursor: z.string().max(40).regex(/^(0|[1-9]\d*):([1-9]\d*)$/)
    .refine(value => value.split(":").every(part => Number.isSafeInteger(Number(part))), "cursor values must be safe integers").optional(),
}).strict();
export function parseProjectInput<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw new BusError("INVALID_INPUT", result.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; "));
  return result.data;
}
