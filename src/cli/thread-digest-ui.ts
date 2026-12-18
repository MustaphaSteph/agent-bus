import { threadDigestSchema } from "../core/thread-digest.js";
import { escapeContext as e } from "./context-ui.js";
import { digestNote, digestNumber, digestView } from "./thread-digest.js";

const base = "/thread-digest";
const styles = `:root{color-scheme:dark;--bg:#0b1016;--surface:#111820;--line:#24303d;--text:#edf3fa;--muted:#9aabbd;--accent:#2dd4bf;--ink:#07211e;--error:#ffaaa5;--warning:#f0ca80;--control:#415365}
@media(prefers-color-scheme:light){:root{color-scheme:light;--bg:#f6f8fa;--surface:#fff;--line:#d7dfe7;--text:#142232;--muted:#526577;--accent:#087468;--ink:#fff;--error:#b02a31;--warning:#825300;--control:#8395a7}}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere;accent-color:var(--accent)}
main{max-width:960px;margin:auto;padding:24px}
header{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:24px}
h1,h2,h3,p{margin:0}h1{font-size:22px}h2{font-size:17px}h3{font-size:15px}
a{color:var(--accent);text-underline-offset:3px}a:not(:hover){text-decoration:none}
label{display:grid;gap:6px;color:var(--muted);font-size:13px;font-weight:500}
input,button{font:400 14px/1.5 system-ui,sans-serif;color:var(--text);background:var(--surface);border:1px solid var(--control);border-radius:7px;padding:8px 11px;min-height:40px;width:100%}
input::placeholder{color:var(--muted)}
button{width:auto;max-width:100%;font-weight:600;cursor:pointer;align-self:end;padding-inline:16px}
button:hover,input:hover{border-color:var(--accent)}
button.primary{background:var(--accent);color:var(--ink);border-color:transparent}
button.primary:hover{filter:brightness(1.08)}
button:disabled{opacity:.6;cursor:wait}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.meta{color:var(--muted);font-size:13px}
pre{white-space:pre-wrap;font:13px/1.6 ui-monospace,monospace;overflow-wrap:anywhere;margin:12px 0}
[role=alert]{color:var(--error)}
[hidden]{display:none!important}
@media(max-width:600px){main{padding:16px}header{gap:10px;margin-bottom:16px}button{width:100%;min-height:44px}}
form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;align-items:end}
form .thread{grid-column:1/-1}
.embedded .thread{grid-column:span 2}
section,article{margin-top:20px;padding-top:20px;border-top:1px solid var(--line)}
article{display:grid;gap:8px;grid-template-columns:minmax(0,1fr)}
p,main>h2,main>h3{margin-block:12px}article p{margin:0}
article>a,li a{justify-self:start;font-weight:600}
pre,ul{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:14px}
ul{list-style:none;padding:0;margin:8px 0}li{padding:12px 14px}li+li{border-top:1px solid var(--line)}li p{margin:6px 0 0}
.scope{display:flex;gap:6px 16px;flex-wrap:wrap;color:var(--muted);font-size:13px;margin:0 0 12px}
.scope strong{color:var(--text);font-weight:600;white-space:pre-wrap}
#recent{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:10px;margin-top:12px}
#recent a{display:grid;gap:4px;background:var(--surface);padding:12px;border:1px solid var(--line);border-radius:8px}
#recent a:hover{border-color:var(--accent);text-decoration:none}
#recent strong{white-space:pre-wrap}
@media(max-width:700px){form{grid-template-columns:repeat(2,minmax(0,1fr))}form .thread,.embedded .thread,form button,.embedded .area{grid-column:1/-1}}
@media(max-width:480px){form{gap:12px}form>:not(.number){grid-column:1/-1}}`;

const selectionKeys = ["message_id","decision_id","before_decision_id"] as const;
const keys = ["project","team","area","thread_id","limit","after_message_id",...selectionKeys];

// Only link exact project/team matches and keep the area in the identity,
// even when thread IDs coincide.
const discovery = `<section><h2>Recent threads</h2><div id="recent" role="status">Loading threads...</div></section>
<script>
(async () => {
  const root=document.getElementById('recent'), params=new URLSearchParams(location.search);
  const project=params.get('project'),team=params.get('team')||null;
  const query=new URLSearchParams({project,limit:'50'});
  if(team)query.set('team',team);
  else query.set('unteamed','1');
  try {
    const response=await fetch('/api/messages?'+query);
    if(!response.ok)throw Error();
    const {messages}=await response.json(), links=new Map();
    for(const m of messages.reverse()){
      if(m.project!==project||m.team!==team||typeof m.thread_id!=='string'||!m.thread_id.trim()||m.thread_id==='*')continue;
      const target=new URLSearchParams({embed:'1',project,team:team||'',thread_id:m.thread_id,area:m.area||''}).toString();
      if(links.has(target))continue;
      const link=document.createElement('a'),title=document.createElement('strong'),meta=document.createElement('span');
      link.href='/thread-digest/page?'+target;
      title.textContent=m.content_preview?.trim().slice(0,110)||m.thread_id;
      link.title=m.thread_id;
      meta.className='meta';
      meta.textContent=m.from_agent+' to '+m.to_agent+(m.area?' · '+m.area:'');
      link.append(title,meta);
      links.set(target,link);
      if(links.size===6)break;
    }
    root.replaceChildren(...links.values());
    if(!links.size)root.textContent='No matching threads in recent messages.';
  } catch {
    root.textContent='Recent threads unavailable. Enter a thread ID above.';
  }
})();
</script>`;

function form(p: URLSearchParams, embedded: boolean) {
  const value = (name:string) => e(p.get(name) ?? "");
  const input = (name:string,label:string,attrs="",cls="") => `<label class="${cls}">${label}<input name="${name}" value="${value(name)}" ${attrs}></label>`;
  const scope = embedded
    ? `<input type="hidden" name="embed" value="1"><input type="hidden" name="project" value="${value("project")}"><input type="hidden" name="team" value="${value("team")}">`
    : input("project","Exact project","required") + input("team","Team",'placeholder="No team"');
  const area = input("area","Area",'placeholder="No area"',"area");
  const thread = input("thread_id","Thread ID","required","thread");
  return `<form action="${base}/page" method="get" autocomplete="off" class="${embedded ? "embedded" : ""}">
    ${scope}${embedded ? thread + area : area + thread}
    ${input("after_message_id","After message ID",'type="number" min="0" step="1" placeholder="0"',"number")}
    ${input("limit","Page size",'type="number" min="1" max="20" step="1" placeholder="8"',"number")}
    <button class="primary">Read digest</button></form>`;
}
export function threadDigestPage(url: URL) {
  const p = url.searchParams;
  const embedded = p.get("embed") === "1";
  const shell = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>Thread digest | Agent Bus Local</title><style>${styles}</style></head><body><main>
${embedded ? '<h1>Thread digest</h1>' : '<header><a href="/">Local cockpit</a><h1>Thread digest</h1></header>'}
${body}</main></body></html>`;
  if (embedded && (["project","team","embed"].some(k => p.getAll(k).length > 1) ||
      !threadDigestSchema.shape.project.safeParse(p.get("project")).success ||
      !threadDigestSchema.shape.team.safeParse(p.get("team") || undefined).success)) {
    return {status:400,html:shell('<p role="alert">Choose an exact project and, optionally, a team in the cockpit.</p>')};
  }
  const recentUrl = base + "?" + new URLSearchParams({embed:"1",project:p.get("project") ?? "",team:p.get("team") ?? ""});
  const recent = embedded && url.pathname !== base ? `<p><a href="${e(recentUrl)}">Back to recent threads</a></p>` : "";
  const unteamed = embedded && !p.get("team") ? '<p class="meta">Only messages without a team.</p>' : "";
  const picker = recent + unteamed + form(p,embedded);
  const pageUrl = (path: string, add: Record<string,number> = {}) => {
    const q = new URLSearchParams(p);
    for (const k of selectionKeys) q.delete(k);
    for (const [key,v] of Object.entries(add)) q.set(key,String(v));
    return e(base + "/" + path + "?" + q.toString());
  };
  try {
    if (url.pathname === base) return {status:200,html:shell(picker + (embedded ? discovery : ""))};
    if ([...p.keys()].some(k => !(keys.includes(k) || embedded && k === "embed") || p.getAll(k).length !== 1)) throw new Error("Unknown or duplicate digest parameter.");
    const optional = (k:string) => p.get(k) || undefined;
    const number = (k:string) => optional(k) !== undefined ? digestNumber(p.get(k)!) : undefined;
    const input = { project:p.get("project") ?? "", team:optional("team"), area:optional("area"), thread_id:p.get("thread_id") ?? "",
      after_message_id:number("after_message_id"),limit:number("limit") };
    const message_id = number("message_id"), decision_id = number("decision_id"), before_decision_id = number("before_decision_id");
    if ((url.pathname === base + "/source") !== (message_id !== undefined) || (message_id === undefined && (decision_id !== undefined || before_decision_id !== undefined)))
      throw new Error("Choose a source message on the digest page.");
    const result = digestView(input,{message_id,decision_id,before_decision_id});
    const scope = '<div class="scope">' + [["Project",input.project],["Team",input.team ?? "Unteamed"],["Area",input.area ?? "No area"],["Thread",input.thread_id]]
      .map(([label,value]) => `<span>${label} <strong>${e(value)}</strong></span>`).join("") + '</div>';
    const back = '<p><a href="' + pageUrl("page") + '">Back to digest page</a></p>';
    const decisionLink = (id:number, msg:number, before?:number) => pageUrl("source",{message_id:msg,decision_id:id,...(before === undefined ? {} : {before_decision_id:before})});
    const decisionRow = (d:{id:number;excerpt:string;verification:string;status:string},msg:number,before?:number) =>
      `<li><a href="${decisionLink(d.id,msg,before)}">Open decision #${d.id}</a> / ${e(d.status)} / ${e(d.verification)}<p>${e(d.excerpt)}</p></li>`;
    const older = (msg:number,before:number) => `<a href="${pageUrl("source",{message_id:msg,before_decision_id:before})}">Older source-linked decisions</a>`;
    let body = scope;
    if (result.view === "page") {
      const page = result.data;
      body = picker + '<section id="digest-results">' + scope + '<p class="meta">' + digestNote + '</p>';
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
    return {status:400,html:shell(picker + '<p role="alert">'+e(error instanceof Error ? error.message : error)+'</p>')};
  }
}
