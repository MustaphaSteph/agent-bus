import { searchHistory } from "../bus.js";
import type { MessageWork } from "../core/message-work.js";
import { escapeContext as e, renderDecisions } from "./context-ui.js";
import { historyInput, historySource } from "./history.js";

const css = `
body.history{height:auto;min-height:100dvh;overflow:auto;background:var(--bg);line-height:1.5}
.history main{max-width:900px;margin:auto;padding:20px min(4vw,30px) 48px}.history nav{margin-bottom:16px}.history h1{font-size:24px}.history a{color:var(--blue);overflow-wrap:anywhere}
.history form{display:grid;gap:12px;padding:16px 0;border-bottom:1px solid var(--line)}.history .fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:10px}
.history label{display:grid;gap:4px;color:var(--muted);font-size:13px;min-width:0}.history :is(input,select,button){min-width:0;padding:8px;border:1px solid var(--line);border-radius:4px;background:var(--panel-2);color:var(--text);font:inherit}
.history [hidden]{display:none}.history summary,.history button{cursor:pointer}.history button{justify-self:start;padding-inline:16px}.history details .fields{margin-top:8px}
.history article,.history header,.history p,.history pre{overflow-wrap:anywhere;min-width:0}.history p{margin:8px 0}.history pre{white-space:pre-wrap}
.history article{border-bottom:1px solid var(--line);padding:12px 0}.history .meta,.history summary{color:var(--muted);font-size:13px}.history .next{display:inline-block;margin-top:12px}
@media(max-width:480px){.history .ctx-fields{grid-template-columns:1fr}.history main{padding:12px}.history .fields{grid-template-columns:1fr 1fr}}
`;

const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(title)} | Agent Bus Local</title><link rel="stylesheet" href="/app.css"><style>${css}</style></head><body class="history"><main><nav><a href="/">Local cockpit</a></nav><h1>${e(title)}</h1>${body}</main></body></html>`;
const href = (route: string, p: URLSearchParams, add: Record<string,string> = {}) => {
  const q = new URLSearchParams(p); q.delete("source_id"); for (const [k,v] of Object.entries(add)) q.set(k,v);
  return e(`/history/${route}?${q}`);
};
function form(p: URLSearchParams) {
  const input = (name: string, label: string, attrs = "", value = p.get(name) || "") =>
    `<label>${e(label)}<input name="${name}" value="${e(value)}" ${attrs}></label>`;
  const dateInput = (name: "since" | "until", label: string) => {
    const raw = p.get(name + "_ms"), n = Number(raw);
    const value = p.get(name + "_utc") || (raw && Number.isFinite(n) && Math.abs(n) <= 8640000000000000 ? new Date(n).toISOString().slice(0,-1) : "");
    return input(name + "_utc", label, 'type="datetime-local" step="0.001"', value);
  };
  const select = (name: string, label: string, values: string[]) => `<label>${label}<select name="${name}" aria-label="${label}">${values.map(v => `<option value="${v}"${p.get(name) === v ? " selected" : ""}>${v}</option>`).join("")}</select></label>`;
  const advanced = ["thread_id","file_path","commit","goal_id","task_id","since_ms","until_ms","since_utc","until_utc","status","limit"].some(k => p.get(k));
  return `<form action="/history/search" method="get"><div class="fields">${input("project","Exact project","required")}${input("team","Team",'placeholder="Unteamed only"')}${input("area","Area",'placeholder="No area only"')}</div>
    <div class="fields">${select("kind","Source",["message","decision"])}${input("query","Literal text",'type="search" maxlength="300"')}${input("agent","Agent")}</div>
    <details ${advanced ? "open" : ""}><summary>More filters</summary><div class="fields">${input("thread_id","Thread ID")}${select("status","Decision status",["active","superseded","all"])}
    ${input("file_path","Cited file path",'maxlength="1024"')}${input("commit","Cited commit",'maxlength="64"')}
    ${input("task_id","Linked task ID",'type="number" min="1" step="1"')}${input("goal_id","Linked goal ID")}${dateInput("since","From (UTC, inclusive)")}${dateInput("until","Before (UTC, exclusive)")}
    ${input("limit","Page size",'type="number" min="1" max="20" placeholder="8"')}</div></details><button>Search history</button></form>
    <script>const f=document.querySelector('form');function mode(){for(const [k,kind] of [['status','decision'],['thread_id','message'],['file_path','message'],['commit','message']]){const el=f.elements[k];el.disabled=f.elements.kind.value!==kind;el.closest('label').hidden=el.disabled;}}f.elements.kind.onchange=mode;mode();
    f.addEventListener('input',()=>{const results=document.getElementById('historyResults');if(results)results.hidden=true;});</script>`;
}

export function historyPage(url: URL, renderWork: (w: MessageWork) => string) {
  const p = url.searchParams;
  const home = url.pathname === "/history";
  const source = url.pathname === "/history/source";
  const title = source ? "History source" : "History search";
  const scopeLine = `<p class="meta">Project: ${e(p.get("project"))} / Team: ${e(p.get("team") || "Unteamed")} / Area: ${e(p.get("area") || "No area")}</p>`;
  const back = `<p><a href="${href("search",p)}">Back to results</a></p>`;
  try {
    if (new Set(p.keys()).size !== [...p].length) throw new Error("Provide each history parameter only once.");
    if (home) return { status: 200, html: shell(title, form(p)) };
    if (source) {
      const row = historySource({ project: p.get("project") || "", team: p.get("team") || undefined, area: p.get("area") || undefined,
        kind: p.get("kind") as "decision" | "message", id: Number(p.get("source_id")) });
      const content = row.kind === "message" ? `<article><h2>Message #${e(row.message.id)}</h2><p class="meta">${e(row.message.from_agent)} to ${e(row.message.to_agent)} / ${e(new Date(row.message.created_at).toISOString())} / Thread: ${e(row.message.thread_id)}</p>
        <pre>${e(row.message.content)}</pre>${row.message.work ? renderWork(row.message.work) : ""}</article>`
        : renderDecisions([row.decision],true) + `<script>document.querySelectorAll('[data-decision-id]').forEach(b=>{b.onclick=()=>{const u=new URL(location.href);u.searchParams.set('source_id',b.dataset.decisionId);location.assign(u);};});</script>`;
      return { status: 200, html: shell(title, back + scopeLine + content) };
    }
    const values = Object.fromEntries([...p].filter(([,v]) => v !== ""));
    for (const key of ["since","until"]) if (values[key+"_utc"]) {
      values[key+"_ms"] = String(Date.parse(values[key+"_utc"]+"Z")); delete values[key+"_utc"];
    }
    const result = searchHistory(historyInput(values));
    const items = result.items.map(hit => `<article><a href="${href("source",p,{source_id:String(hit.id)})}">Open ${e(hit.kind)} #${e(hit.id)}</a>
      <p class="meta">${e(new Date(hit.created_at).toISOString())} / ${e(hit.actor)} / matched: ${e(hit.matched_field)}${hit.thread_id ? " / Thread: "+e(hit.thread_id) : ""}${hit.status ? " / "+e(hit.status) : ""}${hit.verification ? " / Source: "+e(hit.verification) : ""}</p><p>${e(hit.excerpt)}</p></article>`).join("");
    return { status: 200, html: shell(title, form(p) + '<section id="historyResults">' + scopeLine + `<p role="status">${result.items.length} matches on this page; ${result.scanned} candidates scanned.</p>` + items +
      (result.next_before_id === null ? '<p class="meta">End of results.</p>' : `<a class="next" href="${href("search",p,{before_id:String(result.next_before_id)})}">Search older records</a>`) + '</section>') };
  } catch (error) {
    return { status: 400, html: shell(title, (source ? back : form(p)) + `<p role="alert">${e(error instanceof Error ? error.message : error)}</p>`) };
  }
}
