import { z } from "zod";
import { EVIDENCE_SOURCES, getKnowledgeSchema } from "./project-context.js";
import { LOCAL_GOAL_OPERATOR } from "./goal-status.js";

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const id = count.min(1);
const actor = z.union([z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),z.literal(LOCAL_GOAL_OPERATOR)]);
const controls = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
// Reject common credentials, not arbitrary prose that merely discusses authentication.
const credential = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:bearer|basic)\s+[A-Za-z0-9+/_.~=-]{8,}|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-)[A-Za-z0-9_-]{12,}|\bAKIA[A-Z0-9]{16}\b|(?:https?|ssh):\/\/[^\s/]+@|(?:\b(?:password|(?:api|private|access|secret)[_-]?key|(?:access|refresh|claim|lease|receiver)[_-]?token|authorization)\b["']?\s*[:=]\s*["']?[^\s"']{4,})/i;
const literal = (max:number) => z.string().min(1).max(max).refine(s => !!s.trim() &&
  !controls.test(s) && !/[\uD800-\uDFFF]/u.test(s) && !credential.test(s), "Invalid reported text");
const { project, team, repo_id, key } = getKnowledgeSchema.shape;
const scope = {project, team, repo_id};
const target = {...scope, key, knowledge_version:id};
export const KNOWLEDGE_ASSESSMENT_VERDICTS = ["supported", "disputed", "stale", "inconclusive"] as const;
export const KNOWLEDGE_ASSESSMENT_METHODS = ["source_inspection", "test_execution", "review", "provider_observation", "other"] as const;
const fields = {
  ...target, request_id:z.string().uuid().transform(s => s.toLowerCase()), expected_version:count.max(Number.MAX_SAFE_INTEGER - 1),
  verdict:z.enum(KNOWLEDGE_ASSESSMENT_VERDICTS), method:z.enum(KNOWLEDGE_ASSESSMENT_METHODS),
  summary:literal(480).refine(s => s === s.trim(), "Summary must be trimmed"),
  evidence:z.array(z.object({source:z.enum(EVIDENCE_SOURCES), ref:literal(512), label:literal(120).optional()}).strict())
    .max(8).refine(items => new Set(items.map(e => JSON.stringify([e.source,e.ref]))).size === items.length, "Duplicate evidence"),
  observed_at:count,
};
const hasEvidence = (s:{verdict:string;evidence:unknown[]}) => s.verdict === "inconclusive" || s.evidence.length > 0;
export const assessKnowledgeSchema = z.object({...fields, by_agent:actor}).strict().refine(hasEvidence, "This verdict requires evidence");
export const assessKnowledgeAsOperatorSchema = z.object(fields).strict().refine(hasEvidence, "This verdict requires evidence");
const paging = {limit:count.min(1).max(50).default(20), budget_chars:count.min(256).max(64000).default(8000)};
export const knowledgeAssessmentsSchema = z.object({
  ...target, by_agent:actor.optional(), history:z.boolean().default(false), before_id:id.optional(), assessment_id:id.optional(), ...paging,
}).strict().refine(s => s.assessment_id === undefined || s.before_id === undefined, "assessment_id cannot be combined with before_id");
export const knowledgeAssessmentChangesSchema = z.object({
  ...scope, key:key.optional(), knowledge_version:id.optional(), after_cursor:count.default(0), ...paging,
}).strict().refine(s => (s.key === undefined) === (s.knowledge_version === undefined), "key and knowledge_version must be supplied together");

export type AssessKnowledgeInput = z.input<typeof assessKnowledgeSchema>;
export type AssessKnowledgeAsOperatorInput = z.input<typeof assessKnowledgeAsOperatorSchema>;
export type KnowledgeAssessmentsInput = z.input<typeof knowledgeAssessmentsSchema>;
export type KnowledgeAssessmentChangesInput = z.input<typeof knowledgeAssessmentChangesSchema>;
type Report = z.output<typeof assessKnowledgeSchema>;
export interface KnowledgeAssessmentSummary {
  knowledge_version:number; current_reports:number; supported:number; disputed:number; stale:number; inconclusive:number;
  latest_at:number; verification:"reported_only";
}
export interface KnowledgeAssessment {
  id:number; assessment_version:number; knowledge_id:number; project:string; team:string|null; repo_id:string|null;
  key:string; knowledge_version:number; by_agent:string; origin:"agent_reported"|"local_operator";
  verdict:Report["verdict"]; method:Report["method"]; summary:string; evidence:Report["evidence"];
  observed_at:number; recorded_at:number; request_id:string; verification:"reported_only";
}
export interface KnowledgeAssessmentChange extends Omit<KnowledgeAssessment,"evidence"|"summary"|"request_id"> {
  summary_preview:string; evidence_count:number; historical:boolean;
  lookup:{project:string;team?:string;repo_id?:string;key:string;knowledge_version:number;assessment_id:number};
}
