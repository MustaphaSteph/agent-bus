import { listDecisions, listMemories, listQuestions, messagePage, searchKnowledge } from "../bus.js";
import type { ScopeOptions } from "./project-scope.js";

export function memoryOverview({ project, team }: ScopeOptions) {
  if (!project || project === "*" || team === "*") return null;
  const scope = { project, team };
  const limit = 12;
  const notes = searchKnowledge({ ...scope, status:"active", limit, budget_chars:32000 });
  const pins = searchKnowledge({ ...scope, status:"active", pinned:true, limit:2 });
  const questions = listQuestions({ ...scope, state:"open", limit });
  const decisions = listDecisions({ ...scope, exact_scope:true, status:"active", limit:limit+1, source_preview_chars:0 }).reverse();
  const page = messagePage({ ...scope, unteamed:!team, exact_project:true, limit:50, preview_chars:160 });
  // listMemories also returns project-global records and, without a team, all teams.
  const memories = listMemories({ ...scope, limit:100 });
  return {
    scope,
    contributions:{
      items:memories.filter(m => m.project === project && m.team === (team ?? null) && m.area === null),
      more:memories.length === 100,
    },
    knowledge:{items:notes.items, more:notes.has_more},
    pins:{items:pins.items},
    questions:{items:questions.items, more:questions.has_more},
    decisions:{items:decisions.slice(0,limit).map(d => ({
      id:d.id, decision:d.decision.slice(0,220), rationale:d.rationale?.slice(0,200),
      created_at:d.created_at, by_agent:d.by_agent, task_id:d.task_id,
    })), more:decisions.length>limit},
    messages:page.messages.map(({area,thread_id,content_preview,from_agent,created_at}) =>
      ({area,thread_id,content_preview,from_agent,created_at})),
  };
}

// Project Memory browser view. Only record indexes cross the DOM boundary.
export const memoryOverviewCss = `
.mem-hub{--mh-accent:var(--accent);--mh-violet:var(--purple);--mh-blue:var(--blue);--mh-hover:var(--panel);--mh-sub:var(--muted);max-width:1190px;margin:auto;padding:24px 30px 44px;color:var(--text);font-size:14px;line-height:1.45}
.mem-hub button{font:inherit;color:inherit;background:transparent;text-align:left;border:none;margin:0;padding:0;cursor:pointer;min-width:0}
.mem-hub button:focus-visible{outline:2px solid var(--mh-accent);outline-offset:-2px}
.mem-hub svg{flex:none}
.mem-head,.mem-tools,.mem-tools button,.mem-title,.mem-title button,.mem-row,.mem-meta{display:flex;align-items:center;gap:8px}
.mem-head,.mem-title{justify-content:space-between;flex-wrap:wrap}
.mem-head h2{margin:0;font-size:23px;font-weight:700;line-height:1.25}
.mem-tools{flex-wrap:wrap;gap:6px}
.mem-tools button{font-size:13px;font-weight:600;border:1px solid var(--line);padding:8px 11px;border-radius:6px;min-height:38px}
.mem-tools button:last-child{color:var(--mh-accent)}
.mem-tools button:hover,.mem-hub .mem-row:is(:hover,:focus-visible),.mem-counts button:hover{background:var(--mh-hover)}
.mem-counts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:20px 0 4px;border-block:1px solid var(--line)}
.mem-counts button{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:0 12px;padding:15px 12px}
.mem-counts svg{box-sizing:border-box;width:34px;height:34px;padding:8px;border-radius:7px;grid-row:span 2;color:var(--ink);background:color-mix(in srgb,var(--ink) 12%,transparent)}
.mem-counts strong{font-size:21px;line-height:1.22;font-weight:650;font-variant-numeric:tabular-nums}
.mem-counts span{font-size:13px;color:var(--muted)}
.mem-grid{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:36px}
.mem-grid section{margin-top:23px;min-width:0}
.mem-title{padding:0 0 9px;border-bottom:1px solid var(--line)}
.mem-title h3{margin:0;font-size:16px;font-weight:650}
.mem-title button{font-size:13px;font-weight:600;color:var(--mh-accent);padding:5px 1px;gap:4px}
.mem-title button:hover{text-decoration:underline}
.mem-hub .mem-row{width:100%;align-items:start;gap:11px;padding:13px 4px;border-bottom:1px solid var(--line);border-radius:0}
.mem-row>svg:first-child{margin-top:3px;color:var(--ink)}
.mem-row>svg:last-child{align-self:center;color:var(--muted);margin-left:auto}
.mem-copy{display:grid;gap:4px;min-width:0;overflow-wrap:anywhere}
.mem-copy strong,.mem-summary{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.mem-copy strong{font-weight:620;font-size:14.5px}
.mem-summary{font-size:13.5px;color:var(--mh-sub)}
.mem-meta{gap:4px 9px;flex-wrap:wrap;font-size:12px;color:var(--muted)}
.mem-meta b{font-weight:600;color:var(--ink)}
.mem-hub .mem-empty{margin:0;padding:17px 0;color:var(--muted);font-size:13.5px;overflow-wrap:anywhere}
.mem-hub .mem-empty button{color:var(--mh-accent);text-decoration:underline}
@media(max-width:1100px){.mem-hub{padding-inline:18px}.mem-grid{gap:24px}.mem-counts button{padding-inline:6px;column-gap:7px}}
@media(max-width:935px){.mem-grid{grid-template-columns:minmax(0,1fr);gap:0}.mem-grid>div{display:contents}.mem-grid section{order:var(--rank)}.mem-counts{grid-template-columns:repeat(2,minmax(0,1fr))}.mem-counts button{padding-block:11px}}
@media(max-width:500px){.mem-hub{padding:16px 14px 38px}.mem-tools button{font-size:12.5px;padding:8px;gap:6px}.mem-counts span{font-size:12px}.mem-counts svg{width:29px;height:29px;padding:6px}.mem-title h3{font-size:15px}.mem-head{gap:14px}.mem-counts{margin-top:14px}}
`;

export const memoryOverviewClient = String.raw`
function memoryThreads(messages) {
  const threads = new Map();
  for (const row of messages.slice().reverse()) {
    if (!row.thread_id || row.thread_id === '*') continue;
    const key = JSON.stringify([row.area,row.thread_id]);
    if (!threads.has(key)) threads.set(key,row);
  }
  return {items:[...threads.values()]};
}
`;

export const memoryLocalClient = String.raw`
function renderMemoryOverview(data) {
  const body = byId('mainBody');
  if (!data) {
    body.innerHTML = '<p class="empty">Choose a project to view its memory.</p>';
    return;
  }
  if (!window.BusUI) {
    body.innerHTML = '<p class="empty" role="alert">Memory overview could not load. Reload or open a section from Project memory.</p>';
    return;
  }
  if (!byId('memory-content')) {
    body.innerHTML = '<section id="memory-content" class="mem-hub" aria-label="Project memory"></section>';
    body.scrollTop = 0;
  }
  BusUI.memory(byId('memory-content'),{data:{...data,digest:memoryThreads(data.messages)},heading:'h2',navigate:(view,item)=>{
    if (view==='brief') {
      setView('knowledge');
      ui.memoryTarget={brief:true};
      return;
    }
    if (view==='digest' && item) return setView('digest',item);
    setView(view==='recall'?'semantic':view);
    if(item) ui.memoryTarget=item;
  },openTask:id=>{openTask(id);},start:{
    questions:()=>{
      setView('questions');
      ui.memoryTarget={newQuestion:true};
    }
  }});
}
function openMemoryTarget(view,item) {
  if(view==='questions' && item.newQuestion) return contextQuestionOpen('open');
  if(view==='knowledge' && item.brief) {
    byId('ctxForm').querySelector('[data-browse="brief"]').click();
    return;
  }
  const params = contextParams();
  contextUi.resultScope=params.toString();
  if(view==='questions') contextQuestionDetail(item.id,null,params);
  if(view==='decisions') contextDecisionDetail(item.id);
  if(view==='knowledge') contextDetail({knowledgeKey:item.key,repo:item.repo_id});
}
`;
