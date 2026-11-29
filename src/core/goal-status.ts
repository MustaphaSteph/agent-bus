import { z } from "zod";
import { EVIDENCE_SOURCES, type Knowledge } from "./project-context.js";

export const GOAL_STATUS_PREFIX = "__goal_status__/";
export const LOCAL_GOAL_OPERATOR = "human:local-ui";
const text = (max: number) => z.string().min(1).max(max).refine(s => !!s.trim() && !s.includes("\0"), "nonblank text without NUL required");
const name = text(128).refine(s => s !== "*", "exact scope required");
const id = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const evidence = z.object({ source: z.enum(EVIDENCE_SOURCES), ref: text(1024), label: text(200).optional() }).strict();
const lines = z.array(text(1000)).max(20).default([]);
const threadCoverage = z.object({ thread_id: text(128), through_message_id: id }).strict();
const taskCoverage = z.object({ task_id: id.min(1), through_event_id: id }).strict();
export const goalStatusDataSchema = z.object({
  owner: text(64), objective: text(2000), summary: text(2000),
  state: z.enum(["planned", "active", "blocked", "review", "complete", "canceled"]),
  environment: text(128).nullable().default(null),
  source_revision: text(128).nullable().default(null), deployed_revision: text(128).nullable().default(null),
  done: lines, blockers: lines, risks: lines, waiting_on: lines, pending_questions: lines,
  next_action: text(1000), task_ids: z.array(id.min(1)).max(25).default([]),
  checks: z.array(z.object({ label: text(200), result: z.enum(["passed", "failed", "not_run", "unknown"]),
    revision: text(128).nullable().default(null), environment: text(128).nullable().default(null),
    evidence: z.array(evidence).max(10).default([]),
  }).strict().refine(c => !["passed", "failed"].includes(c.result) || c.evidence.length > 0, "passed/failed checks need evidence references")).max(20).default([]),
  evidence: z.array(evidence).max(30).default([]),
  coverage: z.object({ threads: z.array(threadCoverage).max(20).default([]), tasks: z.array(taskCoverage).max(25).default([]) }).strict().default({}),
}).strict().superRefine((data, ctx) => {
  const unique = (values: unknown[], path: string[]) => {
    if (new Set(values).size !== values.length) ctx.addIssue({ code: "custom", path, message: "duplicates not allowed" });
  };
  unique(data.task_ids, ["task_ids"]);
  unique(data.coverage.threads.map(t => t.thread_id), ["coverage", "threads"]);
  unique(data.coverage.tasks.map(t => t.task_id), ["coverage", "tasks"]);
  if (data.coverage.tasks.some(t => !data.task_ids.includes(t.task_id))) ctx.addIssue({ code: "custom", path: ["coverage", "tasks"], message: "coverage tasks must appear in task_ids" });
  if (data.state === "complete" && (data.blockers.length || data.checks.some(c => c.result === "failed"))) ctx.addIssue({ code: "custom", path: ["state"], message: "complete conflicts with open blockers or failed checks" });
  if (JSON.stringify(data).length > 32000) ctx.addIssue({ code: "custom", message: "goal status exceeds 32000 characters" });
});
const scope = { project: name, team: name.optional(), repo_id: name.optional() };
export const goalIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/);
export const writeGoalStatusSchema = z.object({ ...scope, goal_id: goalIdSchema, by_agent: text(64), title: text(200),
  expected_version: id.max(Number.MAX_SAFE_INTEGER - 1), archived: z.boolean().default(false), data: goalStatusDataSchema }).strict();
// Local UI attribution is not authenticated identity. No caller-supplied agent or owner.
export const writeLocalGoalStatusSchema = writeGoalStatusSchema.omit({ by_agent: true, data: true }).extend({
  data: goalStatusDataSchema.innerType().omit({ owner: true }), takeover: z.boolean().default(false),
}).strict();
export const getGoalStatusSchema = z.object({ ...scope, goal_id: goalIdSchema, version: id.min(1).optional(), stale_after_ms: id.default(300000),
  before_question_id: id.min(1).optional(), before_decision_id: id.min(1).optional() }).strict();
export type GoalStatusData = z.output<typeof goalStatusDataSchema>;
export type WriteGoalStatusOptions = z.input<typeof writeGoalStatusSchema>;
export type GetGoalStatusOptions = z.input<typeof getGoalStatusSchema>;
export interface GoalCoverage {
  stream: "thread" | "task_events";
  key: string;
  through_id: number;
  latest_id: number | null;
  unreflected_count: number | null;
  state: "reflected" | "unreflected" | "unknown";
}
export interface GoalStatusResult {
  record: Knowledge | null;
  data: GoalStatusData | null;
  coverage: GoalCoverage[];
  linked_tasks: Array<{ id: number; title: string; state: string; claimed_by: string | null; updated_at: number;
    lookup: { project: string; team?: string; area?: string; task_id: number }
  } | { id: number; unavailable: true }>;
  warnings: string[];
  age_ms: number | null;
  stale: boolean;
  as_of: number;
  coverage_scope: "declared_streams_only";
  provenance: "caller_reported";
  writer: { kind: "agent" | "local_operator"; takeover: boolean } | null;
  latest_version: number | null;
  live_links: {
    questions: { lookup: { project: string; area?: string; team?: string; repo_id?: string; question_id: number }; preview: string; version: number }[];
    decisions: { id: number; area: string | null; preview: string; supersedes_id: number | null; verification: string }[];
    next_question_cursor: number | null;
    next_decision_cursor: number | null;
  } | null;
}

export function goalStatusSummary(data: GoalStatusData): string {
  return `${data.state} | Owner: ${data.owner} | ${data.summary}\nBlockers: ${data.blockers.join("; ") || "None reported"}\nNext: ${data.next_action}`.slice(0, 2000);
}

// Pure JSON schema is shared by MCP adapters; business validation remains in the service.
const str = { type: "string" };
const num = { type: "integer", minimum: 0 };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required, additionalProperties: false });
const arr = (items: unknown, maxItems: number) => ({ type: "array", items, maxItems });
const ref = obj({ source: { enum: EVIDENCE_SOURCES }, ref: str, label: str }, ["source", "ref"]);
const nullable = { type: ["string", "null"] };
export const goalStatusTools = [
  { name: "goal_status_write", description: "Append the current goal status to versioned project knowledge. Full replacement with expected_version; create with 0. Maintainer-only updates and explicit handoff. Source, checks and deployment remain reported claims, not approval. Coverage is only for declared thread/task streams.", inputSchema: obj({
    project: str, team: str, repo_id: str, goal_id: { ...str, pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$" }, by_agent: str, title: str, expected_version: num, archived: { type: "boolean" },
    data: obj({ owner: str, objective: str, summary: str, state: { enum: ["planned", "active", "blocked", "review", "complete", "canceled"] }, environment: nullable, source_revision: nullable, deployed_revision: nullable,
      done: arr(str, 20), blockers: arr(str, 20), risks: arr(str, 20), waiting_on: arr(str, 20), pending_questions: arr(str, 20), next_action: str, task_ids: arr({ ...num, minimum: 1 }, 25),
      checks: arr(obj({ label: str, result: { enum: ["passed", "failed", "not_run", "unknown"] }, revision: nullable, environment: nullable, evidence: arr(ref, 10) }, ["label", "result"]), 20),
      evidence: arr(ref, 30), coverage: obj({ threads: arr(obj({ thread_id: str, through_message_id: num }, ["thread_id", "through_message_id"]), 20), tasks: arr(obj({ task_id: { ...num, minimum: 1 }, through_event_id: num }, ["task_id", "through_event_id"]), 25) }),
    }, ["owner", "objective", "summary", "state", "next_action"]),
  }, ["project", "goal_id", "by_agent", "title", "expected_version", "data"]) },
  { name: "goal_status_get", description: "Read a saved goal revision alongside current task and activity evidence. live_links shows open questions and active decisions now, even on historical cards. Each list has its own exclusive cursor; pass it with the same goal scope to read older previews.", inputSchema: obj({ project: str, team: str, repo_id: str, goal_id: str, version: { ...num, minimum: 1 }, stale_after_ms: num, before_question_id: { ...num, minimum: 1 }, before_decision_id: { ...num, minimum: 1 } }, ["project", "goal_id"]) },
];
