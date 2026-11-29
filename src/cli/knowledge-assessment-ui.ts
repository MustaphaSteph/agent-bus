import * as bus from "../bus.js";
import { LOCAL_GOAL_OPERATOR } from "../core/goal-status.js";
import { BusError } from "../util/errors.js";
import { randomUUID } from "node:crypto";

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]!);
const note = (text: string) => `<p class="ctx-note">${esc(text)}</p>`;
const date = (at: number) => new Date(at).toISOString();
const verdicts = ["supported","disputed","stale","inconclusive"];
const methods = ["source_inspection","test_execution","review","provider_observation","other"];
const sources = ["commit","task","review","test","message","user","agent","document","url","other"];
type Target = {project:string;team?:string;repo_id?:string;key:string;knowledge_version:number};
type Subject = {project:string;team:string|null;repo_id:string|null;key:string;version:number;assessment_summary?:unknown};

export function assessmentSummaryHtml(raw: unknown, version: number): string {
  if (raw == null) return note("No assessments recorded for this revision.");
  const s = raw as Record<string, unknown>;
  if (!s || s.knowledge_version !== version || s.verification !== "reported_only" ||
      !["current_reports",...verdicts].every(k => Number.isSafeInteger(s[k]) && Number(s[k]) >= 0))
    return note("Assessment summary unavailable for this revision.");
  return `<p class="ctx-note ctx-assessment-summary">Reported assessments of v${esc(version)}:
    ${verdicts.map(v => `${esc(v)} ${esc(s[v])}`).join(" / ")}. Not verified truth or procedure approval.</p>`;
}
function paramsFor(item: Subject): URLSearchParams {
  return new URLSearchParams({project:item.project,...(item.team===null?{}:{team:item.team}),
    ...(item.repo_id===null?{}:{repo_id:item.repo_id}),key:item.key,knowledge_version:String(item.version)});
}
export function knowledgeAssessmentPanel(item: Subject): string {
  const id = "ka-" + randomUUID();
  return `<section class="ctx-assessments" data-assessment-scope="${esc(paramsFor(item))}" aria-label="Revision assessments">
    <h3>Assessments of knowledge v${esc(item.version)}</h3><div data-ka-summary>${assessmentSummaryHtml(item.assessment_summary,item.version)}</div>
    <div class="ctx-actions"><button type="button" data-assessment-load aria-controls="${id}">Load assessments</button>
    <button type="button" data-assessment-form>Assess this revision</button></div>
    <div id="${id}" class="ctx-assessment-body" aria-live="polite"></div></section>`;
}
function parseParams(url: URL, form = false, changes = false): Record<string, unknown> {
  const allowed = changes ? ["project","team","repo_id","key","knowledge_version","after_cursor","limit","budget_chars"] :
    ["project","team","repo_id","key","knowledge_version",...(form?[]:["history","before_id","assessment_id","limit","budget_chars"])];
  const raw: Record<string,unknown> = Object.create(null);
  for (const [key,value] of url.searchParams) {
    if (!allowed.includes(key) || Object.hasOwn(raw,key) || !value) throw new BusError("INVALID_INPUT","Invalid assessment parameters.");
    if (["knowledge_version","before_id","assessment_id","after_cursor","limit","budget_chars"].includes(key)) {
      if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value))) throw new BusError("INVALID_INPUT","Invalid assessment number.");
      raw[key] = Number(value);
    } else if (key === "history") {
      if (value !== "true" && value !== "false") throw new BusError("INVALID_INPUT","Invalid history selection.");
      raw[key] = value === "true";
    } else raw[key]=value;
  }
  return raw;
}
function targetOf(input: Record<string,unknown>): Target {
  return {project:input.project as string,...(input.team===undefined?{}:{team:input.team as string}),
    ...(input.repo_id===undefined?{}:{repo_id:input.repo_id as string}),key:input.key as string,knowledge_version:input.knowledge_version as number};
}
function citations(refs: {source:string;ref:string;label?:string}[]): string {
  return `<ul class="ctx-evidence">${refs.map(ref=>{
    let href:string|undefined;
    try {const u=new URL(ref.ref);if(["http:","https:"].includes(u.protocol)&&!u.username&&!u.password)href=u.href;}catch{}
    return `<li>${esc(ref.source)}: ${href?`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(ref.label??ref.ref)}</a>`:esc(ref.label??ref.ref)}
      ${ref.label?`<span class="ctx-meta">${esc(ref.ref)}</span>`:""}</li>`;
  }).join("")}</ul>`;
}
export function assessmentReadPage(url: URL, operator = false) {
  const input=parseParams(url,operator);
  const page=bus.listKnowledgeAssessments({limit:10,...input,...(operator?{by_agent:LOCAL_GOAL_OPERATOR}:{})});
  const target=targetOf(input);
  const records=page.assessments.map(r=>{
    if(r.project!==target.project || r.team!==(target.team??null) || r.repo_id!==(target.repo_id??null) ||
      r.key!==target.key || r.knowledge_version!==target.knowledge_version)throw new BusError("INVALID_INPUT","Assessment target mismatch.");
    return `<article class="ctx-entry"><h4>${esc(r.verdict)} / assessment v${esc(r.assessment_version)}</h4>
      <p class="ctx-meta">${esc(r.by_agent)} / ${esc(r.origin)} / ${esc(r.method)} / knowledge v${esc(r.knowledge_version)}</p>
      <p class="ctx-summary">${esc(r.summary)}</p><p class="ctx-meta">Observed ${esc(date(r.observed_at))} / Recorded ${esc(date(r.recorded_at))}</p>
      ${citations(r.evidence)}</article>`;
  }).join("");
  const p=new URLSearchParams(url.searchParams);
  let more="";
  if(page.required_chars){
    p.set("budget_chars",String(page.required_chars));
    more=`<button type="button" class="ctx-link" data-assessment-page="${esc(p)}">Load next report (${esc(page.required_chars)} characters)</button>`;
  }else if(page.has_more && page.next_cursor!==null){
    p.set("before_id",String(page.next_cursor));
    more=`<button type="button" class="ctx-link" data-assessment-page="${esc(p)}">Older assessments</button>`;
  }
  const current=new URLSearchParams(url.searchParams);["before_id","assessment_id","budget_chars","history"].forEach(k=>current.delete(k));
  const history=new URLSearchParams(current);history.set("history","true");
  return {target,writer_version:page.writer_version,summary_html:assessmentSummaryHtml(page.assessment_summary,target.knowledge_version),html:
    note("Reported evidence, not verified truth, provider verification, or procedure/release approval.")+
    `<div class="ctx-actions"><button type="button" data-assessment-page="${esc(current)}" aria-pressed="${!input.history&&!input.assessment_id}">Current reports</button>
    <button type="button" data-assessment-page="${esc(history)}" aria-pressed="${!!input.history&&!input.assessment_id}">Assessment history</button></div>`+
    note(input.assessment_id?"Selected historical assessment, not necessarily the writer's current report.":input.history?"Immutable assessment history for this knowledge revision.":"Latest assessment per writer for this knowledge revision.")+
    (records||note(page.required_chars?"Next report exceeds this page budget.":"No assessments on this page."))+more};
}
export function assessmentFormPage(url: URL) {
  const page=assessmentReadPage(url,true);
  const options=(values:string[])=>values.map(v=>`<option value="${esc(v)}">${esc(v.replaceAll("_"," "))}</option>`).join("");
  const row=`<div class="ctx-ref"><label>Evidence source<select name="source" aria-label="Evidence source">${options(sources)}</select></label><label>Reference<input name="ref" maxlength="512" required></label>
    <label>Label<input name="label" maxlength="120"></label><button type="button" data-ka-remove aria-label="Remove evidence" title="Remove evidence">&times;</button></div>`;
  return {...page,observed_at:Date.now(),request_id:randomUUID(),html:
    `<form class="ctx-goal-editor ctx-assessment-form"><h4>Assess knowledge v${esc(page.target.knowledge_version)}</h4>
    ${note("Local operator, not authenticated human identity. This assessment does not approve a procedure or release.")}
    <p class="ctx-meta">Assessment stream version: <span data-ka-version>${esc(page.writer_version)}</span></p>
    <label>Verdict<select name="verdict" aria-label="Verdict">${options(verdicts)}</select></label><label>Method<select name="method" aria-label="Method">${options(methods)}</select></label>
    <label>Summary<textarea name="summary" maxlength="480" required rows="3"></textarea></label>
    <label>Observed time (local)<input name="observed" type="datetime-local" step="0.001" required></label>
    <div data-ka-evidence>${row}</div><button type="button" data-ka-add>Add evidence</button>
    <div class="ctx-actions"><button type="submit">Record assessment</button><button type="button" data-ka-cancel>Cancel</button>
    <button type="button" data-ka-refresh hidden>Review current assessment</button><button type="button" data-ka-use hidden>Use refreshed version</button></div>
    <p data-ka-notice role="status"></p><div data-ka-latest></div><template data-ka-template>${row}</template></form>`};
}

export function assessmentChangesPage(url: URL) {
  const input=parseParams(url,false,true);
  const page=bus.knowledgeAssessmentChanges(input);
  const rows=page.items; // Compact event headers, never full assessment evidence.
  const next=new URLSearchParams(url.searchParams);
  if(page.required_chars)next.set("budget_chars",String(page.required_chars));
  else next.set("after_cursor",String(page.next_cursor));
  return {html:note("Assessment changes are historical events, not current verdicts. Open the cited knowledge revision to inspect its reports.")+
    rows.map(r=>`<article class="ctx-entry"><h3><button type="button" class="ctx-link" data-knowledge-key="${esc(r.key)}" data-repo="${esc(r.repo_id??"")}" data-version="${esc(r.knowledge_version)}" data-assessment-id="${esc(r.id)}">${esc(r.key)} / knowledge v${esc(r.knowledge_version)}</button></h3>
      <p class="ctx-meta">${esc(r.verdict)} / ${esc(r.method)} / ${esc(r.by_agent)} / ${esc(r.origin)} / assessment v${esc(r.assessment_version)}</p>
      <p class="ctx-summary">${esc(r.summary_preview)}</p><p class="ctx-meta">${r.historical?"Historical knowledge revision / ":""}${esc(r.evidence_count)} citations / Recorded ${esc(date(r.recorded_at))}</p></article>`).join("")+
    (!rows.length?note(page.required_chars?"Next event exceeds the page budget.":"No further assessment changes."):"")+
    (page.required_chars || page.has_more && rows.length?`<button type="button" class="ctx-link" data-assessment-changes-page="${esc(next)}">${page.required_chars?"Load next event ("+esc(page.required_chars)+" characters)":"Next assessment changes"}</button>`:"")};
}

export const assessmentClientScript = String.raw`
function kaCurrent(panel,seq,request,key){return panel.isConnected&&panel.kaSeq===seq&&contextUi.request===request&&contextUi.key===key&&ui.sel.view==='knowledge';}
function kaSummary(panel,result){panel.querySelector('[data-ka-summary]').innerHTML=result.summary_html;}
function kaAction(button){
  var panel=button.closest('.ctx-assessments'),body=panel.querySelector('.ctx-assessment-body');
  if(panel.kaDraft&&!confirm('Discard this assessment draft?'))return;
  panel.kaDraft=null;
  var seq=panel.kaSeq=(panel.kaSeq||0)+1,request=contextUi.request,key=contextUi.key;
  var current=()=>kaCurrent(panel,seq,request,key),form=button.hasAttribute('data-assessment-form');
  var p=button.dataset.assessmentPage||panel.dataset.assessmentScope;
  body.textContent=form?'Loading operator form...':'Loading assessments...';
  fetch('/api/context/'+(form?'assessment-form':'assessments')+'?'+p,{cache:'no-store',headers:form?{'x-agent-bus-ui':'read'}:{}})
    .then(r=>r.json()).then(result=>{
      if(!current())return;if(result.error)throw Error(result.error.message);kaSummary(panel,result);body.innerHTML=result.html;
      if(form)kaInstall(panel,result,current);else panel.kaDraft=null;
    }).catch(error=>{if(current())body.textContent=error.message||'Could not read assessments.';});
}
function kaInstall(panel,result,current){
  var form=panel.querySelector('.ctx-assessment-form'),notice=form.querySelector('[data-ka-notice]');
  var draft={target:result.target,expected:result.writer_version,requestId:result.request_id,token:result.write_token,busy:false,conflict:false,payload:null};panel.kaDraft=draft;
  var local=new Date(result.observed_at);form.elements.observed.value=new Date(local.getTime()-local.getTimezoneOffset()*60000).toISOString().slice(0,-1);
  function alive(){return current()&&panel.kaDraft===draft&&form.isConnected;}
  function controls(){form.querySelectorAll('input,select,textarea,button').forEach(b=>b.disabled=draft.busy);form.querySelector('[type=submit]').disabled=draft.busy||draft.conflict;}
  form.addEventListener('input',()=>{draft.payload=null;draft.requestId=crypto.randomUUID();});
  form.onclick=async function(ev){
    var b=ev.target.closest('button');if(!b||!alive()||draft.busy)return;
    if(b.hasAttribute('data-ka-cancel')){panel.kaSeq++;panel.kaDraft=null;panel.querySelector('.ctx-assessment-body').replaceChildren();return;}
    if(b.hasAttribute('data-ka-add')){var refs=form.querySelector('[data-ka-evidence]');if(refs.children.length<8)refs.append(form.querySelector('template').content.cloneNode(true));draft.payload=null;draft.requestId=crypto.randomUUID();}
    if(b.hasAttribute('data-ka-remove')){b.closest('.ctx-ref').remove();draft.payload=null;draft.requestId=crypto.randomUUID();}
    if(b.hasAttribute('data-ka-refresh')){
      draft.latest=null;form.querySelector('[data-ka-use]').hidden=true;
      draft.busy=true;controls();notice.setAttribute('role','status');notice.textContent='Reading current assessment...';
      try{
        var latest=await fetch('/api/context/assessment-form?'+panel.dataset.assessmentScope,{cache:'no-store',headers:{'x-agent-bus-ui':'read'}}).then(r=>r.json());
        if(!alive())return;if(latest.error)throw Error(latest.error.message);kaSummary(panel,latest);
        draft.latest=latest;form.querySelector('[data-ka-latest]').textContent='Current operator assessment stream version: '+latest.writer_version+'. Your draft still targets knowledge v'+draft.target.knowledge_version+'.';
        var read=await fetch('/api/context/assessments?'+panel.dataset.assessmentScope,{cache:'no-store'}).then(r=>r.json());
        if(!alive())return;if(read.error)throw Error(read.error.message);kaSummary(panel,read);
        form.querySelector('[data-ka-latest]').insertAdjacentHTML('beforeend',read.html);form.querySelector('[data-ka-use]').hidden=false;
        notice.textContent='Review the reports before using the refreshed version. Nothing has been submitted.';
      }catch(error){if(alive())notice.textContent=error.message;}finally{if(alive()){draft.busy=false;controls();}}
    }
    if(b.hasAttribute('data-ka-use')&&draft.latest){
      draft.expected=draft.latest.writer_version;draft.token=draft.latest.write_token;draft.conflict=false;draft.payload=null;draft.requestId=crypto.randomUUID();
      form.querySelector('[data-ka-version]').textContent=draft.expected;form.querySelector('[data-ka-use]').hidden=true;
      form.querySelector('[data-ka-refresh]').hidden=true;notice.setAttribute('role','status');notice.textContent='Refreshed version selected. Review and submit explicitly.';controls();
    }
  };
  form.onsubmit=async function(ev){
    ev.preventDefault();if(!alive()||draft.busy||draft.conflict||!form.reportValidity())return;
    var refs=Array.from(form.querySelector('[data-ka-evidence]').children).map(row=>({source:row.querySelector('[name=source]').value,ref:row.querySelector('[name=ref]').value,...(row.querySelector('[name=label]').value?{label:row.querySelector('[name=label]').value}:{})}));
    if(form.elements.verdict.value!=='inconclusive'&&!refs.length){notice.textContent='This verdict requires a citation.';return;}
    var body=draft.payload||(draft.payload=Object.assign({},draft.target,{request_id:draft.requestId,expected_version:draft.expected,
      verdict:form.elements.verdict.value,method:form.elements.method.value,summary:form.elements.summary.value.trim(),evidence:refs,observed_at:new Date(form.elements.observed.value).getTime()}));
    draft.busy=true;controls();notice.textContent='Recording assessment...';
    try{
      var saved=await fetch('/api/context/assessment-write',{method:'POST',cache:'no-store',headers:{'content-type':'application/json','x-agent-bus-ui':draft.token},body:JSON.stringify(body)})
        .then(async r=>{var data=await r.json();if(!r.ok||data.error){var error=Error(data.error?.message||'Could not record assessment.');error.status=r.status;throw error;}return data;});
      if(!alive())return;panel.kaDraft=null;
      contextDetail({knowledgeKey:draft.target.key,repo:draft.target.repo_id||'',version:draft.target.knowledge_version});
    }catch(error){
      if(!alive())return;draft.conflict=error.status===409;notice.textContent=draft.conflict?'Assessment conflict. Your draft is preserved. Review the current assessment before retrying.':error.message;
      notice.setAttribute('role','alert');form.querySelector('[data-ka-refresh]').hidden=!draft.conflict;
      if(error.status===403){panel.kaDraft=null;panel.querySelector('.ctx-assessment-body').textContent='Operator access unavailable. Reopen the form.';}
    }finally{if(alive()){draft.busy=false;controls();}}
  };
}
`;
