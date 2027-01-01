import { z } from "zod";

export const reviewStates = ["APPROVED","CHANGES_REQUESTED","REVIEW_REQUIRED","NO_DECISION","UNKNOWN"] as const;
export const prReport = z.object({
  url:z.string().max(500).regex(/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/)
    .refine(url => !url.includes("/../") && !url.includes("/./") && url.trim() === url),
  review:z.enum(reviewStates)
}).strict();
export type PullRequest = z.infer<typeof prReport> & {reported_by:string;reported_at:number};
export const prWorkflow = "For assigned code changes authorized for publication use your own GitHub access. Reuse the task branch PR or open one against the agreed base. Read gh pr view --json url,reviewDecision (empty = NO_DECISION; unavailable = UNKNOWN). Report creation and review changes with update_task pull_request:{url,review}. No Agent Bus GitHub App needed. Never merge by default or share credentials; report missing access as a blocker.";
