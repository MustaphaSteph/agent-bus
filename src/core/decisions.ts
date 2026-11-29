import { z } from "zod";

const text = (max: number) => z.string().min(1).max(max).refine(value => !!value.trim() && !value.includes("\0"), "Nonblank text without NUL required");
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const decisionSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent") }).strict(),
  z.object({ kind: z.literal("external_quote"), author: text(200), text: text(16000), reference: text(2000),
    occurred_at: z.number().int().min(0).max(8640000000000000).optional() }).strict(),
  z.object({ kind: z.literal("message"), message_id: id, quote: text(16000).optional() }).strict(),
]);
export const decisionFieldsSchema = z.object({
  source: decisionSourceSchema.optional(), supersedes_id: id.optional(), task_id: id.optional(),
  goal_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/).optional(),
  repo_id: text(200).optional(),
}).strict();
export const decisionFiltersSchema = z.object({
  id: id.optional(), before_id: id.optional(), status: z.enum(["active", "superseded", "all"]).optional(),
  query: text(300).optional(), goal_id: text(96).optional(), task_id: id.optional(), repo_id: text(200).optional(),
  exact_scope: z.boolean().optional(),
  source_preview_chars: z.number().int().min(0).max(16000).optional(),
}).strict();
export type DecisionSourceInput = z.infer<typeof decisionSourceSchema>;
export type DecisionFields = z.infer<typeof decisionFieldsSchema>;
export type DecisionFilters = z.infer<typeof decisionFiltersSchema>;
export interface DecisionSource {
  kind: "agent" | "external_quote" | "message" | "legacy" | "local_operator";
  verification: "agent_reported" | "unverified_external_quote" | "stored_message" | "legacy_unattributed" | "local_operator_reported";
  author: string;
  text: string | null;
  reference: string | null;
  occurred_at: number | null;
  message_id: number | null;
  overrides_recorder?: string;
  scope: { project: string | null; area: string | null; team: string | null };
}
const string = { type: "string" }, integer = { type: "integer", minimum: 1 };
export const decisionFieldProperties = {
  source: { oneOf: [
    { type: "object", properties: { kind: { const: "agent" } }, required: ["kind"], additionalProperties: false },
    { type: "object", properties: { kind: { const: "external_quote" }, author: string, text: { ...string, maxLength: 16000 }, reference: string, occurred_at: { type: "integer", minimum: 0, maximum: 8640000000000000, description: "Source time in Unix milliseconds, if known." } }, required: ["kind", "author", "text", "reference"], additionalProperties: false },
    { type: "object", properties: { kind: { const: "message" }, message_id: integer, quote: { ...string, maxLength: 16000 } }, required: ["kind", "message_id"], additionalProperties: false },
  ], description: "Exact source wording, separate from decision summary. External quotes are unverified. Stored message wording is checked, but is not authenticated human approval." },
  supersedes_id: { ...integer, description: "Replace this active decision by the same named recorder in the exact scope; old evidence remains. Concurrent replacements conflict." },
  task_id: integer, goal_id: string, repo_id: string,
};
export const decisionFilterProperties = {
  exact_scope: { type: "boolean", description: "Exact project/area/team matching, with omitted area/team meaning unscoped; requires a concrete project. Default preserves legacy broad filters." },
  id: integer, before_id: integer, status: { enum: ["active", "superseded", "all"], description: "Default active. Use all to inspect the supersession history." },
  query: { ...string, description: "Literal case-insensitive substring across summary, rationale and source wording." },
  goal_id: string, task_id: integer, repo_id: string,
  source_preview_chars: { type: "integer", minimum: 0, maximum: 16000, description: "Source quote preview length. Default 240. Increase only for a relevant decision ID." },
};
