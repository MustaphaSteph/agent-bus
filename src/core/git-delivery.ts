import { z } from "zod";
import { EVIDENCE_SOURCES } from "./project-context.js";

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const literal = (max:number) => z.string().min(1).max(max).refine(s =>
  !!s.trim() && !s.includes("\0") && !/[\uD800-\uDFFF]/u.test(s), "Expected nonblank literal text");
const concrete = literal(128).refine(s => s === s.trim() && s !== "*" && !/[\x00-\x1f\x7f-\x9f]/.test(s), "Expected exact scope");
const scope = {project:concrete,team:concrete.optional(),repo_id:concrete};
const target = literal(300).refine(s => !/[\x00-\x1f\x7f-\x9f]/.test(s), "Invalid target ref");
const environment = literal(128);
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i).transform(s=>s.toLowerCase());
const milestone = z.enum(["implemented","tested","reviewed","pushed","integrated","deployed"]);
const evidence = z.array(z.object({
  source:z.enum(EVIDENCE_SOURCES), ref:literal(1000), label:literal(200).optional(),
}).strict()).min(1).max(10).refine(v=>JSON.stringify(v).length<=16000,"Evidence exceeds serialized character budget");

export const GitDeliveryRecordInput = z.object({
  ...scope, by_agent:z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/), request_id:z.string().uuid().transform(s=>s.toLowerCase()),
  observation_id:count.min(1), milestone, outcome:z.enum(["succeeded","failed","unknown"]), target_ref:target,
  environment:environment.optional(), result_revision:sha.optional(),
  integration_method:z.enum(["direct","merge","squash","rebase","cherry_pick"]).optional(),
  observed_at:count, expected_version:count, summary:literal(1000), evidence,
}).strict().superRefine((s,ctx)=>{
  const issue=(path:string,message:string)=>ctx.addIssue({code:"custom",path:[path],message});
  if ((s.milestone==="deployed") !== (s.environment!==undefined)) issue("environment","Required only for deployed reports");
  if (s.milestone!=="integrated" && s.integration_method!==undefined) issue("integration_method","Only for integrated reports");
  if (s.outcome==="succeeded") {
    if (s.milestone==="integrated" && !s.integration_method) issue("integration_method","Required for succeeded integration");
    if ((s.milestone==="integrated" || s.milestone==="deployed") && !s.result_revision) issue("result_revision","Required for succeeded integration or deployment");
  }
});
export const GitDeliveryReadInput = z.object({
  ...scope, revision:sha, target_ref:target.optional(), environment:environment.optional(), milestone:milestone.optional(),
  history:z.boolean().default(false), before_id:count.min(1).optional(), limit:count.min(1).max(100).default(30),
}).strict();

export type GitDeliveryRecordInput = z.input<typeof GitDeliveryRecordInput>;
export type GitDeliveryReadInput = z.input<typeof GitDeliveryReadInput>;
type Report = z.output<typeof GitDeliveryRecordInput>;
export interface GitDeliveryRecord {
  id:number; version:number; project:string; team:string|null; repo_id:string; observation_id:number;
  revision:string; clone_id:string; worktree_id:string; source_observed_at:number; source_dirty:boolean;
  source_paths_truncated:boolean; task_id:number|null; milestone:Report["milestone"]; outcome:Report["outcome"];
  target_ref:string; environment:string|null; result_revision:string|null; integration_method:NonNullable<Report["integration_method"]>|null;
  summary:string; evidence:Report["evidence"]; by_agent:string; observed_at:number; recorded_at:number;
}

// Only the source fields used by the delivery snapshot are relevant. Provider and branch metadata are not evidence here.
export const GitDeliverySource = z.object({
  head:sha, observed_at:count, consistent:z.literal(true), errors:z.array(z.unknown()).max(0),
  changed_paths:z.array(z.string()), dirty:z.object({staged:count,unstaged:count,untracked:count,conflicted:count}),
  coverage:z.object({files_truncated:z.boolean()}),
});
