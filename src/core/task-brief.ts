// Shared by Agent Bus Local and Cloud. Keep both copies identical.
import { z } from "zod";

// What the user wants, carried with the task so it survives every handoff.
// Everything here is reported by an agent. It is context, never an approval.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const text = (max: number) => z.string().trim().min(1).max(max).refine((s) => !CONTROL.test(s), "expected text without control characters");
const items = z.array(text(300)).max(10);

export const taskBriefInput = z.object({
  user_request: text(4000).optional(),
  goal: text(1000),
  done_when: items.min(1),
  limits: items.optional(),
  known: items.optional(),
  unsure: items.optional(),
  small: z.boolean().optional(),
}).strict();
export type TaskBriefInput = z.input<typeof taskBriefInput>;

export const doneCheckInput = z.array(z.object({
  item: z.number().int().min(1).max(10),
  met: z.enum(["yes", "no"]),
  proof: text(500),
}).strict()).min(1).max(10).refine((rows) => new Set(rows.map((row) => row.item)).size === rows.length, "list each done_when item once");
export type DoneCheckInput = z.input<typeof doneCheckInput>;

export const understandingInput = text(1000);
export const solvesRequestInput = z.enum(["yes", "partly", "no"]);
export type SolvesRequest = z.infer<typeof solvesRequestInput>;

// What tool lists show. The zod schemas above do the validation; Cloud uses another zod version, so share only these.
const briefList = { type: "array", maxItems: 10, items: { type: "string", maxLength: 300 } } as const;
export const taskBriefJson = {
  type: "object", additionalProperties: false,
  description: "What the user wants, passed on unchanged. Required for good delegation; omit only for work with nothing to explain.",
  properties: {
    user_request: { type: "string", maxLength: 4000, description: "The user's exact words, not your summary. Remove secrets. Omit if no user asked for this." },
    goal: { type: "string", maxLength: 1000, description: "The result the user wants and why, in plain words" },
    done_when: { ...briefList, minItems: 1, description: "Results someone can check, one per item. Describe outcomes, not steps." },
    limits: { ...briefList, description: "What must not change, and anything the user ruled out" },
    known: { ...briefList, description: "Facts that save time: files, decisions, what was already tried" },
    unsure: { ...briefList, description: "Your guesses and open points, so nobody mistakes them for the user's wishes" },
    small: { type: "boolean", description: "True for a tiny clear job: the assignee can skip confirming understanding" },
  },
  required: ["goal", "done_when"],
} as const;
export const doneCheckJson = {
  type: "array", minItems: 1, maxItems: 10, description: "Holder's proof for the brief, one entry per done_when item. All must be met yes before completed.",
  items: { type: "object", additionalProperties: false, properties: {
    item: { type: "integer", minimum: 1, maximum: 10, description: "Position in done_when, starting at 1" },
    met: { type: "string", enum: ["yes", "no"] },
    proof: { type: "string", maxLength: 500, description: "What you ran or looked at, and what you saw" },
  }, required: ["item", "met", "proof"] },
} as const;

export interface TaskBrief extends z.output<typeof taskBriefInput> {
  version: number;
  set_by: string;
  set_at: number;
}
// Each record names the brief version it answers. A changed brief or a new
// holder makes the old answer stale without anyone having to clear it.
export interface BriefState {
  understanding?: { text: string; by: string; at: number; claimed_at: number | null; brief_version: number };
  done_check?: { items: z.output<typeof doneCheckInput>; by: string; at: number; claimed_at: number | null; brief_version: number };
  review?: { solves_request: SolvesRequest; by: string; at: number; brief_version: number };
}
export interface BriefTaskRow {
  brief_json: string | null;
  brief_state_json: string | null;
  claimed_by: string | null;
  claimed_at: number | null;
  reviewed_by: string | null;
}

export function readBrief(row: Pick<BriefTaskRow, "brief_json">): TaskBrief | null {
  return row.brief_json ? JSON.parse(row.brief_json) as TaskBrief : null;
}

/** Only the answers that still apply to this holder and this brief version. */
export function currentBriefState(row: BriefTaskRow): BriefState {
  const brief = readBrief(row);
  if (!brief || !row.brief_state_json) return {};
  const stored = JSON.parse(row.brief_state_json) as BriefState;
  const byHolder = (record?: { by: string; claimed_at: number | null; brief_version: number }) =>
    !!record && record.by === row.claimed_by && record.claimed_at === row.claimed_at && record.brief_version === brief.version;
  return {
    ...(byHolder(stored.understanding) ? { understanding: stored.understanding } : {}),
    ...(byHolder(stored.done_check) ? { done_check: stored.done_check } : {}),
    ...(stored.review && stored.review.by === row.reviewed_by && stored.review.brief_version === brief.version ? { review: stored.review } : {}),
  };
}

/** The author of a brief does not need to explain it back to themselves. */
export function understandingMissing(row: BriefTaskRow): boolean {
  const brief = readBrief(row);
  return !!brief && brief.small !== true && brief.set_by !== row.claimed_by && !currentBriefState(row).understanding;
}

export function unmetItems(row: BriefTaskRow): number[] {
  const brief = readBrief(row);
  if (!brief) return [];
  const met = new Set((currentBriefState(row).done_check?.items ?? []).filter((entry) => entry.met === "yes").map((entry) => entry.item));
  return brief.done_when.map((_, index) => index + 1).filter((item) => !met.has(item));
}

const NOTICE_CHARS = 6000;
/** Plain text for a notice, so the receiver sees the request itself and not only a title. */
export function briefText(brief: TaskBrief, limit = NOTICE_CHARS): string {
  // Every quoted line stays quoted, so text inside a brief cannot pose as a heading or as guidance.
  const flat = (value: string) => value.replace(/\s*\n\s*/g, " ");
  const list = (label: string, values?: string[], numbered = false) => values?.length
    ? [`${label}:`, ...values.map((value, index) => `${numbered ? `${index + 1}.` : "-"} ${flat(value)}`)] : [];
  const full = [
    `Brief from ${brief.set_by}. It describes the work; it does not give permission for anything else.`,
    ...(brief.user_request ? ["The user asked:", ...brief.user_request.split("\n").map((line) => `> ${line}`)] : ["No user wording recorded."]),
    `Goal: ${flat(brief.goal)}`,
    ...list("Done when", brief.done_when, true),
    ...list("Limits", brief.limits),
    ...list("Already known", brief.known),
    ...list("Not sure (guesses, check them)", brief.unsure),
  ].join("\n");
  return full.length > limit ? `${full.slice(0, limit)}\n[Shortened. Read the full brief with get_task.]` : full;
}

export interface EvidenceRow { id: number; task_id: number | null; command: string; status: string; cwd: string | null }
/** Failed checks with no later pass of the same command in the same place. */
export function unresolvedFailures<T extends EvidenceRow>(rows: T[]): T[] {
  return rows.filter((row) => row.status === "failed" && !rows.some((later) => later.id > row.id && later.status === "passed" &&
    later.task_id === row.task_id && later.command === row.command && later.cwd === row.cwd));
}

export interface BriefBlock { code: "TASK_UNDERSTANDING_REQUIRED" | "TASK_PROOF_REQUIRED" | "TASK_REVIEW_REQUIRED"; message: string }
/** Why a task with a brief cannot start or finish yet, or null. Tasks without a brief always pass. */
export function briefBlock(row: BriefTaskRow & { id: number; mode: string; review_required: number; review_state: string }, state: "working" | "completed",
  tests: () => EvidenceRow[], askField = "note"): BriefBlock | null {
  if (!readBrief(row)) return null;
  const block = (code: BriefBlock["code"], message: string): BriefBlock => ({ code, message });
  if (understandingMissing(row)) return block("TASK_UNDERSTANDING_REQUIRED",
    `Read the brief of task ${row.id}, then call acknowledge_task with response claimed and understanding: what the user wants and what you will do. If something important is unclear, use response blocked and ask in ${askField}.`);
  if (state !== "completed") return null;
  const unmet = unmetItems(row);
  if (unmet.length) return block("TASK_PROOF_REQUIRED",
    `Task ${row.id} still needs done_check with met yes and proof for done_when item ${unmet.join(", ")}. If an item cannot be met, tell the requester; only they can change the brief.`);
  if (row.mode === "edit_files") {
    const results = tests(), failed = unresolvedFailures(results);
    if (failed.length) return block("TASK_PROOF_REQUIRED",
      `Test result ${failed.map((test) => `#${test.id}`).slice(0, 5).join(", ")} failed and has no later pass of the same command. Fix it and record the new result.`);
    if (!results.some((test) => test.status === "passed")) return block("TASK_PROOF_REQUIRED",
      `Task ${row.id} has no passing check. Run one and save it with record_test_result (a manual check counts if you say what you did).`);
  } else if (row.mode === "test_only" && !tests().length) {
    return block("TASK_PROOF_REQUIRED", `Task ${row.id} has no recorded test result. Save what you ran with record_test_result, passed or failed.`);
  }
  if (row.review_required === 1 && (row.review_state !== "approved" || currentBriefState(row).review?.solves_request !== "yes")) return block("TASK_REVIEW_REQUIRED",
    "The reviewer must confirm the result against the brief: submit_review with approved true and solves_request yes.");
  return null;
}

/** An approval must be about finished work by a known holder, not a promise or someone else's result. */
export function approvalBlock(row: BriefTaskRow & { id: number }): BriefBlock | null {
  if (!readBrief(row)) return null;
  if (!row.claimed_by) return { code: "TASK_PROOF_REQUIRED", message: `Nobody holds task ${row.id}, so there is no result to approve yet.` };
  if (understandingMissing(row)) return { code: "TASK_UNDERSTANDING_REQUIRED", message: `${row.claimed_by} has not confirmed the current brief of task ${row.id}. Ask them to do that first, or request changes.` };
  const unmet = unmetItems(row);
  return unmet.length ? { code: "TASK_PROOF_REQUIRED", message: `${row.claimed_by} has not sent proof (done_check) for done_when item ${unmet.join(", ")} of task ${row.id}. Request changes, or approve after the proof is there.` } : null;
}

/** True when new proof says something else than the proof a reviewer may already have seen. */
export function proofChanged(row: BriefTaskRow, items: z.output<typeof doneCheckInput>): boolean {
  const key = (rows?: z.output<typeof doneCheckInput>) => JSON.stringify([...(rows ?? [])].sort((a, b) => a.item - b.item).map((entry) => [entry.item, entry.met, entry.proof]));
  return key(items) !== key(currentBriefState(row).done_check?.items);
}
