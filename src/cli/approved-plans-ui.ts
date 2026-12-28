import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import * as bus from "../bus.js";
import { knowledgePlanRef, planScopeSchema, type PlanScope } from "../core/plan-change.js";
import { BusError } from "../util/errors.js";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const reason = z.string().min(1).max(1000).refine(s => !!s.trim() && !s.includes("\0"));
const receipt = z.string().min(1).max(16000);
const sourceInput = planScopeSchema.extend({ key: z.string().min(1).max(128), expected_knowledge_version: id,
  expected_approval_id: id.or(z.literal(0)) }).strict();
const effectsInput = planScopeSchema.extend({ task_id: id, expected_approval_id: id }).strict();
const approveInput = sourceInput.extend({ action: z.literal("approve"), inspection: receipt, confirmed_source_reviewed: z.literal(true),
  task_ids: z.array(id).max(50).refine(ids => new Set(ids).size === ids.length), reason }).strict();
const reconcileInput = effectsInput.extend({ action: z.literal("reconcile"), inspection: receipt,
  confirmed_effects_reviewed: z.literal(true), reason }).strict();
const previewInput = z.discriminatedUnion("action", [approveInput, reconcileInput]);
type PreviewInput = z.infer<typeof previewInput>;
function fail(message: string): never { throw new BusError("INVALID_INPUT", message); }
const signingKey = randomBytes(32);
const receiptKey = (serverToken: string) => createHmac("sha256", signingKey).update(serverToken).digest();
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const scopeOf = (s: PlanScope): PlanScope => ({ project: s.project, team: s.team, repo_id: s.repo_id });

// Receipts bind inspection and preview, not authenticated human identity or execution permission.
function seal(secret: string, kind: string, value: unknown): string {
  const data = Buffer.from(JSON.stringify({ kind, value, expires: Date.now() + 15 * 60_000 })).toString("base64url");
  return data + "." + createHmac("sha256", receiptKey(secret)).update(data).digest("hex");
}
function unseal(secret: string, token: string, kind: string): unknown {
  const [data, signature, extra] = token.split(".");
  if (!data || !signature || extra || !/^[a-f0-9]{64}$/.test(signature)) fail("Invalid review receipt. Inspect again.");
  const expected = createHmac("sha256", receiptKey(secret)).update(data).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) fail("Invalid review receipt. Inspect again.");
  const parsed = z.object({ kind: z.literal(kind), value: z.unknown(), expires: z.number() }).strict().parse(JSON.parse(Buffer.from(data, "base64url").toString()));
  if (parsed.expires < Date.now()) fail("Review expired. Inspect again.");
  return parsed.value;
}
function requireReceipt(secret: string, token: string, kind: string, value: unknown) {
  if (unseal(secret, token, kind) !== digest(value)) fail("PLAN_APPROVAL_STALE: inspected data changed. Reload and inspect again.");
}
function head(s: PlanScope, expected?: number) {
  const current = bus.getApprovedPlan(scopeOf(s));
  if (expected !== undefined && (current.current?.id ?? 0) !== expected)
    fail("PLAN_APPROVAL_STALE: approval head changed. Reload and inspect again.");
  return current;
}
function source(s: z.infer<typeof sourceInput>) {
  const current = head(s, s.expected_approval_id);
  const record = bus.getKnowledge({ project: s.project, team: s.team ?? undefined, repo_id: s.repo_id ?? undefined,
    key: s.key, version: s.expected_knowledge_version });
  const latest = bus.getKnowledge({ project: s.project, team: s.team ?? undefined, repo_id: s.repo_id ?? undefined, key: s.key });
  if (!record || latest?.id !== record.id) fail("PLAN_APPROVAL_STALE: inspect the current full knowledge revision.");
  knowledgePlanRef(record);
  return { scope: scopeOf(s), current, source: record };
}
function taskInScope(s: PlanScope, taskId: number) {
  const task = bus.getTask(taskId);
  if (task.project !== s.project || task.team !== s.team) fail("PLAN_SCOPE_MISMATCH: task moved. Inspect its current scope separately.");
  return task;
}
function effects(s: z.infer<typeof effectsInput>) {
  const current = head(s, s.expected_approval_id);
  if (!current.current?.approval.affected_task_ids.includes(s.task_id)) fail("Task is not declared in this approval.");
  const task = taskInScope(s, s.task_id);
  const taskScope = { project: s.project, team: s.team ?? undefined, area: task.area ?? undefined, task_id: task.id };
  const attempts: ReturnType<typeof bus.listWorkAttempts>["attempts"] = [];
  const work_events: ReturnType<typeof bus.listWorkAttempts>["work_events"] = [];
  let before_id: number | undefined, before_event_id: number | undefined;
  let moreAttempts = true, moreEvents = true, pages = 0;
  while (moreAttempts || moreEvents) {
    if (++pages > 50) fail("Effects history exceeds this review limit. Inspect through the CLI; no UI reconciliation is available.");
    const page = bus.listWorkAttempts({ ...taskScope, before_id, before_event_id, limit: 20 });
    if (moreAttempts) attempts.push(...page.attempts);
    if (moreEvents) work_events.push(...page.work_events);
    moreAttempts = moreAttempts && page.next_before_id !== null;
    moreEvents = moreEvents && page.next_before_event_id !== null;
    before_id = page.next_before_id ?? undefined;
    before_event_id = page.next_before_event_id ?? undefined;
  }
  return { scope: scopeOf(s), current, task, attempts, work_events };
}
function prepare(input: PreviewInput, secret: string) {
  if (input.action === "approve") {
    const inspected = source(input);
    requireReceipt(secret, input.inspection, "source", inspected);
    const previous = inspected.current.current?.approval;
    if (previous?.affected_task_ids.some(id => !input.task_ids.includes(id))) fail("Include every previously declared task in the successor.");
    if (previous?.plan.revision_id === inspected.source.id) fail("This revision is already approved. Inspect a successor revision.");
    const tasks = input.task_ids.map(id => {
      const task = taskInScope(input, id);
      const timeline = bus.listWorkAttempts({ project: input.project, team: input.team ?? undefined, area: task.area ?? undefined, task_id: id });
      const bound = timeline.approved_plan;
      if (bound && ("unavailable" in bound || bound.plan.repo_id !== input.repo_id)) fail("Task belongs to another approved-plan scope.");
      return { id: task.id, title: task.title, project: task.project, team: task.team, area: task.area,
        state: task.state, claimed_by: task.claimed_by, updated_at: task.updated_at };
    });
    return { action: input.action, scope: scopeOf(input), previous: inspected.current.current,
      next: knowledgePlanRef(inspected.source), tasks, reason: input.reason,
      effect: "Gate every declared task, interrupt running attempts, clear prior review verdicts and queue fresh revalidation. No process is stopped; no effects are rolled back." };
  }
  const inspected = effects(input);
  requireReceipt(secret, input.inspection, "effects", inspected);
  const gates = z.array(z.object({ task_id: id, needs_reconciliation: z.union([z.literal(0), z.literal(1)]) }).passthrough()).parse(inspected.current.tasks);
  if (!gates.some(gate => gate.task_id === input.task_id && gate.needs_reconciliation === 1)) fail("This task's plan change is already reconciled. Read the current approval.");
  if (inspected.attempts.some(a => ["running", "needs_reconciliation"].includes(a.state)))
    throw new BusError("ATTEMPT_UNCERTAIN", "Inspect and reconcile unresolved attempts separately, then inspect effects again.");
  return { action: input.action, ...inspected, reason: input.reason,
    effect: "Clear only this task's plan-change gate. This is not task completion, rollback, or approval of prior effects." };
}

// Read-only editor lists. Exact scope: null team/repository match only unbound rows.
function plans(s: PlanScope) {
  const found: bus.KnowledgePreview[] = [];
  let truncated = false;
  for (const status of ["proposed", "active"] as const) {
    let before_cursor: number | undefined;
    for (let pages = 0; ; pages++) {
      const page = bus.searchKnowledge({ project: s.project, team: s.team ?? undefined, ...(s.repo_id === null ? {} : { repo_id: s.repo_id }),
        kind: "plan", status, limit: 100, preview_chars: 200, budget_chars: 64000, before_cursor });
      found.push(...page.items.filter(item => item.team === s.team && item.repo_id === s.repo_id));
      if (!page.has_more || page.next_cursor === null) break;
      if (pages >= 4 || found.length >= 200) { truncated = true; break; }
      before_cursor = page.next_cursor;
    }
  }
  found.sort((a, b) => b.id - a.id);
  return { scope: scopeOf(s), plans: found.slice(0, 100), truncated: truncated || found.length > 100 };
}
function tasks(s: PlanScope) {
  const declared = head(s).current?.approval.affected_task_ids ?? [];
  const result = bus.listTasksInExactScope(s.project, s.team, 100, declared);
  return { scope: scopeOf(s), declared_task_ids: declared, tasks: result.tasks.map(task => ({ id: task.id, title: task.title, state: task.state,
    project: task.project, team: task.team, claimed_by: task.claimed_by })), total: result.total };
}

export function approvedPlansRead(url: URL, secret: string) {
  const raw: Record<string, unknown> = Object.create(null);
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(raw, key) || !value) fail("Duplicate or empty plan field.");
    raw[key] = ["task_id", "expected_knowledge_version", "expected_approval_id"].includes(key)
      ? /^(0|[1-9][0-9]*)$/.test(value) ? Number(value) : NaN : value;
  }
  raw.team ??= null; raw.repo_id ??= null;
  const operation = url.pathname.split("/").at(-1);
  if (operation === "plans") return plans(planScopeSchema.parse(raw));
  if (operation === "tasks") return tasks(planScopeSchema.parse(raw));
  if (operation === "current") {
    const scope = planScopeSchema.parse(raw), result = head(scope);
    const plan = result.current?.approval.plan;
    const approved_source = plan ? bus.getKnowledge({ project: plan.project, team: plan.team ?? undefined,
      repo_id: plan.repo_id ?? undefined, key: plan.key, version: plan.version }) : null;
    return { scope, ...result, approved_source, write_token: secret };
  }
  const data = operation === "source" ? source(sourceInput.parse(raw)) : effects(effectsInput.parse(raw));
  return { ...data, inspection: seal(secret, operation!, digest(data)) };
}
export function approvedPlansWrite(operation: string, raw: unknown, secret: string) {
  if (operation === "preview") {
    const input = previewInput.parse(raw), preview = prepare(input, secret);
    return { preview, confirmation: seal(secret, "preview", { input, fingerprint: digest(preview) }) };
  }
  const request = z.object({ confirmation: receipt, confirmed: z.literal(true) }).strict().parse(raw);
  const saved = z.object({ input: previewInput, fingerprint: z.string() }).strict().parse(unseal(secret, request.confirmation, "preview"));
  const preview = prepare(saved.input, secret);
  if (digest(preview) !== saved.fingerprint) fail("PLAN_APPROVAL_STALE: preview changed. Inspect again.");
  const { action, inspection: _inspection, ...input } = saved.input;
  if (action === "approve") {
    const { confirmed_source_reviewed: _reviewed, ...approval } = approveInput.omit({ action: true, inspection: true }).parse(input);
    return bus.approvePlanAsLocalOperator(approval);
  }
  return bus.reconcilePlanTaskAsLocalOperator(input);
}

export const approvedPlansHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Approved plans | Agent Bus</title>
<link rel="stylesheet" href="/approved-plans.css"><script src="/approved-plans.js" defer></script><link rel="stylesheet" href="/ui-kit.css"><script defer src="/ui-kit.js"></script></head>
<body><main><header hidden><a href="/">Agent Bus</a><h1>Approved plans</h1><span class="meta">Local operator</span></header>
<form id="scope" class="fields" autocomplete="off">
<label>Project<input name="project" required maxlength="128"></label>
<label>Team<input name="team" maxlength="128" placeholder="No team"></label>
<label>Repository<input name="repo_id" maxlength="128" placeholder="No repository"></label>
<button class="primary">Read current approval</button></form>
<p id="status" role="status" aria-live="polite"></p><p id="error" role="alert"></p>
<div id="workspace" hidden><section><h2>Current approval</h2><div id="current"></div></section>
<section id="plans" hidden><h2>Plans in this scope</h2><p id="plansNote" role="status"></p><ul id="planList" class="plan-list"></ul></section>
<section><h2>Review a plan</h2><form id="sourceForm" class="fields"><label>Plan key<input name="key" required maxlength="128"></label>
<label>Plan version<input name="expected_knowledge_version" required type="number" min="1" step="1"></label>
<label>Current approval ID<input name="expected_approval_id" required type="number" min="0" step="1"></label><button>Inspect full revision</button></form>
<div id="source"></div><form id="approvalForm" hidden><fieldset id="taskPicker"><legend>Tasks in this scope</legend><p id="pickerNote" role="status"></p><ul id="taskOptions" class="task-options"></ul></fieldset>
<label>Declared task IDs (comma-separated or "none")<input name="task_ids" required maxlength="500" aria-describedby="idsError"></label><p id="idsError" role="alert" hidden></p>
<label>Approval reason<textarea name="reason" required maxlength="1000"></textarea></label>
<label class="check"><input name="reviewed" type="checkbox" required>I inspected the full exact revision and declare these affected tasks.</label><button class="primary">Preview approval</button></form></section>
<section id="effectsSection" hidden><h2>Check work on an approved task</h2><form id="effectsForm" class="fields"><label>Task ID<input name="task_id" required type="number" min="1" step="1"></label>
<label>Current approval ID<input name="expected_approval_id" required type="number" min="1" step="1"></label><button>Inspect prior effects</button></form><div id="effects"></div>
<form id="reconcileForm" hidden><label>Effects inspection and reconciliation reason<textarea name="reason" required maxlength="1000"></textarea></label>
<label class="check"><input name="reviewed" type="checkbox" required>I inspected prior effects and separately reconciled uncertain attempts.</label><button class="primary">Preview reconciliation</button></form></section>
<section id="previewSection" hidden tabindex="-1"><h2>Change preview</h2><div id="preview"></div><form id="confirmForm"><label class="check"><input name="confirmed" type="checkbox" required>I confirm this exact change.</label><div class="actions"><button class="primary" id="confirm">Confirm change</button><button type="button" id="cancel">Cancel preview</button></div></form></section></div>
</main></body></html>`;

export const approvedPlansCss = `:root{color-scheme:dark;--bg:#0b1016;--surface:#111820;--line:#24303d;--text:#edf3fa;--muted:#9aabbd;--accent:#2dd4bf;--ink:#07211e;--error:#ffaaa5;--warning:#f0ca80;--control:#415365}
@media(prefers-color-scheme:light){:root{color-scheme:light;--bg:#f6f8fa;--surface:#fff;--line:#d7dfe7;--text:#142232;--muted:#526577;--accent:#087468;--ink:#fff;--error:#b02a31;--warning:#825300;--control:#8395a7}}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere;accent-color:var(--accent)}
main{max-width:1064px;margin:auto;padding:24px}
header{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:24px}
h1,h2,h3,p{margin:0}h1{font-size:22px}h2{font-size:17px}h3{font-size:15px}
a{color:var(--accent);text-underline-offset:3px}a:not(:hover){text-decoration:none}
label{display:grid;gap:6px;color:var(--muted);font-size:13px;font-weight:500}
input,textarea,button{font:400 14px/1.5 system-ui,sans-serif;color:var(--text);background:var(--surface);border:1px solid var(--control);border-radius:7px;padding:8px 11px;min-height:40px;width:100%}
button{width:auto;max-width:100%;font-weight:600;cursor:pointer;align-self:end;padding-inline:16px}
button:hover,input:hover,textarea:hover{border-color:var(--accent)}
button.primary{background:var(--accent);color:var(--ink);border-color:transparent}
button.primary:hover{filter:brightness(1.08)}
button:disabled{opacity:.6;cursor:wait}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.meta{color:var(--muted);font-size:13px}
pre{white-space:pre-wrap;font:13px/1.6 ui-monospace,monospace;overflow-wrap:anywhere;margin:12px 0}
[role=alert]{color:var(--error)}
[hidden]{display:none!important}
@media(max-width:600px){main{padding:16px}header{gap:10px;margin-bottom:16px}button{width:100%;min-height:44px}input,textarea{font-size:16px}.check,.task-options label,summary{min-height:44px}}
.fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:12px;align-items:end}
#scope.embedded.header-scope{grid-template-columns:minmax(0,26rem)}
#effectsForm{grid-template-columns:repeat(2,minmax(0,1fr)) auto}
input::placeholder{color:var(--muted)}
input[readonly]{border-color:transparent;background:none;color:var(--text);padding-inline:0;font-weight:600;text-overflow:ellipsis}
textarea{min-height:84px;resize:vertical}
section{padding-top:20px;margin-top:20px;border-top:1px solid var(--line)}
section,form:not(.fields),#current,#preview,#source,#effects{display:grid;gap:12px;grid-template-columns:minmax(0,1fr)}
form:not(.fields),#source:not(:empty),#effects:not(:empty){margin-top:6px}
form:not(.fields)>button,#current>button{justify-self:start}
.actions{display:flex;gap:10px;flex-wrap:wrap}
#status:not(:empty),#error:not(:empty){margin-top:12px}#status{color:var(--accent)}
#source:empty,#effects:empty,#current:empty{display:none}
.warning{font-size:13px;padding:10px 12px;color:var(--warning);background:var(--surface);border-left:3px solid;border-radius:0 6px 6px 0}
dl{display:grid;grid-template-columns:180px minmax(0,1fr);gap:8px;margin:0}dt,#plansNote,#pickerNote{color:var(--muted)}dd{margin:0}
details{border-left:2px solid var(--line);padding-left:12px}summary{cursor:pointer;color:var(--accent);padding-block:5px}
.source-body,.changes{background:var(--surface);padding:14px;border:1px solid var(--line);border-radius:8px}
.source-body{line-height:1.65;font-family:inherit;max-height:480px;overflow:auto;margin:0}
fieldset{border:0;padding:0;margin:0}legend{font-weight:600;padding:0;margin-bottom:6px}
.plan-list,.task-options{list-style:none;padding:0;margin:0;display:grid;gap:8px;max-height:360px;overflow:auto;scroll-padding:6px}
.plan-list:empty{display:none}.plan{display:grid;gap:4px;width:100%;text-align:left;padding:12px;border-color:var(--line);font-weight:400}
.plan:focus-visible{outline-offset:-3px}
.task-options label:focus-within{outline:2px solid var(--accent);outline-offset:-2px;border-radius:5px}
.task-options label{padding-inline:6px}
[aria-invalid=true]{border-color:var(--error)}
h2,h3,[role=alert]{scroll-margin-block:14px}
.plan[aria-current=true]{border-color:var(--accent);box-shadow:inset 3px 0 var(--accent)}
.badge{display:inline-block;margin-left:8px;padding:0 7px;border:1px solid currentColor;border-radius:6px;font-size:12px;font-weight:500}
.badge.approved,.diff .add{color:var(--accent)}.badge.changed{color:var(--warning)}
.check,.task-options label{display:flex;align-items:flex-start;gap:10px;color:var(--text);font-size:14px;font-weight:400;padding:7px 0;cursor:pointer}
input[type=checkbox]{width:18px;height:18px;min-height:0;flex:none;margin:2px 0}
.changes h4{margin:0 0 8px}.diff{max-height:420px;overflow:auto;border-top:1px solid var(--line);padding-top:8px;margin-top:10px;font:13px/1.6 ui-monospace,monospace}
.diff span{display:block;white-space:pre-wrap;overflow-wrap:anywhere;padding:0 6px}.diff .del{color:var(--error)}.diff .same{color:var(--muted)}
#previewSection{border-color:var(--accent);scroll-margin:12px}
@media(max-width:870px){.fields{grid-template-columns:repeat(2,minmax(0,1fr))}#effectsForm{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){.fields,#effectsForm,dl{grid-template-columns:minmax(0,1fr)}dd{margin-bottom:6px}#scope.embedded{grid-template-columns:repeat(2,minmax(0,1fr))}#scope.embedded>:nth-child(n+3){grid-column:1/-1}}`;

export const approvedPlansJs = String.raw`(() => {
  'use strict';
  const $=id=>document.getElementById(id), field=(form,name)=>$(form).elements.namedItem(name);
  let generation=0, scope=null, token=null, sourceRead=null, effectsRead=null, confirmation=null, busy=false, approved=null, plans=[];
  const text=(tag,value,cls)=>{const el=document.createElement(tag);el.textContent=value;if(cls)el.className=cls;return el;};
  const json=(root,title,value)=>{const details=document.createElement('details');details.append(text('summary',title),text('pre',JSON.stringify(value,null,2)));root.append(details);};
  function reveal(target){
    target.tabIndex=-1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'start'});
  }
  function clearIdsError(){
    $('idsError').hidden=true;
    field('approvalForm','task_ids').removeAttribute('aria-invalid');
  }
  function clearPreview(){confirmation=null;$('previewSection').hidden=true;$('preview').replaceChildren();$('confirmForm').reset();}
  function clearPicker(){clearIdsError();$('taskOptions').replaceChildren();$('pickerNote').textContent='';}
  function clearReview(){sourceRead=effectsRead=null;clearPreview();clearPicker();for(const id of ['source','effects'])$(id).replaceChildren();for(const id of ['approvalForm','reconcileForm']){$(id).reset();$(id).hidden=true;}}
  function invalidate(){generation++;scope=token=null;busy=false;approved=null;plans=[];$('plans').hidden=true;$('planList').replaceChildren();$('plansNote').textContent='';clearReview();$('workspace').hidden=true;$('current').replaceChildren();$('status').textContent='';$('error').textContent='';document.querySelectorAll('button').forEach(b=>b.disabled=false);}
  function params(input){const p=new URLSearchParams();for(const [k,v] of Object.entries(input))if(v!==null)p.set(k,String(v));return p;}
  const sameScope=s=>s&&scope&&['project','team','repo_id'].every(k=>s[k]===scope[k]);
  function positive(form,name,zero=false){const value=field(form,name).value;if(!/^(0|[1-9][0-9]*)$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)<(zero?0:1))throw Error('Expected a safe decimal integer.');return Number(value);}
  async function request(path,input,write=false){const response=await fetch('/api/approved-plans/'+path+(write?'':'?'+params(input)),{method:write?'POST':'GET',headers:write?{'content-type':'application/json','x-agent-bus-ui':token}:{'x-agent-bus-ui':'read'},...(write?{body:JSON.stringify(input)}:{})});const data=await response.json();if(!response.ok||data.error)throw Error(data.error?.message||'Request failed.');return data;}
  async function run(work){if(busy)return;busy=true;const seq=++generation;const valid=()=>seq===generation;document.querySelectorAll('button').forEach(b=>b.disabled=true);$('error').textContent='';$('status').textContent='Loading...';try{await work(valid);if(valid()&&$('status').textContent==='Loading...')$('status').textContent='';}catch(e){if(valid()){clearPreview();$('error').textContent=e.message||'Request failed.';$('status').textContent='';reveal($('error'));}}finally{if(valid()){busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false);}}}
  function showSource(root,record){const body=text('pre',record.content,'source-body');body.tabIndex=0;body.setAttribute('aria-label','Full exact source content');root.append(text('h3',record.title),text('p',record.key+' / v'+record.version+' / revision #'+record.id+' / '+record.status),text('p',record.summary),body);json(root,'Full revision record and provenance',record);}
  function metadata(root,rows){const list=document.createElement('dl');for(const [name,value] of rows)list.append(text('dt',name),text('dd',value));root.append(list);}
  const planLabel=p=>p?p.key+' / v'+p.version+' / revision #'+p.revision_id:'None';
  function showPreview(p){const root=$('preview');root.replaceChildren();metadata(root,[['Project',p.scope.project],['Team',p.scope.team??'None'],['Repository',p.scope.repo_id??'None']]);
    if(p.action==='approve'){metadata(root,[['Expected approval head',p.previous?.id??0],['Previous plan',planLabel(p.previous?.approval.plan)],['Proposed plan',planLabel(p.next)],['Reason',p.reason]]);root.append(text('h3','Declared tasks'));
      for(const task of p.tasks)root.append(text('p','#'+task.id+' / '+task.title+' / '+task.state+' / owner: '+(task.claimed_by||'Unassigned')));if(!p.tasks.length)root.append(text('p','None explicitly declared.'));
    }else metadata(root,[['Approval head',p.current.current.id],['Approved plan',planLabel(p.current.current.approval.plan)],['Task','#'+p.task.id+' / '+p.task.title],['Reason',p.reason]]);
    root.append(text('p',p.effect,'warning'));json(root,'Exact preview record',p);
  }
  function showCurrent(data){if(!sameScope(data.scope)||typeof data.write_token!=='string'||!/^[a-f0-9]{64}$/.test(data.write_token)||!Array.isArray(data.tasks))throw Error('Invalid scoped approval response.');token=data.write_token;const root=$('current');root.replaceChildren();
    $('effectsSection').hidden=!data.current;
    if(!data.current)root.append(text('p','No plan approved yet. Select a plan below or enter its key and version. The first approval starts from ID 0.'));
    else{const c=data.current,p=c.approval.plan;if(!sameScope(p))throw Error('Approval scope mismatch.');root.append(text('p','Approval #'+c.id+' / '+p.key+' v'+p.version+' / revision #'+p.revision_id),text('p',c.reason));json(root,'Exact approval and operator provenance',c);
      for(const gate of data.tasks){const row=text('p','Task #'+gate.task_id+' / '+(gate.needs_reconciliation?'Reconciliation required':'Reconciled')+(gate.reason?' / '+gate.reason:''));root.append(row);const button=text('button','Inspect effects for task #'+gate.task_id);button.type='button';button.onclick=()=>{field('effectsForm','task_id').value=gate.task_id;field('effectsForm','expected_approval_id').value=c.id;$('effectsForm').requestSubmit();};root.append(button);}
      if(data.approved_source){const details=document.createElement('details');details.append(text('summary','Approved full source revision'));showSource(details,data.approved_source);root.append(details);}}
    root.append(text('p','Declared tasks only. Messages and active knowledge are not human approval. Local operator attribution is reported, not authenticated identity.','warning'));
    field('sourceForm','expected_approval_id').value=data.current?.id??0;field('effectsForm','expected_approval_id').value=data.current?.id??'';
    approved={id:data.current?.id??0,plan:data.current?.approval.plan??null,source:data.approved_source??null,tasks:data.current?.approval.affected_task_ids??[]};
    loadPlans(scope);
  }
  // Editor helpers are read-only: they fill the existing forms and never approve or mutate.
  async function loadPlans(ticket){
    $('plans').hidden=false;$('planList').replaceChildren();$('plansNote').textContent='Loading plans...';
    try{const data=await request('plans',{...ticket});if(scope!==ticket)return;
      if(!sameScope(data.scope)||!Array.isArray(data.plans)||!data.plans.every(p=>sameScope(p)&&p.kind==='plan'))throw Error('Invalid plan list response.');
      plans=data.plans;renderPlans(data.truncated===true);
    }catch(e){if(scope===ticket)$('plansNote').textContent=(e.message||'Plans could not be listed.')+' Enter a plan key below instead.';}
  }
  function planBadge(p){const a=approved?.plan;if(!a||a.key!==p.key)return null;if(a.version===p.version)return ['approved','Approved'];return p.version>a.version?['changed','Changed since approval (v'+a.version+' to v'+p.version+')']:null;}
  function renderPlans(truncated){const list=$('planList');list.replaceChildren();
    plans.forEach((p,index)=>{const button=document.createElement('button');button.type='button';button.className='plan';button.dataset.plan=String(index);button.setAttribute('aria-current',String(sourceRead?.input.key===p.key&&sourceRead?.input.expected_knowledge_version===p.version));
      const title=text('strong',p.title||p.key),badge=planBadge(p);if(badge)title.append(text('span',badge[1],'badge '+badge[0]));
      button.append(title,text('span',p.key+' / version '+p.version+' / '+p.status+' / by '+p.by_agent,'meta'));if(p.summary)button.append(text('span',p.summary,'meta'));
      const item=document.createElement('li');item.append(button);list.append(item);});
    $('plansNote').textContent=!plans.length?(truncated?'No plans found among the newest entries. Enter a key to open an older one.':'No proposed or active plans in this exact scope.'):plans.length+' plan'+(plans.length===1?'':'s')+'. Choose one to inspect.'+(truncated?' Only the newest plans are listed; enter a key for older ones.':'');
  }
  function markPlan(){$('planList').querySelectorAll('[data-plan]').forEach(b=>{const p=plans[Number(b.dataset.plan)];b.setAttribute('aria-current',String(!!p&&sourceRead?.input.key===p.key&&sourceRead?.input.expected_knowledge_version===p.version));});}
  // Line diff (LCS) with unchanged runs collapsed; null when too large to compare here.
  function lineDiff(before,after){const x=before.split('\n'),y=after.split('\n'),n=x.length,m=y.length;if(n*m>400000)return null;
    const w=m+1,t=new Uint32Array((n+1)*w);for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)t[i*w+j]=x[i]===y[j]?t[(i+1)*w+j+1]+1:Math.max(t[(i+1)*w+j],t[i*w+j+1]);
    const out=[];let i=0,j=0;while(i<n&&j<m){if(x[i]===y[j]){out.push(['same',x[i]]);i++;j++;}else if(t[(i+1)*w+j]>=t[i*w+j+1])out.push(['del',x[i++]]);else out.push(['add',y[j++]]);}
    while(i<n)out.push(['del',x[i++]]);while(j<m)out.push(['add',y[j++]]);
    const near=k=>out.slice(Math.max(0,k-2),k+3).some(l=>l[0]!=='same'),result=[];let skipped=0;
    const flush=()=>{if(skipped)result.push(['skip',skipped+' unchanged line'+(skipped===1?'':'s')]);skipped=0;};
    out.forEach((l,k)=>{if(l[0]!=='same'||near(k)){flush();result.push(l);}else skipped++;});flush();return result;}
  function renderChanges(data){const root=document.createElement('section');root.id='changes';root.className='changes';root.setAttribute('aria-label','Changes since approval');
    const src=$('source');src.insertBefore(root,src.children[3]||null);
    const head=data.current.current,plan=head?.approval.plan,record=data.source;
    if(!head){root.append(text('p','No plan is approved in this scope yet. Approving this revision makes it the first approved head.'));return;}
    if(plan.revision_id===record.id){root.append(text('p','This is the approved revision (approval #'+head.id+').'));return;}
    const before=approved&&approved.id===head.id&&approved.source&&approved.source.id===plan.revision_id?approved.source:null;
    if(!before||typeof before.content!=='string'){root.append(text('p','The approved revision is not available for comparison. Read the current approval again.'));return;}
    root.append(text('h4','Changes since approval #'+head.id),text('p',before.key===record.key?record.key+': version '+before.version+' to version '+record.version+'.':'Replaces approved plan '+before.key+' (version '+before.version+') with '+record.key+' (version '+record.version+').'));
    const list=document.createElement('dl');let changed=0;
    for(const [name,label] of [['title','Title'],['summary','Summary'],['status','Status'],['task_id','Linked task']]){const was=String(before[name]??'none'),now=String(record[name]??'none');if(was===now)continue;changed++;
      const value=document.createElement('dd');value.append(text('del',was),document.createTextNode(' to '),text('ins',now));list.append(text('dt',label),value);}
    if(changed)root.append(list);
    const lines=lineDiff(before.content,record.content);
    if(lines===null){root.append(text('p','The plan text is too long to compare line by line here. Read both revisions in full.'));return;}
    const added=lines.filter(l=>l[0]==='add').length,removed=lines.filter(l=>l[0]==='del').length;
    if(!added&&!removed){root.append(text('p',changed?'The plan text itself is unchanged.':'No differences in title, summary, status or plan text.'));return;}
    const diff=document.createElement('div');diff.className='diff';diff.tabIndex=0;diff.setAttribute('role','group');diff.setAttribute('aria-label','Plan text changes');
    for(const [kind,value] of lines){const line=text('span',(kind==='add'?'+ ':kind==='del'?'- ':kind==='skip'?'... ':'  ')+value,kind==='skip'?'same':kind);line.dataset.diff=kind;
      if(kind==='add'||kind==='del')line.setAttribute('aria-label',(kind==='add'?'Added: ':'Removed: ')+value);diff.append(line);}
    root.append(text('p',added+' line'+(added===1?'':'s')+' added, '+removed+' removed.'),diff);
  }
  const typedIds=()=>field('approvalForm','task_ids').value.split(',').map(v=>v.trim()).filter(v=>v&&v!=='none');
  function syncBoxes(){const ids=new Set(typedIds());$('taskOptions').querySelectorAll('[data-task]').forEach(b=>{if(!b.disabled)b.checked=ids.has(b.value);});}
  function syncInput(){const boxes=[...$('taskOptions').querySelectorAll('[data-task]')],listed=new Set(boxes.map(b=>b.value));field('approvalForm','task_ids').value=[...boxes.filter(b=>b.checked).map(b=>b.value),...typedIds().filter(v=>!listed.has(v))].join(', ');}
  async function loadTasks(read){const ticket=scope;clearPicker();$('pickerNote').textContent='Loading tasks in this scope...';
    try{const data=await request('tasks',{...ticket});if(scope!==ticket||sourceRead!==read)return;
      if(!sameScope(data.scope)||!Array.isArray(data.tasks))throw Error('Invalid task list response.');
      const declared=new Set(approved?.tasks||[]),active=['backlog','open','claimed','working','blocked'],rank=t=>declared.has(t.id)?0:active.includes(t.state)?1:2;
      const all=data.tasks.filter(t=>t.project===ticket.project&&t.team===ticket.team).sort((a,b)=>rank(a)-rank(b)||b.id-a.id),shown=all.slice(0,100);
      for(const t of shown){const item=document.createElement('li'),label=document.createElement('label'),box=document.createElement('input'),body=document.createElement('span');
        box.type='checkbox';box.value=String(t.id);box.dataset.task=String(t.id);if(declared.has(t.id)){box.checked=true;box.disabled=true;}
        body.append(text('strong','#'+t.id+' '+t.title),text('span',' / '+t.state+(declared.has(t.id)?' / already declared':''),'meta'));label.append(box,body);item.append(label);$('taskOptions').append(item);}
      syncBoxes();const total=Math.max(Number(data.total)||0,all.length);
      $('pickerNote').textContent=!all.length?'No tasks in this exact project and team. Type none to approve without tasks.':total>shown.length?'Showing '+shown.length+' of '+total+' tasks. Type other IDs below.':'Select the tasks this plan affects. Declared tasks stay selected.';
    }catch(e){if(scope===ticket&&sourceRead===read)$('pickerNote').textContent=(e.message||'Tasks could not be listed.')+' Type task IDs below instead.';}
  }
  const initial=new URLSearchParams(location.search),embedded=initial.get('embed')==='1';
  const headerScope=embedded && parent!==window && parent.document.documentElement.dataset.busV2==='true';
  function scopeValue(key){return embedded && key!=='repo_id' ? initial.get(key) : field('scope',key).value;}
  $('scope').addEventListener('input',event=>{
    invalidate();
    if(!headerScope || event.target!==field('scope','repo_id') || event.isComposing)return;
    // An edit immediately retires any approval preview. Only the latest
    // repository filter can trigger a read, never a preview or confirmation.
    const ticket=generation;
    setTimeout(()=>{if(ticket===generation)$('scope').requestSubmit();},300);
  });
  $('scope').onsubmit=e=>{
    e.preventDefault();invalidate();
    scope={project:scopeValue('project'),team:scopeValue('team')||null,repo_id:scopeValue('repo_id')||null};
    const selected={...scope},query=params(selected);
    if(embedded)query.set('embed','1');
    history.replaceState(null,'','/approved-plans?'+query);
    run(async valid=>{const data=await request('current',selected);if(!valid())return;showCurrent(data);$('workspace').hidden=false;});
  };
  $('sourceForm').addEventListener('input',()=>{generation++;busy=false;sourceRead=null;clearPreview();clearPicker();markPlan();$('source').replaceChildren();$('approvalForm').hidden=true;document.querySelectorAll('button').forEach(b=>b.disabled=false);});
  $('effectsForm').addEventListener('input',()=>{generation++;busy=false;effectsRead=null;clearPreview();$('effects').replaceChildren();$('reconcileForm').hidden=true;document.querySelectorAll('button').forEach(b=>b.disabled=false);});
  $('sourceForm').onsubmit=e=>{e.preventDefault();clearPreview();sourceRead=null;$('approvalForm').hidden=true;$('source').replaceChildren();run(async valid=>{const input={...scope,key:field('sourceForm','key').value,expected_knowledge_version:positive('sourceForm','expected_knowledge_version'),expected_approval_id:positive('sourceForm','expected_approval_id',true)};const data=await request('source',input);if(!valid())return;if(!sameScope(data.scope)||!sameScope(data.source)||data.source.key!==input.key||data.source.version!==input.expected_knowledge_version||(data.current.current?.id??0)!==input.expected_approval_id||typeof data.inspection!=='string')throw Error('Invalid source inspection response.');showSource($('source'),data.source);sourceRead={input,inspection:data.inspection};$('approvalForm').reset();$('approvalForm').hidden=false;
    const read=sourceRead,declared=data.current.current?.approval.affected_task_ids??[];if(declared.length)field('approvalForm','task_ids').value=declared.join(', ');
    renderChanges(data);markPlan();loadTasks(read);reveal($('source').querySelector('h3'));});};
  $('effectsForm').onsubmit=e=>{e.preventDefault();clearPreview();effectsRead=null;$('effects').replaceChildren();$('reconcileForm').hidden=true;run(async valid=>{const input={...scope,task_id:positive('effectsForm','task_id'),expected_approval_id:positive('effectsForm','expected_approval_id')};const data=await request('effects',input);if(!valid())return;if(!sameScope(data.scope)||data.task.id!==input.task_id||data.task.project!==scope.project||data.task.team!==scope.team||data.current.current?.id!==input.expected_approval_id||typeof data.inspection!=='string')throw Error('Invalid effects inspection response.');
    const root=$('effects');root.append(text('h3','Task #'+data.task.id+' / '+data.task.title),text('p','Inspect actual files, external effects and the owner reports separately. Approval does not stop a process or undo effects.','warning'));json(root,'Task snapshot',data.task);
    root.append(text('h3','Prior attempts'));for(const a of data.attempts){root.append(text('p','Attempt #'+a.id+' / '+a.state+' / '+(a.summary||'No outcome reported')));json(root,'Attempt #'+a.id+' evidence',a);}if(!data.attempts.length)root.append(text('p','No attempts in the current task scope.'));
    json(root,'Work events',data.work_events);reveal(root.querySelector('h3'));
    const unresolved=data.attempts.some(a=>['running','needs_reconciliation'].includes(a.state));
    if(unresolved){root.append(text('p','Unresolved attempts block reconciliation. The task owner must inspect effects and reconcile those records separately, then inspect again.','warning'));return;}
    if(!data.current.tasks.some(gate=>gate.task_id===input.task_id&&gate.needs_reconciliation===1)){root.append(text('p','This task\'s plan change is already reconciled.'));return;}
    effectsRead={input,inspection:data.inspection};$('reconcileForm').reset();$('reconcileForm').hidden=false;});};
  function preview(input){clearPreview();run(async valid=>{const data=await request('preview',input,true);if(!valid())return;if(!sameScope(data.preview?.scope)||data.preview.action!==input.action||typeof data.confirmation!=='string')throw Error('Invalid change preview.');confirmation=data.confirmation;showPreview(data.preview);$('confirmForm').reset();$('confirm').textContent=input.action==='approve'?'Approve exact revision':'Reconcile task';$('previewSection').hidden=false;$('previewSection').dataset.origin=input.action==='approve'?'approvalForm':'reconcileForm';reveal($('previewSection').querySelector('h2'));});}
  $('approvalForm').onsubmit=e=>{e.preventDefault();if(!sourceRead||busy)return;try{const raw=field('approvalForm','task_ids').value.trim();let ids=[];if(raw!=='none'){if(!/^[1-9][0-9]*(\s*,\s*[1-9][0-9]*)*$/.test(raw))throw Error('Declare comma-separated positive task IDs, or none.');ids=raw.split(',').map(Number);if(ids.some(id=>!Number.isSafeInteger(id))||ids.length>50||new Set(ids).size!==ids.length)throw Error('Declare at most 50 distinct safe task IDs.');}preview({action:'approve',...sourceRead.input,inspection:sourceRead.inspection,task_ids:ids,reason:field('approvalForm','reason').value,confirmed_source_reviewed:field('approvalForm','reviewed').checked});}catch(err){const ids=field('approvalForm','task_ids');$('idsError').hidden=false;$('idsError').textContent=err.message;ids.setAttribute('aria-invalid','true');ids.focus();}};
  $('reconcileForm').onsubmit=e=>{e.preventDefault();if(!effectsRead||busy)return;preview({action:'reconcile',...effectsRead.input,inspection:effectsRead.inspection,reason:field('reconcileForm','reason').value,confirmed_effects_reviewed:field('reconcileForm','reviewed').checked});};
  for(const id of ['approvalForm','reconcileForm'])$(id).addEventListener('input',()=>{clearPreview();if(busy){generation++;busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false);}});
  $('cancel').onclick=()=>{
    const origin=$($('previewSection').dataset.origin);
    clearPreview();
    origin.querySelector('button.primary').focus();
  };
  $('previewSection').addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!busy){e.preventDefault();$('cancel').click();}
  });
  $('planList').addEventListener('click',e=>{const b=e.target.closest('[data-plan]'),p=b&&plans[Number(b.dataset.plan)];if(!p||busy)return;field('sourceForm','key').value=p.key;field('sourceForm','expected_knowledge_version').value=String(p.version);$('sourceForm').requestSubmit();});
  $('taskOptions').addEventListener('change',e=>{if(e.target.matches('[data-task]')){clearIdsError();syncInput();}});
  field('approvalForm','task_ids').addEventListener('input',()=>{clearIdsError();syncBoxes();});
  $('confirmForm').onsubmit=e=>{e.preventDefault();if(!confirmation||busy)return;const saved=confirmation;run(async valid=>{await request('confirm',{confirmation:saved,confirmed:field('confirmForm','confirmed').checked},true);if(!valid())return;clearReview();$('status').textContent='Change recorded. Read current approval to inspect the latest state.';const data=await request('current',scope);if(valid()){showCurrent(data);reveal($('status'));}});};
  addEventListener('popstate',invalidate);addEventListener('hashchange',invalidate);addEventListener('pagehide',invalidate);
  const pageHeader=document.querySelector('header');
  if(embedded){
    document.body.classList.add('embed');
    pageHeader.replaceChildren(pageHeader.querySelector('h1'));
  }
  pageHeader.hidden=false;
  for(const key of ['project','team','repo_id']){
    const input=field('scope',key);
    input.value=initial.get(key)||'';
    input.readOnly=embedded && key!=='repo_id';
  }
  if(embedded){
    $('scope').classList.add('embedded');
    if(!scopeValue('project')||['project','team','repo_id'].some(key=>initial.getAll(key).length>1||
      initial.get(key)==='__null__'||/[*\r\n]/.test(initial.get(key)||''))){
      $('scope').hidden=true;$('error').textContent='Choose an exact project and, optionally, a team in the cockpit.';return;
    }
    if(headerScope){
      $('scope').classList.add('header-scope');
      for(const key of ['project','team'])field('scope',key).closest('label').hidden=true;
      $('scope').querySelector('button').hidden=true;
    }
  }
  if(field('scope','project').value)$('scope').requestSubmit();
})();`;
