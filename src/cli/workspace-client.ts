// Browser code for the local cockpit. Scope is selected before the first data
// request; invalidating a navigation also invalidates pending reads and drawers.
export const workspaceClient = String.raw`
const byId=id=>document.getElementById(id);
const views=Array.from(document.querySelectorAll('.viewitem'));
const picker=byId('project-picker'), teamPicker=byId('team-picker');
const frames=new Map(views.filter(v=>v.tagName==='A'&&v.dataset.view!=='plans'&&v.dataset.view!=='jobs')
  .map(v=>[v.dataset.view,v.pathname]));
let generation=0, fetching=null, frameQuery='', lastScope='';
const exactView=v=>frames.has(v)||['memory','knowledge','decisions','questions','git','plans','jobs','autonomy'].includes(v);
const chatKey=()=>JSON.stringify([ui.sel.project,ui.sel.team]);
function qScope(){
  const q=new URLSearchParams();
  q.set('project',ui.sel.project==='__null__'?'*':ui.sel.project||'*');
  if(ui.sel.team&&ui.sel.team!=='__null__')q.set('team',ui.sel.team);
  return q;
}
function inScope(o){
  const {project,team}=ui.sel;
  return !!o&&(project==='*'||projKey(o.project)===project)&&(!team||projKey(o.team)===team);
}
function options(select,rows,value){
  if(!rows.some(([key])=>key===value))rows.push([value,value]);
  const signature=JSON.stringify(rows);
  if(select.dataset.rows!==signature){
    select.replaceChildren(...rows.map(([key,label])=>new Option(label,key)));
    select.dataset.rows=signature;
  }
  select.value=value;
  select.title=select.selectedOptions[0]?.textContent||'';
}
function selectedProject(){
  return ui.scopes?.projects.find(p=>projKey(p.project)===ui.sel.project);
}
function defaultTeam(){
  const teams=selectedProject()?.teams||[];
  if(teams.length===1)return teams[0].team;
  // These APIs distinguish an unteamed record from a cross-team aggregate.
  if(exactView(ui.sel.view)&&!teams.some(t=>!t.team))return teams[0]?.team||null;
  return null;
}
function renderSidebar(){
  const {view,project,team}=ui.sel;
  const projects=(ui.scopes?.projects||[]).map(p=>[projKey(p.project),p.project||'Unscoped']);
  if(project==='*')projects.unshift(['*',projects.length?'All projects':'Select project']);
  options(picker,projects,project);
  const teams=(selectedProject()?.teams||[]).filter(t=>t.team).map(t=>[t.team,t.team]);
  teams.unshift(['__null__','No team']);
  if(!exactView(view))teams.unshift(['','All teams']);
  options(teamPicker,teams,team||(exactView(view)?'__null__':''));
  byId('scopeText').textContent=projDisplay(project)+(team?' / #'+teamPicker.title:'');
  const counts={kanban:ui.state?.tasks.length,attention:ui.state?.stats.attention,people:ui.state?.agents.length};
  for(const item of views){
    const key=item.dataset.view,active=key===view;
    item.classList.toggle('active',active);
    if(active)item.setAttribute('aria-current','page');else item.removeAttribute('aria-current');
    item.querySelector('.c').textContent=counts[key]||'';
    if(item.tagName==='A'){
      const q=qScope();
      if(q.get('project')==='*')q.delete('project');
      item.search=q.toString();
    }
  }
  document.title=(views.find(v=>v.dataset.view===view)?.querySelector('span').textContent||'Agent Bus')+
    ' · '+projDisplay(project)+' · Agent Bus Local';
}
function readHash(){
  const p=hashParams(),d=ui.scopes.defaultScope||{};
  const requestedTeam=p.get('t')||(!p.has('p')?d.team:null);
  const projects=ui.scopes.projects;
  const match=requestedTeam&&projects.find(row=>row.teams.some(t=>projKey(t.team)===requestedTeam));
  const initial=match||projects[0];
  ui.sel.project=p.get('p')||d.project||(initial?projKey(initial.project):'*');
  ui.sel.view=views.some(v=>v.dataset.view===p.get('v'))?p.get('v'):'overview';
  ui.sel.team=requestedTeam==='*'?null:requestedTeam||(!p.has('p')?defaultTeam():null);
  if(!location.hash&&!selectedProject()&&(!projects.length||ui.sel.project!=='*'))ui.sel.view='setup';
  if(ui.sel.view==='autonomy'&&!ui.sel.team)ui.sel.team='__null__';
  if(ui.sel.view==='memory'&&!ui.sel.team)ui.sel.team=defaultTeam()||'__null__';
  ui._deepTask=Number(p.get('task'))||null;
}
function writeHash(push=false){
  const q=new URLSearchParams({p:ui.sel.project||'*',v:ui.sel.view});
  if(ui.sel.team)q.set('t',ui.sel.team);
  if(push)history.pushState(null,'','#'+q);
  else history.replaceState(null,'','#'+q);
  if(!push&&lastScope&&lastScope!==chatKey()){
    closeTeamDesk();ui.state=null;
    closePal();closeDrawer();
    queueMicrotask(tick);
  }
}
function setView(view,query=''){
  ui.sel.view=view;
  if(!ui.sel.team&&exactView(view))ui.sel.team=defaultTeam()||'__null__';
  frameQuery=query;
  afterSel();
}
function pickTeam(project,team){
  ui.sel.project=project;ui.sel.team=team;
  frameQuery='';
  afterSel();
}
function afterSel(){
  if(!ui.scopes)return;
  writeHash(true);
  route();
}
function route(){
  window.BusUI?.clear(byId('v2-overview'));
  for(const id of ['bus-pulse','task-table','memory-content'])window.BusUI?.clear(byId(id));
  ui.memoryTarget=null;
  ui.overviewQuestion=null;
  resetComposer();
  closeTeamDesk();
  closeEditor();
  ui.taskQueue='active';ui.taskGroup='status';
  generation++;
  fetching=null;
  lastScope=chatKey();
  planNav(false);closePal();closeDrawer();receiverClose();
  byId('drawer').replaceChildren();
  if(byId('workDialog').open)byId('workDialog').close();
  ui.chat={msgs:[],expanded:{},full:{},atBottom:true};
  ui.state=null;ui._kanbanSig=null;ui._lastPaint=null;
  // On a header switch, retain the section, never the previous scope's filters or draft.
  contextUi.resumeMode=document.documentElement.dataset.busV2==='true'&&document.body.dataset.view===ui.sel.view
    ? byId('ctxForm')?.elements.mode.value : null;
  contextUi.request++;contextUi.key=null;
  contextUi.questionDraft=contextUi.goalDraft=null;
  for(const id of ['mainHead','mainBody','mainFoot','embedded'])byId(id).replaceChildren();
  const v=ui.sel.view, embedded=frames.has(v);
  document.body.dataset.view=v;
  document.body.classList.toggle('context-view',['knowledge','decisions','questions','git'].includes(v));
  byId('embedded').hidden=!embedded;
  document.querySelector('.center').hidden=embedded||v==='plans'||v==='jobs';
  renderSidebar();
  byId('cockpit-sidebar').querySelector('.active')?.scrollIntoView({block:'nearest'});
  syncPlan();
  if(embedded){
    if(['*','__null__'].includes(ui.sel.project)){
      byId('embedded').innerHTML='<p class="empty">Select a named project to see these records.</p>';
    }else{
      const frame=document.createElement('iframe');
      const q=qScope();
      q.set('embed','1');
      if(v==='approved'&&hashParams().get('repo_id'))q.set('repo_id',hashParams().get('repo_id'));
      if(frameQuery&&v==='history')q.set('q',frameQuery);
      frame.title=views.find(el=>el.dataset.view===v).querySelector('span').textContent;
      const thread=v==='digest'&&frameQuery?.thread_id;
      if(thread){q.set('thread_id',thread);q.set('area',frameQuery.area||'');}
      frame.src=frames.get(v)+(thread?'/page':'')+'?'+q;
      frame.onload=()=>{
        frame.contentDocument?.addEventListener('keydown',e=>{
          if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openPal()}
          if(e.key==='Escape')planNav(false);
        });
      };
      byId('embedded').append(frame);
    }
  }else if(v==='autonomy'){
    mountAutonomy();
  }else if(v==='setup'){
    mountTeamSetup();
  }else if(v!=='plans'&&v!=='jobs'){
    byId('mainBody').innerHTML='<div class="empty" role="status">Loading project…</div>';
  }
  tick();
}
function filterState(st){
  for(const k of ['messages','agents','tasks','memories','decisions'])st[k]=st[k].filter(inScope);
  st.activity=st.activity.filter(it=>inScope(it.message||it.event||it.decision||it.memory||it.test_result||it));
  const b=st.cockpit.board;
  for(const k of ['active_tasks','open_tasks','blocked_tasks','waiting_review','waiting_acknowledgement','stale_tasks','overdue_tasks','checkin_due_tasks'])b[k]=b[k].filter(inScope);
  const visibleTasks=new Set([...st.tasks,...b.active_tasks,...b.blocked_tasks].map(t=>t.id));
  b.scope_conflicts=b.scope_conflicts.filter(c=>visibleTasks.has(c.task_id));
  if(ui.sel.team==='__null__'||ui.sel.project==='__null__'){
    // The domain's omitted scope is a wildcard, unlike the dashboard's No team.
    for(const row of b.scope_conflicts)row.conflicts=row.conflicts.filter(c=>visibleTasks.has(c.task_id));
    b.scope_conflicts=b.scope_conflicts.filter(c=>c.conflicts.length);
  }
  st.stats.online=st.agents.filter(a=>a.presence==='online').length;
  const alerts=attnRows(b);
  st.stats.attention=document.documentElement.dataset.busV2==='true'
    ?new Set(alerts.map(row=>row.id)).size+(st.overview?.questions.length||0):alerts.length;
  return st;
}
function messageQuery(){
  const p=qScope();
  p.set('limit','30');
  if(ui.sel.project==='__null__')p.set('unscoped','1');
  if(ui.sel.team==='__null__')p.set('unteamed','1');
  return p;
}
function showSync(ok){
  byId('clock').textContent=ok?'Updated '+fmtTime(Date.now()):'Refresh failed';
  byId('clock').parentElement.classList.toggle('failed',!ok);
}
async function tick(force=false){
  if(!ui.inited)return;
  const scope=chatKey(),view=ui.sel.view;
  if(lastScope!==scope){
    // The knowledge editor also permits submitting an explicit project.
    generation++;lastScope=scope;fetching=null;ui.state=null;renderSidebar();
  }
  if(fetching&&force!==true)return;
  const id=++generation,valid=()=>id===generation&&scope===chatKey()&&view===ui.sel.view;
  fetching=id;
  try{
    const query=qScope();
    if(view==='overview'||(view==='attention'&&document.documentElement.dataset.busV2==='true')){
      query.set('overview','1');
      if(ui.sel.project==='__null__')query.set('unscoped','1');
      if(ui.sel.team==='__null__')query.set('unteamed','1');
    }
    if(view==='kanban')query.set('board','1');
    if(view==='setup')query.set('setup','1');
    if(view==='memory')query.set('memory','1');
    if(view==='people')query.set('roster','1');
    const [sc,st,page,metrics]=await Promise.all([api('/api/scopes'),api('/api/state?'+query),
      view==='chat'?api('/api/messages?'+messageQuery()):null,
      view==='activity'?api('/api/metrics?'+messageQuery()):null]);
    if(!valid())return;
    for(const r of [sc,st,page,metrics])if(r?.error)throw Error(r.error.message);
    ui.metrics=metrics;
    ui.scopes=sc;
    ui.state=filterState(st);
    window.BusUI?.setAvatarRoster?.(ui.state.agents);
    window.BusUI?.pulse(byId('bus-pulse'),{scope,tasks:ui.state.tasks,onOpen:openTask});
    document.querySelector('dialog.team-desk')?.syncRoster?.(st.roleRosters);
    if(page){
      const chat=ui.chat;
      const older=chat.msgs.filter(m=>m.id<(page.messages[0]?.id||0));
      chat.msgs=older.concat(page.messages.filter(inScope));
      if(!older.length){chat.cursor=page.next_cursor;chat.hasMore=page.has_more;}
    }
    renderSidebar();
    if(view==='memory'){
      renderMemoryOverview(st.memory);
    }else if(view==='setup'){
      syncTeamSetup(false);
      receiverCheckSync();
    }else if(!frames.has(view)&&view!=='plans'&&view!=='jobs'&&view!=='autonomy'){
      // Do not tear down keyboard focus, text selection, or a scrolled list on
      // each heartbeat when nothing displayed in this view has changed.
      const data=view==='chat'?[ui.chat.msgs,ui.state.tasks.map(t=>[t.id,t.thread_id])]:
        view==='activity'?[ui.state.activity,metrics.messages,metrics.task_events,metrics.daily.tasks_created]:view==='people'?ui.state.agents:
        view==='attention'?[attnRows(ui.state.cockpit.board),st.overview?.questions]:null;
      const signature=data&&JSON.stringify(data);
      if(!signature||signature!==ui._lastPaint){
        renderMain();
        if(ui.memoryTarget){
          const item=ui.memoryTarget;
          ui.memoryTarget=null;
          openMemoryTarget(view,item);
        }
        if(view==='questions'&&ui.overviewQuestion){
          const q=ui.overviewQuestion;
          ui.overviewQuestion=null;
          const form=byId('ctxForm');
          form.elements.area.value=q.area||'';
          form.elements.repo_id.value=q.repo_id||'';
          contextQuestionDetail(q.id,null,contextParams());
        }
        if(view==='activity')renderTrends(metrics);
      }
      ui._lastPaint=signature;
      receiverCheckSync();
    }
    if(ui._deepTask){openTask(ui._deepTask);ui._deepTask=null;}
    showSync(true);
    return true;
  }catch(error){
    if(!valid())return;
    showSync(false);
    if(view==='people')closeTeamDesk();
    if(view==='setup'){receiverClose();closeTeamDesk();syncTeamSetup(true);return;}
    if(!ui.state||byId('mainBody').querySelector(':scope > [role=status]')){
      byId('mainBody').innerHTML='<div class="empty" role="alert">Unable to load project. '+esc(error.message)+'</div>';
    }
  }finally{if(fetching===id)fetching=null;}
}
async function loadEarlier(){
  const chat=ui.chat;
  if(!chat.hasMore||chat.loading)return;
  chat.loading=true;
  const p=messageQuery();p.set('before',chat.cursor);
  try{
    const r=await api('/api/messages?'+p);
    if(chat!==ui.chat)return;
    if(r.error)throw Error(r.error.message);
    chat.msgs=r.messages.filter(inScope).concat(chat.msgs);
    chat.cursor=r.next_cursor;chat.hasMore=r.has_more;
    renderChat('earlier');
  }catch{if(chat===ui.chat)showSync(false)}finally{chat.loading=false;}
}
async function expandMsg(id){
  const chat=ui.chat;
  if(!chat.expanded[id]&&chat.full[id]==null){
    try{
      const r=await api('/api/messages/'+id+'?full=1');
      if(chat!==ui.chat)return;
      if(r.error||!inScope(r.message))throw Error();
      chat.full[id]=r.message.content??r.message.content_preview;
    }catch{if(chat===ui.chat)showSync(false);return;}
  }
  chat.expanded[id]=!chat.expanded[id];renderChat();
}
async function bootWorkspace(){
  try{
    ui.scopes=await api('/api/scopes');
    if(!ui.scopes.projects)throw Error();
  }catch{
    showSync(false);byId('mainBody').innerHTML='<p class="empty">Cannot connect to the local bus. Retrying…</p>';
    setTimeout(bootWorkspace,3000);return;
  }
  ui.inited=true;
  readHash();
  if(!location.hash)writeHash();
  picker.onchange=()=>{ui.sel.project=picker.value;pickTeam(picker.value,defaultTeam())};
  teamPicker.onchange=()=>pickTeam(ui.sel.project,teamPicker.value||null);
  byId('refresh').onclick=()=>{if(ui.sel.view==='autonomy')byId('autonomy-refresh')?.click();if(frames.has(ui.sel.view))route();else tick()};
  byId('plan-panel').addEventListener('click',event=>{
    const link=event.composedPath().find(node=>node instanceof HTMLAnchorElement);
    if(!link||link.pathname!=='/approved-plans'||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    const hash=hashParams();
    hash.set('v','approved');hash.delete('plan_key');
    location.hash=hash;
  });
  for(const item of views)if(item.dataset.view!=='jobs'||document.documentElement.dataset.busV2==='true')item.onclick=e=>{
    if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    e.preventDefault();setView(item.dataset.view);
  };
  window.addEventListener('hashchange',()=>{frameQuery='';readHash();route()});
  route();
  setInterval(()=>{if(!document.hidden)tick()},3000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)tick()});
}

function renderTrends(metrics){
  function trend(label,values){
    const total=values.reduce((a,b)=>a+b,0);
    return '<div><span>'+label+'</span><strong>'+total+'</strong><svg aria-hidden="true" viewBox="0 0 160 32" preserveAspectRatio="none"><path d="'+spark(values,160,30)+'" fill="none" stroke="currentColor" stroke-width="2"/></svg></div>';
  }
  byId('mainBody').insertAdjacentHTML('afterbegin','<div class="trends">'+
    trend('Messages · 24h',metrics.messages)+trend('Task events · 24h',metrics.task_events)+
    trend('Tasks created · '+metrics.daily.days+'d',metrics.daily.tasks_created)+'</div>');
}
function palItems(q){
  const needle=(q||'').trim().toLowerCase(),items=[];
  const add=(k,t,h,run)=>{if(!needle||t.toLowerCase().includes(needle))items.push({k,t,h,run})};
  if(needle&&ui.state){
    for(const t of ui.state.tasks)add('Task','#'+t.id+' '+t.title,t.state,()=>openTask(t.id));
    for(const m of ui.state.messages)add('Message',m.from_agent+': '+m.content_preview,fmtTime(m.created_at),()=>openThread(m.id));
    for(const a of ui.state.agents)add('Agent',a.name,a.status,()=>setView('people'));
  }
  for(const v of views)add('View',v.querySelector('span').textContent,'',()=>v.click());
  for(const t of selectedProject()?.teams||[])if(t.team)add('Team',t.team,t.agents_total+' agents',()=>pickTeam(ui.sel.project,t.team));
  for(const p of ui.scopes?.projects||[])add('Project',projDisplay(projKey(p.project)),p.agents_online+' online',()=>{
    ui.sel.project=projKey(p.project);pickTeam(ui.sel.project,defaultTeam());
  });
  if(needle&&!['*','__null__'].includes(ui.sel.project))items.unshift({k:'History',t:'Search for “'+q.trim()+'”',h:projDisplay(ui.sel.project),run:()=>setView('history',q.trim())});
  return items.slice(0,40);
}
function section(title,view,action,rows,style=''){
  return '<section class="summary-group '+style+'"><header><h3>'+title+'</h3><button onclick="setView(\''+view+'\')">'+action+glyph['chevron-right']+'</button></header>'+rows+'</section>';
}
function attentionList(rows){
  const owners=new Map(ui.state.tasks.map(t=>[t.id,t.claimed_by||t.pending_assignee||'Unassigned']));
  return rows.map(r=>'<button class="issue '+r.sev+'" onclick="openTask('+r.id+')"><span class="reason">'+esc(r.label.toLowerCase())+'</span><span><strong>'+esc(r.title)+'</strong><small>#'+r.id+' · '+(owners.has(r.id)?esc(owners.get(r.id))+' · ':'')+esc(r.note)+'</small></span>'+glyph['chevron-right']+'</button>').join('')||
    '<p class="all-clear">'+glyph['circle-check']+' Nothing needs attention.</p>';
}
function renderAttention(){
  const rows=attnRows(ui.state.cockpit.board);
  const v2=document.documentElement.dataset.busV2==='true';
  const questions=ui.state.overview?.questions||[];
  const total=v2?new Set(rows.map(row=>row.id)).size+questions.length:rows.length;
  byId('mainHead').innerHTML='<h2>Needs attention</h2><span class="vsub">'+total+(total===1?' item':' items')+'</span>';
  byId('mainBody').innerHTML=v2?'<div class="attention-list overview">'+overviewAttention(rows,questions,rows.length)+'</div>':
    '<div class="attention-list">'+attentionList(rows)+'</div>';
  byId('mainFoot').replaceChildren();
}
function agentBadge(name){
  const mark=window.BusUI?.avatarMark?.(name,name==='You');
  if(document.documentElement.dataset.busV2==='true'&&name==='You')return '<span class="agent-icon" data-self-avatar="Y">'+(mark||'Y')+'</span>';
  if(mark)return '<span class="agent-icon">'+mark+'</span>';
  return '<span class="agent-icon" style="--h:'+hue(name)+'">'+esc(initials(name))+'</span>';
}
function peerGroups(){
  const groups=new Map();
  for(const a of ui.state.agents){
    if(!a.project||a.project!==ui.sel.project)continue;
    const scope={project:a.project,team:a.team||'',area:a.area||''};
    const key=JSON.stringify([a.project,a.team,a.area]);
    if(!groups.has(key))groups.set(key,{key,scope,agents:[],roster:ui.state.roleRosters[key]});
    groups.get(key).agents.push(a);
  }
  return [...groups.values()];
}
function showTeamRoles(groups){
  const key=chatKey(),view=ui.sel.view;
  openTeamDesk({
    groups,editable:true,
    current:()=>key===chatKey()&&ui.sel.view===view,
    async request(scope,body,token,roster){
      if(!roster)throw Error('Refresh the directory before editing team roles.');
      const response=await fetch('/api/coordination?'+new URLSearchParams(scope),{
        method:body?'POST':'GET',headers:{'x-agent-bus-ui':token||'read','x-agent-bus-roster':roster,'content-type':'application/json'},
        body:JSON.stringify(body),cache:'no-store'
      });
      const data=await response.json();
      if(!response.ok)throw Error(data.error?.message||'Refresh the team and try again.');
      return data;
    }
  });
}
function mountPeerControls(){
  const actions=byId('mainHead').querySelector('.view-head>div:last-child');
  actions.insertAdjacentHTML('afterbegin',setupButton());
  const groups=peerGroups();
  if(groups.length){
    const button=document.createElement('button');
    button.className='team-open';button.textContent='Team roles';
    actions.prepend(button);
    button.onclick=()=>showTeamRoles(groups);
  }
  for(const row of byId('mainBody').querySelectorAll('.person')){
    const name=row.querySelector('.pn').textContent;
    const mention=document.createElement('button');
    mention.className='team-open';mention.title='Mention '+name;
    mention.setAttribute('aria-label',mention.title);mention.textContent='@';
    mention.onclick=()=>mentionFromRoster(name);
    row.querySelector('.pacts').prepend(mention);
  }
}
function renderOverview(){
  const st=ui.state,tasks=st.tasks,agents=st.agents,rows=attnRows(st.cockpit.board);
  const {questions,evidence,runtime}=st.overview;
  if(document.documentElement.dataset.busV2==='true' && window.BusUI?.overview){
    let host=byId('v2-overview');
    if(!host){
      byId('mainHead').innerHTML='<h2>Project overview</h2>';
      host=document.createElement('div');host.id='v2-overview';
      byId('mainBody').replaceChildren(host);
    }
    const activity=st.activity.flatMap(({event,memory,at})=>event?[{
      at,kind:'task',title:'#'+event.task_id+' '+event.event_type.replaceAll('_',' '),
      actor:overviewName(event.by_agent),detail:event.message,open:()=>openTask(event.task_id)
    }]:memory?[{at,kind:'memory',title:memory.content,actor:overviewName(memory.by_agent),open:()=>setView('memory')}]:[]);
    for(const m of st.messages.filter(visibleConversation))activity.push({
      kind:'chat',at:m.created_at,title:m.content_preview||'Attachment',actor:overviewName(m.from_agent),open:()=>openThread(m.id)
    });
    for(const e of evidence)activity.push({kind:'test',at:e.created_at,title:e.command,actor:overviewName(e.by_agent),
      detail:'Reported: '+e.status,open:()=>e.task_id?openTask(e.task_id):setView('activity')});
    BusUI.overview(host,{
      scope:chatKey(),activity,create:()=>editWork(null,null,'Todo'),open:openTask,
      ready:tasks.filter(readyForPickup).length,onReady:()=>{setView('kanban');ui.taskQueue='ready';},
      navigate:page=>setView(({tasks:'kanban',agents:'people'})[page]||page),
      inspect:name=>window.openAgentInspector(name),
      notes:[...st.decisions.slice(0,3).map(d=>({label:'Decision',title:d.decision,open:()=>overviewTarget('decisions',d)})),
        ...st.memories.filter(m=>m.pinned).slice(0,2).map(m=>({label:'Pinned',title:m.content,open:()=>overviewTarget('knowledge',m)}))],
      questions:questions.map(q=>({title:q.question,open:()=>overviewTarget('questions',q)})),
      agents:agents.map(a=>({name:a.name,status:a.listening?'Listening':a.presence==='online'?a.status.replaceAll('_',' '):a.presence,
        live:a.presence==='online',last:a.last_seen,role:a.role,connection:'Local bus'})),
      tasks:tasks.map(t=>({id:t.id,title:t.title,lane:kanbanColumn(t),owner:t.claimed_by||t.pending_assignee,at:t.updated_at,
        closed:['completed','failed','canceled'].includes(t.state),flags:rows.filter(r=>r.id===t.id).map(r=>r.label)}))
    });
    return;
  }
  const activity=overviewActivity(st);
  const outcomes=tasks.filter(t=>['completed','failed','canceled'].includes(t.state)).sort((a,b)=>b.updated_at-a.updated_at).slice(0,4);
  const active=tasks.filter(t=>['working','claimed','blocked'].includes(t.state));
  const queue=active.concat(tasks.filter(t=>t.state==='open')).filter(t=>!rows.some(row=>row.id===t.id));
  const score=(v,label,n,color)=>'<button onclick="setView(\''+v+'\')"><strong class="'+color+'">'+n+'</strong>'+label+'</button>';
  const summary='<div class="scores">'+score('attention','Task alerts',rows.length,rows.length?'amber':'')+
    score('kanban','In progress',active.filter(t=>t.state==='working').length,'teal')+
    '<button onclick="setView(\'kanban\');ui.taskQueue=\'ready\'"><strong>'+tasks.filter(readyForPickup).length+'</strong>Ready</button>'+
    score('people','Agents',agents.length,'')+'</div>';
  const taskLine=t=>{
    const owner=t.claimed_by||t.pending_assignee;
    const state=kanbanColumn(t);
    return '<button class="work-line" onclick="openTask('+t.id+')"><span class="line-state '+esc(state)+'">'+glyph[state==='Blocked'?'circle-alert':state==='Todo'?'circle-dashed':'circle-dot']+'</span><span class="num">#'+t.id+'</span><strong>'+esc(t.title)+'</strong><span class="line-owner">'+esc(owner||'Unassigned')+'</span><small class="'+esc(state)+'">'+esc(state)+'</small></button>';
  };
  const work=queue.slice(0,6).map(taskLine).join('')||'<p class="quiet">No other active or open tasks.</p>';
  const latest=st.messages.filter(visibleConversation).sort((a,b)=>b.id-a.id).slice(0,5).map(m=>
    '<button class="recent" onclick="openThread('+m.id+')">'+agentBadge(m.from_agent==='human:local-ui'?'You':m.from_agent)+'<span><strong>'+esc(m.from_agent==='human:local-ui'?'You':m.from_agent)+'</strong> <span class="to">to '+esc(m.to_agent)+'</span><small>'+esc(m.content_preview)+'</small></span><time>'+ago(m.created_at)+' ago</time></button>'
  ).join('')||'<p class="quiet">No conversations yet.</p>';
  const roster=[...agents].sort((a,b)=>Number(b.presence==='online')-Number(a.presence==='online')).slice(0,7).map(a=>
    '<button class="roster" onclick="setView(\'people\')">'+agentBadge(a.name)+'<strong>'+esc(a.name)+'</strong><small class="'+(a.presence==='online'?'teal':'')+'">'+esc(a.listening?'Listening':a.presence==='online'?a.status.replaceAll('_',' '):a.presence)+'</small></button>'
  ).join('')||'<p class="quiet">No agents connected.</p>'+setupButton();
  const environment='<div class="ov-runtime">'+glyph.monitor+'<span><strong>Local runtime · Agent Bus '+esc(st.version)+'</strong>'+esc(runtime.platform+' / '+runtime.arch+' · Node '+runtime.node)+'</span></div>';
  const notes=st.decisions.slice(0,3).map((d,i)=>'<button class="note ov-link" onclick="overviewTarget(\'decisions\',ui.state.decisions['+i+'])">'+esc(d.decision.slice(0,150))+'<small>'+esc(d.by_agent)+(d.implemented?'':' · Pending implementation')+'</small></button>').join('');
  const pins=st.memories.slice(0,3).map(m=>'<p class="note">'+esc(m.content.slice(0,180))+'</p>').join('');
  byId('mainHead').innerHTML='<h2>Project overview</h2><button class="primary" onclick="setView(\'plans\')">'+glyph['list-checks']+'Live plans</button>';
  byId('mainFoot').replaceChildren();
  const el=byId('mainBody'),top=el.scrollTop;
  const body='<div class="overview">'+summary+'<div class="overview-cols"><div>'+
    section('Needs attention','attention','View task alerts',overviewAttention(rows,questions))+
    section('Current work','kanban','Task board',work)+
    (evidence.length?section('Test evidence','activity','Activity',overviewEvidence(evidence),'ov-evidence'):'')+
    (activity?section('Recent activity','activity','View all',activity):'')+
    (outcomes.length?section('Recent outcomes','kanban','Task board',outcomes.map(taskLine).join('')):'')+
    section('Recent conversations','chat','Open chat',latest)+'</div><aside>'+
    section('Agents','people','All agents',roster+environment)+
    (notes?section('Decisions','decisions','View all',notes):'')+
    (pins?section('Pinned memory','knowledge','Knowledge',pins):'')+
    section('Project shortcuts','activity','Activity',['history','git','knowledge'].map(v=>{
      const link=views.find(el=>el.dataset.view===v);
      return '<button class="shortcut" onclick="setView(\''+v+'\')">'+link.querySelector('svg').outerHTML+link.querySelector('span').textContent+glyph['arrow-right']+'</button>';
    }).join(''))+'</aside></div></div>';
  if(el._html!==body||!el.querySelector('.overview')){
    el.innerHTML=body;el._html=body;el.scrollTop=top;
  }
}
`;
