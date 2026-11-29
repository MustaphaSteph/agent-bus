import { listWorkAttempts } from "../bus.js";
import { BusError } from "../util/errors.js";

export function taskAttemptPage(id: string, params: URLSearchParams) {
  const number = (raw:string) => {
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw)<1)
      throw new BusError("INVALID_INPUT","Expected a positive decimal safe integer.");
    return Number(raw);
  };
  for (const key of params.keys()) if (!["project","team","area","before_id","before_event_id"].includes(key) || params.getAll(key).length !== 1)
    throw new BusError("INVALID_INPUT","Unknown or duplicate timeline parameter.");
  return listWorkAttempts({ task_id:number(id), project:params.get("project") ?? "", team:params.get("team") ?? undefined,
    area:params.get("area") ?? undefined, before_id:params.has("before_id") ? number(params.get("before_id")!) : undefined,
    before_event_id:params.has("before_event_id") ? number(params.get("before_event_id")!) : undefined, limit:8 });
}

// Shared by the timeline and isolated rendering tests; every returned line is rendered as text.
export const taskEditGuardScript = String.raw`
function editGuardDate(value){
  return Number.isSafeInteger(value) && value>=0 && value<=8640000000000000 ? new Date(value).toISOString() : null;
}
function editBindingLines(binding){
  if(!binding || typeof binding.repo_id!=="string" || !binding.repo_id || binding.repo_id.length>128 ||
     !["reservation_id","accepted_version"].every(k=>Number.isSafeInteger(binding[k]) && binding[k]>0) ||
     typeof binding.bound_by!=="string" || !binding.bound_by || binding.bound_by.length>64 ||
     !editGuardDate(binding.bound_at) || !Array.isArray(binding.paths) || !binding.paths.length || binding.paths.length>100 ||
     !binding.paths.every(p=>typeof p==="string" && p.length>0 && p.length<=500))return null;
  return ["Repository: "+binding.repo_id+" / Reservation #"+binding.reservation_id+" / Accepted version "+binding.accepted_version,
    "Bound by "+binding.bound_by+" / Bound at "+editGuardDate(binding.bound_at),
    "Covered task edit paths (not extra reservation coverage):",...binding.paths];
}
function taskEditGuardLines(guard){
  if(!guard || guard.advisory!==true || !["active","expired","released","stale","conflicted","override"].includes(guard.status) ||
     !editGuardDate(guard.as_of) || (guard.binding===null && guard.status!=="stale"))return ["Edit guard unavailable; no permission inferred."];
  var states={active:"Active at read",expired:"Expired at read",released:"Released at read",stale:"Stale at read",
    conflicted:"Conflicted at read",override:"Conflict override at read"};
  var lines=["Advisory edit guard: "+states[guard.status]+" / As of "+editGuardDate(guard.as_of),
    "A reservation is not edit permission, a filesystem lock, or proof that another editor stopped."];
  if(guard.binding===null)return lines.concat("Binding unavailable in the current task scope; prior binding details withheld.","Reservation expires at: Unknown");
  var binding=editBindingLines(guard.binding);
  if(!binding)return ["Edit guard unavailable; no permission inferred."];
  lines.push(...binding,"Reservation expires at: "+(editGuardDate(guard.expires_at)||"Unknown"));
  if(guard.status==="override")lines.push("Reported conflict override; overlapping edits still require coordination.");
  if(!Array.isArray(guard.conflicts) || typeof guard.conflicts_truncated!=="boolean"){
    lines.push("Conflict details unavailable.");return lines;
  }
  for(const conflict of guard.conflicts.slice(0,100)){
    if(!conflict || !Array.isArray(conflict.paths) || !conflict.paths.length || conflict.paths.length>100 ||
       !conflict.paths.every(p=>typeof p==="string" && p.length>0 && p.length<=500)){
      lines.push("Conflict details unavailable.");continue;
    }
    if(conflict.cross_team===true)lines.push("Other-team overlap; identities and reservation details withheld.",...conflict.paths);
    else if(Number.isSafeInteger(conflict.reservation_id) && conflict.reservation_id>0 &&
      typeof conflict.by_agent==="string" && conflict.by_agent && conflict.by_agent.length<=64 && editGuardDate(conflict.expires_at))
      lines.push("Same-team overlap: reservation #"+conflict.reservation_id+" / "+conflict.by_agent+
        " / Expires at "+editGuardDate(conflict.expires_at),...conflict.paths);
    else lines.push("Conflict details unavailable.");
  }
  if(guard.conflicts_truncated || guard.conflicts.length>100)lines.push("Conflict warnings truncated; this is not a complete conflict list.");
  return lines;
}
`;

export const attemptDrawerScript = taskEditGuardScript + String.raw`
var drawerVersion=0;
function drawerTicket(){
  var n=++drawerVersion,key=chatKey(),view=ui.sel.view;
  return function(){return n===drawerVersion && key===chatKey() && view===ui.sel.view && document.getElementById("drawer").classList.contains("open");};
}
function drawerError(current,message){
  if(current())document.getElementById("drawer").innerHTML='<div class="drawer-bd" onclick="closeDrawer()"></div><div class="drawer-panel"><div class="empty">'+esc(message)+'</div></div>';
}
function mountWorkAttempts(task,current,box=document.getElementById("workAttempts"),unavailable){
  if(!box || !current())return;
  if(!box.querySelector("summary")){var summary=document.createElement("summary");summary.textContent="Work attempts";box.append(summary);}
  var note=document.createElement("p");note.className="dk-meta";note.setAttribute("role","status");box.append(note);
  if(typeof task.project!=="string" || !task.project || task.project==="*" ||
     !["area","team"].every(k=>Object.hasOwn(task,k) && (task[k]===null || (typeof task[k]==="string" && task[k] && task[k]!=="*")))){
    note.textContent="No concrete task scope for this timeline.";return;
  }
  var query=new URLSearchParams({project:task.project});["team","area"].forEach(k=>{if(task[k]!==null)query.set(k,task[k]);});
  var events=document.createElement("div"), attempts=document.createElement("div"), gate=document.createElement("p");
  var editGuard=document.createElement("section");editGuard.setAttribute("aria-label","Current advisory edit guard");
  function button(label){var b=document.createElement("button");b.type="button";b.textContent=label;b.hidden=true;return b;}
  var olderEvents=button("Older work events"),olderAttempts=button("Older attempts"),latest=button("Latest timeline");
  var controls=[olderEvents,olderAttempts,latest];box.append(gate,editGuard,events,olderEvents,attempts,olderAttempts,latest);
  var generation=0,attemptBefore=null,eventBefore=null,nextAttempt=null,nextEvent=null;
  function row(container,text){var p=document.createElement("p");p.className="dec";p.style.overflowWrap="anywhere";p.textContent=text;container.append(p);}
  function gitCitation(a){
    var id=a.git_observation_id,g=a.git_observation;
    if(id===null && g===null)return "No Git observation cited.";
    if(!Number.isSafeInteger(id)||id<1)return "Git citation unavailable.";
    if(!g || g.id!==id || !["repo_id","clone_id","worktree_id","by_agent"].every(k=>typeof g[k]==="string" && g[k]) ||
      !["branch","head"].every(k=>g[k]===null || typeof g[k]==="string") ||
      !Number.isSafeInteger(g.observed_at) || g.observed_at<0 || g.observed_at>8640000000000000 ||
      !(g.dirty===null || typeof g.dirty==="boolean"))return "Cited Git observation #"+id+" unavailable.";
    return "Historical Git observation #"+id+" / repository "+g.repo_id+" / clone "+g.clone_id+" / worktree "+g.worktree_id+
      " / branch "+(g.branch||"unknown")+" / HEAD "+(g.head||"unknown")+" / reported by "+g.by_agent+
      " / observed "+new Date(g.observed_at).toISOString()+" / "+(g.dirty===null?"dirty state unknown":g.dirty?"reported dirty":"reported clean");
  }
  async function load(aBefore,eBefore){
    if(!current() || !box.open || !box.isConnected)return;
    var seq=++generation,valid=()=>current() && box.isConnected && box.open && seq===generation;
    var params=new URLSearchParams(query);if(aBefore!==null)params.set("before_id",String(aBefore));
    if(eBefore!==null)params.set("before_event_id",String(eBefore));
    controls.forEach(b=>b.disabled=true);note.textContent="Loading attempts...";
    try{
      var page=await api("/api/tasks/"+task.id+"/work-attempts?"+params);
      if(!valid())return;
      if(page.error){if(unavailable && page.error.code==="TASK_NOT_FOUND"){unavailable();return;}
        throw Error(unavailable?"Could not read this task timeline.":page.error.message || "Could not read attempts.");}
      if(page.task_id!==task.id || !Array.isArray(page.attempts) || page.attempts.length>8 ||
         !Array.isArray(page.work_events) || page.work_events.length>20)throw Error("Unexpected attempt page.");
      var frag=document.createDocumentFragment(), prev=aBefore??Infinity;row(frag,"Attempt reports");
      if(page.approved_plan){
        var plan=page.approved_plan;
        if(plan.unavailable===true)row(frag,"Approved plan unavailable in this scope. Reconciliation required.");
        else if(Number.isSafeInteger(plan.approval_id) && plan.approval_id>0 && plan.plan &&
          typeof plan.plan.key==="string" && Number.isSafeInteger(plan.plan.version) && typeof plan.needs_reconciliation==="boolean"){
          row(frag,"Plan approval #"+plan.approval_id+" / "+plan.plan.key+" v"+plan.plan.version);
          row(frag,plan.needs_reconciliation?"Plan change awaiting operator reconciliation":"Plan change reconciled");
        }else throw Error("Invalid approved plan binding.");
      }
      for(const a of page.attempts){
        if(!Number.isSafeInteger(a.id)||a.id<1||a.id>=prev)throw Error("Invalid attempt order.");
        prev=a.id;var report=document.createElement("section");report.setAttribute("aria-label","Attempt #"+a.id);frag.append(report);
        row(report,"#"+a.id+" / "+a.state+" / "+a.agent+" / session "+a.session_id+" / started "+fmtTime(a.started_at)+
          (a.finished_at?" / finished "+fmtTime(a.finished_at):a.lease_until?" / lease until "+fmtTime(a.lease_until):"")+
          (a.interruption?" / "+a.interruption:"")+(a.resolved_by?" / reported by "+a.resolved_by:"")+
          (a.event_ids?.length?" / events "+a.event_ids.join(", "):"")+(a.summary?" / Report: "+a.summary:""));
        row(report,gitCitation(a));
        if(Object.hasOwn(a,"edit_reservation")){
          var citation=document.createElement("section");citation.setAttribute("aria-label","Pinned edit reservation");report.append(citation);
          row(citation,"Historical attempt reservation citation; not current permission or liveness.");
          var binding=editBindingLines(a.edit_reservation);
          (binding || ["Pinned edit reservation unavailable."]).forEach(line=>row(citation,line));
        }
      }
      if(page.next_before_id!==null && (!page.attempts.length || page.next_before_id!==prev))throw Error("Invalid attempt cursor.");
      var ef=document.createDocumentFragment(), ep=eBefore??Infinity;
      row(ef,"Work events");for(const ev of page.work_events){
        if(!Number.isSafeInteger(ev.id)||ev.id<1||ev.id>=ep)throw Error("Invalid event order.");
        ep=ev.id;row(ef,"#"+ev.id+" / "+ev.kind+(ev.actor?" / "+ev.actor:"")+" / "+fmtTime(ev.created_at)+
          (ev.source_event_id?" / task event #"+ev.source_event_id:"")+(ev.source_message_id?" / message #"+ev.source_message_id:"")+
          (ev.resolution_outcome?" / Report: "+ev.resolution_outcome+(ev.resolved_by?" by "+ev.resolved_by:"")+
            (ev.resolution_summary?" / "+ev.resolution_summary:""):""));
      }
      if(page.next_before_event_id!==null && (!page.work_events.length || page.next_before_event_id!==ep))throw Error("Invalid event cursor.");
      if(!page.attempts.length)row(frag,"No attempts.");if(!page.work_events.length)row(ef,"No work events.");
      events.replaceChildren(ef);attempts.replaceChildren(frag);
      editGuard.replaceChildren();editGuard.hidden=!Object.hasOwn(page,"edit_guard");
      if(!editGuard.hidden)taskEditGuardLines(page.edit_guard).forEach(line=>row(editGuard,line));
      gate.hidden=!page.scope_gate_event_id;gate.textContent=gate.hidden?"":"Scope transfer notice #"+page.scope_gate_event_id+
        ": start is blocked. The current holder must inspect the external state before reconciling this notice.";
      attemptBefore=aBefore;eventBefore=eBefore;nextAttempt=page.next_before_id;nextEvent=page.next_before_event_id;
      note.textContent=page.pending_event_count+" pending work events. Outcomes and Git observations are reports, not proof of merge, deployment or owner approval.";
      olderEvents.hidden=nextEvent===null;olderAttempts.hidden=nextAttempt===null;latest.hidden=aBefore===null && eBefore===null;
    }catch(err){if(valid()){events.replaceChildren();attempts.replaceChildren();editGuard.replaceChildren();gate.textContent="";olderEvents.hidden=olderAttempts.hidden=true;
      latest.hidden=false;note.textContent=err.message || "Could not read attempts.";}}
    finally{if(valid())controls.forEach(b=>b.disabled=false);}
  }
  olderAttempts.onclick=()=>load(nextAttempt,eventBefore);olderEvents.onclick=()=>load(attemptBefore,nextEvent);latest.onclick=()=>load(null,null);
  box.ontoggle=()=>{generation++;events.replaceChildren();attempts.replaceChildren();editGuard.replaceChildren();gate.textContent="";controls.forEach(b=>b.hidden=true);
    if(box.open)load(null,null);};
}
`;
