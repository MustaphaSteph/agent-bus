import { escapeContext as e } from "./context-ui.js";
import { digestNote, digestNumber, digestView } from "./thread-digest.js";

const base = "/thread-digest";
const shell = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Thread digest | Agent Bus Local</title><link rel="stylesheet" href="/app.css"><style>
body.digest{display:block;height:auto;overflow:auto;min-height:100dvh;background:var(--bg);color:var(--text)}.digest main{box-sizing:border-box;max-width:880px;margin:auto;padding:20px 16px;overflow-wrap:anywhere;line-height:1.5}.digest form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,165px),1fr));gap:12px;margin:16px 0}.digest label{display:grid;gap:4px;color:var(--muted)}.digest input,.digest button{font:inherit;background:var(--panel-2);color:var(--text);border:1px solid var(--line);border-radius:4px;min-width:0;padding:7px}.digest button{align-self:end;cursor:pointer}.digest article{border-top:1px solid var(--line);padding-block:12px}.digest h1{font-size:24px}.digest h2{font-size:17px}.digest a{color:var(--blue)}.digest pre{white-space:pre-wrap;overflow-wrap:anywhere}.digest .meta{color:var(--muted)}.digest ul{padding-inline-start:20px}
</style></head><body class="digest"><main><nav><a href="/">Local cockpit</a></nav><h1>Thread digest</h1>${body}</main></body></html>`;
const selectionKeys = ["message_id","decision_id","before_decision_id"] as const;
const keys = ["project","team","area","thread_id","limit","after_message_id",...selectionKeys];
function form(p: URLSearchParams) {
  const input = (name:string,label:string,attrs="") => `<label>${label}<input name="${name}" value="${e(p.get(name) ?? "")}" ${attrs}></label>`;
  return `<form action="${base}/page" method="get">${input("project","Exact project","required")}${input("team","Team (blank: unteamed)")}${input("area","Area (blank: no area)")}${input("thread_id","Thread ID","required")}${input("after_message_id","After message ID",'type="number" min="0" step="1" placeholder="0"')}${input("limit","Page size",'type="number" min="1" max="20" step="1" placeholder="8"')}<button>Read digest</button></form>`;
}
export function threadDigestPage(url: URL) {
  const p = url.searchParams;
  const pageUrl = (path: string, add: Record<string,number> = {}) => {
    const q = new URLSearchParams(p);
    for (const k of selectionKeys) q.delete(k);
    for (const [key,v] of Object.entries(add)) q.set(key,String(v));
    return e(base + "/" + path + "?" + q.toString());
  };
  try {
    if (url.pathname === base) return {status:200,html:shell(form(p))};
    if ([...p.keys()].some(k => !keys.includes(k) || p.getAll(k).length !== 1)) throw new Error("Unknown or duplicate digest parameter.");
    const optional = (k:string) => p.get(k) || undefined;
    const number = (k:string) => optional(k) !== undefined ? digestNumber(p.get(k)!) : undefined;
    const input = { project:p.get("project") ?? "", team:optional("team"), area:optional("area"), thread_id:p.get("thread_id") ?? "",
      after_message_id:number("after_message_id"),limit:number("limit") };
    const message_id = number("message_id"), decision_id = number("decision_id"), before_decision_id = number("before_decision_id");
    if ((url.pathname === base + "/source") !== (message_id !== undefined) || (message_id === undefined && (decision_id !== undefined || before_decision_id !== undefined)))
      throw new Error("Choose a source message on the digest page.");
    const result = digestView(input,{message_id,decision_id,before_decision_id});
    const scope = '<p class="meta">' + [input.project,input.team ?? "Unteamed",input.area ?? "No area","Thread: "+input.thread_id].map(e).join(" / ") + '</p>';
    const back = '<p><a href="' + pageUrl("page") + '">Back to digest page</a></p>';
    const decisionLink = (id:number, msg:number, before?:number) => pageUrl("source",{message_id:msg,decision_id:id,...(before === undefined ? {} : {before_decision_id:before})});
    const decisionRow = (d:{id:number;excerpt:string;verification:string;status:string},msg:number,before?:number) =>
      `<li><a href="${decisionLink(d.id,msg,before)}">Open decision #${d.id}</a> / ${e(d.status)} / ${e(d.verification)}<p>${e(d.excerpt)}</p></li>`;
    const older = (msg:number,before:number) => `<a href="${pageUrl("source",{message_id:msg,before_decision_id:before})}">Older source-linked decisions</a>`;
    let body = scope;
    if (result.view === "page") {
      const page = result.data;
      body = form(p) + '<section id="digest-results">' + scope + '<p>' + digestNote + '</p>';
      for (const m of page.items) body += `<article><h2>Message #${m.message_id}</h2><p class="meta">${e(m.from_agent)} to ${e(m.to_agent)} / ${e(m.kind)} / ${e(new Date(m.created_at).toISOString())}${m.request_state ? " / " + e(m.request_state) : ""}</p><p>${e(m.excerpt)}</p>
        ${m.evidence_count ? '<p>Reported evidence: '+e(m.evidence_count)+(m.evidence_labels.length ? ' / '+m.evidence_labels.map(e).join("; ") : '')+'</p>' : ''}
        <a href="${pageUrl("source",{message_id:m.message_id})}">Open message #${m.message_id}</a>
        ${m.decisions.length ? "<ul>"+m.decisions.map(d=>decisionRow(d,m.message_id)).join("")+"</ul>" : ""}
        ${m.more_decisions ? older(m.message_id,m.decisions.at(-1)!.id) : ""}</article>`;
      body += `<p role="status">${page.items.length} messages on this page. Through #${page.through_message_id}.</p>` +
        (page.next_after_message_id !== null ? `<a href="${pageUrl("page",{after_message_id:page.next_after_message_id})}">Next messages</a>` : '<p>End of thread in this scope.</p>') +
        '</section><script>document.querySelector("form").addEventListener("input",()=>{document.getElementById("digest-results").hidden=true;});</script>';
    } else if (result.view === "related") {
      body += back + '<h2>Decisions sourced from message #' + message_id + '</h2><ul>' +
        result.data.decisions.map(d=>decisionRow(d,message_id!,before_decision_id)).join("") + '</ul>' +
        (result.data.next_before_decision_id !== null ? older(message_id!,result.data.next_before_decision_id) : '<p>End of source-linked decisions.</p>');
    } else {
      body += back;
      if (before_decision_id !== undefined) body += `<a href="${pageUrl("source",{message_id:message_id!,before_decision_id})}">Back to source-linked decisions</a>`;
      body += result.view === "message" ? `<h2>Message #${result.data.id}</h2><pre>${e(result.data.content)}</pre>` +
        (result.data.work ? '<h3>Sender-reported work</h3><pre>'+e(JSON.stringify(result.data.work,null,2))+'</pre>' : '') :
        `<h2>Decision #${result.data.id}</h2><p class="meta">${e(result.data.status)} / ${e(result.data.source.verification)}</p><pre>${e(result.data.decision)}</pre>` +
        (result.data.rationale ? '<p>'+e(result.data.rationale)+'</p>' : '') +
        '<h3>Source</h3><pre>'+e(JSON.stringify(result.data.source,null,2))+'</pre>';
    }
    return {status:200,html:shell(body)};
  } catch (error) {
    return {status:400,html:shell(form(p) + '<p role="alert">'+e(error instanceof Error ? error.message : error)+'</p>')};
  }
}
