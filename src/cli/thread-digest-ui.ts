import { listTasksInExactScope, messagePage, TERMINAL_TASK_STATES, type MessagePagePreview, type Task } from "../bus.js";
import { searchCss, timestamp } from "./history-ui.js";
import { workspaceIcons as icons } from "./workspace-ui.js";
import { threadDigestSchema } from "../core/thread-digest.js";
import { escapeContext as e } from "./context-ui.js";
import { digestNote, digestNumber, digestView } from "./thread-digest.js";

const base = "/thread-digest";
const styles = searchCss + `
header,.scope{margin-bottom:12px}
#digest-results>p,main>p,main>h2,main>h3{margin-block:12px}
#digest-results h2{font-size:17px}
#digest-results .meta strong{color:var(--text);font-size:14px}
#digest-results article:target{border-inline-start:3px solid var(--accent);padding-inline-start:12px;background:var(--panel)}
article>a,li a{justify-self:start;font-weight:600}
pre{margin:10px 0}
ul{list-style:none;padding:0;margin:8px 0}
li{padding:8px 12px;border-inline-start:2px solid var(--line)}
li p{margin-top:4px}
#recent a{display:grid;grid-template-columns:18px 1fr auto;align-items:start;gap:5px 12px;padding-block:14px;border-bottom:1px solid var(--line);font-weight:400;color:var(--text)}
#recent a:hover{background:var(--panel);text-decoration:none}
#recent a:hover strong{color:var(--accent);text-decoration:underline}
#recent svg{margin-top:2px;color:var(--accent)}
#recent .people,#recent .excerpt{grid-column:2/-1}
#recent .excerpt{font-size:13px}
#recent .people{gap:6px 14px}
.task,.attention{color:var(--warn)}
.task.closed{color:var(--muted)}
#recent .people svg{color:var(--muted);margin:0}
#picker{margin-top:14px}
#picker .query-row{grid-template-columns:1fr minmax(120px,180px)}
#picker .query-row:has(>label:only-child){grid-template-columns:1fr}
#picker select{min-height:36px}
#digest-results .actions,.scope{gap:6px 12px}
.follow-up{border-inline-start:2px solid var(--warn);padding-inline-start:12px;margin-block:16px;font-size:13px}
.follow-up p{margin-block:6px}
@media(max-width:600px){
  #recent a{grid-template-columns:18px 1fr}
  #recent a>.meta{grid-column:2}
  #picker .query-row{grid-template-columns:1fr}
}
`;

const selectionKeys = ["message_id","decision_id","before_decision_id"] as const;
const keys = ["project","team","area","thread_id","limit","after_message_id",...selectionKeys];

function tasksFor(project: string, team: string|null) {
  const {tasks} = listTasksInExactScope(project,team,100);
  return tasks.filter(t=>t.project===project && t.team===team);
}

function taskLabel(task: Task) {
  const closed = TERMINAL_TASK_STATES.includes(task.state);
  return `<span class="task${closed ? " closed" : ""}">Task: ${e(task.state)} &middot; ${e(task.claimed_by || "Unassigned")}</span>`;
}

function discovery(p: URLSearchParams) {
  const project = p.get("project")!, team = p.get("team") || null;
  const embedded = p.get("embed") === "1";
  const fixedArea = embedded && !!p.get("area");
  const page = messagePage({project,exact_project:true,team:team ?? undefined,unteamed:!team,
    area:fixedArea ? p.get("area")! : undefined,limit:100,preview_chars:160});
  const tasks = tasksFor(project,team);
  const groups = new Map<string,MessagePagePreview[]>();
  const areas = new Set<string>();
  // Area is part of thread identity. Never use global thread or reply counts.
  for (const m of page.messages.reverse()) {
    if ((p.get("area") && m.area!==p.get("area")) || m.project!==project || m.team!==team || !threadDigestSchema.shape.thread_id.safeParse(m.thread_id).success ||
        !threadDigestSchema.shape.area.safeParse(m.area ?? undefined).success) continue;
    const q = new URLSearchParams({project,team:team ?? "",area:m.area ?? "",thread_id:m.thread_id!});
    if (p.has("embed")) q.set("embed","1");
    const key = q.toString();
    areas.add(m.area ?? "");
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(m);
  }
  const rows = [...groups].map(([key,messages])=>{
    const latest = messages[0]!, first = messages.at(-1)!;
    const task = tasks.find(t=>t.thread_id===latest.thread_id && t.area===latest.area);
    const people = [...new Set(messages.flatMap(m=>[m.from_agent,m.to_agent]))];
    const preview = (m:MessagePagePreview) => m.work_preview?.summary || m.content_preview.trim() + (m.truncated ? "..." : "");
    const title = task?.title || preview(first) || first.from_agent+" to "+first.to_agent;
    return `<a href="${base}/page?${e(key)}" data-area="${e(latest.area ?? "")}">
      ${icons["message-square-text"]}<strong>${e(title)}</strong><span class="meta">${timestamp(latest.created_at)}</span>
      ${preview(latest)!==title ? `<span class="excerpt">${e(latest.from_agent)}: ${e(preview(latest))}</span>` : ""}
      <span class="actions people meta"><span class="with-icon">${icons.users}${e(people.join(", "))}</span>
      <span>${e(latest.area || "No area")}</span>${task ? taskLabel(task) : ""}</span></a>`;
  }).join("");
  return `<section id="picker">
    <div class="query-row"><label>Find a thread<input type="search" placeholder="Title, person or recent text" autocomplete="off"></label>
    ${fixedArea ? "" : `<label>Area<select aria-label="Area"><option value="*">All areas</option>${[...areas].sort().map(a=>`<option value="${e(a)}">${e(a || "No area")}</option>`).join("")}</select></label>`}</div>
    <div class="row result-head"><h2 class="preview-heading">Recent threads</h2><span class="meta">${embedded ? "" : e(project)+" / "+e(team || "Unteamed")}${p.get("area") ? (embedded ? "Area: " : " / ")+e(p.get("area")) : ""}</span></div>
    <p class="meta" role="status"></p><div id="recent">${rows}</div></section>
    <script>
    (()=>{
      const picker=document.getElementById('picker'),area=picker.querySelector('select'),query=picker.querySelector('input');
      const rows=picker.querySelectorAll('a');
      function filter(){
        const term=query.value.trim().toLowerCase();
        let count=0;
        for(const row of rows){
          row.hidden=(area!==null&&area.value!=='*'&&row.dataset.area!==area.value)||!row.textContent.toLowerCase().includes(term);
          if(!row.hidden)count++;
        }
        picker.querySelector('[role=status]').textContent=count
          ? count+(count===1?' thread':' threads')+' in the latest ${page.messages.length} message${page.messages.length===1?"":"s"}'
          : rows.length?'No recent threads match these filters.':'No threads in the latest messages for this scope.';
      }
      picker.addEventListener('input',filter);
      area?.addEventListener('change',filter);
      filter();
    })();
    </script>`;
}

function form(p: URLSearchParams) {
  const value = (name:string) => e(p.get(name) ?? "");
  const input = (name:string,label:string,attrs="",cls="") => `<label class="${cls}">${label}<input name="${name}" value="${value(name)}" ${attrs}></label>`;
  const scope = input("project","Exact project","required") + input("team","Team",'placeholder="No team"');
  const area = input("area","Area",'placeholder="No area"',"area");
  const thread = input("thread_id","Thread ID",'placeholder="Optional"',"thread");
  return `<form action="${base}/page" method="get" autocomplete="off"><div class="fields">
    ${scope}${area}${thread}
    ${input("after_message_id","After message ID",'type="number" min="0" step="1" placeholder="0"',"number")}
    ${input("limit","Page size",'type="number" min="1" max="20" step="1" placeholder="8"',"number")}
    <button class="primary">Read digest</button></div></form>
    <script>
      const lookup=document.querySelector('form');
      lookup.addEventListener('submit',()=>{
        if(lookup.elements.thread_id.value) return;
        lookup.action='/thread-digest';
        for(const name of ['thread_id','after_message_id','limit'])lookup.elements[name].disabled=true;
      });
    </script>`;
}
export function threadDigestPage(url: URL) {
  const p = url.searchParams;
  const embedded = p.get("embed") === "1";
  const shell = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>Thread digest | Agent Bus Local</title><style>${styles}</style><link rel="stylesheet" href="/ui-kit.css"><script defer src="/ui-kit.js"></script></head><body class="${embedded ? "embed" : ""}"><main>
${embedded ? '<h1>Thread digest</h1>' : '<header><a href="/">Local cockpit</a><h1>Thread digest</h1></header>'}
${body}</main></body></html>`;
  if ([...p.keys()].some(k => !(keys.includes(k) || embedded && k === "embed") || p.getAll(k).length !== 1))
    return {status:400,html:shell('<p role="alert">Unknown or duplicate digest parameter.</p>')};
  if ((embedded || p.get("project")) && (!threadDigestSchema.shape.project.safeParse(p.get("project")).success ||
      !threadDigestSchema.shape.team.safeParse(p.get("team") || undefined).success ||
      !threadDigestSchema.shape.area.safeParse(p.get("area") || undefined).success ||
      ["project","team","area"].some(k=>p.get(k)==="__null__"))) {
    return {status:400,html:shell('<p role="alert">Choose an exact project and, optionally, a team in the cockpit.</p>')};
  }
  const home = url.pathname === base;
  const recentUrl = base + "?" + new URLSearchParams([...p].filter(([k,v])=>
    ["embed","project","team"].includes(k) || (embedded && k==="area" && !!v)));
  const recent = !home ? `<p><a href="${e(recentUrl)}">Back to recent threads</a></p>` : "";
  const manual = embedded ? "" : form(p);
  const picker = recent + manual;
  const pageUrl = (path: string, add: Record<string,number> = {}) => {
    const q = new URLSearchParams(p);
    for (const k of selectionKeys) q.delete(k);
    for (const [key,v] of Object.entries(add)) q.set(key,String(v));
    return e(base + "/" + path + "?" + q.toString());
  };
  try {
    if (home) {
      const browse = p.get("project") ? discovery(p) : "";
      const lookup = !embedded && browse ? `<details><summary>Exact thread lookup</summary>${manual}</details>` : manual;
      return {status:200,html:shell(browse + lookup)};
    }
    const optional = (k:string) => p.get(k) || undefined;
    const number = (k:string) => optional(k) !== undefined ? digestNumber(p.get(k)!) : undefined;
    const input = { project:p.get("project") ?? "", team:optional("team"), area:optional("area"), thread_id:p.get("thread_id") ?? "",
      after_message_id:number("after_message_id"),limit:number("limit") };
    const message_id = number("message_id"), decision_id = number("decision_id"), before_decision_id = number("before_decision_id");
    if ((url.pathname === base + "/source") !== (message_id !== undefined) || (message_id === undefined && (decision_id !== undefined || before_decision_id !== undefined)))
      throw new Error("Choose a source message on the digest page.");
    const result = digestView(input,{message_id,decision_id,before_decision_id});
    const scope = embedded
      ? (input.area ? `<p class="meta">Area: ${e(input.area)}</p>` : "")
      : '<div class="scope">' + [["Project",input.project],["Team",input.team ?? "Unteamed"],["Area",input.area ?? "No area"]]
        .map(([label,value]) => `<span>${label} <strong>${e(value)}</strong></span>`).join("") + '</div>';
    const back = '<p><a href="' + pageUrl("page") + '">Back to digest page</a></p>';
    const decisionLink = (id:number, msg:number, before?:number) => pageUrl("source",{message_id:msg,decision_id:id,...(before === undefined ? {} : {before_decision_id:before})});
    const decisionRow = (d:{id:number;excerpt:string;verification:string;status:string},msg:number,before?:number) =>
      `<li><a href="${decisionLink(d.id,msg,before)}">Open decision #${d.id}</a> / ${e(d.status)} / ${e(d.verification)}<p>${e(d.excerpt)}</p></li>`;
    const older = (msg:number,before:number) => `<a href="${pageUrl("source",{message_id:msg,before_decision_id:before})}">Older source-linked decisions</a>`;
    let body = scope;
    if (result.view === "page") {
      const page = result.data;
      const people = [...new Set(page.items.flatMap(m=>[m.from_agent,m.to_agent]))];
      const tasks = tasksFor(input.project,input.team ?? null)
        .filter(t=>t.thread_id===input.thread_id && t.area===(input.area ?? null));
      const requests = page.items.filter(m=>m.request_state==="awaiting_answer" || m.request_state==="action_requested");
      const title = tasks[0]?.title || page.items[0]?.excerpt;
      body = picker + `<section id="digest-results">${scope}
        ${title ? `<h2>${e(title)}</h2>` : ""}
        ${people.length ? `<p class="with-icon meta">${icons.users}${e(people.join(", "))}</p>` : ""}
        ${tasks.map(t=>`<p class="meta">${taskLabel(t)}${tasks.length>1 ? " / "+e(t.title) : ""}</p>`).join("")}
        ${input.after_message_id ? `<p><a href="${pageUrl("page",{after_message_id:0})}">Start of thread</a></p>` : ""}
        ${requests.length ? `<section class="follow-up"><h3 class="preview-heading">Follow-up on this page</h3>
          ${requests.map(m=>`<p><a href="#message-${m.message_id}">${e(m.to_agent)}</a> &middot; ${m.request_state==="awaiting_answer"?"Awaiting answer":"Action requested"}: ${e(m.excerpt)}</p>`).join("")}</section>` : ""}
        <p class="meta">${digestNote}</p>`;
      for (const m of page.items) body += `<article id="message-${m.message_id}" tabindex="-1">
        <div class="row"><h3 class="meta"><strong>${e(m.from_agent)}</strong> to ${e(m.to_agent)}</h3>
          <span class="meta">${timestamp(m.created_at)}</span></div>
        <div class="actions meta"><span role="heading" aria-level="4">Message #${m.message_id}</span>${m.kind==="msg" ? "" : e(m.kind)}
          ${m.request_state ? `<span class="attention">${e(embedded ? m.request_state.replaceAll("_"," ") : m.request_state)}</span>` : ""}</div>
        <p class="excerpt">${e(m.excerpt)}</p>
        ${m.evidence_count ? '<p>Reported evidence: '+e(m.evidence_count)+(m.evidence_labels.length ? ' / '+m.evidence_labels.map(e).join("; ") : '')+'</p>' : ''}
        <a href="${pageUrl("source",{message_id:m.message_id})}">Open message #${m.message_id}</a>
        ${m.decisions.length ? "<ul>"+m.decisions.map(d=>decisionRow(d,m.message_id)).join("")+"</ul>" : ""}
        ${m.more_decisions ? older(m.message_id,m.decisions.at(-1)!.id) : ""}</article>`;
      body += `<p role="status">${page.items.length ? page.items.length+" message"+(page.items.length===1?"":"s")+" on this page." : "No messages on this page in the selected scope."}</p>` +
        (page.next_after_message_id !== null ? `<a href="${pageUrl("page",{after_message_id:page.next_after_message_id})}">Next messages</a>` : '<p>End of thread in this scope.</p>') +
        '</section><script>document.querySelector("form")?.addEventListener("input",()=>{document.getElementById("digest-results").hidden=true;});</script>';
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
    return {status:400,html:shell(picker + '<p role="alert">'+e(home ? "Recent threads unavailable in this scope." : error instanceof Error ? error.message : error)+'</p>')};
  }
}
