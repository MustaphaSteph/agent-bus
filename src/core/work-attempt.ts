import { z } from "zod";
import { EditReservationRef, editReservationRefJson } from "./edit-reservations.js";
import type { AttemptEditGuard, EditReservationCitation } from "./task-edit-guard.js";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const name = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const text = (max:number) => z.string().min(1).max(max).refine(s => !!s.trim() && !s.includes("\0"));
const scope = { project:name, team:name.optional(), area:name.optional(), task_id:id };
export const WorkAttemptRead = z.object({...scope, before_id:id.optional(),before_event_id:id.optional(), limit:z.number().int().min(1).max(20).default(8)}).strict();
const kinds = ["start","renew","finish","reconcile"] as const;
const outcomes = ["succeeded","failed","blocked","retry"] as const;
const token = z.string().regex(/^[a-zA-Z0-9._~-]{32,128}$/);
export const WorkAttemptUpdate = z.object({...scope,agent:text(96),session_id:text(128),action:z.enum(kinds),
  attempt_id:id.optional(),scope_event_id:id.optional(),lease_token:token.optional(),lease_s:z.number().int().min(1).max(900).optional(),
  plan_revision:id.optional(),plan_approval_id:id.optional(),git_observation_id:id.optional(),edit_reservation:EditReservationRef.optional(),
  outcome:z.enum(outcomes).optional(),summary:text(1000).optional()}).strict().superRefine((v,ctx)=>{
  const fail=(message:string)=>ctx.addIssue({code:"custom",message});
  if (v.scope_event_id!==undefined && (v.action!=="reconcile" || v.attempt_id!==undefined)) fail("scope_event_id replaces attempt_id only for a moved-scope reconciliation");
  if ((v.action!=="start" && v.scope_event_id===undefined) !== (v.attempt_id!==undefined)) fail("provide the ID of the attempt being updated");
  if ((v.action==="renew" || v.action==="finish") !== (v.lease_token!==undefined)) fail("renew and finish require the current lease token; other actions do not take it");
  if (v.action!=="start" && v.plan_revision!==undefined) fail("plan_revision is recorded only at start");
  if (v.action!=="start" && v.plan_approval_id!==undefined) fail("plan_approval_id applies only to start");
  if (v.action!=="start" && v.edit_reservation!==undefined) fail("edit_reservation applies only to start");
  if (v.action!=="finish" && v.git_observation_id!==undefined) fail("git_observation_id is recorded only at finish");
  if (v.action!=="start" && v.action!=="renew" && v.lease_s!==undefined) fail("lease_s applies only to start or renew");
  if (v.action==="reconcile" || v.action==="finish") {
    if (!v.outcome || !v.summary) fail("record a reported outcome and a nonblank summary");
    if (v.action==="finish" && v.outcome==="retry") fail("retry is an explicit reconciliation decision");
  } else if (v.outcome!==undefined || v.summary!==undefined) fail("outcome and summary apply only to finish or reconcile");
});

const jid={type:"integer",minimum:1,maximum:Number.MAX_SAFE_INTEGER};
const jname={type:"string",pattern:"^[A-Za-z0-9_.-]{1,64}$"};
const jscope={project:jname,team:jname,area:jname,task_id:jid};
export const workAttemptReadJson={type:"object",additionalProperties:false,required:["project","task_id"],properties:{
  ...jscope,before_id:jid,before_event_id:{...jid,description:"Separate cursor for older work events."},limit:{type:"integer",minimum:1,maximum:20,default:8}},
  description:"Exact task scope. Omitted team/area mean unset. Newest attempts first; next_before_id continues the attempts list."};
export const workAttemptUpdateJson={type:"object",additionalProperties:false,required:["project","task_id","agent","session_id","action"],properties:{
  ...jscope,agent:{type:"string",maxLength:96},session_id:{type:"string",maxLength:128},action:{type:"string",enum:kinds},
  attempt_id:jid,scope_event_id:{...jid,description:"Only for reconciling the current scope's transfer notice, instead of attempt_id."},lease_token:{type:"string",minLength:32,maxLength:128},lease_s:{type:"integer",minimum:1,maximum:900,default:60},
  plan_revision:{...jid,description:"Optional reported plan version; not proof of approval."},
  plan_approval_id:{...jid,description:"Start only: exact operator approval ID required for enrolled tasks. Read approved_plan_get; version alone is not an approval identity."},
  git_observation_id:{...jid,description:"Finish only: exact task-tagged Git observation ID. Omit for no link."},
  edit_reservation:editReservationRefJson,
  outcome:{type:"string",enum:outcomes},summary:{type:"string",maxLength:1000}},
  if:{required:["git_observation_id"]},then:{properties:{action:{const:"finish"}}},
  allOf:[{if:{required:["edit_reservation"]},then:{properties:{action:{const:"start"}}}}],
  description:"Start before handling queued task work. Renew/finish require attempt ID and secret from start. Finish/reconcile require outcome and summary. Inspect uncertain side effects before reconciling; retry explicitly, never automatically."};

const eventInsert = "INSERT INTO execution_work_events(task_id,project,team,area,assignee,actor,kind,source_event_id,created_at)";
const capture = "NEW.id,NEW.project,NEW.team,NEW.area,NEW.claimed_by";
const moved = "(OLD.project IS NOT NEW.project OR OLD.team IS NOT NEW.team OR OLD.area IS NOT NEW.area)";
const changed = `OLD.claimed_by IS NOT NEW.claimed_by OR ${moved}`;
export const workAttemptDDL=[
  `CREATE TABLE IF NOT EXISTS execution_work_events(
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, project TEXT, team TEXT, area TEXT,
    assignee TEXT NOT NULL, actor TEXT, kind TEXT NOT NULL, source_event_id INTEGER, created_at INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued', tries INTEGER NOT NULL DEFAULT 0, attempt_id INTEGER, source_message_id INTEGER)`,
  `CREATE TABLE IF NOT EXISTS execution_scope_resolutions(event_id INTEGER PRIMARY KEY, actor TEXT NOT NULL, session_id TEXT NOT NULL,
    outcome TEXT NOT NULL, summary TEXT NOT NULL, resolved_at INTEGER NOT NULL)`,
  "CREATE UNIQUE INDEX IF NOT EXISTS ix_execution_msg ON execution_work_events(source_message_id) WHERE source_message_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS ix_execution_queued ON execution_work_events(task_id,project,team,area,assignee,state,id)",
  "CREATE INDEX IF NOT EXISTS ix_execution_claimed_batch ON execution_work_events(attempt_id) WHERE state='claimed'",
  "CREATE INDEX IF NOT EXISTS ix_execution_events ON execution_work_events(task_id,project,team,area,id)",
  "CREATE UNIQUE INDEX IF NOT EXISTS ix_execution_feedback ON execution_work_events(source_event_id) WHERE source_event_id IS NOT NULL",
  `CREATE TABLE IF NOT EXISTS execution_attempts(
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, project TEXT NOT NULL, team TEXT, area TEXT,
    agent TEXT NOT NULL, session_id TEXT NOT NULL, state TEXT NOT NULL, token_hash TEXT NOT NULL, started_at INTEGER NOT NULL,
    lease_until INTEGER NOT NULL, finished_at INTEGER, summary TEXT, plan_revision INTEGER, event_ids TEXT NOT NULL,
    retry_count INTEGER NOT NULL, resolved_by TEXT, resolved_session TEXT, interruption TEXT)`,
  "CREATE UNIQUE INDEX IF NOT EXISTS ix_execution_unresolved ON execution_attempts(task_id) WHERE state IN ('running','needs_reconciliation')",
  "CREATE INDEX IF NOT EXISTS ix_execution_page ON execution_attempts(task_id,project,team,area,id)",
  "CREATE INDEX IF NOT EXISTS ix_execution_agent ON execution_attempts(agent) WHERE state='running'",
  `CREATE TRIGGER IF NOT EXISTS execution_completion_guard BEFORE UPDATE OF state ON tasks
    WHEN NEW.state='completed' AND OLD.state!='completed'
      AND EXISTS(SELECT 1 FROM execution_attempts WHERE task_id=NEW.id)
      AND (OLD.claimed_by IS NOT NEW.claimed_by OR ${moved}
        OR COALESCE((SELECT state FROM execution_attempts WHERE task_id=NEW.id AND project IS NEW.project AND team IS NEW.team
          AND area IS NEW.area AND agent=NEW.claimed_by ORDER BY id DESC LIMIT 1),'')!='succeeded'
        OR EXISTS(SELECT 1 FROM execution_attempts WHERE task_id=NEW.id AND state IN ('running','needs_reconciliation'))
        OR EXISTS(SELECT 1 FROM execution_work_events WHERE task_id=NEW.id AND project IS NEW.project AND team IS NEW.team
          AND area IS NEW.area AND ((assignee=NEW.claimed_by AND state='queued') OR state='needs_reconciliation')))
    BEGIN SELECT RAISE(ABORT,'ATTEMPT_NOT_READY: reconcile open work and record a successful current attempt before completing the task'); END`,
  `CREATE TRIGGER IF NOT EXISTS execution_assigned_insert AFTER INSERT ON tasks WHEN NEW.claimed_by IS NOT NULL BEGIN
    ${eventInsert} VALUES(${capture},NULL,'assigned',NULL,NEW.updated_at); END`,
  `CREATE TRIGGER IF NOT EXISTS execution_holder_change AFTER UPDATE OF claimed_by,project,team,area,state ON tasks
    WHEN ${changed} OR (NEW.state IN ('completed','failed','canceled','backlog','open') AND OLD.state IS NOT NEW.state) BEGIN
    UPDATE execution_attempts SET state='needs_reconciliation',interruption='task_changed' WHERE task_id=NEW.id AND state='running';
    ${eventInsert.replace("created_at)","created_at,state)")} SELECT NEW.id,NEW.project,NEW.team,NEW.area,'',NULL,'scope_reconciliation',NULL,NEW.updated_at,'needs_reconciliation'
      WHERE ${moved} AND (EXISTS(SELECT 1 FROM execution_attempts WHERE task_id=NEW.id AND state='needs_reconciliation') OR
        EXISTS(SELECT 1 FROM execution_work_events WHERE task_id=NEW.id AND project IS OLD.project AND team IS OLD.team AND area IS OLD.area AND state='needs_reconciliation'));
    UPDATE execution_work_events SET state='superseded' WHERE ${moved} AND task_id=NEW.id AND project IS OLD.project AND team IS OLD.team AND area IS OLD.area AND state IN ('claimed','needs_reconciliation');
    UPDATE execution_attempts SET state='interrupted',interruption='scope_changed',finished_at=NEW.updated_at WHERE ${moved} AND task_id=NEW.id AND state='needs_reconciliation';
    UPDATE execution_work_events SET state='superseded' WHERE task_id=NEW.id AND state='queued';
    ${eventInsert} SELECT ${capture},NULL,'assigned',NULL,NEW.updated_at
      WHERE NEW.claimed_by IS NOT NULL AND NEW.state NOT IN ('completed','failed','canceled','open','backlog') AND (${changed});
    END`,
  "DROP TRIGGER IF EXISTS execution_session_rebind",
  `CREATE TRIGGER IF NOT EXISTS execution_session_rebind_v2 AFTER UPDATE OF session_id ON agents
    WHEN OLD.session_id IS NOT NEW.session_id BEGIN
    UPDATE execution_attempts SET state='needs_reconciliation',interruption='session_rebound' WHERE agent=OLD.name AND state='running'; END`,
  `CREATE TRIGGER IF NOT EXISTS execution_agent_retired AFTER UPDATE OF project,team,area,removed_at,paused ON agents
    WHEN OLD.project IS NOT NEW.project OR OLD.team IS NOT NEW.team OR OLD.area IS NOT NEW.area OR NEW.removed_at IS NOT NULL OR NEW.paused=1 BEGIN
    UPDATE execution_attempts SET state='needs_reconciliation',interruption='session_unavailable' WHERE agent=OLD.name AND state='running'; END`,
  `CREATE TRIGGER IF NOT EXISTS execution_review_feedback AFTER UPDATE OF review_state ON tasks
    WHEN NEW.review_state='changes_requested' AND NEW.claimed_by IS NOT NULL AND NEW.state NOT IN ('completed','failed','canceled')
      AND (OLD.review_state IS NOT NEW.review_state OR OLD.review_notes IS NOT NEW.review_notes OR OLD.reviewed_by IS NOT NEW.reviewed_by) BEGIN
    ${eventInsert} VALUES(${capture},NEW.reviewed_by,'review_changes_requested',NULL,NEW.updated_at); END`,
  `CREATE TRIGGER IF NOT EXISTS execution_task_feedback AFTER INSERT ON task_events WHEN NEW.event_type='note' BEGIN
    ${eventInsert} SELECT t.id,t.project,t.team,t.area,t.claimed_by,NEW.by_agent,'feedback',NEW.id,NEW.created_at FROM tasks t
      WHERE t.id=NEW.task_id AND t.claimed_by IS NOT NULL AND t.claimed_by!=NEW.by_agent AND t.state NOT IN ('completed','failed','canceled')
        AND t.project IS NEW.project AND t.team IS NEW.team AND t.area IS NEW.area; END`,
  `CREATE TRIGGER IF NOT EXISTS execution_message_request AFTER INSERT ON messages WHEN CASE WHEN json_valid(NEW.work_json) THEN
    json_type(NEW.work_json,'$.task_id')='integer' AND json_type(NEW.work_json,'$.action_required')='true' AND
    json_extract(NEW.work_json,'$.intent') IN ('request','review_request','owner_decision_request') END BEGIN
    INSERT INTO execution_work_events(task_id,project,team,area,assignee,actor,kind,source_message_id,created_at)
      SELECT t.id,t.project,t.team,t.area,t.claimed_by,NEW.from_agent,'message_request',NEW.id,NEW.created_at FROM tasks t
      WHERE t.id=json_extract(NEW.work_json,'$.task_id') AND t.claimed_by=NEW.to_agent AND NEW.from_agent!=NEW.to_agent
        AND t.project IS NEW.project AND t.team IS NEW.team AND t.area IS NEW.area AND t.state NOT IN ('completed','failed','canceled'); END`,
];

type Bind = number|string|null;
type Row = Record<string,unknown>;
type Read = (sql:string,args:Bind[]) => Row[];
type Run = (sql:string,args:Bind[]) => unknown;
type Scope = z.infer<typeof WorkAttemptRead> | z.infer<typeof WorkAttemptUpdate>;
type AttemptErrorCode = "INVALID_INPUT"|"TASK_NOT_FOUND"|"ATTEMPT_FORBIDDEN"|"ATTEMPT_NOT_READY"|"ATTEMPT_BUSY"|"ATTEMPT_UNCERTAIN"|
  "ATTEMPT_NO_WORK"|"ATTEMPT_RETRY_LIMIT"|"ATTEMPT_NOT_FOUND"|"ATTEMPT_NOT_UNCERTAIN"|"ATTEMPT_STALE";
export class WorkAttemptError extends Error {
  constructor(readonly code:AttemptErrorCode,message:string) {super(message);this.name="WorkAttemptError";}
}
function fail(code:AttemptErrorCode,message:string):never {throw new WorkAttemptError(code,message);}
const taskWhere="task_id=? AND project=? AND team IS ? AND area IS ?";
const binds=(s:Scope)=>[s.task_id,s.project,s.team??null,s.area??null];
function currentTask(s:Scope,read:Read){
  return read("SELECT id,state,claimed_by,requested_by FROM tasks WHERE id=? AND project=? AND team IS ? AND area IS ?",binds(s))[0]
    ?? fail("TASK_NOT_FOUND","No task in the exact requested scope.");
}
const attemptScope="a.task_id=? AND a.project=? AND a.team IS ? AND a.area IS ?";
const counts=["staged","unstaged","untracked","conflicted"].map(k=>"'$.dirty."+k+"'");
// CASE is lazy: json_type must never run on a malformed legacy report.
const readableReport="CASE WHEN json_valid(g.observation) THEN json_type(g.observation)='object' ELSE 0 END";
function reportText(field:"branch"|"head", max:number) {
  const value=`json_extract(g.observation,'$.${field}')`;
  return `CASE WHEN json_type(g.observation,'$.${field}')='text' AND length(${value}) BETWEEN 1 AND ${max}
    AND instr(${value},char(0))=0 THEN ${value} END`;
}
// Project scalars only. A pinned snapshot describes the observation time, not the current worktree.
const attemptSelect=`SELECT a.id,a.task_id,a.agent,a.session_id,a.state,a.started_at,a.lease_until,a.finished_at,
  a.summary,a.plan_revision,a.event_ids,a.retry_count,a.resolved_by,a.resolved_session,a.interruption,a.git_observation_id,a.edit_reservation,
  g.id AS git_id,g.repo_id,g.clone_id,g.worktree_id,g.by_agent,g.observed_at,
  ${reportText("branch",1024)} AS branch,${reportText("head",128)} AS head,
  CASE WHEN json_type(g.observation,'$.consistent')='true' AND json_type(g.observation,'$.coverage.files_truncated')='false'
    AND json_type(g.observation,'$.errors')='array' AND json_array_length(g.observation,'$.errors')=0
    AND json_type(g.observation,'$.changed_paths')='array'
    AND ${counts.map(p=>`(json_type(g.observation,${p})='integer' AND json_extract(g.observation,${p})>=0)`).join(" AND ")}
    THEN (json_array_length(g.observation,'$.changed_paths')>0 OR ${counts.map(p=>`json_extract(g.observation,${p})>0`).join(" OR ")})
  END AS git_dirty
  FROM execution_attempts a LEFT JOIN git_observations g ON g.id=a.git_observation_id
    AND g.task_id=a.task_id AND g.project=a.project AND g.team=COALESCE(a.team,'') AND ${readableReport}`;
// Only after the caller proved the task, both participants and exact scope.
// Do not materialize reports, event payloads, session IDs or lease credentials.
export function workAttemptWakeHint(task:{id:number;claimed_by:string|null},scope:{project:string|null;team:string|null;area:string|null},read:Read,now:number){
  if (!name.safeParse(scope.project).success || [scope.team,scope.area].some(v=>v!==null && !name.safeParse(v).success)) return undefined;
  const b=[task.id,scope.project,scope.team,scope.area];
  const a=read(`SELECT id,state,lease_until FROM execution_attempts WHERE ${taskWhere} ORDER BY id DESC LIMIT 1`,b)[0];
  const pending=read(`SELECT 1 FROM execution_work_events WHERE ${taskWhere} AND assignee=? AND state='queued' LIMIT 1`,[...b,task.claimed_by]).length>0;
  const transfer=read(`SELECT 1 FROM execution_work_events WHERE ${taskWhere} AND assignee='' AND state='needs_reconciliation' LIMIT 1`,b).length>0;
  if(!a && !pending && !transfer) return undefined;
  return {latest_attempt_id:a?Number(a.id):null,state:a?(a.state==="running" && Number(a.lease_until)<=now?"needs_reconciliation":String(a.state)):null,
    has_queued_work:pending,transfer_check_required:transfer};
}
function view(row:Row,now:number){
  const expired=row.state==="running" && Number(row.lease_until)<=now;
  return {id:Number(row.id),task_id:Number(row.task_id),agent:String(row.agent),session_id:String(row.session_id),
    state:expired?"needs_reconciliation":String(row.state),interruption:expired?"lease_expired":row.interruption as string|null,
    started_at:Number(row.started_at),lease_until:Number(row.lease_until),finished_at:row.finished_at as number|null,
    retry_count:Number(row.retry_count),summary:row.summary as string|null,plan_revision:row.plan_revision as number|null,
    git_observation_id:row.git_observation_id as number|null,
    ...(row.edit_reservation==null?{}:{edit_reservation:JSON.parse(String(row.edit_reservation)) as EditReservationCitation}),
    git_observation:row.git_id===null?null:{id:Number(row.git_id),repo_id:String(row.repo_id),clone_id:String(row.clone_id),
      worktree_id:String(row.worktree_id),branch:row.branch as string|null,head:row.head as string|null,
      by_agent:String(row.by_agent),observed_at:Number(row.observed_at),dirty:row.git_dirty===null?null:row.git_dirty===1},
    resolved_by:row.resolved_by as string|null,resolved_session:row.resolved_session as string|null,
    event_ids:JSON.parse(String(row.event_ids)) as number[]};
}
// Exact scope and explicit columns keep secrets and prior task scopes out of timeline reads.
export function readWorkAttempts(raw:unknown,read:Read,nowMs:number){
  const s=WorkAttemptRead.safeParse(raw).data ?? fail("INVALID_INPUT","Invalid exact task scope or page cursor.");
  const task=currentTask(s,read),b=binds(s);
  const rows=read(`${attemptSelect} WHERE ${attemptScope}${s.before_id?" AND a.id<?":""} ORDER BY a.id DESC LIMIT ?`,
    [...b,...(s.before_id?[s.before_id]:[]),s.limit+1]);
  const work=read(`SELECT w.id,w.kind,w.source_event_id,w.source_message_id,w.actor,w.assignee,w.created_at,w.state,w.tries,w.attempt_id,
    r.actor AS resolved_by,r.outcome AS resolution_outcome,substr(r.summary,1,240) AS resolution_summary,r.resolved_at
    FROM execution_work_events w LEFT JOIN execution_scope_resolutions r ON r.event_id=w.id WHERE ${taskWhere}${s.before_event_id?" AND w.id<?":""}
    ORDER BY w.id DESC LIMIT 21`,[...b,...(s.before_event_id?[s.before_event_id]:[])]);
  const gate=read(`SELECT id FROM execution_work_events WHERE ${taskWhere} AND assignee='' AND state='needs_reconciliation' ORDER BY id DESC LIMIT 1`,b)[0];
  const count=read(`SELECT count(*) AS n FROM execution_work_events WHERE ${taskWhere} AND assignee IS ? AND state='queued'`,[...b,task.claimed_by as Bind]);
  return {task_id:s.task_id,scope_gate_event_id:gate?Number(gate.id):null,work_events:work.slice(0,20),has_more_events:work.length>20,
    next_before_event_id:work.length>20?Number(work[19]!.id):null,pending_event_count:Number(count[0]?.n??0),
    attempts:rows.slice(0,s.limit).map(r=>view(r,nowMs)),next_before_id:rows.length>s.limit?Number(rows[s.limit-1]!.id):null};
}

// The adapter must authorize the caller and run the entire operation under one write transaction.
export function updateWorkAttempt(raw:unknown,read:Read,run:Run,nowMs:number,newToken:()=>string,hashToken:(raw:string)=>string,editGuard?:AttemptEditGuard){
  const s=WorkAttemptUpdate.safeParse(raw).data ?? fail("INVALID_INPUT","Invalid scope, action or lease arguments. Finish and reconcile require an outcome and summary.");
  const task=currentTask(s,read),b=binds(s);
  const registered=read("SELECT name FROM agents WHERE name=? AND session_id=? AND project=? AND team IS ? AND area IS ? AND removed_at IS NULL AND paused=0",
    [s.agent,s.session_id,...b.slice(1)])[0];
  if (!registered || task.claimed_by!==s.agent) fail("ATTEMPT_FORBIDDEN","Current registered session and exact task holder required.");
  const checkRetryable=()=>{
    if(s.outcome==="retry" && ["completed","failed","canceled"].includes(String(task.state)))
      fail("ATTEMPT_NOT_READY","A terminal task cannot retry. Record the observed outcome or blocker instead.");
  };
  const result=(n:number)=>view(read(`${attemptSelect} WHERE ${attemptScope} AND a.id=?`,[...b,n])[0]!,nowMs);
  if(s.action==="reconcile" && s.scope_event_id!==undefined){
    const recorded=read(`SELECT r.* FROM execution_work_events w JOIN execution_scope_resolutions r ON r.event_id=w.id WHERE ${taskWhere} AND w.id=?`,[...b,s.scope_event_id])[0];
    if(recorded && recorded.actor===s.agent && recorded.session_id===s.session_id && recorded.outcome===s.outcome && recorded.summary===s.summary)
      return {scope_gate:{id:s.scope_event_id,state:"resolved",outcome:s.outcome!,resolved_at:Number(recorded.resolved_at)}};
    const gate=read(`SELECT id FROM execution_work_events WHERE ${taskWhere} AND id=? AND assignee='' AND state='needs_reconciliation'`,[...b,s.scope_event_id])[0];
    if(!gate) fail("ATTEMPT_NOT_UNCERTAIN","No unresolved transfer notice in the current scope.");
    checkRetryable();
    run("INSERT INTO execution_scope_resolutions(event_id,actor,session_id,outcome,summary,resolved_at) VALUES(?,?,?,?,?,?)",
      [s.scope_event_id,s.agent,s.session_id,s.outcome!,s.summary!,nowMs]);
    run("UPDATE execution_work_events SET state='resolved' WHERE id=?",[s.scope_event_id]);
    return {scope_gate:{id:s.scope_event_id,state:"resolved",outcome:s.outcome!,resolved_at:nowMs}};
  }
  if(s.action==="start"){
    if(!["claimed","working"].includes(String(task.state))) fail("ATTEMPT_NOT_READY","Start requires a claimed or working task.");
    if(read(`SELECT 1 FROM execution_work_events WHERE ${taskWhere} AND assignee='' AND state='needs_reconciliation' LIMIT 1`,b).length)
      fail("ATTEMPT_UNCERTAIN","Inspect possible previous effects and explicitly reconcile the current transfer notice before starting.");
    const prior=read("SELECT state,lease_until FROM execution_attempts WHERE task_id=? AND state IN ('running','needs_reconciliation')",[s.task_id])[0];
    if(prior) fail(prior.state==="running" && Number(prior.lease_until)>nowMs?"ATTEMPT_BUSY":"ATTEMPT_UNCERTAIN","An unresolved attempt already exists. Inspect the timeline before any retry.");
    if(s.edit_reservation && !editGuard) fail("INVALID_INPUT","Edit reservation enforcement is unavailable.");
    const guard=editGuard?.({action:"start",task_id:s.task_id,agent:s.agent,edit_reservation:s.edit_reservation},nowMs);
    // Enroll a pre-migration assignment on demand; do not claim that its original time is known.
    if(!read("SELECT 1 FROM execution_work_events WHERE task_id=? LIMIT 1",[s.task_id]).length)
      run(`${eventInsert} VALUES(?,?,?,?,?,NULL,'observed_assignment',NULL,?)`,[...b,s.agent,nowMs]);
    const queued=read(`SELECT id,tries FROM execution_work_events WHERE ${taskWhere} AND assignee=? AND state='queued' ORDER BY id LIMIT 32`,[...b,s.agent]);
    // Fresh feedback must not inherit a different batch's exhausted retry budget.
    const split=queued.findIndex(e=>e.tries!==queued[0]!.tries);
    const batch=split<0?queued:queued.slice(0,split);
    if(!batch.length) fail("ATTEMPT_NO_WORK","No queued work events for this holder.");
    const priorTries=Math.max(...batch.map(r=>Number(r.tries)));
    if(priorTries>=3) fail("ATTEMPT_RETRY_LIMIT","Retry limit reached; reconcile the recorded outcome.");
    const secret=token.parse(newToken()),ids=batch.map(r=>Number(r.id));
    run("INSERT INTO execution_attempts(task_id,project,team,area,agent,session_id,state,token_hash,started_at,lease_until,plan_revision,event_ids,retry_count,edit_reservation,edit_guard_epoch) VALUES(?,?,?,?,?,?,'running',?,?,?,?,?,?,?,?)",
      [...b,s.agent,s.session_id,hashToken(secret),nowMs,Math.min(nowMs+1000*(s.lease_s??60),guard?.expires_at??Infinity),
        s.plan_revision??null,JSON.stringify(ids),priorTries,guard?JSON.stringify(guard.citation):null,guard?.epoch??null]);
    const n=Number(read("SELECT last_insert_rowid() AS id",[])[0]!.id);
    run(`UPDATE execution_work_events SET state='claimed',tries=tries+1,attempt_id=? WHERE id IN (${ids.map(()=>"?").join(",")})`,[n,...ids]);
    return {attempt:result(n),lease_token:secret};
  }
  const n=s.attempt_id!,a=read(`SELECT state,lease_until,agent,session_id,token_hash,resolved_by,resolved_session,
    summary,retry_count,git_observation_id FROM execution_attempts WHERE ${taskWhere} AND id=?`,[...b,n])[0];
  if(!a) fail("ATTEMPT_NOT_FOUND","No attempt in the exact task scope.");
  const expired=a.state==="running" && Number(a.lease_until)<=nowMs;
  if(s.action==="reconcile"){
    const state=s.outcome==="retry"?"retried":s.outcome!;
    if(a.state===state && a.resolved_by===s.agent && a.resolved_session===s.session_id && a.summary===s.summary) return {attempt:result(n)};
    if(!expired && a.state!=="needs_reconciliation") fail("ATTEMPT_NOT_UNCERTAIN","Only an interrupted or expired attempt can be reconciled.");
    checkRetryable();
    if(s.outcome==="retry" && a.agent!==s.agent) fail("ATTEMPT_FORBIDDEN","Do not replay a previous holder's batch. Record the observed outcome; use your own assignment event.");
    if(s.outcome==="retry" && Number(a.retry_count)>=2) fail("ATTEMPT_RETRY_LIMIT","Three tries reached. Record the observed outcome or blocker instead.");
    run("UPDATE execution_attempts SET state=?,finished_at=?,summary=?,resolved_by=?,resolved_session=?,interruption=COALESCE(interruption,'lease_expired') WHERE id=?",
      [state,nowMs,s.summary!,s.agent,s.session_id,n]);
    run("UPDATE execution_work_events SET state=? WHERE attempt_id=? AND state='claimed'",[state==="retried"?"queued":"handled",n]);
    return {attempt:result(n)};
  }
  if(a.agent!==s.agent || a.session_id!==s.session_id || a.token_hash!==hashToken(s.lease_token!))
    fail("ATTEMPT_STALE","Stale or incorrect execution lease.");
  if(s.action==="finish" && a.state===s.outcome && a.summary===s.summary && a.resolved_by===null &&
    a.git_observation_id===(s.git_observation_id??null)) return {attempt:result(n)};
  if(a.state!=="running" || expired) fail("ATTEMPT_STALE","Execution lease ended. Inspect and reconcile possible effects.");
  if(s.action==="renew") {
    const guard=editGuard?.({action:"renew",task_id:s.task_id,agent:s.agent,attempt_id:n},nowMs);
    run("UPDATE execution_attempts SET lease_until=? WHERE id=?",
      [Math.min(Math.max(Number(a.lease_until),nowMs+1000*(s.lease_s??60)),guard?.expires_at??Infinity),n]);
  }
  else {
    if(s.git_observation_id!==undefined && !read(
      `SELECT 1 FROM git_observations g WHERE id=? AND task_id=? AND project=? AND team=? AND ${readableReport}`,
      [s.git_observation_id,s.task_id,s.project,s.team??""]).length)
      fail("INVALID_INPUT","No task-tagged Git observation in the exact scope.");
    run("UPDATE execution_attempts SET state=?,finished_at=?,summary=?,git_observation_id=? WHERE id=?",
      [s.outcome!,nowMs,s.summary!,s.git_observation_id??null,n]);
    run("UPDATE execution_work_events SET state='handled' WHERE attempt_id=? AND state='claimed'",[n]);
  }
  return {attempt:result(n)};
}
