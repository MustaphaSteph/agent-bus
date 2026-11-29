import { z } from "zod";
import { isWorkFilePath } from "./message-work.js";
import { exactDecisionSource } from "./thread-digest.js";

const scoped = z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const time = z.number().int().nonnegative().max(8640000000000000);
const literal = (max: number) => z.string().min(1).max(max).refine(s => !!s.trim() && !s.includes("\0"));
export const historySearchSchema = z.object({
  project: scoped, team: scoped.optional(), area: scoped.optional(),
  kind: z.enum(["message","decision"]), query: literal(300).optional(), agent: literal(120).optional(),
  thread_id: literal(200).optional(), goal_id: literal(96).optional(), task_id: id.optional(),
  file_path: literal(1024).refine(isWorkFilePath, "Expected a repository-relative file path without line/column").optional(),
  commit: z.string().regex(/^[a-f0-9]{7,64}$/i).optional(),
  since_ms: time.optional(), until_ms: time.optional(), status: z.enum(["active","superseded","all"]).optional(),
  before_id: id.optional(), limit: z.number().int().min(1).max(20).optional(),
}).strict().superRefine((s, ctx) => {
  const invalid = (message: string) => ctx.addIssue({code:"custom", message});
  if ([s.query,s.agent,s.thread_id,s.goal_id,s.task_id,s.file_path,s.commit,s.since_ms,s.until_ms].every(v => v === undefined)) invalid("Provide a literal query, entity or time filter");
  if (s.kind !== "message" && (s.file_path !== undefined || s.commit !== undefined)) invalid("File and commit evidence filters apply only to messages");
  if (s.status !== undefined && s.kind !== "decision") invalid("status is a decision filter");
  if (s.thread_id !== undefined && s.kind !== "message") invalid("thread_id is a message filter");
  if (s.since_ms !== undefined && s.until_ms !== undefined && s.since_ms >= s.until_ms) invalid("since_ms must precede until_ms");
});
export type HistorySearchInput = z.infer<typeof historySearchSchema>;

export const historySearchJsonSchema = {
  type:"object" as const, additionalProperties:false, required:["project","kind"],
  description:"Supply at least one query, entity or date filter. Thread, file and commit references apply only to messages; status only to decisions. When both dates are set, since_ms must be earlier.",
  properties:{
    project:{type:"string",pattern:"^[a-zA-Z0-9_.-]{1,64}$",description:"Exact project; no wildcards."}, team:{type:"string",pattern:"^[a-zA-Z0-9_.-]{1,64}$",description:"Exact team; omit only for unscoped records."},
    area:{type:"string",pattern:"^[a-zA-Z0-9_.-]{1,64}$",description:"Exact area; omit only for unscoped records."}, kind:{enum:["message","decision"]},
    query:{type:"string",maxLength:300,description:"Literal case-insensitive substring (SQLite ASCII case folding), not an FTS expression."},
    agent:{type:"string",description:"Message sender/recipient or decision recorder."}, thread_id:{type:"string"}, goal_id:{type:"string"},
    file_path:{type:"string",maxLength:1024,description:"Exact reported repo-relative file path, without line or column; case-sensitive. No local file is read."},
    commit:{type:"string",pattern:"^[a-fA-F0-9]{7,64}$",description:"Exact reported commit hash, not a prefix lookup or proof of merge."},
    task_id:{type:"integer",minimum:1}, since_ms:{type:"integer",minimum:0,description:"Inclusive creation time, Unix milliseconds."},
    until_ms:{type:"integer",minimum:0,description:"Exclusive creation time, Unix milliseconds."},
    status:{enum:["active","superseded","all"],description:"Decisions only, default active."},
    before_id:{type:"integer",minimum:1,description:"Use the returned next_before_id with the same filters."},
    limit:{type:"integer",minimum:1,maximum:20,default:8},
  },
};

export const HISTORY_SCAN = 256;
export const historySearchIndexes = [
  "CREATE INDEX IF NOT EXISTS idx_messages_history_scope ON messages(project,team,area,id)",
  "CREATE INDEX IF NOT EXISTS idx_decisions_history_scope ON decisions(project,team,area,id)",
];
type Bind = string | number | null;
type SqlRow = Record<string, unknown>;
type Read = (sql: string, bindings: Bind[]) => SqlRow[];
export interface HistoryHit {
  kind: HistorySearchInput["kind"]; id: number; created_at: number; actor: string; matched_field: string; excerpt: string;
  thread_id?: string; status?: string; verification?: string; lookup: {tool:string; arguments:Record<string,unknown>};
}

// Run inside one read snapshot. Page the exact scope by ID before inspecting
// variable-size bodies. A sparse result still points to the next unexamined ID.
export function readHistoryPage(s: HistorySearchInput, read: Read, messageIdKey: "message_id" | "id" = "message_id") {
  const isMessage = s.kind === "message";
  const from = isMessage ? "messages INDEXED BY idx_messages_history_scope" : "decisions INDEXED BY idx_decisions_history_scope";
  const exact = "project=? AND team IS ? AND area IS ?";
  const scope = [s.project,s.team ?? null,s.area ?? null];
  const candidateIds = read(`SELECT id FROM ${from} WHERE ${exact}${s.before_id === undefined ? "" : " AND id<?"} ORDER BY id DESC LIMIT ?`,
    [...scope,...(s.before_id === undefined ? [] : [s.before_id]),HISTORY_SCAN+1]);
  const scanned = Math.min(candidateIds.length,HISTORY_SCAN);
  const items: HistoryHit[] = [];
  if (!scanned) return {items,next_before_id:null,scanned};
  const first = Number(candidateIds[0]!.id), last = Number(candidateIds[scanned-1]!.id);
  const where = [exact,"id BETWEEN ? AND ?"];
  const bindings: Bind[] = [...scope,last,first];
  const filter = (clause: string,...values: Bind[]) => {where.push(clause); bindings.push(...values);};
  if (s.since_ms !== undefined) filter("created_at>=?",s.since_ms);
  if (s.until_ms !== undefined) filter("created_at<?",s.until_ms);
  if (s.agent !== undefined) {
    if (isMessage) filter("(from_agent=? OR to_agent=?)",s.agent,s.agent);
    else filter("by_agent=?",s.agent);
  }
  if (s.thread_id !== undefined) filter("thread_id=?",s.thread_id);
  // A damaged legacy metadata field must not hide unrelated readable messages.
  const work = "(CASE WHEN length(CAST(work_json AS BLOB))<=131072 THEN CASE WHEN json_valid(work_json) THEN work_json END END)";
  const source = "(CASE WHEN json_valid(source_json) THEN source_json END)";
  for (const key of ["task_id","goal_id"] as const) if (s[key] !== undefined)
    filter((isMessage ? `json_extract(${work},'$.${key}')` : key)+"=?",s[key]!);
  const superseded = `EXISTS(SELECT 1 FROM decisions d WHERE d.supersedes_id=decisions.id
    AND d.project IS decisions.project AND d.team IS decisions.team AND d.area IS decisions.area AND ${exactDecisionSource("d")})`;
  if (!isMessage) {
    // Legacy rows without a snapshot are unattributed. A contradictory snapshot
    // is different: its quote must never enter this scope, even as an excerpt.
    filter(exactDecisionSource("decisions"));
  }
  if (!isMessage && s.status !== "all") filter((s.status === "superseded" ? "" : "NOT ")+superseded);
  const fields = isMessage ? ["content","summary","requested_action"] : ["decision","rationale","source_text"];
  const columns = isMessage
    ? `from_agent AS actor, CASE WHEN length(thread_id) <= 200 THEN thread_id END AS thread_id, content, json_extract(${work},'$.summary') AS summary, json_extract(${work},'$.requested_action') AS requested_action`
    : `by_agent AS actor, CASE WHEN ${superseded} THEN 'superseded' ELSE 'active' END AS status,
       COALESCE(json_extract(${source},'$.verification'),'legacy_unattributed') AS verification, decision, rationale, json_extract(${source},'$.text') AS source_text`;
  // Compare the stored evidence, not a name mentioned in the message body.
  const refs: {name:string; values:Bind[]; projection:string}[] = [];
  const entries = `CASE WHEN json_type(${work},'$.evidence')='array' AND json_array_length(${work},'$.evidence')<=8
    THEN json_extract(${work},'$.evidence') END`;
  const refsOfKind = (kind:"file"|"commit") => `SELECT json_extract(e.value,'$.ref') AS ref FROM json_each(${entries}) e
    WHERE CASE WHEN e.type='object' THEN json_type(e.value,'$.ref')='text' AND json_extract(e.value,'$.kind')='${kind}' END`;
  if (s.file_path !== undefined) refs.push({name:"file_ref",values:[s.file_path,1024-s.file_path.length],projection:
    `(WITH files AS (${refsOfKind("file")}), parts AS (SELECT ref,instr(ref,':') AS pos,substr(ref,instr(ref,':')+1) AS suffix FROM files)
      SELECT ref FROM parts WHERE (CASE WHEN pos=0 THEN ref ELSE substr(ref,1,pos-1) END)=?
      AND instr(ref,char(0))=0 AND (pos=0 OR (length(suffix)+1<=? AND suffix GLOB '[1-9]*' AND suffix NOT GLOB '*[^0-9:]*' AND suffix NOT GLOB '*:*:*'
        AND (instr(suffix,':')=0 OR suffix GLOB '*:[1-9]*'))) LIMIT 1) AS file_ref`});
  if (s.commit !== undefined) refs.push({name:"commit_ref",values:[s.commit],projection:
    `(SELECT ref FROM (${refsOfKind("commit")}) WHERE ref=? COLLATE NOCASE LIMIT 1) AS commit_ref`});
  const matched = s.query === undefined ? `'${refs[0]?.name ?? fields[0]}'` :
    "CASE "+fields.map(f=>`WHEN instr(lower(${f}),lower(?))>0 THEN '${f}'`).join(" ")+" END";
  const value = "CASE matched_field "+[...fields,...refs.map(r=>r.name)].map(f=>`WHEN '${f}' THEN ${f}`).join(" ")+" END";
  const start = s.query === undefined ? "1" : "max(1,instr(lower(matched_text),lower(?))-40)";
  const limit = s.limit ?? 8;
  const projected = [columns,...refs.map(r=>r.projection)].join(",");
  const rows = read(`WITH scoped AS (SELECT id,created_at,${projected} FROM ${from} WHERE ${where.join(" AND ")}),
    matches AS (SELECT *, ${matched} AS matched_field FROM scoped${refs.length ? " WHERE "+refs.map(r=>r.name+" IS NOT NULL").join(" AND ") : ""}),
    excerpts AS (SELECT *, ${value} AS matched_text FROM matches WHERE matched_field IS NOT NULL)
    SELECT id,created_at,actor,${isMessage ? "thread_id" : "status,verification"},matched_field,substr(matched_text,${start},180) AS excerpt
    FROM excerpts ORDER BY id DESC LIMIT ?`,
    [...refs.flatMap(r=>r.values),...bindings,...(s.query === undefined ? [] : fields.map(()=>s.query!)),...(s.query === undefined ? [] : [s.query]),limit+1]);
  for (const row of rows.slice(0,limit)) {
    const id = Number(row.id);
    const lookupScope = {project:s.project,...(s.team ? {team:s.team}:{}),...(s.area ? {area:s.area}:{})};
    items.push({kind:s.kind,id,created_at:Number(row.created_at),actor:String(row.actor),matched_field:String(row.matched_field),
      excerpt:String(row.excerpt ?? ""),...(isMessage
        ? (typeof row.thread_id === "string" && row.thread_id.length<=200 ? {thread_id:row.thread_id} : {})
        : {status:String(row.status),verification:String(row.verification)}),
      lookup:isMessage ? {tool:"get_message",arguments:{...lookupScope,[messageIdKey]:id,exact_scope:true}} :
        {tool:"list_decisions",arguments:{...lookupScope,id,exact_scope:true,status:"all",limit:1,source_preview_chars:16000}},
    });
  }
  return {items, next_before_id:rows.length>limit ? items[items.length-1]!.id : candidateIds.length>scanned ? last : null,scanned};
}
