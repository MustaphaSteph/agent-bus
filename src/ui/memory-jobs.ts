// The host decides whether an operator may review a proposal; GET is always read-only.
import { parseMemoryProposal } from "../core/memory-proposal.js";
import { buildMemoryLesson, publicationKey } from "../core/memory-publication.js";
type Read = (op: "memory_jobs" | "memory_job_get", input: Record<string, unknown>) => unknown;
type Row = Record<string, unknown>;
const record = (v: unknown): Row => typeof v === "object" && v !== null && !Array.isArray(v) ? v as Row : {};
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const style = `
:root{color-scheme:light dark;font:15px/1.55 system-ui,sans-serif;--bg:#f7f9fb;--text:#18212a;--muted:#596774;--panel:#fff;--line:#d6dfe6;--accent:#007885}
@media(prefers-color-scheme:dark){:root{--bg:#090d12;--text:#ecf1f5;--muted:#a3afbd;--panel:#111820;--line:#293541;--accent:#3edccb}}
*{box-sizing:border-box;overflow-wrap:anywhere}body{margin:0;background:var(--bg);color:var(--text)}main{max-width:62rem;margin:auto;padding:1.5rem}
a{color:var(--accent);text-underline-offset:3px}nav{border-bottom:1px solid var(--line);padding-block:.6rem 1rem}
h1{font-size:1.65rem;margin:1rem 0 .3rem}h2{font-size:1.15rem}h1+p,li div,dt,label{color:var(--muted)}
form{display:flex;align-items:end;flex-wrap:wrap;gap:.75rem;padding-block:1rem;border-bottom:1px solid var(--line)}
label{display:grid;gap:.3rem;flex:1 1 9rem;font-size:.85rem;font-weight:550}
label,input,button,select{min-width:0}input,select,button{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:6px;font:inherit;min-height:40px;padding:.45rem .65rem}
button{cursor:pointer;font-weight:600;color:var(--bg);background:var(--accent);border-color:var(--accent)}
button[value=dismiss]{color:var(--text);background:transparent;border-color:var(--line)}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
ul{list-style:none;padding:0}li,article{border-bottom:1px solid var(--line);padding:1rem 0}li a{font-weight:600}li div,dt{font-size:.9rem}dd{margin:0 0 .8rem;max-width:78ch}
@media(max-width:480px){main{padding:1rem}label{flex-basis:45%}button{min-height:44px}}`;
const page = (body:string,back:string,scopeName:string,status=200) => ({status,html:'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Memory proposals | Agent Bus</title><style>'+style+'</style><link rel="stylesheet" href="/ui-kit.css"><script defer src="/ui-kit.js"></script></head><body><main><nav><a href="'+esc(back)+'">Back to workspace</a></nav><h1>Memory proposals</h1>'+ (scopeName?'<p>'+esc(scopeName)+'</p>':'')+body+'</main></body></html>'});
const labels = {project:"Project",team:"Team",area:"Area"} as const;
const states=["pending","claimed","proposed"];
const reviewOptions={unreviewed:"Awaiting review",keep:"Kept in this scope",dismiss:"Dismissed"};
type ReviewDecision = "keep" | "dismiss";
interface ReviewInput {job_id:number;expected_version:number;decision:ReviewDecision;project?:string;area?:string;team?:string}
const positive=(v:unknown):v is number=>typeof v==="number" && Number.isSafeInteger(v) && v>0;
const reviewLabel=(v:unknown)=>v==="keep"?"Kept in this scope":"Dismissed";

// Only used after a trusted route parsed a valid review form and the version check failed.
export function memoryReviewConflictPage(url:URL):string {
  const previous=new URL(url); previous.searchParams.delete("publish_key");
  const href=esc(previous.pathname+previous.search);
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>Review conflict | Agent Bus</title><style>'+style+'</style><main><h1>Proposal changed</h1>'+
    '<p>Your choice was not saved. Check the current revision before deciding what to do.</p>'+
    '<a href="'+href+'">View current proposal</a></main></html>';
}

const invalid=():never=>{throw new Error("Invalid proposal form.");};
function formFields(url:URL,form:URLSearchParams,publish:boolean) {
  const q=url.searchParams;
  for(const [fields,allowed] of [[q,["project","area","team","job_id","state","review",...(publish?["publish_key"]:[])]],
    [form,["expected_version","csrf_token",...(publish?["action","expected_knowledge_version","share_area"]:["decision"])]]] as const)
    for(const [k,v] of fields)if(!(allowed as readonly string[]).includes(k) || fields.getAll(k).length!==1 ||
      v.length>200 || /[\p{Cc}\p{Cf}\uFFFD]/u.test(v))invalid();
  const id=(s:string|null)=>s!==null && /^[1-9]\d*$/.test(s) && positive(Number(s))?Number(s):invalid();
  if(q.get("state") && !states.includes(q.get("state")!))return invalid();
  if(q.get("review") && !Object.hasOwn(reviewOptions,q.get("review")!))return invalid();
  const input:Omit<ReviewInput,"decision">={job_id:id(q.get("job_id")),expected_version:id(form.get("expected_version"))};
  for(const k of ["project","area","team"] as const){
    const v=q.get(k);
    if(v==="*" || (v && !v.trim()))return invalid();
    if(v)input[k]=v;
  }
  return {input,token:form.get("csrf_token")};
}
export function parseMemoryReviewRequest(url:URL,form:URLSearchParams):{input:ReviewInput;token:string|null} {
  const {input,token}=formFields(url,form,false),decision=form.get("decision");
  if(decision!=="keep" && decision!=="dismiss")return invalid();
  return {input:{...input,decision},token};
}
export function parseMemoryPublishRequest(url:URL,form:URLSearchParams) {
  const {input,token}=formFields(url,form,true),key=url.searchParams.get("publish_key"),version=form.get("expected_knowledge_version");
  const share=form.get("share_area");
  if(form.get("action")!=="publish" || !key || !publicationKey.test(key) || !input.project ||
    version===null || !/^(0|[1-9]\d*)$/.test(version) || !Number.isSafeInteger(Number(version)) ||
    (share!==null && share!=="1") || Boolean(input.area)!==(share==="1"))return invalid();
  return {input:{...input,key,expected_knowledge_version:Number(version),share_area:share==="1"},token};
}
const milestone=(value:unknown)=>value==="completed"?"Task completed":value==="review_approved"?"Review approved":"Milestone";
function time(value:unknown) {
  if(typeof value!=="number" || !Number.isSafeInteger(value) || value<=0 || value>8640000000000000)return "";
  const iso=new Date(value).toISOString();
  return '<time datetime="'+iso+'">'+iso.slice(0,16).replace('T',' ')+' UTC</time>';
}

type OperatorForm={
  token?:string;
  maxKnowledgeScopeLength?:128|200;
  lookupKnowledge?:(scope:{project:string;team?:string;key:string;version?:number})=>unknown;
  lookupDuplicate?:(source:{project:string;team:string|null;area:string|null;job_id:number;expected_version:number})=>unknown;
};
export async function memoryJobsPage(url: URL, read: Read, back: string, scopeName="", reviewForm?:OperatorForm) {
  const params=url.searchParams, scope:Row={};
  const fail=(status:number,message:string)=>page('<p role="alert">'+esc(message)+'</p>',back,scopeName,status);
  const unavailable=()=>fail(502,"Could not verify this proposal page.");
  const matches=(j:Row)=>Number.isSafeInteger(j.id) && Number(j.id)>0 && states.includes(String(j.state)) &&
    ["completed","review_approved"].includes(String(j.milestone)) &&
    Object.keys(labels).every(k=>j[k]===(scope[k]??null)) && validReview(j);
  function validReview(j:Row) {
    if(!Object.hasOwn(j,"review"))return true;
    const r=record(j.review);
    return j.state==="proposed" && (r.decision==="keep" || r.decision==="dismiss") &&
      positive(r.source_version) && r.source_version+1===j.version && !!time(r.reviewed_at);
  }
  const urlFor=(set:Record<string,string>, clear:string[])=>{
    const q=new URLSearchParams(params);
    for(const k of clear)q.delete(k);
    for(const [k,v] of Object.entries(set))q.set(k,v);
    return esc(url.pathname+(q.size?'?'+q:''));
  };
  for(const [k,v] of params)if(!["project","area","team","state","review","before_id","job_id","publish_key"].includes(k) ||
    params.getAll(k).length!==1 || v.length>200 || /[\p{Cc}\p{Cf}]/u.test(v))return fail(400,"Invalid proposal filter.");
  for(const k of Object.keys(labels)){
    const v=params.get(k);
    if(v==="*" || (v && !v.trim()))return fail(400,"Invalid proposal scope.");
    if(v)scope[k]=v;
  }
  const state=params.get("state");
  if(state&&!states.includes(state))return fail(400,"Unknown proposal state.");
  const review=params.get("review");
  if(review&&!Object.hasOwn(reviewOptions,review))return fail(400,"Unknown proposal review filter.");
  for(const k of ["before_id","job_id"])if(params.has(k) && (!/^[1-9]\d*$/.test(params.get(k)!) || !Number.isSafeInteger(Number(params.get(k)))))return fail(400,"Invalid proposal ID.");
  if(params.has("job_id") && params.has("before_id"))return fail(400,"Choose a single proposal or a queue page.");
  const key=params.get("publish_key");
  if(key!==null && (!publicationKey.test(key) || !params.has("job_id")))return fail(400,"Invalid publication target.");
  if(key && !reviewForm?.lookupKnowledge)return fail(403,"Operator access required.");
  if(params.has("job_id")){
    const data=record(await read("memory_job_get",{...scope,job_id:Number(params.get("job_id"))}));
    const job=record(data.job), draft=record(data.proposal);
    const body='<p><a href="'+urlFor({},["job_id","before_id","publish_key"])+'">Proposal queue</a></p>';
    if(data.enabled===false)return page(body+'<p>Memory maintenance is off.</p>',back,scopeName);
    if(data.enabled!==true)return unavailable();
    if(data.job===null)return fail(404,"Proposal not found in this scope.");
    if(job.id!==Number(params.get("job_id")) || !positive(job.task_id) || !matches(job) || (job.state==="proposed" ?
      data.authority!=="unapproved" || typeof draft.summary!=="string" : data.proposal!==null))return unavailable();
    const kept=record(job.review).decision==="keep", adopted=record(data.adoption);
    if(data.adoption!==undefined && (!kept || typeof adopted.key!=="string" || !publicationKey.test(adopted.key) ||
      !positive(adopted.version) || !positive(adopted.revision_id) || !time(adopted.published_at)))return unavailable();
    if(key && (!kept || data.adoption || !job.project))return fail(409,"This proposal is not available for publication.");
    if(data.proposal) {
      if(!positive(job.source_event_id))return unavailable();
      try { parseMemoryProposal(data.proposal,job.source_event_id); }
      catch { return unavailable(); }
    }
    let content='<article><h2>Job #'+esc(job.id)+'</h2><p>'+milestone(job.milestone)+' · Task #'+esc(job.task_id)+' · Source event #'+esc(job.source_event_id)+'</p>'+time(job.source_event_at);
    if(data.proposal) {
      content+='<p><strong>Unapproved '+esc(draft.kind)+'</strong></p><p>'+esc(draft.summary)+'</p><dl>';
      if(job.claimed_by)content+='<dt>Proposed by</dt><dd>'+esc(job.claimed_by)+'</dd>';
      if(time(job.submitted_at))content+='<dt>Submitted</dt><dd>'+time(job.submitted_at)+'</dd>';
      for(const [k,l] of [["successful_approach","What worked"],["failed_approach","What failed"],["file_path","Reported file"],["commit","Reported commit"]])
        if(draft[k!])content+='<dt>'+l+'</dt><dd>'+esc(draft[k!])+'</dd>';
      content+='<dt>Evidence events</dt><dd>'+esc(Array.isArray(draft.evidence_event_ids)?draft.evidence_event_ids.map(id=>'#'+id).join(', '):'')+'</dd></dl>';
      if(job.review) {
        const review=record(job.review);
        content+='<h2>'+reviewLabel(review.decision)+'</h2><p>Revision '+esc(review.source_version)+' reviewed '+time(review.reviewed_at)+'. This does not verify its claims or publish it as knowledge.</p>';
        if(data.adoption)content+='<h2>Published to knowledge</h2><p>'+esc(adopted.key)+' · Revision '+esc(adopted.version)+' · '+time(adopted.published_at)+'</p>';
        else if(kept && reviewForm?.lookupKnowledge) {
          const maxScope=reviewForm.maxKnowledgeScopeLength??128;
          if(typeof job.project!=="string" || job.project.length>maxScope || (typeof job.team==="string" && job.team.length>maxScope))
            content+='<p>This scope has no matching knowledge destination.</p>';
          else if(!key) {
            const fields=Array.from(params,([k,v])=>'<input type="hidden" name="'+esc(k)+'" value="'+esc(v)+'">').join('');
            content+='<h2>Publish a lesson</h2><form method="get">'+fields+'<label>Knowledge key<input name="publish_key" value="adopted:job-'+esc(job.id)+'" required pattern="adopted:[a-z0-9][a-z0-9\\-]{0,55}"></label><button>Preview publication</button></form>';
          } else {
            if (!reviewForm.lookupDuplicate || !positive(job.version) || !positive(job.id) ||
              !(job.team===null || typeof job.team==="string") || !(job.area===null || typeof job.area==="string")) return unavailable();
            const lesson=buildMemoryLesson(parseMemoryProposal(data.proposal,Number(job.source_event_id)),{id:job.id,task_id:Number(job.task_id)});
            const destination={project:job.project,...(job.team===null?{}:{team:job.team})};
            const duplicate=await reviewForm.lookupDuplicate({project:job.project,team:job.team,area:job.area,job_id:job.id,expected_version:job.version});
            if (duplicate!==null) {
              const match=record(duplicate);
              if (match.project!==job.project || match.team!==job.team || typeof match.key!=="string" || !publicationKey.test(match.key) ||
                !positive(match.version) || !time(match.published_at) || match.title!==lesson.title || match.summary!==lesson.summary) return unavailable();
              const revision=record(await reviewForm.lookupKnowledge({...destination,key:match.key,version:match.version}));
              const proof=record(revision.publication);
              if (revision.project!==job.project || revision.team!==job.team || revision.repo_id!==null || revision.key!==match.key ||
                revision.version!==match.version || revision.kind!=="lesson" || revision.status!=="active" || revision.content!==lesson.content ||
                revision.title!==match.title || revision.summary!==match.summary || proof.origin!=="human_publication" ||
                proof.verification!=="reported_only" || proof.published_at!==match.published_at || !Array.isArray(revision.evidence) ||
                !revision.evidence.length || revision.evidence.length>11) return unavailable();
              const refs=revision.evidence.map(record);
              const events=refs.slice(2,draft.commit?-1:undefined);
              if (!positive(revision.task_id) || refs[0]?.source!=="task" || refs[0].ref!==String(revision.task_id) ||
                refs[1]?.source!=="other" || typeof refs[1].ref!=="string" || !/^memory-job:[1-9]\d{0,15}$/.test(refs[1].ref) ||
                !events.length || events.length>8 || !events.every(r=>r.source==="other" && typeof r.ref==="string" && /^task-event:[1-9]\d{0,15}$/.test(r.ref)) ||
                (draft.commit && (refs.at(-1)?.source!=="commit" || refs.at(-1)?.ref!==draft.commit))) return unavailable();
              const formatRefs=(refs:Row[])=>esc(refs.map(r=>r.source+": "+r.ref).join(", "));
              content+='<h2>Already published</h2><p>The reported lesson matches this revision. This comparison does not publish the proposal or add its sources to the existing lesson.</p>'+
                '<dl><dt>Published revision</dt><dd>'+esc(match.key)+' · Revision '+esc(match.version)+' · '+time(match.published_at)+'</dd>'+
                '<dt>Destination</dt><dd>Project '+esc(job.project)+' · '+(job.team===null?'No team':'Team '+esc(job.team))+' · All areas</dd>'+
                '<dt>Matching content</dt><dd style="white-space:pre-wrap">'+esc(revision.content)+'</dd>'+
                '<dt>Published sources</dt><dd>'+formatRefs(refs)+'</dd><dt>Proposal sources</dt><dd>'+formatRefs(lesson.evidence)+'</dd></dl>';
              return page(body+content+'</article>',back,scopeName);
            }
            const existing=await reviewForm.lookupKnowledge({...destination,key});
            const target=record(existing);
            if(existing!==null && (target.project!==job.project || target.team!==job.team || target.repo_id!==null ||
              target.key!==key || !positive(target.version) || typeof target.title!=="string" || typeof target.summary!=="string"))return unavailable();
            const provenance=record(target.publication);
            if(existing!==null && (target.kind!=="lesson" || provenance.origin!=="human_publication" ||
              provenance.verification!=="reported_only" || !time(provenance.published_at)))
              return fail(409,"This key belongs to other knowledge. Go back and choose a new publication key.");
            const v=existing===null?0:Number(target.version);
            const audience='Project '+esc(job.project)+' · '+(job.team===null?'No team':'Team '+esc(job.team))+' · All areas';
            content+='<h2>Publication preview</h2><dl><dt>Destination</dt><dd>'+audience+'</dd><dt>Knowledge key</dt><dd>'+esc(key)+'</dd>'+
              (v?'<dt>Current revision '+v+'</dt><dd>'+esc(target.title)+'<br>'+esc(target.summary)+'</dd>':'')+
              '<dt>New revision '+(v+1)+'</dt><dd style="white-space:pre-wrap">'+esc(lesson.content)+'</dd>'+
              '<dt>Source references</dt><dd>'+esc(lesson.evidence.map(e=>e.source+': '+e.ref).join(', '))+'</dd></dl>'+
              '<p>This adds a searchable lesson, not a verified result, owner decision or release approval.</p>'+
              '<form method="post" action="'+urlFor({},[])+'"><input type="hidden" name="action" value="publish">'+
              '<input type="hidden" name="expected_version" value="'+esc(job.version)+'"><input type="hidden" name="expected_knowledge_version" value="'+v+'">'+
              (reviewForm.token===undefined?'':'<input type="hidden" name="csrf_token" value="'+esc(reviewForm.token)+'">')+
              (job.area===null?'':'<label><span><input type="checkbox" required name="share_area" value="1"> Share outside this area</span>From '+esc(job.area)+' to all areas of this destination.</label>')+
              '<button>Publish to knowledge</button></form>';
          }
        }
      } else if(reviewForm) {
        if(!positive(job.version))return unavailable();
        content+='<h2>Review proposal</h2><p>Keep this draft for the current scope or dismiss it. Neither choice verifies its claims, deletes the draft, or publishes it as knowledge.</p>'+
          '<form method="post" action="'+urlFor({},[])+'"><input type="hidden" name="expected_version" value="'+job.version+'">'+
          (reviewForm.token===undefined?'':'<input type="hidden" name="csrf_token" value="'+esc(reviewForm.token)+'">')+
          '<button name="decision" value="keep">Keep for this scope</button><button name="decision" value="dismiss">Dismiss proposal</button></form>';
      }
    }else{
      content+='<p>'+esc(job.state)+' · No draft submitted.</p>';
      if(job.state==="claimed")content+='<dl><dt>Claimed by</dt><dd>'+esc(job.claimed_by)+'</dd><dt>Claim expires</dt><dd>'+time(job.claim_expires_at)+'</dd></dl>';
    }
    return page(body+content+'</article>',back,scopeName);
  }
  const data=record(await read("memory_jobs",{...scope,limit:20,...(state?{state}:{}),...(review?{review}:{}),...(params.has("before_id")?{before_id:Number(params.get("before_id"))}:{})}));
  if(data.enabled===false)return page('<p id="proposal-disabled">Memory maintenance is off.</p>',back,scopeName);
  if(data.enabled!==true || !Array.isArray(data.jobs) || data.jobs.length>20 || !data.jobs.every(raw=>{
    const j=record(raw);
    return matches(j) && (!state || state===j.state) && (!review || (j.state==="proposed" &&
      (review==="unreviewed"?!j.review:record(j.review).decision===review)));
  }))return unavailable();
  const form='<form method="get" id="proposal-filters">'+Object.entries(labels).map(([k,l])=>'<label>'+l+'<input name="'+k+'" value="'+esc(scope[k])+'"></label>').join('')+
    '<label>State<select name="state"><option value="">All states</option>'+states.map(s=>'<option'+(s===state?' selected':'')+'>'+s+'</option>').join('')+'</select></label>'+
    '<label>Review<select name="review"><option value="">All reviews</option>'+Object.entries(reviewOptions).map(([k,l])=>'<option value="'+k+'"'+(k===review?' selected':'')+'>'+l+'</option>').join('')+'</select></label><button>Filter</button></form>';
  const jobs=Array.isArray(data.jobs)?data.jobs.map(record):[];
  return page(form+'<p>Exact scope. A blank scope field matches unscoped work only.</p>'+(jobs.length?'<ul>'+jobs.map(j=>'<li data-proposal="'+esc(j.id)+'"><a href="'+
    urlFor({job_id:String(j.id)},["before_id"])+'">Job #'+esc(j.id)+'</a> · '+milestone(j.milestone)+'<div>Task #'+esc(j.task_id)+' · Event #'+esc(j.source_event_id)+' · '+
    (j.review?reviewLabel(record(j.review).decision):esc(j.state))+'</div>'+time(j.source_event_at)+'</li>').join('')+'</ul>':'<p>No jobs in this scope.</p>')+
    (positive(data.next_before_id)?'<a data-older="'+data.next_before_id+'" href="'+urlFor({before_id:String(data.next_before_id)},["job_id"])+'">Older jobs</a>':''),back,scopeName);
}

// The standalone review page deliberately cannot be framed. Keep its forms,
// tokens and draft lifecycle out of the dashboard. Read only the queue's text.
export const memoryJobsClient = String.raw`
function mountMemoryJobs(panel,{endpoint,params}) {
  const root=panel.shadowRoot||panel.attachShadow({mode:"open"});
  root.innerHTML='<style>'+
    ':host{display:block;color:var(--text);background:var(--bg);font:inherit;overflow:auto}'+
    ':host([hidden]),[hidden]{display:none!important}*{box-sizing:border-box;overflow-wrap:anywhere}'+
    'header,.filters{display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:12px var(--page-inset,20px);border-bottom:1px solid var(--line)}'+
    'header{min-height:var(--page-head,64px)}h1{font-size:var(--page-title,20px);margin:0 auto 0 0}'+
    'label{display:grid;gap:4px;font-size:13px;color:var(--muted);min-width:0;flex:1 1 145px;max-width:260px}'+
    'button,select{font:inherit;background:var(--bg);color:var(--text);padding:6px 10px;border:1px solid var(--line);border-radius:7px;min-height:38px;min-width:0;cursor:pointer}'+
    'button:hover,select:hover{border-color:var(--ui-accent)}a{color:var(--ui-accent);font-weight:650;text-underline-offset:3px}'+
    'main{padding:16px var(--page-inset,20px)}ul{list-style:none;padding:0;margin:0}li{border-bottom:1px solid var(--line);padding:15px 0}'+
    'p{margin:6px 0 0;font-size:13px;line-height:1.6;color:var(--muted)}footer{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px}'+
    ':focus-visible{outline:2px solid var(--ui-accent);outline-offset:2px}'+
    '</style><header><slot></slot><h1>Memory proposals</h1><button type="button">Refresh</button></header>'+
    '<div class="filters"></div><main aria-live="polite"></main>';
  const results=root.querySelector("main"),filters=root.querySelector(".filters"),refresh=root.querySelector("button");
  const base=new URL(endpoint,location.origin);
  base.search="";base.hash="";
  const keys=["project","team","area"];
  const source=params instanceof URLSearchParams ? params :
    new URLSearchParams(Object.entries(params||{}).filter(([,v])=>v!=null));
  if(base.origin!==location.origin || !base.pathname.endsWith("/memory-jobs") ||
      !source.get("project")?.trim() || keys.some(k=>source.getAll(k).length>1 || ["*","__null__"].includes(source.get(k)))) {
    results.textContent="Choose a project in the workspace header to view proposals.";
    filters.hidden=refresh.hidden=true;
    return ()=>root.replaceChildren();
  }
  for(const k of keys)if(source.get(k))base.searchParams.set(k,source.get(k));
  function filter(label,options){
    const field=document.createElement("label"),select=document.createElement("select");
    field.append(label,select);filters.append(field);
    for(const [value,text] of Object.entries(options))select.add(new Option(text,value));
    select.onchange=()=>{pages.length=1;load()};
    return select;
  }
  const pages=[null];
  const state=filter("State",{"":"All states",pending:"Pending",claimed:"In progress",proposed:"Proposed"});
  const review=filter("Review",{"":"All reviews",...${JSON.stringify(reviewOptions)}});
  let controller;
  async function load(){
    controller?.abort();
    controller=new AbortController();
    const signal=controller.signal;
    const url=new URL(base);
    if(state.value)url.searchParams.set("state",state.value);
    if(review.value)url.searchParams.set("review",review.value);
    if(pages.at(-1))url.searchParams.set("before_id",pages.at(-1));
    results.textContent="Loading proposals…";
    try{
      const response=await fetch(url,{signal,cache:"no-store",mode:"same-origin",redirect:"error"});
      if(!response.ok)throw Error();
      const html=await response.text();
      if(signal.aborted)return;
      const doc=new DOMParser().parseFromString(html,"text/html");
      if(doc.querySelector("#proposal-disabled")){
        results.textContent="Memory maintenance is off.";
        return;
      }
      const form=doc.querySelector("#proposal-filters");
      if(!form || [...keys,"state","review"].some(k=>form.elements.namedItem(k)?.value!==(url.searchParams.get(k)||"")))throw Error();
      const list=document.createElement("ul");
      for(const row of doc.querySelectorAll("[data-proposal]")){
        const id=row.dataset.proposal;
        if(!/^[1-9]\d*$/.test(id))throw Error();
        const detail=new URL(url);
        detail.searchParams.delete("before_id");
        detail.searchParams.set("job_id",id);
        const li=document.createElement("li"),link=document.createElement("a"),meta=document.createElement("p");
        link.href=detail.href;link.target="_blank";link.rel="noopener";
        link.textContent=row.querySelector("a").textContent;
        link.setAttribute("aria-label",link.textContent+" (opens in a new tab)");
        meta.textContent=[row.querySelector("div").textContent,row.querySelector("time")?.textContent].filter(Boolean).join(" · ");
        li.append(link,meta);list.append(li);
      }
      const controls=document.createElement("footer");
      function page(label,change){
        const button=document.createElement("button");
        button.type="button";button.textContent=label;button.onclick=()=>{change();load()};
        controls.append(button);
      }
      if(pages.length>1)page("Newer proposals",()=>pages.pop());
      const before=doc.querySelector("[data-older]")?.dataset.older;
      if(before && /^[1-9]\d*$/.test(before))page("Older proposals",()=>pages.push(before));
      results.replaceChildren(list.childElementCount?list:"No proposals match these filters.",controls);
    }catch{
      if(!signal.aborted)results.textContent="Could not load proposals. Try refreshing.";
    }
  }
  refresh.onclick=load;
  load();
  return ()=>{controller?.abort();root.replaceChildren()};
}
`;
