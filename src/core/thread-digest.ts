import { z } from "zod";

const scopeName = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const cursor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const threadDigestSchema = z.object({
  project: scopeName, team: scopeName.optional(), area: scopeName.optional(),
  thread_id: z.string().min(1).max(200).refine(s => !!s.trim() && !s.includes("\0") && s !== "*"),
  after_message_id: cursor.default(0), limit: z.number().int().min(1).max(20).default(8),
}).strict();
export type ThreadDigestInput = z.input<typeof threadDigestSchema>;
const name = { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$" };
export const threadDigestJsonSchema = {
  type: "object", required: ["project","thread_id"], additionalProperties: false,
  properties: { project: name, team: name, area: name, thread_id: { type: "string", minLength: 1, maxLength: 200 },
    after_message_id: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER, default: 0 },
    limit: { type: "integer", minimum: 1, maximum: 20, default: 8 } },
};

// Missing JSON keys and explicit JSON null both extract as SQL NULL. Only
// explicit null is evidence that the source was recorded without a team/area.
type DecisionTable = "d" | "decisions" | "n" | "p";
function embeddedDecisionScope(row?: DecisionTable): string {
  const p = row ? row+"." : "", json = p+"source_json";
  return ["project", "team", "area"].map(key =>
    `json_type(${json},'$.scope.${key}') IS (CASE WHEN ${p}${key} IS NULL THEN 'null' ELSE 'text' END)
     AND json_extract(${json},'$.scope.${key}') IS ${p}${key}`
  ).concat([
    // SQLite paths read the first duplicate key; JSON.parse keeps the last.
    ...["scope","kind","message_id"].map(key =>
      `json_type(json_remove(${json},'$.${key}'),'$.${key}') IS NULL`),
    `json_extract(json_remove(${json},'$.scope.project','$.scope.team','$.scope.area'),'$.scope')='{}'`,
  ]).join(" AND ");
}

// Used alongside the caller's exact row scope. A SQL-NULL source denotes an
// unattributed legacy record. A message source must still resolve in that scope.
export function exactDecisionSource(row: DecisionTable): string {
  const json = row+".source_json";
  return `(${json} IS NULL OR CASE WHEN json_valid(${json}) THEN
    (${embeddedDecisionScope(row)}) AND CASE WHEN json_extract(${json},'$.kind')='message'
    THEN json_type(${json},'$.message_id')='integer' AND EXISTS (
      SELECT 1 FROM messages m WHERE m.id=json_extract(${json},'$.message_id')
      AND m.project IS ${row}.project AND m.team IS ${row}.team AND m.area IS ${row}.area)
    ELSE json_extract(${json},'$.message_id') IS NULL END END)`;
}

// Reuse the identical expression in DDL and predicates. Lazy CASE guards invalid legacy JSON.
export const decisionSourceMessageIdSql = `CASE WHEN json_valid(source_json) THEN CASE
  WHEN json_extract(source_json,'$.kind')='message' AND json_type(source_json,'$.message_id')='integer' AND ${embeddedDecisionScope()}
  THEN json_extract(source_json,'$.message_id') END END`;
export const threadDigestIndexes = [
  "CREATE INDEX IF NOT EXISTS idx_digest_messages ON messages(project,team,area,thread_id,id)",
  "CREATE INDEX IF NOT EXISTS idx_digest_replies ON messages(reply_to,project,team,area,thread_id,from_agent,to_agent) WHERE kind='reply'",
  `CREATE INDEX IF NOT EXISTS idx_digest_source_v2 ON decisions(project,team,area,${decisionSourceMessageIdSql},id)`,
  "DROP INDEX IF EXISTS idx_digest_source",
];

type Read = (sql: string, bindings: (number|string|null)[]) => Record<string,unknown>[];
type Lookup = { tool: string; arguments: Record<string,unknown> };
type RequestState = "awaiting_answer" | "answered" | "action_requested" | null;
export interface DigestDecision {
  id: number; excerpt: string; status: "active"|"superseded"; verification: string; lookup: Lookup;
}
export interface DigestItem {
  message_id: number; from_agent: string; to_agent: string; created_at: number; kind: string; excerpt: string;
  request_state: RequestState; evidence_count: number; evidence_labels: string[]; lookup: Lookup;
  decisions: DigestDecision[]; more_decisions: boolean; decision_lookup?: Lookup;
}
export interface ThreadDigestResult {
  kind: "derived_thread_digest"; items: DigestItem[]; through_message_id: number; has_more: boolean; next_after_message_id: number|null;
}

const pageSql = `SELECT m.id,m.from_agent,m.to_agent,m.created_at,m.kind,m.status,substr(m.content,1,180) AS excerpt,
  CASE WHEN length(CAST(m.work_json AS BLOB))<=131072 THEN m.work_json END AS work,
  CASE WHEN m.kind='ask' THEN EXISTS(SELECT 1 FROM messages r INDEXED BY idx_digest_replies
    WHERE r.kind='reply' AND r.reply_to=m.id AND r.project=m.project AND r.team IS m.team AND r.area IS m.area
    AND r.thread_id=m.thread_id AND r.from_agent=m.to_agent AND r.to_agent=m.from_agent) END AS answered
  FROM messages m INDEXED BY idx_digest_messages WHERE m.project=? AND m.team IS ? AND m.area IS ? AND m.thread_id=? AND m.id>?
  ORDER BY m.id LIMIT ?`;
const decisionsSql = `SELECT d.id,substr(d.decision,1,120) AS excerpt,
  CASE WHEN EXISTS(SELECT 1 FROM decisions n WHERE n.supersedes_id=d.id AND n.project=d.project AND n.team IS d.team AND n.area IS d.area
    AND ${exactDecisionSource("n")})
    THEN 'superseded' ELSE 'active' END AS status,
  CASE WHEN json_extract(d.source_json,'$.verification')='stored_message' THEN 'stored_message' ELSE 'legacy_unattributed' END AS verification
  FROM decisions d INDEXED BY idx_digest_source_v2 WHERE d.project=? AND d.team IS ? AND d.area IS ? AND ${decisionSourceMessageIdSql}=?
  ORDER BY d.id DESC LIMIT 3`;

const short = (s: string, n: number) => Array.from(s.slice(0,n*2)).slice(0,n).join("");
function reported(raw: unknown) {
  let parsed: unknown;
  try { parsed = typeof raw === "string" ? JSON.parse(raw) : null; } catch { parsed = null; }
  const w = parsed && typeof parsed === "object" ? parsed as Record<string,unknown> : {};
  const evidence: unknown[] = Array.isArray(w.evidence) ? w.evidence : [];
  return { summary: typeof w.summary === "string" && w.summary.trim() ? short(w.summary,180) : null,
    request: w.action_required === true && (w.intent === "request" || w.intent === "review_request" || w.intent === "owner_decision_request"),
    evidence_count: evidence.length, evidence_labels: evidence.slice(0,2).flatMap(e =>
      e && typeof e === "object" && "label" in e && typeof e.label === "string" ? [short(e.label,80)] : []) };
}

// Call in one read snapshot. The host supplies its get_message ID argument spelling.
export function readThreadDigestPage(s: z.output<typeof threadDigestSchema>, read: Read, messageIdKey: "message_id"|"id" = "message_id"): ThreadDigestResult {
  const bindings = [s.project,s.team ?? null,s.area ?? null];
  const scope = { project:s.project,...(s.team ? {team:s.team}:{}),...(s.area ? {area:s.area}:{}),exact_scope:true };
  const rows = read(pageSql,[...bindings,s.thread_id,s.after_message_id,s.limit+1]);
  const items = rows.slice(0,s.limit).map((m): DigestItem => {
    const id = Number(m.id), work = reported(m.work);
    const hits = read(decisionsSql,[...bindings,id]);
    const decisions = hits.slice(0,2).map((d): DigestDecision => ({
      id:Number(d.id), excerpt:String(d.excerpt), status:d.status === "superseded" ? "superseded" : "active", verification:String(d.verification),
      lookup:{tool:"list_decisions",arguments:{...scope,id:Number(d.id),status:"all",source_message_id:id,limit:1}},
    }));
    return { message_id:id,from_agent:String(m.from_agent),to_agent:String(m.to_agent),created_at:Number(m.created_at),kind:String(m.kind),
      excerpt:work.summary ?? String(m.excerpt), request_state:m.kind === "ask" ? (m.answered ? "answered":m.status === "answered" ? null:"awaiting_answer") : work.request ? "action_requested":null,
      evidence_count:work.evidence_count,evidence_labels:work.evidence_labels,lookup:{tool:"get_message",arguments:{...scope,[messageIdKey]:id}},
      decisions,more_decisions:hits.length>2,...(hits.length>2 ? {decision_lookup:{tool:"list_decisions",arguments:{
        ...scope,status:"all",source_message_id:id,before_id:decisions[1]!.id,limit:8,
      }}} : {}) };
  });
  const through = items.at(-1)?.message_id ?? s.after_message_id, more = rows.length>s.limit;
  return {kind:"derived_thread_digest",items,through_message_id:through,has_more:more,next_after_message_id:more ? through : null};
}
