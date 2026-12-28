import { escapeContext as e } from "./context-ui.js";
import { searchCss, timestamp } from "./history-ui.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { SemanticSearchInput, SemanticExpandInput, searchSemanticKnowledge, expandSemanticKnowledge } from "../semantic.js";
import { SemanticKnowledgeScope } from "../core/semantic-knowledge.js";
import { searchKnowledge } from "../bus.js";
import { workspaceIcons as icons } from "./workspace-ui.js";

const prefix = SemanticKnowledgeScope.shape.key_prefix.unwrap().nullable();
const searchInput = SemanticSearchInput.extend({ key_prefix: prefix }).strict();
const expandInput = SemanticExpandInput.extend({ key_prefix: prefix }).strict();
const scopeOf = (input: z.infer<typeof searchInput> | z.infer<typeof expandInput>) => ({
  project: input.project, team: input.team, repo_id: input.repo_id, key_prefix: input.key_prefix,
});

export async function semanticUiOperation(action: "search" | "expand", raw: unknown) {
  if (action === "search") {
    const input = searchInput.parse(raw);
    return { scope: scopeOf(input), result: await searchSemanticKnowledge({ ...input, key_prefix: input.key_prefix ?? undefined }) };
  }
  const input = expandInput.parse(raw);
  return { scope: scopeOf(input), result: expandSemanticKnowledge({ ...input, key_prefix: input.key_prefix ?? undefined }) };
}

const css = searchCss + `
.check{display:flex;align-items:center;gap:7px;width:fit-content;cursor:pointer}
.check input{width:15px;min-height:15px;height:15px;margin:0}
.options{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px}
.options details{flex:1}
.options details[open]{flex-basis:100%}
#mode{font-size:12px;font-weight:550;color:var(--muted)}
#mode[data-state=ready]{color:var(--accent)}
#mode[data-state=unavailable],#mode[data-state=partial]{color:var(--warn)}
.hit-head{display:grid;align-items:center;grid-template-columns:1fr auto;gap:10px}
.hit-head h3{font-size:15px}
#suggestions .note-title{display:inline-flex;align-items:center;gap:8px}
#suggestions .note-title svg{color:var(--accent)}
#suggestions .note-title button{color:var(--text)}
#suggestions .note-title button:hover{color:var(--accent)}
#suggestions .meta{gap:6px 12px}
#suggestions .excerpt{padding-inline-start:25px}
#suggestions .actions{padding-inline-start:25px}
.options summary{white-space:nowrap}
#results .rank{color:var(--blue)}
#results .actions{gap:6px 12px}
#search-form details .fields{margin-bottom:8px}
#search-form>.fields{grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr))}
#search-form:not(:has([name=team_mode]:enabled))>.fields{grid-template-columns:repeat(2,minmax(0,1fr))}
@media(max-width:400px){.options details{flex-basis:100%}}
.full-source{display:grid;gap:10px;padding-left:14px;border-left:2px solid var(--accent);margin-block:6px}
.full-source .excerpt{line-height:1.65}

#summary summary{font-weight:400}
#suggestions article{gap:4px}
#suggestions .excerpt{font-size:13px}
#suggestions button{border:0;background:none;padding:0;text-align:start;font-size:14px}
#suggestions button:hover{text-decoration:underline}
@media(max-width:480px){.hit-head{grid-template-columns:1fr;justify-items:start;gap:6px}}
`;

function suggestions(project: string, team: string) {
  // The list API treats omitted repo_id as all repositories. Never serialize
  // that page, its counts or its cursor into an unbound recall document.
  const page = searchKnowledge({ project, team: team || undefined, status: "active",
    limit: 30, preview_chars: 200, budget_chars: 24000 });
  const entries = page.items.filter(row => row.project === project && row.team === (team || null)
    && row.repo_id === null && row.status === "active").slice(0, 8);
  return `<section id="suggestions"><div class="row result-head">
    <h2 class="preview-heading">Recent notes</h2>
    <span class="meta">${e(project)} / ${e(team || "Unteamed")} / Unbound</span></div>
    ${entries.map(row => `<article>
      <div class="row"><h3 class="note-title">${icons["book-open"]}<button type="button" data-query="${e(row.title)}" title="Use title as query">${e(row.title)}</button></h3>
      <span class="meta">${timestamp(row.created_at)}</span></div>
      <p class="excerpt">${e(row.summary)}${row.preview_truncated ? "..." : ""}</p>
      <div class="actions meta"><span>${e(row.by_agent)}</span><span>${e(row.kind.replaceAll("_"," "))}</span>
      <span>${e(row.key)} &middot; v${row.version}</span>
      <button type="button" data-query="${e(row.title)}">${icons.search}Use as query</button></div>
    </article>`).join("") || '<p class="empty">No active, unbound notes in recent records.</p>'}</section>`;
}

function html(token: string, params: URLSearchParams): string {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid UI request token");
  const embed = params.get("embed") === "1";
  const project = params.get("project") || "";
  const team = params.get("team") || "";
  const lock = embed ? "readonly" : "";
  const scope = new URLSearchParams();
  if (project) scope.set("project",project);
  if (team) scope.set("team",team);
  const knowledge = new URLSearchParams({v:"knowledge"});
  if (project) { knowledge.set("p",project); knowledge.set("t",team || "__null__"); }
  const nav = embed ? "" : `<nav aria-label="Local navigation"><a href="/">Local cockpit</a><a href="/#${e(knowledge)}">Knowledge</a><a href="/history${scope.size ? "?"+e(scope) : ""}">Message history</a></nav>`;
  const start = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="semantic-token" content="${token}"><title>Find related notes | Agent Bus Local</title><link rel="stylesheet" href="/semantic.css"><link rel="stylesheet" href="/ui-kit.css"><script defer src="/ui-kit.js"></script></head>
<body class="semantic${embed ? " embed" : ""}"><main>${nav}<header class="row"><h1>Find related notes</h1><span class="meta">Sources are not verified answers.</span></header>`;
  if ((embed && !project) || project === "*" || project === "__null__" || team === "__null__") {
    return start + '<p class="empty">Select a project to search knowledge.</p></main></body></html>';
  }
  let recent = "";
  if (project) {
    try { recent = suggestions(project,team); }
    catch { recent = '<p id="suggestions" role="alert">Recent notes unavailable for this scope.</p>'; }
  }
  return start + `<script src="/semantic.js" defer></script>
<form id="search-form" method="post" autocomplete="off">
<div class="query-row"><label>Search query<input name="query" type="search" required maxlength="2048" placeholder="Title or summary"></label><button class="primary" id="search-button" type="submit">${icons.search}Search</button></div>
<div class="fields">
<label>Exact project<input name="project" value="${e(project)}" required maxlength="128" ${lock}></label>
<div class="scope-field"><label ${embed ? "hidden" : ""}>Team scope<select name="team_mode" aria-label="Team scope" ${embed ? "disabled" : ""}><option value="null">Unteamed</option><option value="named" ${team ? "selected" : ""}>Named team</option></select></label>
<label>Exact team<input name="team" value="${e(team)}" placeholder="Unteamed" maxlength="128" ${lock}></label></div>
<div class="scope-field"><label>Repository scope<select name="repo_mode" aria-label="Repository scope"><option value="null">Unbound</option><option value="named">Named repo</option></select></label><label>Exact repository<input name="repo_id" maxlength="128" disabled></label></div>
<div class="scope-field"><label>Key scope<select name="prefix_mode" aria-label="Key scope"><option value="null">All keys</option><option value="named">Key prefix</option></select></label><label>Exact key prefix<input name="key_prefix" maxlength="200" disabled></label></div>
</div><div class="options"><details><summary>Filters and limits</summary><div class="fields"><label>Exact source path<input name="path" maxlength="512"></label><label>Result limit<input name="limit" type="number" min="1" max="100" step="1" value="10" required></label><label>Preview characters<input name="preview_chars" type="number" min="0" max="1000" step="1" value="160" required></label><label>Result character budget<input name="budget_chars" type="number" min="512" max="131072" step="1" value="8000" required></label><label>Source character budget<input name="source_budget" type="number" min="512" max="131072" step="1" value="16000" required></label></div></details>
<label class="check"><input type="checkbox" name="refresh_index">Refresh semantic index</label><a class="meta" href="/semantic?${e(params)}">Reset</a></div></form>
${recent}
<div class="result-head row" id="result-head" hidden><h2 id="count">Results</h2><span id="mode" role="status"></span></div>
<p id="error" class="error" role="alert" hidden></p><div id="summary" class="meta"></div><section id="results" aria-label="Recall results" aria-busy="false"></section>
</main></body></html>`;
}

const js = String.raw`'use strict';
(()=>{
  const form=document.getElementById('search-form'),results=document.getElementById('results'),mode=document.getElementById('mode'),summary=document.getElementById('summary'),error=document.getElementById('error'),searchButton=document.getElementById('search-button');
  const count=document.getElementById("count");
  const token=document.querySelector('meta[name=semantic-token]').content;
  let generation=0,controller=null;
  const field=name=>form.elements.namedItem(name);
  // Each cockpit selection opens a new frame. Keep searches and expansions
  // bound to its validated URL, independent of restored form values.
  const initial=new URLSearchParams(location.search);
  const headerScope=initial.get('embed')==='1'
    ? {project:initial.get('project'),team:initial.get('team')||null} : null;
  if(headerScope){
    field('project').closest('label').hidden=true;
    field('team').closest('.scope-field').hidden=true;
  }
  const setMode=(state,label)=>{mode.dataset.state=state;mode.textContent=label;};
  const heading=document.getElementById('result-head');
  function invalidate(){document.getElementById('suggestions')?.remove();heading.hidden=true;count.textContent='Results';generation++;controller?.abort();controller=null;results.replaceChildren();results.setAttribute('aria-busy','false');summary.textContent='';error.textContent='';error.hidden=true;searchButton.disabled=false;setMode('idle','');}
  document.querySelectorAll('#suggestions [data-query]').forEach(button=>button.addEventListener('click',()=>{
    const query=field('query');query.value=button.dataset.query;invalidate();query.focus();
  }));
  function sync(){for(const [select,input] of [['team_mode','team'],['repo_mode','repo_id'],['prefix_mode','key_prefix']]){const named=field(select).value==='named';const el=field(input);el.disabled=!named;el.required=named;el.closest('label').hidden=!named&&!el.readOnly;}}
  function scope(){
    const selected=headerScope || {project:field('project').value,team:field('team_mode').value==='named'?field('team').value:null};
    return {...selected,repo_id:field('repo_mode').value==='named'?field('repo_id').value:null,
      key_prefix:field('prefix_mode').value==='named'?field('key_prefix').value:null};
  }
  const sameScope=(a,b)=>a&&['project','team','repo_id','key_prefix'].every(k=>Object.hasOwn(a,k)&&a[k]===b[k]);
  const sameCitation=(a,b)=>a&&a.scope&&['kind','source_id','version','source_hash','projection_hash'].every(k=>a[k]===b[k])&&['namespace','project','team','area','repo_id'].every(k=>a.scope[k]===b.scope[k]);
  async function request(action,input,signal){const response=await fetch('/api/semantic/'+action,{method:'POST',headers:{'content-type':'application/json','x-agent-bus-ui':token},body:JSON.stringify(input),cache:'no-store',signal});const data=await response.json();if(!response.ok||data.error)throw Error(data.error?.message||'Request failed.');return data;}
  function element(tag,text,className){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;}
  function show(data,chosen,ticket,signal,sourceBudget,query){
    const terms=[...new Set(query.trim().toLowerCase().split(/\s+/))];
    const packet=data.result;
    if(!sameScope(data.scope,chosen)||!packet||!['disabled','ready','unavailable','partial'].includes(packet.semantic_status)||!Array.isArray(packet.items))throw Error('Unexpected scoped response.');
    const status={disabled:'Disabled - literal results',ready:'Ready',unavailable:'Unavailable - literal results',partial:'Partial index'};
    setMode(packet.semantic_status,status[packet.semantic_status]);
    count.textContent=packet.items.length+(packet.items.length===1?' result':' results');
    const stats=element('details');
    stats.append(element('summary',[chosen.project,chosen.team||'Unteamed',chosen.repo_id||'Unbound',chosen.key_prefix].filter(Boolean).join(' / ')),
      element('p',packet.candidates+' candidates / '+packet.used_chars+' characters'));
    summary.append(stats);
    if(packet.truncated)summary.append(element('p','Result or character limit reached.'));
    if(!packet.items.length)results.append(element('p','No matches in this scope.','empty'));
    for(const hit of packet.items){
      const ref=hit.citation;
      if(!ref||ref.kind!=='knowledge'||!ref.scope||ref.scope.project!==chosen.project||ref.scope.team!==chosen.team||ref.scope.repo_id!==chosen.repo_id||ref.scope.area!==null||typeof hit.excerpt!=='string')throw Error('Unexpected citation scope.');
      const article=element('article'),head=element('div',undefined,'hit-head'),expand=element('button','Expand source');
      const [title,...lines]=hit.excerpt.split('\n');
      const id='Knowledge #'+ref.source_id;
      expand.type='button';
      head.append(element('h3',title||id));article.append(head);
      if(lines.length)article.append(element('p',lines.join('\n'),'excerpt'));
      const reasons=[],ranks=[];
      if(hit.literal_rank!==null){
        const words=terms.filter(t=>hit.excerpt.toLowerCase().includes(t));
        reasons.push(words.length?'Matched in preview: '+words.slice(0,5).join(', '):'Text match beyond preview');
        ranks.push('Literal #'+hit.literal_rank);
      }
      if(hit.semantic_rank!==null){
        reasons.push('Similar title or summary');
        ranks.push('Semantic #'+hit.semantic_rank);
      }
      article.append(element('p',reasons.join(' / '),'meta rank'));
      const info=element('div',undefined,'actions meta');
      info.append(element('span',id+' / v'+ref.version),element('span',ranks.join(' / ')));
      const details=element('details');details.append(element('summary','Citation'),element('pre',JSON.stringify(ref,null,2)));
      info.append(details);article.append(info);
      const full=element('section',undefined,'full-source');full.hidden=true;article.append(full);results.append(article);
      full.id='source-'+ref.source_id;
      expand.setAttribute('aria-controls',full.id);expand.setAttribute('aria-expanded','false');
      const close=element('button','Collapse');close.type='button';close.hidden=true;
      const actions=element('div',undefined,'actions');head.append(actions);actions.append(expand,close);
      let expansion=0;
      close.addEventListener('click',()=>{
        expansion++;full.hidden=true;full.replaceChildren();close.hidden=true;
        expand.setAttribute('aria-expanded','false');expand.disabled=false;expand.textContent='Expand source';expand.focus();
      });
      expand.addEventListener('click',async()=>{
        expand.setAttribute('aria-expanded','true');close.hidden=false;
        const mine=++expansion;const current=()=>generation===ticket&&expansion===mine&&article.isConnected;
        expand.disabled=true;full.replaceChildren(element('p','Loading source...','meta'));full.hidden=false;
        try{const data=await request('expand',{...chosen,citation:ref,budget_chars:sourceBudget},signal);if(!current())return;
          if(!sameScope(data.scope,chosen)||!sameCitation(data.result?.citation,ref)||typeof data.result?.content!=='string')throw Error('Unexpected source citation.');
          const record=JSON.parse(data.result.content);
          if(!record||typeof record!=='object'||typeof record.title!=='string'||typeof record.summary!=='string'||typeof record.content!=='string')throw Error('Unexpected source record.');
          const raw=element('details');raw.append(element('summary','Complete record data'),element('pre',data.result.content));
          full.replaceChildren(element('h2',record.title),element('p',record.summary),element('p',record.content,'excerpt'),raw);expand.textContent='Reload source';
        }catch(problem){if(!current())return;full.replaceChildren(element('p',problem.message||'Source unavailable.','error'));}
        finally{if(current())expand.disabled=false;}
      });
    }
  }
  form.addEventListener('invalid',event=>{const details=event.target.closest('details');if(details)details.open=true;},true);
  form.addEventListener('input',()=>{sync();invalidate();});form.addEventListener('change',()=>{sync();invalidate();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(!form.reportValidity())return;invalidate();const ticket=generation,chosen=scope();controller=new AbortController();const signal=controller.signal;
    const input={...chosen,query:field('query').value,limit:Number(field('limit').value),preview_chars:Number(field('preview_chars').value),budget_chars:Number(field('budget_chars').value),refresh_index:field('refresh_index').checked};
    if(field('path').value!=='')input.path=field('path').value;const sourceBudget=Number(field('source_budget').value);
    heading.hidden=false;searchButton.disabled=true;results.setAttribute('aria-busy','true');setMode('loading','Searching...');
    try{const data=await request('search',input,signal);if(generation!==ticket)return;show(data,chosen,ticket,signal,sourceBudget,input.query);}
    catch(problem){if(generation!==ticket)return;results.replaceChildren();summary.textContent='';error.textContent=problem.message||'Search unavailable.';error.hidden=false;setMode('unavailable','Unavailable');}
    finally{if(generation===ticket){searchButton.disabled=false;results.setAttribute('aria-busy','false');}}
  });
  addEventListener('pagehide',invalidate);sync();
})();`;

async function readBody(req: IncomingMessage): Promise<unknown> {
  const max = 16384;
  if (req.headers["content-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) > max) throw new Error("Invalid body");
  const chunks: Buffer[] = []; let size = 0;
  const timer = setTimeout(() => req.destroy(), 5000);
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += value.byteLength;
      if (size > max) { req.resume(); throw new Error("Invalid body"); }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { clearTimeout(timer); }
}

/** Route hooks supply the existing loopback/origin/token guards; no standalone public server. */
export async function handleSemanticUi(req: IncomingMessage, res: ServerResponse, url: URL, token: string,
  access: { navigationAllowed(): boolean; postAllowed(): boolean }): Promise<boolean> {
  const asset = ["/semantic", "/semantic.css", "/semantic.js"].includes(url.pathname);
  const action = url.pathname === "/api/semantic/search" ? "search" : url.pathname === "/api/semantic/expand" ? "expand" : null;
  if (!asset && !action) return false;
  const send = (status: number, body: string, type = "application/json; charset=utf-8") => {
    const frame = status === 200 && url.pathname === "/semantic" && url.searchParams.get("embed") === "1"
      && req.headers["sec-fetch-site"] === "same-origin";
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors " + (frame ? "'self'" : "'none'") }); res.end(body);
  };
  if (req.method !== (asset ? "GET" : "POST")) { send(405, JSON.stringify({ error: { code: "METHOD_NOT_ALLOWED", message: "Unsupported semantic UI method." } })); return true; }
  if (!(asset ? access.navigationAllowed() : access.postAllowed())) { send(403, JSON.stringify({ error: { code: "FORBIDDEN", message: "Same-origin loopback UI required." } })); return true; }
  const p = url.searchParams;
  if (url.search && (url.pathname !== "/semantic" || new Set(p.keys()).size !== p.size ||
      [...p.keys()].some(k => !["project","team","embed"].includes(k)) || (p.has("embed") && p.get("embed") !== "1") ||
      (p.get("project") && p.get("project") !== "*" && !SemanticKnowledgeScope.shape.project.safeParse(p.get("project")).success) ||
      (p.get("team") && !SemanticKnowledgeScope.shape.team.safeParse(p.get("team")).success))) {
    send(400, JSON.stringify({ error: { code: "INVALID_INPUT", message: "Invalid page parameters." } })); return true;
  }
  if (asset) { send(200, url.pathname.endsWith(".css") ? css : url.pathname.endsWith(".js") ? js : html(token,p),
    url.pathname.endsWith(".css") ? "text/css; charset=utf-8" : url.pathname.endsWith(".js") ? "application/javascript; charset=utf-8" : "text/html; charset=utf-8"); return true; }
  try { send(200, JSON.stringify(await semanticUiOperation(action!, await readBody(req)))); }
  catch { send(400, JSON.stringify({ error: { code: "SEMANTIC_UNAVAILABLE", message: "Recall or source unavailable. Check exact scope, input bounds, source freshness and external operator configuration." } })); }
  return true;
}
