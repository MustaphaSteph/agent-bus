import { searchHistory } from "../bus.js";
import type { HistoryHit } from "../core/history-search.js";
import type { MessageWork } from "../core/message-work.js";
import { escapeContext as e, renderDecisions } from "./context-ui.js";
import { historyInput, historySource } from "./history.js";
import { workspaceIcons as icons } from "./workspace-ui.js";

// Shared by the discovery documents. Keep them independent of cockpit layout rules.
export const searchCss = `
:root{color-scheme:dark;--bg:#0b1016;--panel:#111820;--line:#293340;--text:#edf3fa;--muted:#a3b1c2;--accent:#43ddc3;--ink:#062522;--warn:#f7c776;--error:#ff8b92;--blue:#81b8ff}
@media(prefers-color-scheme:light){:root{color-scheme:light;--bg:#fff;--panel:#f6f8fa;--line:#d4dde5;--text:#16202b;--muted:#506074;--accent:#007564;--ink:white;--warn:#955700;--error:#ba303f;--blue:#1962af}}
*{box-sizing:border-box;min-width:0;letter-spacing:0}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere;accent-color:var(--accent)}
main{max-width:1080px;margin:auto;padding:22px 24px 48px}
.embed main{max-width:none;padding:18px 24px 32px}
nav,.row,.actions,.ctx-actions{display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap}
.row{justify-content:space-between}
nav{margin-bottom:18px;font-size:13px}
h1,h2,h3,h4,p,pre{margin:0}
h1{font-size:21px;line-height:1.3}
.embed h1{font-size:19px}
h2,h3{font-size:16px}
.embed form .fields>label:has(input[name=project]),.embed form .fields>label:has(input[name=team]),
.embed .scope-field:has([name=team_mode]){display:none}
.embed form .fields:has([name=project]){grid-template-columns:repeat(2,minmax(0,1fr))}
a,summary,button{cursor:pointer}
a{color:var(--accent);text-underline-offset:3px;text-decoration:none;font-weight:550}
a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.meta,summary,.ctx-meta,dt,.ctx-note{color:var(--muted);font-size:12px}
summary{width:fit-content;font-weight:550;padding-block:4px}
summary:hover{color:var(--text)}
form{display:grid;gap:10px;margin-top:14px;border-bottom:1px solid var(--line);padding-bottom:12px}
.fields,.query-row{display:grid;gap:10px;grid-template-columns:repeat(4,minmax(0,1fr))}
.query-row{grid-template-columns:1fr auto;align-items:end}
label,.scope-field{display:grid;align-content:start;gap:4px;font-size:12px;font-weight:500;color:var(--muted)}
input,select,button,.action{font:400 13px/1.4 system-ui,sans-serif;min-height:35px;max-width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--text)}
input,select{width:100%}
input[readonly],input[readonly]:hover{background:transparent;border-style:dashed;border-color:var(--line);color:var(--muted)}
input::placeholder{color:var(--muted);opacity:.85}
button,.action{display:inline-flex;align-items:center;justify-content:center;gap:6px;font-weight:600;text-align:center}
svg{flex:none}
.preview-heading{display:flex;align-items:center;gap:7px;font-size:14px}
.preview-heading svg{color:var(--muted)}
button:hover,.action:hover,input:hover,select:hover{border-color:var(--accent);text-decoration:none}
button:disabled{cursor:wait;opacity:.6}
.primary{background:var(--accent);border-color:transparent;color:var(--ink);padding-inline:18px}
.primary:hover{filter:brightness(1.08)}
details .fields{margin-top:8px;grid-template-columns:repeat(auto-fit,minmax(min(100%,218px),1fr))}
.scope{display:flex;flex-wrap:wrap;gap:4px 14px;color:var(--muted);font-size:12px}
.scope strong{color:var(--text);font-weight:550;margin-left:4px}
.result-head{margin:16px 0 8px;font-variant-numeric:tabular-nums}
article{padding:12px 0;border-bottom:1px solid var(--line);display:grid;gap:7px}
article .row{gap:6px 12px}
article .action,article button{color:var(--accent);min-height:30px;padding:5px 10px;font-size:12px}
time{font-variant-numeric:tabular-nums}
.excerpt,pre.message{max-width:78ch}
a.with-icon,.with-icon{display:inline-flex;align-items:center;gap:6px}
.with-icon svg{width:15px;height:15px}
.query-row label:has([type=search]){color:var(--text)}
input:is([type=search],:focus){background:var(--bg)}
input,select{border-color:color-mix(in srgb,var(--muted) 58%,var(--line))}
mark{color:inherit;background:color-mix(in srgb,var(--accent) 24%,transparent)}
@media(max-width:600px){input,select{font-size:16px}button,.action,summary{min-height:40px}summary{padding-block:10px}.query-row{gap:8px}}
pre,blockquote,.excerpt,.ctx-summary{white-space:pre-wrap}
pre{font:12px/1.6 ui-monospace,monospace;overflow-wrap:anywhere}
details pre,blockquote,.message-work{padding:12px;background:var(--panel);border:1px solid var(--line);border-radius:8px;margin:6px 0}
dl{display:grid;grid-template-columns:minmax(90px,155px) 1fr;gap:5px 12px;margin:6px 0}
dd{margin:0;font-size:13px}
.error,[role=alert]{color:var(--error);margin:12px 0;white-space:pre-wrap}
.empty{color:var(--muted);padding-block:16px;font-size:13px}
@media(max-width:760px){.fields{grid-template-columns:repeat(2,minmax(0,1fr))}main,.embed main{padding:14px 12px 32px}}
@media(max-width:480px){dl{grid-template-columns:1fr;gap:2px}dd{margin-bottom:6px}.primary{padding-inline:12px}}
`;

const css = searchCss + `
.history.embed form>.fields{grid-template-columns:repeat(2,minmax(0,1fr))}
.history.embed [data-search-state]:not(:empty){margin-top:12px;color:var(--muted)}
.query-row{grid-template-columns:150px 1fr auto}
.filters{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;font-size:12px}
.filters details{flex:1}
.filters details[open]{flex-basis:100%}
.recent{gap:6px}
.recent button{font-size:12px;min-height:32px;padding:5px 8px}
@media(max-width:560px){.recent button{flex:1;padding-inline:4px}.query-row .primary{padding-inline:10px}}
.day{display:flex;align-items:center;gap:12px;margin-top:18px;color:var(--muted);font-size:13px;font-weight:600}
.day::after{content:"";height:1px;flex:1;background:var(--line)}
.entry{grid-template-columns:20px 1fr;column-gap:10px}
.entry>svg{color:var(--muted);margin-top:2px}
.entry.decision>svg{color:var(--accent)}
.entry>*:not(svg){grid-column:2}
.entry .actions{gap:6px 12px}
.entry .meta a{padding-block:4px}
.entry .actor{color:var(--text);font-size:14px}
.entry:target{background:var(--panel)}
.pager{margin-top:14px;font-size:13px}
pre.message{font:inherit;margin:6px 0 12px}
@media(max-width:560px){.query-row{grid-template-columns:1fr auto}.query-row label:nth-child(2){grid-row:1;grid-column:1/-1}}
`;

function shell(p: URLSearchParams, title: string, body: string) {
  const embed = p.get("embed") === "1";
  const recall = scopeParams(p); recall.delete("area");
  const nav = embed ? "" : `<nav aria-label="Local navigation"><a href="/">Local cockpit</a><a href="/semantic?${e(recall)}">Find related notes</a></nav>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${e(title)} | Agent Bus Local</title><style>${css}</style><link rel="stylesheet" href="/ui-kit.css"><script defer src="/ui-kit.js"></script></head>
    <body class="history${embed ? " embed" : ""}"><main>${nav}<h1>${e(title)}</h1>${body}</main></body></html>`;
}

function scopeParams(p: URLSearchParams) {
  return new URLSearchParams([...p].filter(([k]) => ["project","team","area","embed"].includes(k)));
}

function scopeLine(p: URLSearchParams) {
  if (p.get("embed") === "1") return p.get("area") ? `<span class="meta">Area: ${e(p.get("area"))}</span>` : "";
  return `<div class="scope"><span>Project <strong>${e(p.get("project"))}</strong></span><span>Team <strong>${e(p.get("team") || "Unteamed")}</strong></span><span>Area <strong>${e(p.get("area") || "No area")}</strong></span></div>`;
}

const href = (route: string, p: URLSearchParams, add: Record<string,string> = {}) => {
  const q = new URLSearchParams(p); q.delete("source_id"); for (const [k,v] of Object.entries(add)) q.set(k,v);
  return e(`/history/${route}?${q}`);
};
function form(p: URLSearchParams, initial = false) {
  const input = (name: string, label: string, attrs = "", value = p.get(name) || "") =>
    `<label>${e(label)}<input name="${name}" value="${e(value)}" ${attrs}></label>`;
  const dateInput = (name: "since" | "until", label: string) => {
    const raw = p.get(name + "_ms"), n = Number(raw);
    const value = p.get(name + "_utc") || (raw && (n !== 0 || p.get("embed") !== "1") && Number.isFinite(n) && Math.abs(n) <= 8640000000000000 ? new Date(n).toISOString().slice(0,-1) : "");
    return input(name + "_utc", label, 'type="datetime-local" step="0.001"', value);
  };
  const select = (name: string, label: string, values: string[]) => `<label>${label}<select name="${name}" aria-label="${label}">${values.map(v => `<option value="${v}"${p.get(name) === v ? " selected" : ""}>${v}</option>`).join("")}</select></label>`;
  const advanced = ["thread_id","file_path","commit","goal_id","task_id","since_ms","until_ms","since_utc","until_utc","status","limit"].some(k => p.get(k) && !(k === "since_ms" && p.get(k) === "0"));
  const embed = p.get("embed") === "1";
  const scope = embed
    ? ["project","team"].map(key => `<input type="hidden" name="${key}" value="${e(p.get(key) ?? "")}">`).join("")
    : input("project","Exact project","required") + input("team","Team",'placeholder="Unteamed only"');
  return `<form action="/history/search" method="get" autocomplete="off">
    ${embed ? '<input type="hidden" name="embed" value="1">' : ""}
    <div class="query-row">${select("kind","Source",["message","decision"])}${input("query","Search",'type="search" maxlength="300" placeholder="Words or a phrase" aria-label="Literal text"')}<button class="primary">${icons.search}Search history</button></div>
    <div class="fields">${scope}${input("area","Area",'placeholder="No area only"')}${input("agent","Agent",'placeholder="Any agent"')}</div>
    <div class="filters"><details ${advanced ? "open" : ""}><summary>More filters</summary><div class="fields">${input("thread_id","Thread ID")}${select("status","Decision status",["active","superseded","all"])}
    ${input("file_path","Cited file path",'maxlength="1024"')}${input("commit","Cited commit",'maxlength="64"')}
    ${input("task_id","Linked task ID",'type="number" min="1" step="1"')}${input("goal_id","Linked goal ID")}${dateInput("since","From (UTC, inclusive)")}${dateInput("until","Before (UTC, exclusive)")}
    ${input("limit","Page size",'type="number" min="1" max="20" placeholder="8"')}</div></details>
    <a id="clear" href="/history?${e(scopeParams(p))}">Clear filters</a></div>
    ${initial ? '<div class="actions recent"><button type="button" data-hours="1">Last hour</button><button type="button" data-hours="24">Last 24 hours</button><button type="button" data-hours="168">Last 7 days</button></div>' : ""}</form>
    <script>
    const f=document.querySelector('form');
    function mode(){
      for(const [k,kind] of [['status','decision'],['thread_id','message'],['file_path','message'],['commit','message']]){
        const el=f.elements[k];el.disabled=f.elements.kind.value!==kind;el.closest('label').hidden=el.disabled;
      }
    }
    f.elements.kind.onchange=mode;mode();
    for(const button of f.querySelectorAll('[data-hours]'))button.onclick=()=>{
      f.elements.since_utc.value=new Date(Date.now()-Number(button.dataset.hours)*3600000).toISOString().slice(0,-1);
      f.elements.until_utc.value='';
      f.querySelector('details').open=true;
      f.requestSubmit();
    };
    function invalidate(){
      document.getElementById('historyResults')?.remove();
      const url=new URL('/history',location.href);
      for(const key of ['project','team','area','embed'])if(f.elements[key])url.searchParams.set(key,f.elements[key].value);
      document.getElementById('clear').href=url;
    }
    f.addEventListener('invalid',event=>{const details=event.target.closest('details');if(details)details.open=true;},true);
    if(!f.elements.embed){
      f.addEventListener('input',invalidate);
      f.addEventListener('change',invalidate);
    }</script>${embed ? liveHistory : ""}`;
}

// The parent replaces the frame on a header switch. Never discover a fallback
// project or team here; an omitted team means only records with no team.
const liveHistory = `
  <p role="status" data-search-state></p>
  <script>
  (()=>{
    const state=document.querySelector('[data-search-state]');
    const scope=new URLSearchParams(location.search);
    let timer, pending, lastFilters;
    function cancel(){
      clearTimeout(timer);
      pending?.abort();
    }
    async function search(){
      const request=pending=new AbortController();
      state.textContent='Searching…';
      const url=new URL(f.action);
      url.search=new URLSearchParams(new FormData(f));
      url.searchParams.set('project',scope.get('project'));
      url.searchParams.set('team',scope.get('team')||'');
      try{
        const response=await fetch(url,{signal:request.signal,cache:'no-store',redirect:'error'});
        const html=await response.text();
        if(request.signal.aborted)return;
        const doc=new DOMParser().parseFromString(html,'text/html');
        const result=doc.getElementById('historyResults');
        if(!response.ok||!result){
          state.textContent=doc.querySelector('[role=alert]')?.textContent||'Check your filters and try again.';
          return;
        }
        history.replaceState(null,'',url);
        state.after(result);
        state.textContent='';
      }catch{
        if(!request.signal.aborted)state.textContent='Could not load results. Search again to retry.';
      }
    }
    function schedule(event){
      // On blur a text input emits change after input. Removing the results a
      // second time here would swallow a click on the very link being opened.
      mode();
      const filters=new URLSearchParams(new FormData(f)).toString();
      if(!event.isComposing&&filters===lastFilters)return;
      lastFilters=event.isComposing?undefined:filters;
      cancel();
      invalidate();
      document.querySelector('main > [role=alert]')?.remove();
      state.textContent='';
      if(event.isComposing||!f.matches(':valid'))return;
      timer=setTimeout(search,300);
    }
    f.addEventListener('input',schedule);
    f.addEventListener('change',schedule);
    f.addEventListener('submit',cancel);
    window.addEventListener('pagehide',cancel);
  })();
  </script>`;

function excerpt(text: string, query: string | null) {
  if (!query) return e(text);
  const i = text.toLowerCase().indexOf(query.toLowerCase());
  if (i < 0) return e(text);
  return e(text.slice(0,i)) + "<mark>" + e(text.slice(i,i+query.length)) + "</mark>" + e(text.slice(i+query.length));
}

export function timestamp(ms: number, short = false) {
  const iso = new Date(ms).toISOString();
  return `<time datetime="${iso}" title="${iso}">${short ? iso.slice(11,16) : iso.slice(0,16).replace("T"," ")} UTC</time>`;
}

function contextLink(p: URLSearchParams, message: {id:number;thread_id?:string|null}) {
  const q = scopeParams(p);
  if (message.thread_id?.trim() && message.thread_id !== "*") {
    q.set("thread_id",message.thread_id);
    q.set("after_message_id",String(message.id-1));
    return `<a class="with-icon" href="/thread-digest/page?${e(q)}#message-${message.id}">View in thread ${icons["arrow-right"]}</a>`;
  }
  const url = href("search",q,{kind:"message",since_ms:"0",before_id:String(message.id+1)});
  return `<a class="with-icon" href="${url}#message-${message.id}">Earlier context ${icons["arrow-right"]}</a>`;
}

function timeline(p: URLSearchParams, items: HistoryHit[]) {
  let lastDay = "";
  return items.map(hit => {
    const message = hit.kind === "message";
    const day = new Date(hit.created_at).toLocaleDateString("en-US",{timeZone:"UTC",weekday:"long",month:"short",day:"numeric",year:"numeric"});
    const divider = day === lastDay ? "" : `<h3 class="day">${e(day)}</h3>`;
    lastDay = day;
    const match = p.get("query") || p.get("file_path") || p.get("commit")
      ? `<span>Matched ${e(hit.matched_field.replaceAll("_"," "))}</span>` : "";
    return `${divider}<article class="entry ${hit.kind}" id="${hit.kind}-${hit.id}">
      ${message ? icons["message-square-text"] : icons["circle-check"]}
      <div class="actions meta"><strong class="actor">${e(hit.actor)}</strong>${timestamp(hit.created_at,true)}
      ${hit.status ? `<span>${e(hit.status)} decision</span>` : ""}</div>
      <p class="excerpt">${excerpt(hit.excerpt,p.get("query"))}</p>
      <div class="actions meta"><a href="${href("source",p,{kind:hit.kind,source_id:String(hit.id)})}">Open ${hit.kind} #${hit.id}</a>
      ${message ? contextLink(p,hit) : `<span>Source: ${e(p.has("embed") || !p.get("query") ? hit.verification?.replaceAll("_"," ") : hit.verification)}</span>`}${match}</div>
    </article>`;
  }).join("");
}

function recentHistory(p: URLSearchParams) {
  const read = (kind: "message" | "decision", limit: number) => {
    const q = scopeParams(p);
    q.set("since_ms","0");
    q.set("kind",kind);
    const result = searchHistory(historyInput({
      ...Object.fromEntries([...q].filter(([k,v]) => k !== "embed" && v)),limit:String(limit),
    }));
    return { items:result.items, link:`<a href="${href("search",q)}">Browse ${kind}s</a>` };
  };
  const messages = read("message",8), decisions = read("decision",3);
  const items = [...messages.items,...decisions.items].sort((a,b)=>b.created_at-a.created_at);
  return `<section id="historyResults"><div class="row result-head"><h2>Recent messages &amp; active decisions</h2>${scopeLine(p)}</div>
    ${timeline(p,items) || '<p class="empty">No messages or active decisions in the latest records for this scope.</p>'}
    <div class="actions pager">${messages.link}${decisions.link}</div></section>`;
}

export function historyPage(url: URL, renderWork: (w: MessageWork) => string) {
  const p = new URLSearchParams(url.searchParams);
  const home = url.pathname === "/history";
  const source = url.pathname === "/history/source";
  const embed = p.get("embed") === "1";
  const title = source ? "History source" : "Message history";
  const page = (body: string, status = 200) => ({ status, html: shell(p,title,body) });
  if (new Set(p.keys()).size !== p.size) return page('<p role="alert">Provide each history parameter only once.</p>',400);
  if (p.has("embed") && !embed) return page('<p role="alert">Invalid embed mode.</p>',400);
  if (["project","team","area"].some(k=>["*", "__null__"].includes(p.get(k) ?? "")) || (embed && !p.get("project"))) {
    return page('<p class="empty">Select a project to search history.</p>',home ? 200 : 400);
  }
  // The shell uses q for its initial handoff. Keep generated links canonical.
  const initial = embed && home && p.has("q");
  if (initial) {
    if (p.has("query")) return page('<p role="alert">Provide a single search query.</p>',400);
    if (p.get("q")?.trim()) p.set("query",p.get("q")!);
    p.delete("q");
    if (p.has("query") && !p.has("kind")) p.set("kind","message");
  }
  const resultsUrl = [...p.keys()].every(k => ["project","team","area","embed","kind","source_id"].includes(k))
    ? "/history?" + e(scopeParams(p)) : href("search",p);
  const back = `<div class="row result-head"><a href="${resultsUrl}">Back to results</a>${scopeLine(p)}</div>`;
  try {
    if (home && !(initial && p.get("query")?.trim())) {
      const scoped = p.get("project") && [...p].every(([k,v]) =>
        !v || (["project","team","area","embed"].includes(k) && v !== "*" && v !== "__null__"));
      return page(form(p,true) + (scoped ? recentHistory(p) : ""));
    }
    if (source) {
      const row = historySource({ project: p.get("project") || "", team: p.get("team") || undefined, area: p.get("area") || undefined,
        kind: p.get("kind") as "decision" | "message", id: Number(p.get("source_id")) });
      const content = row.kind === "message" ? `<article><div class="row"><h2>Message #${e(row.message.id)}</h2><span class="meta">${timestamp(row.message.created_at)}</span></div>
        <div class="row"><span>${e(row.message.from_agent)} to ${e(row.message.to_agent)}</span><span class="meta">${contextLink(p,row.message)}</span></div>
        <pre class="message">${e(row.message.content)}</pre>${row.message.work ? renderWork(row.message.work) : ""}</article>`
        : renderDecisions([row.decision],true) + `<script>document.querySelectorAll('[data-decision-id]').forEach(b=>{b.onclick=()=>{const u=new URL(location.href);u.searchParams.set('source_id',b.dataset.decisionId);location.assign(u);};});</script>`;
      return page(back + content);
    }
    const values = Object.fromEntries([...p].filter(([k,v]) => k !== "embed" && v !== ""));
    for (const key of ["since","until"]) if (values[key+"_utc"]) {
      values[key+"_ms"] = String(Date.parse(values[key+"_utc"]+"Z")); delete values[key+"_utc"];
    }
    if (embed && !["query","agent","thread_id","task_id","goal_id","file_path","commit","since_ms","until_ms"].some(k=>values[k])) values.since_ms = "0";
    const result = searchHistory(historyInput(values));
    const items = timeline(p,result.items);
    const latest = new URLSearchParams(p);
    latest.delete("before_id");
    const more = result.next_before_id !== null;
    return page(form(p) + `<section id="historyResults">
      <div class="row result-head"><h2>Results</h2><span class="meta" role="status">${result.items.length} matches on this page; ${result.scanned} candidates scanned.</span></div>
      ${scopeLine(p)}${items || `<p class="empty">${more ? "No matches in this batch. Older records remain." : "No matches for these filters."}</p>`}
      <div class="actions pager">${more ? `<a class="action" href="${href("search",p,{before_id:String(result.next_before_id)})}">Search older records</a>` : '<span class="meta">End of results.</span>'}
      ${p.has("before_id") ? `<a href="${href("search",latest)}">Newest results</a>` : ""}</div></section>`);
  } catch (error) {
    return page((source ? back : form(p)) + `<p role="alert">${e(error instanceof Error ? error.message : error)}</p>`,400);
  }
}
