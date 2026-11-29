import { z } from "zod";

const safeText = (max:number) => z.string().min(1).max(max).refine(s => s === s.trim() && s !== "*" &&
  !/[\p{Cc}\p{Cf}\u2028\u2029\uD800-\uDFFF]/u.test(s), "Expected concrete trimmed text");
export const GitAttentionInput = z.object({
  project:safeText(128),team:safeText(128).optional(),repo_id:safeText(128),target_ref:safeText(300),
  section:z.enum(["worktrees","expired_reservations","completed_tasks"]).default("worktrees"),
  stale_after_ms:z.number().int().min(1000).max(604800000).default(300000),
  limit:z.number().int().min(1).max(50).default(20),budget_chars:z.number().int().min(512).max(64000).default(12000),
  before_cursor:z.string().min(1).max(100).optional(),
}).strict();
export type GitAttentionInput = z.input<typeof GitAttentionInput>;
export const GIT_ATTENTION_REASONS = ["report_unreadable","stale_observation","dirty_snapshot","incomplete_snapshot",
  "detached_head","upstream_unknown","ahead_of_cached_upstream","target_evidence_unknown","task_link_unavailable",
  "expired_reservation","finished_revision_missing","legacy_finish_unproven","integration_unreported","integration_failed","integration_unknown"] as const;
export const GIT_ATTENTION_NEXT_STEPS = ["inspect_worktree","refresh_observation","inspect_task","inspect_attempts",
  "inspect_delivery","inspect_reservation","contact_reporter","request_recovery_review"] as const;
export type GitAttentionReason = typeof GIT_ATTENTION_REASONS[number];
export type GitAttentionNextStep = typeof GIT_ATTENTION_NEXT_STEPS[number];
export interface GitAttentionObservation {
  id:number;clone_id:string|null;worktree_id:string|null;reporter:string|null;observed_at:number|null;
  head:string|null;branch:string|null;dirty:boolean|null;stale:boolean|null;unreadable:boolean;
  ahead:number|null;behind:number|null;upstream:string|null;upstream_sha:string|null;
  snapshot_target_ref:string|null;target_sha:string|null;target_contains_head:boolean|null;target_matches:boolean|null;
}
export interface GitAttentionDeliveryPointer {
  id:number;version:number|null;observation_id:number|null;outcome:"succeeded"|"failed"|"unknown";
  observed_at:number|null;result_revision:string|null;integration_method:string|null;
}
export interface GitAttentionItem {
  kind:"worktree"|"expired_reservation"|"completed_task";id:number;
  source_basis:"latest_worktree"|"reservation"|"latest_attempt_finish"|"legacy_task_report"|"missing";
  observation:GitAttentionObservation|null;
  task:{id:number;state:string|null;area:string|null;holder:string|null}|null;
  attempt:{id:number;state:string|null;finished_at:number|null}|null;
  reservation:{id:number;version:number|null;holder:string|null;expires_at:number|null;path_count:number|null}|null;
  delivery:{pushed:GitAttentionDeliveryPointer|null;integrated:GitAttentionDeliveryPointer|null};
  reasons:GitAttentionReason[];next_steps:GitAttentionNextStep[];
}
export interface GitAttentionResult {
  project:string;team:string|null;repo_id:string;target_ref:string;section:z.output<typeof GitAttentionInput>["section"];
  as_of:number;stale_after_ms:number;items:GitAttentionItem[];scanned:number;has_more:boolean;next_cursor:string|null;
  budget_chars:number;used_chars:number;budget_unit:"chars";required_chars?:number;provenance:"reported_only";
  coverage:{inventory_complete:false;live_scan:true;completed_basis:"latest_attempt_or_legacy_report"};
}
