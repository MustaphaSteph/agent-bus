import { getDb } from "../db.js";
import type { ScopeOptions } from "./project-scope.js";

// Apply the dashboard's null/aggregate filters before limiting the preview.
// A question can have an exact area and repository even without a live agent.
export function overviewSummary(scope: ScopeOptions, params: URLSearchParams) {
  const filters: string[] = [];
  const values: string[] = [];
  for (const [key, flag] of [["project","unscoped"],["team","unteamed"],["area",""]] as const) {
    const value = scope[key];
    if (flag && params.has(flag)) filters.push("r." + key + " IS NULL");
    else if (value && value !== "*") {
      filters.push("r." + key + " = ?");
      values.push(value);
    }
  }
  const where = filters.length ? filters.join(" AND ") : "1";
  const db = getDb();
  const questions = db.prepare(`SELECT r.id, r.project, r.team, r.area, r.repo_id,
    substr(r.question,1,180) AS question, substr(r.decision_maker,1,80) AS owner
    FROM owner_questions r WHERE r.state='open' AND ${where} AND
    r.scope_key=json_array(r.project,r.area,r.team,r.repo_id)
    ORDER BY r.updated_at DESC, r.id DESC LIMIT 4`).all(...values);
  const evidence = db.prepare(`SELECT r.id, r.project, r.team, r.status, r.created_at, r.by_agent,
    substr(r.command,1,160) AS command, t.id AS task_id
    FROM test_results r LEFT JOIN tasks t ON t.id=r.task_id AND t.project IS r.project AND t.team IS r.team
    WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT 4`).all(...values);
  return { questions, evidence, runtime: { platform:process.platform, arch:process.arch, node:process.version } };
}

export const overviewCss = `
.overview .summary-group{padding-top:16px;min-width:0;overflow-wrap:anywhere}
.overview .summary-group header{margin-bottom:4px}
.overview :is(.issue,.work-line,.recent){padding-block:9px}
.overview .issue small{overflow-wrap:anywhere}
.overview .issue .reason{max-width:85px;text-align:center}
.overview .ov-alert{display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--line-soft)}
.overview .ov-alert .issue{border:none;min-width:0;flex:1}
.overview .ov-action{color:var(--accent);font-size:12px;padding:10px 4px;display:flex;align-items:center;gap:3px}
.overview .ov-action:hover{text-decoration:underline}
.overview .ov-runtime{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted);padding:12px 4px;border-top:1px solid var(--line-soft)}
.overview .ov-runtime strong{color:var(--text);display:block}
.overview .ov-link{width:100%;text-align:left;display:block}
.overview .ov-link:hover{background:var(--panel)}
.overview .ov-row .reason{min-width:60px;text-align:center}
.overview .failed .reason{color:var(--red)}
.overview .passed .reason{color:var(--green)}
.overview .line-state.Done,.overview .work-line .Done{color:var(--green)}
.overview .work-line .Failed{color:var(--red)}
.overview .work-line .ov-credit{display:block;color:var(--muted);font-size:12px;font-weight:400;overflow:hidden;text-overflow:ellipsis;margin-top:3px}
.overview .work-line .line-owner{color:var(--text)}
@media(max-width:920px){
 .overview-cols{display:flex;flex-direction:column;gap:0}
 .overview-cols>div,.overview-cols>aside{display:contents}
 .overview-cols .summary-group{order:5}
 .overview-cols>div>.summary-group:first-child{order:1}
 .overview-cols>div>.summary-group:nth-child(2){order:2}
 .overview-cols>div>.ov-finished{order:2}
 .overview-cols>aside>.summary-group:first-child{order:3}
 .overview-cols>div>.ov-evidence{order:4}
}
@media(max-width:530px){
 .overview .ov-alert{align-items:stretch;flex-direction:column;gap:0}
 .overview .ov-action{padding:0 5px 10px;align-self:flex-end}
 .overview .issue{gap:7px}
}
`;

export const overviewClient = String.raw`
function overviewName(name){return name==='human:local-ui'?'You':name}
// Enrich only newly painted rows. The shell retains the overview between polls.
const paintOverview=renderOverview;
renderOverview=function(){
  paintOverview();
  const root=byId('mainBody').querySelector('.overview');
  if(!root||root.dataset.credited)return;
  root.dataset.credited='1';
  const scoreIcons=['inbox','activity','circle-check','users'];
  root.querySelectorAll('.scores button').forEach((button,index)=>{
    const icon=glyph[scoreIcons[index]];
    if(icon)button.insertAdjacentHTML('afterbegin',icon);
  });
  const tasks=new Map(ui.state.tasks.map(t=>['#'+t.id,t]));
  for(const row of root.querySelectorAll('.work-line')){
    const task=tasks.get(row.querySelector('.num')?.textContent);
    if(!task)continue;
    const finished=['completed','failed','canceled'].includes(task.state);
    const owner=task.claimed_by||task.pending_assignee;
    const credit=document.createElement('span');
    credit.className='ov-credit';
    credit.textContent=[task.requested_by&&'Requested by '+overviewName(task.requested_by),
      !ui.sel.team&&task.team&&'#'+task.team,
      finished&&task.finished_at&&ago(task.finished_at)+' ago'].filter(Boolean).join(' · ');
    const title=row.querySelector('strong');
    title.append(credit);
    title.title=task.title+' · '+credit.textContent;
    const holder=row.querySelector('.line-owner');
    holder.textContent=owner?(task.pending_assignee?'Pending: ':'')+overviewName(owner):finished?'':'Unassigned';
    holder.title=holder.textContent;
    if(finished){
      row.closest('.summary-group').classList.add('ov-finished');
      row.querySelector('.line-state').innerHTML=glyph[task.state==='completed'?'circle-check':task.state==='failed'?'circle-alert':'x'];
    }
  }
  const outcomes=root.querySelector('.ov-finished');
  if(outcomes){
    const current=root.querySelector('.overview-cols>div>.summary-group:nth-child(2)');
    current?.after(outcomes);
  }
};
function overviewTarget(view,record){
  if(record.project){
    ui.sel.project=record.project;
    ui.sel.team=record.team||'__null__';
  }
  setView(view);
  if(view==='questions')ui.overviewQuestion=record;
}
function overviewAttention(rows,questions,limit=4){
  const issues=new Map();
  for(const row of rows){
    if(!issues.has(row.id))issues.set(row.id,{...row,labels:[]});
    issues.get(row.id).labels.push(row.label);
  }
  const board=ui.state.cockpit.board;
  const pending=questions.map((q,i)=>
    '<button class="issue" onclick="overviewTarget(\'questions\',ui.state.overview.questions['+i+'])"><span class="reason">Decision</span><span><strong>'+esc(q.question)+'</strong><small>'+esc([q.owner,q.team&&'#'+q.team,q.area].filter(Boolean).join(' · '))+'</small></span>'+glyph['chevron-right']+'</button>').join('');
  const alerts=[...issues.values()].slice(0,limit).map(r=>{
    const task=ui.state.tasks.find(t=>t.id===r.id)||board.active_tasks.find(t=>t.id===r.id)||board.blocked_tasks.find(t=>t.id===r.id);
    const stalled=r.labels.some(label=>['BLOCKED','STALE','OVERDUE','CHECK-IN','CONFLICT'].includes(label));
    const action=stalled&&task?.project?'<button class="ov-action" onclick="overviewAutonomy('+r.id+')">Autonomy'+glyph['arrow-up-right']+'</button>':'';
    const extra=r.labels.slice(1).map(v=>v.toLowerCase()).join(' · ');
    return '<div class="ov-alert">'+attentionList([{...r,note:[extra,r.note].filter(Boolean).join(' · ')}])+action+'</div>';
  }).join('');
  return alerts+pending||attentionList([]);
}
function overviewAutonomy(id){
  const b=ui.state.cockpit.board;
  const task=[...ui.state.tasks,...b.active_tasks,...b.blocked_tasks].find(t=>t.id===id);
  if(task?.project)overviewTarget('autonomy',task);
}
function overviewEvidence(records){
  return records.map(r=>{
    const action=r.task_id?'openTask('+r.task_id+')':"setView('activity')";
    return '<button class="issue ov-row '+esc(r.status)+'" onclick="'+action+'"><span class="reason">'+esc(r.status)+'</span><span><strong>'+esc(r.command)+'</strong><small>'+(r.task_id?'#'+r.task_id+' · ':'')+esc(overviewName(r.by_agent))+' · '+ago(r.created_at)+' ago</small></span>'+glyph['chevron-right']+'</button>';
  }).join('');
}
function overviewActivity(st){
  const events=st.activity.slice().reverse().filter(it=>it.source==='task_event'||it.source==='memory'&&!it.memory.pinned);
  return events.slice(0,4).map(it=>{
    const action=it.event?'openTask('+it.event.task_id+')':"setView('activity')";
    const actor=overviewName((it.event||it.memory).by_agent);
    const label=it.event?'#'+it.event.task_id+' · '+it.event.event_type.replaceAll('_',' '):'Memory';
    const text=it.event?.message||it.memory?.content||it.summary;
    return '<button class="recent" onclick="'+action+'">'+glyph[it.event?'list-checks':'book-open']+'<span><strong>'+esc(actor)+'</strong> <span class="to">'+esc(label)+'</span><small>'+esc(text.slice(0,155))+'</small></span><time>'+ago(it.at)+' ago</time></button>';
  }).join('');
}
`;
