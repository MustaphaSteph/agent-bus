import { z } from "zod";

const intents = ["info", "request", "review_request", "owner_decision_request"] as const;
const outcomes = ["passed", "failed", "blocked", "not_run", "unknown"] as const;
const impact = ["yes", "no", "unknown"] as const;
const kinds = ["commit", "run", "review", "artifact", "file"] as const;
const line = (max: number) => z.string().min(1).max(max).refine(s =>
  !!s.trim() && !/[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(s), "expected nonblank single-line text without control characters");

export function isWorkEvidenceUrl(ref: string): boolean {
  const authority = /^https:\/\/([^/?#]+)/i.exec(ref)?.[1];
  if (!authority || authority.includes("@") || /[\s\\]/u.test(ref)) return false;
  try { const url = new URL(ref); return !!url.hostname && !url.username && !url.password; } catch { return false; }
}
export function isWorkFilePath(path: string): boolean {
  return path.length <= 1024 && !/[:\\%?#\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(path) && !path.startsWith("~") && path === path.trim() &&
    path.split("/").every(segment => !!segment.trim() && segment !== "." && segment !== "..");
}
const evidence = z.object({ kind: z.enum(kinds), label: line(120), ref: line(1024) }).strict().refine(e => {
  if (isWorkEvidenceUrl(e.ref)) return true;
  if (e.kind === "commit") return /^[a-f0-9]{7,64}$/i.test(e.ref);
  if (e.kind !== "file") return false;
  const path = e.ref.replace(/:[1-9]\d*(?::[1-9]\d*)?$/, "");
  return isWorkFilePath(path);
}, "use a credential-free HTTPS URL, commit hash, or repo-relative file[:line[:column]]");

export const messageWorkSchema = z.object({
  intent: z.enum(intents), action_required: z.boolean(), summary: line(240),
  requested_action: line(1000).optional(), outcome: z.enum(outcomes).default("unknown"),
  test_scope: line(500).optional(), production_touched: z.enum(impact).default("unknown"),
  waiting_on: line(120).optional(), environment: line(120).optional(),
  task_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  goal_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/).optional(),
  repo_id: line(128).refine(s => s !== "*", "exact repository required").optional(),
  evidence: z.array(evidence).max(8).default([]),
}).strict().superRefine((w, ctx) => {
  if (w.action_required !== (w.intent !== "info")) ctx.addIssue({ code:"custom", path:["action_required"], message:"info is informational; requests require action" });
  if ((w.intent !== "info") !== (w.requested_action !== undefined)) ctx.addIssue({ code:"custom", path:["requested_action"], message:"provide the required action for requests only" });
  if (w.outcome === "passed" && (!w.test_scope || !w.evidence.length)) ctx.addIssue({ code:"custom", path:["outcome"], message:"reported passing checks require test_scope and evidence" });
  if (w.repo_id && !w.goal_id) ctx.addIssue({ code:"custom", path:["repo_id"], message:"a repository reference requires goal_id" });
});
export type MessageWork = z.output<typeof messageWorkSchema>;
export type MessageWorkInput = z.input<typeof messageWorkSchema>;

// An invalid optional report must not hide the underlying transport message.
export function readStoredMessageWork(json: unknown): MessageWork | undefined {
  if (typeof json !== "string" || json.length > 131072) return undefined;
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return undefined; }
  const parsed = messageWorkSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function previewMessageWork(w: MessageWork) {
  const { intent, action_required, summary, outcome, production_touched } = w;
  return { intent, action_required, summary, outcome, production_touched };
}
export type MessageWorkPreview = ReturnType<typeof previewMessageWork>;

export function wakeMessageWork(raw: unknown) {
  if (raw === undefined) return undefined;
  const parsed = messageWorkSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return { ...previewMessageWork(parsed.data), ...(parsed.data.requested_action ? { requested_action: parsed.data.requested_action } : {}) };
}

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
export const messageWorkJsonSchema = {
  type: "object", additionalProperties: false, required: ["intent","action_required","summary"],
  description: "Optional sender report, not verification. Requests require action_required:true and requested_action; info forbids both an action and action_required:true. A passed outcome needs test_scope and evidence. Only a goal may specify repo_id.",
  properties: {
    intent:{ type:"string", enum:intents }, action_required:{ type:"boolean" }, summary:text(240), requested_action:text(1000),
    outcome:{ type:"string", enum:outcomes, default:"unknown" }, test_scope:text(500),
    production_touched:{ type:"string", enum:impact, default:"unknown" }, waiting_on:text(120), environment:text(120),
    task_id:{ type:"integer", minimum:1, maximum:Number.MAX_SAFE_INTEGER }, goal_id:{ ...text(96), pattern:"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$" }, repo_id:text(128),
    evidence:{ type:"array", maxItems:8, items:{ type:"object", additionalProperties:false, required:["kind","label","ref"],
      properties:{ kind:{type:"string",enum:kinds}, label:text(120), ref:{ ...text(1024), description:"HTTPS URL without credentials, commit hash, or repo-relative file[:line[:column]]. References are never fetched automatically." } } } },
  },
};
