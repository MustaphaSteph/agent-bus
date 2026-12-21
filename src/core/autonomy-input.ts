import { z } from "zod";

// The dashboard embeds the same expressions for form input and stored links.
export const reportLink = {
  max: 1024,
  syntax: /^https:\/\/[^:/@%?#\s\\\p{Cc}\p{Cf}\p{Cs}]+(?::\d+)?(?:\/(?:[^\s\\%?#\p{Cc}\p{Cf}\p{Cs}]|%[a-f0-9]{2})*)?$/iu,
  host: /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
  local: /\.(?:localhost|local|internal|lan|home|test|invalid|arpa|onion)$/,
};

export const reportUrl = z.string().max(reportLink.max).refine(value => {
  if (!reportLink.syntax.test(value) || !URL.canParse(value)) return false;
  const { hostname } = new URL(value);
  return reportLink.host.test(hostname) && !reportLink.local.test(hostname);
});

const name = z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const label = (length:number) => z.string().trim().min(1).max(length).regex(/^[^\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+$/u);
const scope = z.object({project:name, team:name.nullish().transform(t => t ?? undefined)});
const revision = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const verificationReceipt = scope.extend({
  task_id:id,revision,recipe:label(100),digest:z.string().regex(/^[0-9a-f]{64}$/),
  passed:z.boolean(),duration_ms:z.number().int().nonnegative(),summary:label(500)
}).strict();

export const autonomyInput = z.discriminatedUnion("action",[
  scope.extend({action:z.literal("overview")}).strict(),
  scope.extend({action:z.literal("policy"),level:z.number().int().min(0).max(5),
    coordinator:z.union([name,z.literal("")]).nullish().transform(s=>s===""?null:s)}).strict(),
  scope.extend({action:z.literal("signal"),source:label(50),external_id:label(150),title:label(200),
    url:reportUrl.nullish()}).strict(),
  scope.extend({action:z.literal("promote"),group_id:id}).strict(),
  scope.extend({action:z.literal("route"),task_id:id,agent:name.optional(),coordinator:name.optional()}).strict(),
  scope.extend({action:z.literal("recover"),task_id:id,expected_owner:name,expected_updated_at:id,agent:name}).strict(),
  scope.extend({action:z.literal("escalate"),task_id:id,expected_updated_at:id}).strict(),
  scope.extend({action:z.literal("decide"),group_id:id,approve:z.boolean()}).strict(),
  scope.extend({action:z.literal("gate"),task_id:id,revision}).strict(),
]);

export const autonomyTool = {
  name:"autonomy",
  description:"Read the exact project's work, proposed routes, approved lessons and operator-reported checks. Use signal only for a real external issue with a stable source and ID. No execution or approval.",
  inputSchema:{type:"object" as const,additionalProperties:false,required:["project","action"],properties:{
    project:{type:"string"},team:{type:"string"},action:{enum:["overview","signal"]},
    source:{type:"string",maxLength:50},external_id:{type:"string",maxLength:150},
    title:{type:"string",maxLength:200},url:{type:"string",maxLength:reportLink.max}
  }}
};
