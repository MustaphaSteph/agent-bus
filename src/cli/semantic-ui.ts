import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { SemanticSearchInput, SemanticExpandInput, searchSemanticKnowledge, expandSemanticKnowledge } from "../semantic.js";
import { SemanticKnowledgeScope } from "../core/semantic-knowledge.js";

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

const css = String.raw`
body.semantic{height:auto;min-height:100dvh;overflow:auto;line-height:1.5;letter-spacing:0}
.semantic main{max-width:1040px;margin:0 auto;padding:24px 24px 48px}.semantic nav{display:flex;gap:20px;flex-wrap:wrap;margin-bottom:20px}
.semantic a{color:var(--blue)}.semantic h1{font-size:24px;margin:0}.semantic h2{font-size:17px;margin:0}.semantic p{margin:8px 0}
.semantic .eyebrow,.semantic .meta{color:var(--muted);font-size:13px}.semantic .eyebrow{margin:0 0 4px}.semantic header{padding-bottom:16px;border-bottom:1px solid var(--line)}
.semantic form{display:grid;gap:16px;padding:20px 0;border-bottom:1px solid var(--line)}.semantic .fields{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.semantic label{display:grid;gap:5px;min-width:0;font-size:13px;color:var(--muted)}.semantic .scope-field{display:grid;gap:6px;align-content:start;min-width:0}
.semantic input,.semantic select,.semantic button{font:inherit;color:var(--text);background:var(--panel-2);border:1px solid var(--line);border-radius:4px;padding:9px 10px;min-width:0;max-width:100%;letter-spacing:0}
.semantic input:focus-visible,.semantic select:focus-visible,.semantic button:focus-visible,.semantic a:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.semantic input:disabled{opacity:.45}.semantic button{cursor:pointer;min-height:40px}.semantic button:disabled{cursor:wait;opacity:.55}.semantic .primary{background:var(--blue);color:#fff;border-color:var(--blue);min-width:110px}
.semantic .query-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:end}.semantic .check{display:flex;align-items:center;gap:8px}.semantic .check input{width:16px;height:16px;margin:0}
.semantic details>summary{cursor:pointer;color:var(--muted);font-size:13px}.semantic details .fields{margin-top:12px}.semantic .result-head{display:flex;align-items:baseline;gap:12px;justify-content:space-between;flex-wrap:wrap;margin-top:20px}
.semantic #mode{font-size:13px;color:var(--muted)}.semantic #mode[data-state=ready]{color:#56bc91}.semantic #mode[data-state=unavailable],.semantic #mode[data-state=partial]{color:#e1b45c}
.semantic article{padding:16px 0;border-bottom:1px solid var(--line)}.semantic .hit-head{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.semantic .excerpt{white-space:pre-wrap}.semantic pre{font-size:12px;line-height:1.6;white-space:pre-wrap;margin:10px 0;overflow-wrap:anywhere;word-break:break-word}.semantic .full-source{border-left:2px solid var(--blue);padding-left:12px;margin-top:12px}
.semantic .error{color:#e88f8f;white-space:pre-wrap}.semantic :is(article,section,p,span,h1,h2){min-width:0;overflow-wrap:anywhere}.semantic [hidden]{display:none!important}
@media(max-width:800px){.semantic .fields{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:480px){.semantic main{padding:16px 14px 32px}.semantic .query-row{grid-template-columns:1fr}.semantic .primary{justify-self:start}.semantic nav{gap:14px}.semantic h1{font-size:22px}}
`;

function html(token: string): string {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid UI request token");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="semantic-token" content="${token}"><title>Knowledge recall | Agent Bus Local</title><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/semantic.css"><script src="/semantic.js" defer></script></head>
<body class="semantic"><main><nav aria-label="Local navigation"><a href="/">Local cockpit</a><a href="/#v=knowledge">Knowledge</a><a href="/history">History search</a></nav>
<header><p class="eyebrow">Agent Bus Local</p><h1>Knowledge recall</h1><p class="meta">Experimental retrieval. Sources are not verified answers.</p></header>
<form id="search-form"><div class="fields">
<div class="scope-field"><label>Exact project<input name="project" required maxlength="128" autocomplete="off"></label></div>
<div class="scope-field"><label>Team scope<select name="team_mode" aria-label="Team scope"><option value="null">Unteamed</option><option value="named">Named team</option></select></label><label>Exact team<input name="team" maxlength="128" disabled autocomplete="off"></label></div>
<div class="scope-field"><label>Repository scope<select name="repo_mode" aria-label="Repository scope"><option value="null">Unbound</option><option value="named">Named repository</option></select></label><label>Exact repository<input name="repo_id" maxlength="128" disabled autocomplete="off"></label></div>
<div class="scope-field"><label>Key scope<select name="prefix_mode" aria-label="Key scope"><option value="null">All keys in scope</option><option value="named">Key prefix</option></select></label><label>Exact key prefix<input name="key_prefix" maxlength="200" disabled autocomplete="off"></label></div>
</div><div class="query-row"><label>Search query<input name="query" type="search" required maxlength="2048" autocomplete="off"></label><button class="primary" id="search-button" type="submit">Search</button></div>
<label class="check"><input type="checkbox" name="refresh_index">Refresh semantic index</label>
<details><summary>Result bounds</summary><div class="fields"><label>Result limit<input name="limit" type="number" min="1" max="100" step="1" value="10" required></label><label>Preview characters<input name="preview_chars" type="number" min="0" max="1000" step="1" value="160" required></label><label>Result character budget<input name="budget_chars" type="number" min="512" max="131072" step="1" value="8000" required></label><label>Source character budget<input name="source_budget" type="number" min="512" max="131072" step="1" value="16000" required></label><label>Exact source path<input name="path" maxlength="512" autocomplete="off"></label></div></details></form>
<div class="result-head"><h2>Results</h2><span id="mode" role="status">Not searched</span></div><p id="error" class="error" role="alert" hidden></p><p id="summary" class="meta"></p><section id="results" aria-label="Recall results" aria-busy="false"></section>
</main></body></html>`;
}

const js = String.raw`'use strict';
(()=>{
  const form=document.getElementById('search-form'),results=document.getElementById('results'),mode=document.getElementById('mode'),summary=document.getElementById('summary'),error=document.getElementById('error'),searchButton=document.getElementById('search-button');
  const token=document.querySelector('meta[name=semantic-token]').content;
  let generation=0,controller=null;
  const field=name=>form.elements.namedItem(name);
  const setMode=(state,label)=>{mode.dataset.state=state;mode.textContent=label;};
  function invalidate(){generation++;controller?.abort();controller=null;results.replaceChildren();results.setAttribute('aria-busy','false');summary.textContent='';error.textContent='';error.hidden=true;searchButton.disabled=false;setMode('idle','Not searched');}
  function sync(){for(const [select,input] of [['team_mode','team'],['repo_mode','repo_id'],['prefix_mode','key_prefix']]){const named=field(select).value==='named';field(input).disabled=!named;field(input).required=named;}}
  function scope(){return {project:field('project').value,team:field('team_mode').value==='named'?field('team').value:null,repo_id:field('repo_mode').value==='named'?field('repo_id').value:null,key_prefix:field('prefix_mode').value==='named'?field('key_prefix').value:null};}
  const sameScope=(a,b)=>a&&['project','team','repo_id','key_prefix'].every(k=>Object.hasOwn(a,k)&&a[k]===b[k]);
  const sameCitation=(a,b)=>a&&a.scope&&['kind','source_id','version','source_hash','projection_hash'].every(k=>a[k]===b[k])&&['namespace','project','team','area','repo_id'].every(k=>a.scope[k]===b.scope[k]);
  async function request(action,input,signal){const response=await fetch('/api/semantic/'+action,{method:'POST',headers:{'content-type':'application/json','x-agent-bus-ui':token},body:JSON.stringify(input),cache:'no-store',signal});const data=await response.json();if(!response.ok||data.error)throw Error(data.error?.message||'Request failed.');return data;}
  function element(tag,text,className){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;}
  function show(data,chosen,ticket,signal,sourceBudget){
    const packet=data.result;
    if(!sameScope(data.scope,chosen)||!packet||!['disabled','ready','unavailable','partial'].includes(packet.semantic_status)||!Array.isArray(packet.items))throw Error('Unexpected scoped response.');
    const status={disabled:'Disabled - literal results',ready:'Ready',unavailable:'Unavailable - literal results',partial:'Partial index'};
    setMode(packet.semantic_status,status[packet.semantic_status]);
    summary.textContent=packet.items.length+' results / '+packet.candidates+' candidates / '+packet.used_chars+' characters'+(packet.truncated?' / Budget or result limit reached':'');
    if(!packet.items.length)results.append(element('p','No matches in this scope.','meta'));
    for(const hit of packet.items){
      const ref=hit.citation;
      if(!ref||ref.kind!=='knowledge'||!ref.scope||ref.scope.project!==chosen.project||ref.scope.team!==chosen.team||ref.scope.repo_id!==chosen.repo_id||ref.scope.area!==null||typeof hit.excerpt!=='string')throw Error('Unexpected citation scope.');
      const article=element('article'),head=element('div',undefined,'hit-head'),title=element('h2','Knowledge #'+ref.source_id+' / version '+ref.version),expand=element('button','Expand source');expand.type='button';
      head.append(title,expand);article.append(head,element('p',hit.excerpt,'excerpt'));
      const methods=[hit.literal_rank!==null?'Literal #'+hit.literal_rank:null,hit.semantic_rank!==null?'Semantic #'+hit.semantic_rank:null].filter(Boolean).join(' / ');
      article.append(element('p',methods,'meta'));
      const details=element('details');details.append(element('summary','Citation'),element('pre',JSON.stringify(ref,null,2)));article.append(details);
      const full=element('section',undefined,'full-source');full.hidden=true;article.append(full);results.append(article);
      let expansion=0;
      expand.addEventListener('click',async()=>{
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
  form.addEventListener('input',()=>{sync();invalidate();});form.addEventListener('change',()=>{sync();invalidate();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(!form.reportValidity())return;invalidate();const ticket=generation,chosen=scope();controller=new AbortController();const signal=controller.signal;
    const input={...chosen,query:field('query').value,limit:Number(field('limit').value),preview_chars:Number(field('preview_chars').value),budget_chars:Number(field('budget_chars').value),refresh_index:field('refresh_index').checked};
    if(field('path').value!=='')input.path=field('path').value;const sourceBudget=Number(field('source_budget').value);
    searchButton.disabled=true;results.setAttribute('aria-busy','true');setMode('loading','Searching...');
    try{const data=await request('search',input,signal);if(generation!==ticket)return;show(data,chosen,ticket,signal,sourceBudget);}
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
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" }); res.end(body);
  };
  if (req.method !== (asset ? "GET" : "POST")) { send(405, JSON.stringify({ error: { code: "METHOD_NOT_ALLOWED", message: "Unsupported semantic UI method." } })); return true; }
  if (!(asset ? access.navigationAllowed() : access.postAllowed())) { send(403, JSON.stringify({ error: { code: "FORBIDDEN", message: "Same-origin loopback UI required." } })); return true; }
  if (url.search) { send(400, JSON.stringify({ error: { code: "INVALID_INPUT", message: "Query parameters are not supported." } })); return true; }
  if (asset) { send(200, url.pathname.endsWith(".css") ? css : url.pathname.endsWith(".js") ? js : html(token),
    url.pathname.endsWith(".css") ? "text/css; charset=utf-8" : url.pathname.endsWith(".js") ? "application/javascript; charset=utf-8" : "text/html; charset=utf-8"); return true; }
  try { send(200, JSON.stringify(await semanticUiOperation(action!, await readBody(req)))); }
  catch { send(400, JSON.stringify({ error: { code: "SEMANTIC_UNAVAILABLE", message: "Recall or source unavailable. Check exact scope, input bounds, source freshness and external operator configuration." } })); }
  return true;
}
