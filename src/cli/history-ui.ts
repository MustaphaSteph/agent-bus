import { searchHistory } from "../bus.js";
import type { MessageWork } from "../core/message-work.js";
import { escapeContext as e, renderDecisions } from "./context-ui.js";
import { historyInput, historySource } from "./history.js";
import { workspaceIcons as icons } from "./workspace-ui.js";

// Shared by the two search documents. Keep them independent of cockpit layout rules.
export const searchCss = `
:root{color-scheme:dark;--bg:#0b1016;--panel:#111820;--line:#24303d;--text:#edf3fa;--muted:#9aabbd;--accent:#2dd4bf;--ink:#062522;--warn:#f3c277;--error:#ffa6a6}
@media(prefers-color-scheme:light){:root{color-scheme:light;--bg:#f6f8fa;--panel:#fff;--line:#ccd6df;--text:#15212e;--muted:#526478;--accent:#08766b;--ink:white;--warn:#885000;--error:#ae3039}}
*{box-sizing:border-box;min-width:0;letter-spacing:0}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere;accent-color:var(--accent)}
main{max-width:1080px;margin:auto;padding:22px 24px 48px}
.embed main{max-width:none;padding:14px 18px 32px}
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
article{padding:14px 0;border-bottom:1px solid var(--line);display:grid;gap:7px}
article .row{gap:6px 12px}
article .action,article button{color:var(--accent);min-height:30px;padding:5px 10px;font-size:12px}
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
.query-row{grid-template-columns:150px 1fr auto}
.filters{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;font-size:12px}
.filters details{flex:1}
.filters details[open]{flex-basis:100%}
.recent{gap:6px}
.recent .meta{margin-right:6px}
.history-preview{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:14px 24px;margin-top:16px}
.history-preview section>.row{border-bottom:1px solid var(--line);padding-bottom:8px}
.history-preview .excerpt{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;font-size:13px}
.recent button{font-size:12px;min-height:30px;padding:5px 10px}
mark{color:inherit;background:color-mix(in srgb,var(--accent) 26%,transparent)}
.pager{margin-top:14px;font-size:13px}
.message{font:inherit;margin:6px 0 12px}
@media(max-width:560px){.query-row{grid-template-columns:1fr auto}.query-row label:nth-child(2){grid-row:1;grid-column:1/-1}}
`;

function shell(p: URLSearchParams, title: string, body: string) {
  const embed = p.get("embed") === "1";
  const recall = scopeParams(p); recall.delete("area");
  const nav = embed ? "" : `<nav aria-label="Local navigation"><a href="/">Local cockpit</a><a href="/semantic?${e(recall)}">Knowledge recall</a></nav>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${e(title)} | Agent Bus Local</title><style>${css}</style></head>
    <body class="history${embed ? " embed" : ""}"><main>${nav}<h1>${e(title)}</h1>${body}</main></body></html>`;
}

function scopeParams(p: URLSearchParams) {
  return new URLSearchParams([...p].filter(([k]) => ["project","team","area","embed"].includes(k)));
}

function scopeLine(p: URLSearchParams) {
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
    const value = p.get(name + "_utc") || (raw && Number.isFinite(n) && Math.abs(n) <= 8640000000000000 ? new Date(n).toISOString().slice(0,-1) : "");
    return input(name + "_utc", label, 'type="datetime-local" step="0.001"', value);
  };
  const select = (name: string, label: string, values: string[]) => `<label>${label}<select name="${name}" aria-label="${label}">${values.map(v => `<option value="${v}"${p.get(name) === v ? " selected" : ""}>${v}</option>`).join("")}</select></label>`;
  const advanced = ["thread_id","file_path","commit","goal_id","task_id","since_ms","until_ms","since_utc","until_utc","status","limit"].some(k => p.get(k));
  const embed = p.get("embed") === "1";
  const lock = embed ? "readonly" : "";
  return `<form action="/history/search" method="get" autocomplete="off">
    ${embed ? '<input type="hidden" name="embed" value="1">' : ""}
    <div class="query-row">${select("kind","Source",["message","decision"])}${input("query","Literal text",'type="search" maxlength="300" placeholder="Search words or a phrase"')}<button class="primary">${icons.search}Search history</button></div>
    <div class="fields">${input("project","Exact project","required "+lock)}${input("team","Team",'placeholder="Unteamed only" '+lock)}${input("area","Area",'placeholder="No area only"')}${input("agent","Agent",'placeholder="Any agent"')}</div>
    <div class="filters"><details ${advanced ? "open" : ""}><summary>More filters</summary><div class="fields">${input("thread_id","Thread ID")}${select("status","Decision status",["active","superseded","all"])}
    ${input("file_path","Cited file path",'maxlength="1024"')}${input("commit","Cited commit",'maxlength="64"')}
    ${input("task_id","Linked task ID",'type="number" min="1" step="1"')}${input("goal_id","Linked goal ID")}${dateInput("since","From (UTC, inclusive)")}${dateInput("until","Before (UTC, exclusive)")}
    ${input("limit","Page size",'type="number" min="1" max="20" placeholder="8"')}</div></details>
    <a id="clear" href="/history?${e(scopeParams(p))}">Clear filters</a></div>
    ${initial ? '<div class="actions recent"><span class="meta">Recent history</span><button type="button" data-hours="1">Last hour</button><button type="button" data-hours="24">Last 24 hours</button><button type="button" data-hours="168">Last 7 days</button></div>' : ""}</form>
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
    f.addEventListener('input',invalidate);
    f.addEventListener('change',invalidate);</script>`;
}

function excerpt(text: string, query: string | null) {
  if (!query) return e(text);
  const i = text.toLowerCase().indexOf(query.toLowerCase());
  if (i < 0) return e(text);
  return e(text.slice(0,i)) + "<mark>" + e(text.slice(i,i+query.length)) + "</mark>" + e(text.slice(i+query.length));
}

function timestamp(ms: number) {
  const iso = new Date(ms).toISOString();
  return `<time datetime="${iso}" title="${iso}">${iso.slice(0,16).replace("T"," ")} UTC</time>`;
}

function threadLink(p: URLSearchParams, id?: string | null) {
  if (!id) return "";
  const link = href("search",scopeParams(p),{kind:"message",thread_id:id});
  return `<a href="${link}">Thread: ${e(id)}</a>`;
}

function recentHistory(p: URLSearchParams) {
  const since = String(Date.now() - 7 * 86400000);
  function group(kind: "message" | "decision", title: string, icon: string) {
    const params = scopeParams(p);
    params.set("kind", kind);
    params.set("since_ms", since);
    const { items, next_before_id } = searchHistory(historyInput({
      ...Object.fromEntries([...params].filter(([k,v]) => k !== "embed" && v)), limit: "3",
    }));
    const rows = items.map(hit => `<article>
      <div class="row"><strong>${e(hit.actor)}</strong><span class="meta">${timestamp(hit.created_at)}</span></div>
      <p class="excerpt">${e(hit.excerpt)}</p>
      <div class="row meta"><a href="${href("source",params,{source_id:String(hit.id)})}">Open ${kind} #${hit.id}</a>
        ${hit.verification ? e(hit.verification.replaceAll("_"," ")) : threadLink(params,hit.thread_id)}</div>
    </article>`).join("");
    return `<section><div class="row"><h3 class="preview-heading">${icon}${title}</h3>
      <a class="meta" href="${href("search",params)}">Browse ${kind}s</a></div>
      ${rows || `<p class="empty">${next_before_id === null ? "None in the last 7 days." : "No matches in the latest batch."}</p>`}</section>`;
  }
  return `<section id="historyResults"><div class="row result-head"><h2>Last 7 days</h2>${scopeLine(p)}</div>
    <div class="history-preview">${group("message","Messages",icons["message-square-text"]!)}${group("decision","Active decisions",icons["circle-check"]!)}</div></section>`;
}

export function historyPage(url: URL, renderWork: (w: MessageWork) => string) {
  const p = new URLSearchParams(url.searchParams);
  const home = url.pathname === "/history";
  const source = url.pathname === "/history/source";
  const embed = p.get("embed") === "1";
  const title = source ? "History source" : "History search";
  const page = (body: string, status = 200) => ({ status, html: shell(p,title,body) });
  if (new Set(p.keys()).size !== p.size) return page('<p role="alert">Provide each history parameter only once.</p>',400);
  if (p.has("embed") && !embed) return page('<p role="alert">Invalid embed mode.</p>',400);
  if (embed && (!p.get("project") || ["*", "__null__"].includes(p.get("project")!))) {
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
  const back = `<div class="row result-head"><a href="${href("search",p)}">Back to results</a>${scopeLine(p)}</div>`;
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
        <div class="row"><span>${e(row.message.from_agent)} to ${e(row.message.to_agent)}</span><span class="meta">${threadLink(p,row.message.thread_id)}</span></div>
        <pre class="message">${e(row.message.content)}</pre>${row.message.work ? renderWork(row.message.work) : ""}</article>`
        : renderDecisions([row.decision],true) + `<script>document.querySelectorAll('[data-decision-id]').forEach(b=>{b.onclick=()=>{const u=new URL(location.href);u.searchParams.set('source_id',b.dataset.decisionId);location.assign(u);};});</script>`;
      return page(back + content);
    }
    const values = Object.fromEntries([...p].filter(([k,v]) => k !== "embed" && v !== ""));
    for (const key of ["since","until"]) if (values[key+"_utc"]) {
      values[key+"_ms"] = String(Date.parse(values[key+"_utc"]+"Z")); delete values[key+"_utc"];
    }
    const result = searchHistory(historyInput(values));
    const items = result.items.map(hit => `<article>
      <div class="row"><div class="actions"><strong>${e(hit.actor)}</strong><span class="meta">${timestamp(hit.created_at)}</span></div>
        <a class="action" href="${href("source",p,{source_id:String(hit.id)})}">Open ${e(hit.kind)} #${e(hit.id)}</a></div>
      <p class="excerpt">${excerpt(hit.excerpt,p.get("query"))}</p>
      <div class="actions meta"><span>Matched ${e(hit.matched_field.replaceAll("_"," "))}</span>${threadLink(p,hit.thread_id)}
        ${hit.status ? `<strong>${e(hit.status)}</strong>` : ""}${hit.verification ? `<span>Source: ${e(hit.verification)}</span>` : ""}</div>
      </article>`).join("");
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
