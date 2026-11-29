import { z } from "zod";
import { decisionSourceSchema } from "./decisions.js";

const text = (max: number) => z.string().min(1).max(max).refine(v => !!v.trim() && !v.includes("\0"), "Nonblank text without NUL required");
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/);
const scope = { project: text(200), area: text(200).optional(), team: text(200).optional(), repo_id: text(200).optional() };
export const openQuestionSchema = z.object({
  ...scope, by_agent: text(200), key, question: text(4000), decision_maker: text(200),
  source: decisionSourceSchema.optional(), task_id: id.optional(), goal_id: key.optional(), duplicate_of: id.optional(),
  blocking_task_ids: z.array(id).max(32).refine(ids => new Set(ids).size === ids.length, "Duplicate blocking task").optional(),
}).strict();
export const getQuestionSchema = z.object({
  ...scope, question_id: id, before_event_id: id.optional(), limit: id.max(100).optional(),
  source_preview_chars: z.number().int().min(0).max(16000).optional(),
}).strict();
export const listQuestionsSchema = z.object({
  ...scope, state: z.enum(["open", "answered", "cancelled", "all"]).optional(), query: text(300).optional(),
  task_id: id.optional(), blocking_task_id: id.optional(), goal_id: key.optional(), before_id: id.optional(), limit: id.max(100).optional(),
}).strict();
export const followQuestionSchema = z.object({ ...scope, by_agent: text(200), question_id: id }).strict();
export const updateQuestionSchema = z.object({
  ...scope, by_agent: text(200), question_id: id, expected_version: id,
  action: z.enum(["answer", "cancel", "reopen"]), decision_id: id.optional(), reason: text(2000).optional(),
}).strict().superRefine((v, ctx) => {
  if (v.action === "answer" && !v.decision_id) ctx.addIssue({ code: "custom", message: "answer requires decision_id" });
  if (v.action !== "answer" && (!v.reason || v.decision_id)) ctx.addIssue({ code: "custom", message: "cancel/reopen require a reason and no decision_id" });
});
export type QuestionScope = Pick<z.infer<typeof openQuestionSchema>, "project" | "area" | "team" | "repo_id">;
export type OpenQuestionOptions = z.infer<typeof openQuestionSchema>;
export type GetQuestionOptions = z.infer<typeof getQuestionSchema>;
export type ListQuestionsOptions = z.infer<typeof listQuestionsSchema>;
export type FollowQuestionOptions = z.infer<typeof followQuestionSchema>;
export type UpdateQuestionOptions = z.infer<typeof updateQuestionSchema>;

// UI-only inputs: provenance and the reserved actor are assigned by the server.
const localChange = { ...scope, question_id: id, expected_version: id, takeover: z.boolean().default(false) };
export const writeLocalQuestionSchema = z.discriminatedUnion("action", [
  openQuestionSchema.omit({ by_agent: true, source: true }).extend({ action: z.literal("open") }).strict(),
  z.object({ ...localChange, action: z.literal("answer"), expected_decision_id: id.nullable(),
    summary: text(2000), answer: text(16000) }).strict(),
  z.object({ ...localChange, action: z.literal("cancel"), reason: text(2000) }).strict(),
  z.object({ ...localChange, action: z.literal("reopen"), reason: text(2000) }).strict(),
]);
