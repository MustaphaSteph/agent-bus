import { z } from "zod";

const controls = /[\x00-\x1f\x7f-\x9f]/;
const concrete = z.string().min(1).max(128).refine(s => s === s.trim() && s !== "*" && !controls.test(s) && !/[\uD800-\uDFFF]/u.test(s), "Expected a concrete scope");
const scope = { project: concrete, team: concrete.optional(), repo_id: concrete };
const actor = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const ttl = z.number().int().min(60).max(3600);
export const EditReservationRef = z.object({repo_id:concrete,reservation_id:id,expected_version:id}).strict();
export type EditReservationRef = z.infer<typeof EditReservationRef>;
const jsonId={type:"integer",minimum:1,maximum:Number.MAX_SAFE_INTEGER};
export const editReservationRefJson={type:"object",additionalProperties:false,
  required:["repo_id","reservation_id","expected_version"],properties:{
    repo_id:{type:"string",minLength:1,maxLength:128},reservation_id:jsonId,expected_version:jsonId}};
const path = z.string().min(1).max(500).refine(p => {
  if (controls.test(p) || /[\\*?\[\]{}]/.test(p) || /[!@+]\(/.test(p) ||
      /[\uD800-\uDFFF]/u.test(p) || /^[A-Za-z]:/.test(p)) return false;
  const body = p.endsWith("/") ? p.slice(0,-1) : p;
  return body.split("/").every(part => part !== "" && part !== "." && part !== "..");
}, "Expected a canonical repo-relative path without globs");

export const ReserveEdits = z.object({
  ...scope, by_agent: actor, request_id: z.string().uuid().transform(s => s.toLowerCase()),
  paths: z.array(path).min(1).max(100).refine(a => new Set(a).size === a.length, "Duplicate paths")
    .refine(a => JSON.stringify(a).length <= 16000, "Paths exceed 16000 serialized characters").transform(a => [...a].sort()),
  task_id: id.optional(), ttl_seconds: ttl.default(900), allow_conflicts: z.boolean().default(false),
}).strict();
export const ReadEditReservations = z.object({
  ...scope, state: z.enum(["active","expired","released","all"]).default("active"),
  before_id: id.optional(), limit: z.number().int().min(1).max(100).default(30),
}).strict();
export const UpdateEditReservation = z.object({
  ...scope, by_agent: actor, reservation_id: id, expected_version: id, action: z.enum(["renew","release"]),
  ttl_seconds: ttl.optional(),
}).strict().refine(s => s.action === "renew" || s.ttl_seconds === undefined, "ttl_seconds applies only to renewal");

export interface EditReservation {
  id:number; project:string; team:string|null; repo_id:string; by_agent:string; request_id:string;
  paths:string[]; task_id:number|null; version:number; created_at:number; updated_at:number;
  expires_at:number; released_at:number|null; state:"active"|"expired"|"released";
}
export type EditReservationConflict =
  | {reservation_id:number; by_agent:string; expires_at:number; paths:string[]}
  | {cross_team:true; paths:string[]};
