import { z } from "zod";

const name = z.string().min(1).max(128).refine(v => !!v.trim() && v !== "*" && !/[\x00-\x1f\x7f]/.test(v));
export const SemanticKnowledgeScope = z.object({
  project: name,
  team: name.nullable(),
  repo_id: name.nullable(),
  key_prefix: z.string().min(1).max(200).refine(v => !/[\x00-\x1f\x7f]/.test(v)).optional(),
}).strict();
export type SemanticKnowledgeScopeInput = z.infer<typeof SemanticKnowledgeScope>;
