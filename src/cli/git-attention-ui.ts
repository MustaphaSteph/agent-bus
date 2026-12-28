import * as bus from "../bus.js";
import { ReadEditReservations } from "../core/edit-reservations.js";
import { WorkAttemptRead } from "../core/work-attempt.js";
import { parseProjectInput } from "../core/project-context.js";
import { BusError } from "../util/errors.js";
import { randomUUID } from "node:crypto";
import type { GitAttentionResult } from "../core/git-attention.js";

const esc=(value:unknown)=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);
const note=(text:string)=>`<p class="ctx-note">${esc(text)}</p>`;
const field=(label:string,value:unknown)=>`<dt>${esc(label)}</dt><dd>${esc(value??"Unknown")}</dd>`;
const date=(at:number|null)=>at===null||!Number.isSafeInteger(at)||at<0||at>8640000000000000?"Unknown":new Date(at).toISOString();
const reasons:Record<string,string>={
  report_unreadable:"Source report cannot be read safely; its state is unknown.",
  stale_observation:"Observation was stale at this read; current state is unknown.",
  dirty_snapshot:"Snapshot reported local changes; commit evidence does not cover all worktree contents.",
  incomplete_snapshot:"Snapshot coverage is incomplete or inconsistent.",
  detached_head:"Snapshot reported a detached HEAD.",
  upstream_unknown:"Cached upstream evidence is unavailable.",
  ahead_of_cached_upstream:"Ahead of the cached upstream snapshot; this does not mean unpublished.",
  target_evidence_unknown:"Evidence for the selected target is unknown.",
  task_link_unavailable:"Linked task is unavailable in this scope.",
  expired_reservation:"Reservation expired; not proof of abandonment or permission to edit. Fresh acquisition is needed, not renewal.",
  finished_revision_missing:"Latest attempt has no usable cited finish revision. No later report or start observation is substituted.",
  legacy_finish_unproven:"Legacy task report; not evidence of the revision at attempt finish.",
  integration_unreported:"No integration report for this source revision and target; integration is unknown.",
  integration_failed:"Latest integration report says failed; an older success is not current evidence.",
  integration_unknown:"Latest integration report says unknown.",
};
const bases:Record<string,string>={latest_worktree:"Latest reported worktree observation",reservation:"Reservation record",
  latest_attempt_finish:"Latest attempt's cited finish observation",legacy_task_report:"Legacy task report, not a finish citation",missing:"Finish source unavailable"};
const sections:Record<string,string>={worktrees:"Worktrees",expired_reservations:"Expired reservations",completed_tasks:"Tasks recorded completed"};
function parseQuery(params:URLSearchParams,allowed:string[],numbers:string[]=[]):Record<string,unknown>{
  const input:Record<string,unknown>=Object.create(null);
  for(const [key,value] of params){
    if(!allowed.includes(key)||Object.hasOwn(input,key)||!value)throw new BusError("INVALID_INPUT","Unknown, empty or duplicate recovery filter.");
    if(numbers.includes(key)){
      if(!/^[1-9][0-9]*$/.test(value)||!Number.isSafeInteger(Number(value)))throw new BusError("INVALID_INPUT","Invalid recovery number.");
      input[key]=Number(value);
    }else input[key]=value;
  }
  return input;
}
function inspect(label:string,path:string,input:Record<string,unknown>):string{
  const id="recovery-"+randomUUID();
  const params=new URLSearchParams(Object.entries(input).filter(([,v])=>v!==null&&v!==undefined).map(([k,v])=>[k,String(v)]));
  return `<div><button type="button" class="ctx-link" data-recovery-inspect="${esc(path)}" data-recovery-params="${esc(params)}" aria-expanded="false" aria-controls="${id}">${esc(label)}</button>
    <section id="${id}" aria-label="${esc(label)}" hidden></section></div>`;
}
export function gitAttentionPage(url:URL):{html:string}{
  const input=parseQuery(url.searchParams,["project","team","repo_id","target_ref","section","stale_after_ms","limit","budget_chars","before_cursor"],
    ["stale_after_ms","limit","budget_chars"]);
  const page=bus.gitAttention(input);
  if(page.project!==input.project||page.team!==(input.team??null)||page.repo_id!==input.repo_id||page.target_ref!==input.target_ref||
    page.section!==(input.section??"worktrees")||page.provenance!=="reported_only")throw new BusError("INVALID_INPUT","Recovery scope mismatch.");
  return {html:renderGitAttention(page,url.searchParams)};
}

function recoverySummary(item: GitAttentionResult["items"][number]): string {
  const { observation: obs, delivery, task } = item;
  const flags: string[] = [];
  if (item.kind === "expired_reservation") flags.push("Reservation expired");
  if (item.source_basis === "legacy_task_report" || item.source_basis === "missing") flags.push("Finish not proven");
  if (obs?.unreadable || !obs?.head) flags.push("HEAD unknown");
  else if (obs.stale !== false) flags.push(obs.stale ? "Stale at read" : "Age unknown");
  if (item.reasons.includes("incomplete_snapshot")) flags.push("Partial snapshot");
  if (obs?.dirty) flags.push("Uncommitted changes");
  if (delivery.pushed?.outcome === "failed") flags.push("Push failed");
  if (delivery.integrated?.outcome === "failed") flags.push("Integration failed");
  const subject = [task && "Task #" + task.id, task?.holder, obs?.branch, obs?.head?.slice(0, 8)].filter(Boolean);
  return `<div class="git-report-strip" hidden>
    <strong>${esc(subject.join(" / ") || "No linked checkout")}</strong>
    ${flags.map(flag => `<span>${esc(flag)}</span>`).join("")}
    <small>Reported: push ${esc(delivery.pushed?.outcome ?? "unknown")} / integration ${esc(delivery.integrated?.outcome ?? "unknown")}</small>
  </div>`;
}

export function renderGitAttention(page:GitAttentionResult,params:URLSearchParams):string{
  const scope={project:page.project,team:page.team,repo_id:page.repo_id};
  const rows=page.items.map(item=>{
    const obs=item.observation,task=item.task,reservation=item.reservation,attempt=item.attempt;
    const delivery=(["pushed","integrated"] as const).map(stage=>{
      const p=item.delivery[stage];
      return `<div><h4>${stage==="pushed"?"Push report":"Integration report"}</h4>${p?`<dl class="ctx-fields">${field("Reported outcome",p.outcome)}
        ${field("Report / version",`#${p.id} / v${p.version}`)}${field("Source observation",`#${p.observation_id}`)}${field("Observed",date(p.observed_at))}
        ${field("Result revision",p.result_revision)}${field("Integration method",p.integration_method)}</dl>`:note("Unknown: no matching report.")}</div>`;
    }).join("");
    const actions=[obs?.clone_id&&obs.worktree_id?inspect("Inspect worktree","git",{...scope,clone_id:obs.clone_id,worktree_id:obs.worktree_id}):"",
      task?inspect("Inspect task and attempts","git-attention-task",{project:page.project,team:page.team,area:task.area,task_id:task.id}):"",
      obs?.head&&/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(obs.head)?inspect("Inspect delivery evidence","git-delivery",{...scope,revision:obs.head,target_ref:page.target_ref}):"",
      reservation?inspect("Inspect reservation","git-attention-reservation",{...scope,reservation_id:reservation.id}):""].join("");
    const suggestions=item.next_steps.filter(s=>["refresh_observation","contact_reporter","request_recovery_review"].includes(s)).map(s=>
      s==="refresh_observation"?"Fresh observation suggested through the normal collector workflow.":s==="contact_reporter"?"Contact the reporter before intervening.":"A recovery review request requires explicit human or agent submission.");
    return `<article class="ctx-entry ctx-recovery-item"><h3>${esc(item.kind==="worktree"?"Worktree observation":item.kind==="completed_task"?"Task recorded completed":"Expired reservation")} #${esc(item.id)}</h3>
      ${recoverySummary(item)}
      ${note(bases[item.source_basis]??"Source basis unknown")}
      <ul class="ctx-summary">${item.reasons.length?item.reasons.map(r=>`<li>${esc(reasons[r]??"Additional concern unavailable; inspect the source.")}</li>`).join(""):
        "<li>No listed concerns in this snapshot; not clearance.</li>"}</ul>
      ${obs?`<dl class="ctx-fields">${field("Worktree",obs.worktree_id)}${field("Branch",obs.branch)}${field("Source HEAD",obs.head)}</dl>
        <details><summary>Observation #${esc(obs.id)} / Snapshot and target</summary>
        <dl class="ctx-fields">${field("Clone",obs.clone_id)}${field("Reporter (not verified owner)",obs.reporter)}
        ${field("Observed",date(obs.observed_at))}${field("Freshness at read",obs.unreadable?"Unreadable / unknown":obs.stale===null?"Unknown":obs.stale?"Stale / current state unknown":"Within freshness window / not live verification")}
        ${field("Dirty snapshot",obs.dirty===null?"Unknown":obs.dirty?"Reported dirty":"Reported clean")}
        ${field("Cached upstream",obs.upstream)}${field("Cached upstream SHA",obs.upstream_sha)}${field("Ahead / behind cached upstream",`${obs.ahead??"Unknown"} / ${obs.behind??"Unknown"}`)}
        ${field("Snapshot target",obs.snapshot_target_ref)}${field("Target SHA",obs.target_matches?obs.target_sha:null)}
        ${field("Cached selected target contains HEAD",!obs.target_matches||obs.target_contains_head===null?"Unknown":obs.target_contains_head?"Reported yes / not integration proof":"Reported no")}</dl></details>`:note("Observation unavailable; no revision inferred.")}
      ${task?`<dl class="ctx-fields">${field("Task",`#${task.id}`)}${field("Stored task state",task.state)}${field("Task area",task.area??"No area")}${field("Task holder (not filesystem owner)",task.holder)}</dl>`:""}
      ${attempt?`<dl class="ctx-fields">${field("Latest attempt",`#${attempt.id}`)}${field("Reported attempt state",attempt.state)}${field("Finished",date(attempt.finished_at))}</dl>`:""}
      ${reservation?`<dl class="ctx-fields">${field("Reservation / version",`#${reservation.id} / v${reservation.version}`)}${field("Reservation holder",reservation.holder)}${field("Expired at",date(reservation.expires_at))}${field("Reported path count",reservation.path_count)}</dl>`:""}
      ${obs||item.kind==="completed_task"?`<details><summary>Push: ${esc(item.delivery.pushed?.outcome??"unknown")} / Integration: ${esc(item.delivery.integrated?.outcome??"unknown")} (reported)</summary>${delivery}</details>`:""}
      <div class="ctx-recovery-inspects">${actions}</div>${suggestions.map(note).join("")}</article>`;
  }).join("");
  const next=new URLSearchParams(params);
  if(page.next_cursor!==null)next.set("before_cursor",page.next_cursor);
  if(page.required_chars)next.set("budget_chars",String(page.required_chars));
  const more=page.required_chars||page.has_more&&page.next_cursor!==null;
  return `<section aria-label="Recovery review"><h2 class="ctx-section">Recovery review / ${esc(sections[page.section])}</h2>
    ${note("Caller-reported records only. Inventory is incomplete. This is a live paged database read, not a live filesystem or remote scan; it proves neither completion, ownership, integration, absence of reverts, nor deployment.")}
    ${note(`Repository: ${page.repo_id} / Target: ${page.target_ref} / ${page.project} / ${page.team??"Unteamed"} / Read at ${date(page.as_of)}`)}
    ${note(`Candidates inspected on this page: ${page.scanned} (at most 64). Live windows may overlap; not a unique total. Freshness window: ${page.stale_after_ms} ms.`)}
    ${rows||note(page.required_chars?"Next record exceeds this page budget. Its cursor has not been skipped.":page.has_more?"No qualifying records in this candidate window. Continue review; this is not clearance.":"No matching records at this read. Inventory is incomplete; not clearance.")}
    ${note(`${page.used_chars}/${page.budget_chars} payload characters. Pages can change as reports arrive; Apply refreshes from the beginning.`)}
    ${more?`<button type="button" class="ctx-link" data-recovery-page="${esc(next)}">${page.required_chars?`Load next record (${esc(page.required_chars)} characters)`:"Continue recovery review"}</button>`:""}</section>`;
}

export function gitAttentionTaskPage(url:URL):{html:string}{
  const raw=parseQuery(url.searchParams,["project","team","area","task_id"],["task_id"]);
  const input=parseProjectInput(WorkAttemptRead,raw);
  let task;
  try{task=bus.getTask(input.task_id);}catch{return {html:note("Task unavailable in this scope.")};}
  if(task.project!==input.project||task.team!==(input.team??null)||task.area!==(input.area??null))return {html:note("Task unavailable in this scope.")};
  const target={id:task.id,project:task.project,team:task.team,area:task.area};
  return {html:`<h4>Task #${esc(task.id)} / ${esc(task.title)}</h4><dl class="ctx-fields">${field("Stored task state",task.state)}${field("Phase",task.phase)}${field("Current holder",task.claimed_by)}</dl>
    ${note("Current task record, not verification of completion. Attempt reports are separate historical evidence.")}
    <details data-recovery-attempts="${esc(JSON.stringify(target))}"><summary>Work attempts</summary></details>`};
}

export function gitAttentionReservationPage(url:URL):{html:string}{
  const raw=parseQuery(url.searchParams,["project","team","repo_id","reservation_id"],["reservation_id"]);
  const id=raw.reservation_id;if(typeof id!=="number"||id>=Number.MAX_SAFE_INTEGER)throw new BusError("INVALID_INPUT","Invalid reservation ID.");
  delete raw.reservation_id;
  const input=parseProjectInput(ReadEditReservations,{...raw,state:"all",before_id:id+1,limit:1});
  const page=bus.listEditReservations(input),row=page.items[0];
  if(!row||row.id!==id||row.project!==input.project||row.team!==(input.team??null)||row.repo_id!==input.repo_id)return {html:note("Reservation unavailable in this scope.")};
  return {html:`<h4>Reservation #${esc(row.id)}</h4>${note("Advisory only. Expiry is not abandonment or permission to edit. Expired reservations require fresh acquisition, not renewal.")}
    <dl class="ctx-fields">${field("State at read",row.state)}${field("Read at",date(page.as_of))}${field("Expires at",date(row.expires_at))}${field("Holder",row.by_agent)}${field("Version",row.version)}</dl>
    <ul class="ctx-summary">${row.paths.map(p=>`<li>${esc(p)}</li>`).join("")}</ul>`};
}

export const gitAttentionClientScript=String.raw`
function recoveryLoad(params){
  var pending=contextFetch('git-attention',params),request=contextUi.request,key=contextUi.key;
  return pending.then(function(loaded){
    if(loaded||request!==contextUi.request||key!==contextUi.key||ui.sel.view!=='git')return;
    var box=document.getElementById('ctxResults'),retry=document.createElement('button'),note=document.createElement('p');
    retry.type='button';retry.className='ctx-link';retry.dataset.recoveryPage=params.toString();retry.textContent='Retry recovery page';
    note.className='ctx-note';note.textContent='No clearance inferred. Retry this page, or Apply to refresh from the beginning.';box.append(note,retry);
  });
}
function recoveryInspect(button){
  var node=document.getElementById(button.getAttribute('aria-controls')),open=button.getAttribute('aria-expanded')!=='true';
  button.setAttribute('aria-expanded',String(open));node.hidden=!open;
  if(!open){node.recoveryRead=null;node.replaceChildren();return;}
  var ticket={},request=contextUi.request,key=contextUi.key;node.recoveryRead=ticket;
  var current=()=>node.isConnected&&!node.hidden&&node.recoveryRead===ticket&&request===contextUi.request&&key===contextUi.key&&ui.sel.view==='git';
  node.textContent='Loading inspection...';
  api('/api/context/'+button.dataset.recoveryInspect+'?'+button.dataset.recoveryParams).then(function(result){
    if(!current())return;if(result.error)throw Error(result.error.message);node.innerHTML=result.html;
    node.querySelectorAll('[data-git-age]').forEach(function(status){status.dataset.gitClock=String(performance.now());});
    node.querySelectorAll('[data-recovery-attempts]').forEach(function(box){mountWorkAttempts(JSON.parse(box.dataset.recoveryAttempts),current,box,
      ()=>{node.textContent='Task unavailable in this scope.';});});
  }).catch(function(error){if(current())node.textContent='Inspection unavailable: '+error.message;});
}
`;
