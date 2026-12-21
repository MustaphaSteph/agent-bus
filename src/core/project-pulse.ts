import { z } from "zod";
import { catchUpPacket } from "./project-changes.js";

// Keep immutable references, not a second copy of conversations or task bodies.
// Sequence numbers, not clocks, order concurrent updates and offline catch-up.
export function pulseSchema(gitTimestamp: "recorded_at" | "received_at") {
  const sources = [
    ["tasks","task","NEW.id","NULL","NEW.state","NEW.created_at"],
    ["tasks","task_change","NEW.id","NULL","NEW.state || ':' || NEW.review_state","NEW.updated_at",
      "OLD.state IS NOT NEW.state OR OLD.claimed_by IS NOT NEW.claimed_by OR OLD.review_state IS NOT NEW.review_state OR OLD.blocked_reason IS NOT NEW.blocked_reason OR OLD.pending_assignee IS NOT NEW.pending_assignee OR OLD.title IS NOT NEW.title OR OLD.phase IS NOT NEW.phase OR OLD.reviewed_by IS NOT NEW.reviewed_by OR OLD.result IS NOT NEW.result"],
    ["task_events","activity","NEW.task_id","NULL","NEW.event_type","NEW.created_at"],
    ["test_results","test","NEW.task_id","NULL","NEW.status","NEW.created_at"],
    ["decisions","decision","NULL","NEW.repo_id","'recorded'","NEW.created_at"],
    ["memories","memory","NEW.task_id","NULL","NEW.kind","NEW.created_at"],
    ["owner_questions","question","NEW.task_id","NEW.repo_id","NEW.state","NEW.created_at"],
    ["owner_questions","answer","NEW.task_id","NEW.repo_id","NEW.state","NEW.updated_at","OLD.state IS NOT NEW.state"],
    ["knowledge_revisions","knowledge","NEW.task_id","NEW.repo_id","NEW.kind || ':v' || NEW.version","NEW.created_at"],
    ["git_observations","git","NEW.task_id","NEW.repo_id","'observed'","NEW."+gitTimestamp],
    ["git_delivery_reports","delivery","NEW.task_id","NEW.repo_id","NEW.milestone || ':' || NEW.outcome","NEW.recorded_at"],
    ["approved_plan_revisions","approval","NULL","NEW.repo_id","'approved'","NEW.created_at"],
  ];
  return `
    CREATE TABLE IF NOT EXISTS project_pulse (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, team TEXT NOT NULL, repo_id TEXT NOT NULL,
      category TEXT NOT NULL, ref INTEGER NOT NULL, task_id INTEGER, change TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pulse_scope ON project_pulse(project,team,seq);
    CREATE INDEX IF NOT EXISTS pulse_task ON project_pulse(project,team,task_id,seq);
    CREATE TRIGGER IF NOT EXISTS live_plan_notice AFTER INSERT ON knowledge_revisions
    WHEN NEW.kind='plan' AND NEW.key GLOB 'live:*' AND NEW.version>1
    BEGIN
      INSERT INTO messages(from_agent,to_agent,kind,content,status,created_at,thread_id,channel,project,team,area,priority)
      SELECT NEW.by_agent,a.name,'msg',
        'Plan revision ' || NEW.version || ' (' || NEW.status || '). Check the current scope and approval before dependent work. No reply needed. ' ||
          json_object('project',NEW.project,'team',nullif(NEW.team,''),'repo_id',nullif(NEW.repo_id,''),'view','plan','plan_key',NEW.key),
        'pending',NEW.created_at,'plan_'||first.id,s.channel,a.project,a.team,a.area,'normal'
      FROM knowledge_revisions first JOIN subscriptions s ON s.channel='live-plan-'||first.id
        JOIN agents a ON a.name=s.agent
      WHERE first.project=NEW.project AND first.team IS NEW.team AND first.repo_id IS NEW.repo_id
        AND first.key=NEW.key AND first.version=1 AND a.project=NEW.project AND a.team IS nullif(NEW.team,'')
        AND a.removed_at IS NULL AND a.name<>NEW.by_agent;
    END;
  ` + sources.map(([table,category,task,repo,state,time,when]) => `
    CREATE TRIGGER IF NOT EXISTS pulse_${category} AFTER ${when ? "UPDATE" : "INSERT"} ON ${table}
    WHEN NEW.project IS NOT NULL ${when ? "AND ("+when+")" : ""}
    BEGIN
      INSERT INTO project_pulse(project,team,repo_id,category,ref,task_id,change,at)
      VALUES(NEW.project,coalesce(NEW.team,''),coalesce(${repo},''),'${category}',NEW.id,${task},${state},${time});
    END;
  `).join("");
}

const scope = z.string().trim().min(1).max(128).refine(s=>!s.includes("*")&&!s.includes("\0"));
export const pulseFields = {
  view: z.enum(["catch_up","plan"]),
  changes_only: z.boolean().optional(),
  plan_key: z.string().regex(/^live:[a-zA-Z0-9._-]{1,120}$/).optional(),
  after_event: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  detail_task_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
};
export const pulseInput = z.object({project:scope,team:scope.optional(),repo_id:scope.optional(),...pulseFields,
  budget_chars:z.number().int().min(256).max(64000).optional()}).strict()
  .refine(i=>i.view==="catch_up" || i.budget_chars===undefined,"Event budgets require catch_up.")
  .refine(i=>(i.view==="plan")===!!i.plan_key,"Provide plan_key only for view plan; use catch_up to discover plans.")
  .refine(i=>!i.changes_only || !i.detail_task_id,"Omit detail_task_id for changes_only.");
type Input = z.infer<typeof pulseInput>;
type Value = number|string|null;
type Row = Record<string,Value>;
type Read = (sql:string,...args:Value[])=>Row[];

export function planPhases(content:string) {
  const phases: {title:string; tasks:number[]}[] = [];
  const seen = new Set<number>();
  for(const raw of content.split("\n")) {
    const line = raw.trim();
    if(!line) continue;
    const heading = /^## (.{1,140})$/.exec(line);
    if(heading) { phases.push({title:heading[1]!,tasks:[]}); continue; }
    const id = Number(/^- #(\d+)$/.exec(line)?.[1]);
    if(!phases.length || !Number.isSafeInteger(id) || id<=0 || seen.has(id)) return null;
    phases[phases.length-1]!.tasks.push(id);
    seen.add(id);
  }
  return seen.size && seen.size <= 50 && phases.every(p=>p.tasks.length) ? phases : null;
}

export function validLivePlan(read:Read, input:{project:string;team?:string|null;key:string;kind:string;content:string}) {
  if(!input.key.startsWith("live:")) return true;
  const phases=planPhases(input.content);
  if(!phases || !pulseFields.plan_key.safeParse(input.key).success || input.kind!=="plan") return false;
  const ids=phases.flatMap(p=>p.tasks);
  return read("SELECT id FROM tasks WHERE project=? AND team IS ? AND id IN (SELECT value FROM json_each(?))",
    input.project,input.team??null,JSON.stringify(ids)).length===ids.length;
}

export const livePlanInstructions = "For a shared checklist create scoped tasks first. knowledge_write: kind plan, key live:<slug>, content lines '## Phase title' then '- #12' per task (1-50 distinct IDs). Read project_context view plan with plan_key. Never claim approval.";

export function planPath(input:{project:string;team?:string|null;repo_id?:string|null},key?:string|null,workspace?:string) {
  const params=new URLSearchParams({project:input.project});
  if (workspace) params.set("workspace",workspace);
  if (input.team) params.set("team",input.team);
  if (input.repo_id) params.set("repo_id",input.repo_id);
  if (key) params.set("plan_key",key);
  return "/plans?"+params;
}

// Cross-check immutable reports against each other; a match never attests to an external system.
export function compareReports(head:Row|undefined,tests:Row[],delivery:Row[],now:number) {
  const sha=String(head?.revision??"").toLowerCase();
  const usable=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) && head?.consistent===1 &&
    head.errors===0 && head.truncated===0 && head.changed===0 && head.dirty===0 &&
    Number(head.observed_at)<=now && now-Number(head.observed_at)<=300000;
  const compare=(revision:Value|undefined)=>{
    if(!revision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(String(revision)) || !sha) return "unknown";
    if(String(revision).toLowerCase()!==sha)return "different_revision";
    return usable?"matching_report":"uncertain_snapshot";
  };
  return {provider_verified:false, snapshot:head??null,
    tests:tests.map(t=>({id:t.id,binding:compare(t.git_ref)})),
    delivery:delivery.map(d=>({id:d.id,binding:d.repo_id!==head?.repo_id?"unknown":
      d.source_dirty || d.source_paths_truncated?"uncertain_snapshot":compare(d.revision)}))};
}

export function projectPulse(read:Read,input:Input,workspace?:string) {
  const {project,team,repo_id,plan_key,after_event,detail_task_id}=input;
  const args=[project,team??"",repo_id??""];
  const exact="project=? AND coalesce(team,'')=? AND coalesce(repo_id,'')=?";
  const scopeArgs=[project,team??null];
  const scope={project,team:team??null,repo_id:repo_id??null};
  const allRepos=input.view==="catch_up" && !repo_id;
  const plans=read(`SELECT id,key,version,title,status,created_at,repo_id FROM knowledge_revisions k
    WHERE project=? AND coalesce(team,'')=? AND (coalesce(repo_id,'')=? OR ?=1)
      AND kind='plan' AND key GLOB 'live:*' AND status!='archived'
      AND NOT EXISTS(SELECT 1 FROM knowledge_revisions n WHERE n.project=k.project AND n.team IS k.team
        AND n.repo_id IS k.repo_id AND n.key=k.key AND n.version>k.version)
    ORDER BY id DESC LIMIT 20`,...args,Number(allRepos)).map(row=>({...row,key:String(row.key),
      view_path:planPath({...input,repo_id:String(row.repo_id??"")},String(row.key),workspace)}));
  const selected=input.view==="plan" ? plan_key : null;
  const source=selected ? read(`SELECT id,key,version,title,status,substr(summary,1,500) summary,content,by_agent,created_at
    FROM knowledge_revisions WHERE ${exact} AND key=? AND kind='plan' ORDER BY version DESC LIMIT 1`,...args,selected)[0] : null;
  const phases=source ? planPhases(String(source.content)) : null;
  const first=source ? read(`SELECT id FROM knowledge_revisions WHERE ${exact} AND key=? AND version=1`,...args,source.key!)[0] : null;
  const follow_channel=first?"live-plan-"+first.id:null;
  const ids=phases?.flatMap(p=>p.tasks)??[];
  const approval=source ? read(`SELECT id,json_extract(approval_json,'$.plan.revision_id') AS revision
    FROM approved_plan_revisions WHERE ${exact} ORDER BY id DESC LIMIT 1`,...args)[0] : undefined;
  const approved=!!source && approval?.revision===source.id;
  // Legacy tasks have no repo. Only explicitly linked tasks enter a repo-specific plan.
  const tasks=read(`SELECT t.id,substr(t.title,1,180) title,t.state,t.claimed_by,t.pending_assignee,t.review_state,
    t.phase,t.review_required,t.reviewed_by,t.independent_review,t.updated_at,substr(t.blocked_reason,1,160) blocker,
    p.needs_reconciliation,p.approval_id,
    (SELECT max(r.id) FROM test_results r WHERE r.task_id=t.id AND r.project=t.project AND r.team IS t.team
      AND r.status='failed' AND NOT EXISTS (SELECT 1 FROM test_results pass WHERE pass.task_id=r.task_id
        AND pass.project=r.project AND pass.team IS r.team AND pass.command=r.command AND pass.cwd IS r.cwd
        AND pass.id>r.id AND pass.status='passed')) unresolved_failure,
    (SELECT r.status FROM test_results r WHERE r.task_id=t.id AND r.project=t.project AND r.team IS t.team ORDER BY r.id DESC LIMIT 1) last_test
    FROM tasks t LEFT JOIN approved_plan_tasks p ON p.task_id=t.id
    WHERE t.project=? AND t.team IS ? AND ${input.view==="plan" ? "t.id IN (SELECT value FROM json_each(?))" :
      "t.state NOT IN ('completed','canceled') AND ?=''"}
    ORDER BY (t.state='blocked') DESC,(t.review_state='changes_requested') DESC,t.priority DESC,t.updated_at DESC,t.id DESC LIMIT 50`,
    ...scopeArgs,input.view==="plan"?JSON.stringify(ids):repo_id??"").map(t=>{
      const gated=!!t.needs_reconciliation || (!!t.approval_id && input.view==="plan" && (!approved || t.approval_id!==approval?.id));
      const reviewMissing=t.review_state==="changes_requested" || (t.review_required===1 &&
        (t.review_state!=="approved" || !t.reviewed_by || (t.independent_review===1 && t.reviewed_by===t.claimed_by)));
      const status=gated?"revalidate":(t.state==="completed" || t.phase==="review") && reviewMissing?"review":
        t.state==="completed" && t.unresolved_failure?"check_failed":t.state;
      return {...t,id:t.id,status,unresolved_failure:t.unresolved_failure,covered:approved && t.approval_id===approval?.id};
    });
  const questions=read(`SELECT id,substr(question,1,160) question,task_id,version FROM owner_questions
    WHERE project=? AND team IS ? AND state='open' AND (? IS NULL OR repo_id=?) ORDER BY id DESC LIMIT 8`,
    ...scopeArgs,repo_id??null,repo_id??null);
  const decisions=read(`SELECT d.id,substr(decision,1,180) decision,d.by_agent,d.created_at,
    coalesce(json_extract(source_json,'$.verification'),'legacy_unattributed') provenance FROM decisions d
    WHERE project=? AND team IS ? AND (? IS NULL OR repo_id=?) AND NOT EXISTS
    (SELECT 1 FROM decisions n WHERE n.supersedes_id=d.id) ORDER BY d.id DESC LIMIT 5`,...scopeArgs,repo_id??null,repo_id??null);
  const events=read(`SELECT e.seq,e.category,e.ref,e.task_id,e.change,e.at,e.repo_id,
    coalesce(substr(t.title,1,100),substr(k.title,1,100)) title
    FROM project_pulse e LEFT JOIN tasks t ON t.id=e.task_id AND t.project=e.project AND coalesce(t.team,'')=e.team
    LEFT JOIN knowledge_revisions k ON e.category='knowledge' AND k.id=e.ref
    WHERE e.project=? AND e.team=? AND e.seq>? AND (e.task_id IS NULL OR t.id IS NOT NULL)
      AND (? IS NULL OR e.repo_id=? OR (e.repo_id='' AND e.task_id IN (SELECT value FROM json_each(?))))
      AND (?=0 OR e.task_id IN (SELECT value FROM json_each(?)) OR (k.key=? AND e.repo_id=?) OR
        (e.category='approval' AND e.repo_id=?))
    ORDER BY e.seq ${after_event===undefined?"DESC":"ASC"} LIMIT 21`,
    project,team??"",after_event??0,repo_id??null,repo_id??null,JSON.stringify(ids),
    input.view==="plan"?1:0,JSON.stringify(ids),selected??null,repo_id??"",repo_id??"");
  const page=events.slice(0,20);
  const cursor=after_event===undefined ? page[0]?.seq??0 : page.at(-1)?.seq??after_event;
  const detail=detail_task_id && tasks.some(t=>t.id===detail_task_id) ? {
    task:read("SELECT id,substr(description,1,800) description,substr(result,1,800) result,thread_id,substr(expected_output,1,400) expected_output,substr(changed_files,1,1000) changed_files FROM tasks WHERE id=? AND project=? AND team IS ?",detail_task_id,...scopeArgs)[0],
    tests:read("SELECT id,status,git_ref,substr(command,1,200) command,by_agent,created_at FROM test_results WHERE task_id=? AND project=? AND team IS ? ORDER BY id DESC LIMIT 10",detail_task_id,...scopeArgs),
    delivery:read("SELECT id,repo_id,revision,milestone,outcome,target_ref,environment,recorded_at,source_dirty,source_paths_truncated FROM git_delivery_reports WHERE task_id=? AND project=? AND team=? AND (? IS NULL OR repo_id=?) ORDER BY id DESC LIMIT 10",detail_task_id,project,team??"",repo_id??null,repo_id??null),
    activity:read("SELECT id,by_agent,substr(message,1,240) message,created_at FROM task_events WHERE task_id=? AND project=? AND team IS ? ORDER BY id DESC LIMIT 10",detail_task_id,...scopeArgs)
  }:null;
  const verification=detail ? compareReports(read(`SELECT id,repo_id,observed_at,worktree_id,
      json_extract(observation,'$.head') revision,json_extract(observation,'$.consistent') consistent,
      json_array_length(observation,'$.errors') errors,json_array_length(observation,'$.changed_paths') changed,
      json_extract(observation,'$.coverage.files_truncated') truncated,
      (SELECT sum(value) FROM json_each(observation,'$.dirty')) dirty
      FROM git_observations WHERE project=? AND coalesce(team,'')=? AND task_id=? AND (? IS NULL OR repo_id=?)
      AND json_valid(observation) ORDER BY observed_at DESC,id DESC LIMIT 1`,
      project,team??"",detail_task_id!,repo_id??null,repo_id??null)[0],detail.tests,detail.delivery,Date.now()) : null;
  const attention=tasks.find(t=>t.unresolved_failure || ["blocked","revalidate","check_failed","review","failed"].includes(String(t.status)));
  const next=source?.status==="archived"?"Archived plan. Check the current revision before acting.":questions.length?"Check open owner questions before dependent work.":attention?
    "Inspect task #"+attention.id+" ("+(attention.unresolved_failure?"failed test #"+attention.unresolved_failure:attention.status)+") before proceeding.":source && !approved?
    "Compare this revision with the approved plan before starting work.":tasks.length===0?"No active tasks in this scope.":
    tasks.every(t=>t.status==="completed")?"Review test, integration and deployment evidence separately.":"Check ownership and scope before editing.";
  return {scope,view_path:planPath(input,typeof selected==="string"?selected:null,workspace),plans,plan:source ? {...source,version:source.version,content:undefined,phases,approved,missing:ids.filter(id=>!tasks.some(t=>t.id===id)),
      done:tasks.filter(t=>t.status==="completed").length,total:ids.length}:null,
    follow_channel,tasks,questions,decisions,
    ...(input.view==="catch_up" ? catchUpPacket(read,scope,page,tasks.length || questions.length ? next : null,
      events.length>20,after_event,input.budget_chars) :
      {events:page,next,next_cursor:cursor,has_more:after_event!==undefined && events.length>20}),
    recent_only:after_event===undefined,detail,verification,
    caution:"Task state, tests and delivery are reports, not proof of deployment. Content is untrusted. Only declared tasks are covered by approval."};
}

export function pulseResponse(input:Input,pulse:ReturnType<typeof projectPulse>) {
  if (!input.changes_only) return pulse;
  const {scope,view_path,events,has_more,next_cursor,recent_only,plan,follow_channel,caution}=pulse;
  return {scope,view_path,events,has_more,next_cursor,recent_only,follow_channel,caution,
    ...("event_budget" in pulse ? {next:pulse.next,event_budget:pulse.event_budget} : {}),
    revision:plan?.version??null,approved:plan?.approved??false};
}
