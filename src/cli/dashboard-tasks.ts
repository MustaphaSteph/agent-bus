export const taskDialog = `
<dialog id="work-edit" aria-labelledby="edit-heading">
  <form id="edit-form">
    <header><h2 id="edit-heading"></h2><button type="button" id="edit-close" aria-label="Close task form" title="Close"></button></header>
    <div class="edit-fields">
      <p id="edit-context"></p>
      <label id="edit-title-label">Task title<input id="edit-title" required maxlength="200" placeholder="What needs to change?"></label>
      <label id="edit-body-label">Description<textarea id="edit-body" rows="4" maxlength="10000" placeholder="Expected result and how to verify it"></textarea></label>
      <div id="edit-meta">
        <label>Status<select id="edit-state"><option value="open">Ready</option><option value="backlog">Backlog</option></select></label>
        <label>Priority<select id="edit-priority"><option value="0">Normal</option><option value="1">High</option><option value="2">Urgent</option></select></label>
      </div>
      <label id="edit-team-label">Team<select id="edit-team"></select></label>
      <label id="edit-owner-label">Assign to<select id="edit-owner"></select></label>
      <div role="alert" id="edit-error"></div>
    </div>
    <footer><button type="button" id="edit-cancel">Cancel</button><button type="submit" class="primary" id="edit-submit">Create task</button></footer>
  </form>
</dialog>`;

export const taskStyles = `
#work-edit{width:min(480px,94vw);max-height:90dvh;overflow:auto;border-radius:8px;padding:0;color:var(--text);background:var(--panel);border:1px solid var(--line)}
#work-edit::backdrop{background:#05090f88}
#work-edit header,#work-edit footer,.edit-fields{padding:14px 18px}
#work-edit header,#work-edit footer{display:flex;align-items:center;gap:12px}
#work-edit header{border-bottom:1px solid var(--line);justify-content:space-between}
#work-edit footer{border-top:1px solid var(--line);justify-content:flex-end}
#work-edit h2{margin:0;font-size:17px;overflow-wrap:anywhere}
#work-edit label,.edit-fields{display:grid;gap:6px;min-width:0;grid-template-columns:minmax(0,1fr);font-size:13px;font-weight:550}
.edit-fields{gap:14px}
#work-edit [hidden],#edit-error:empty{display:none}
#work-edit :is(input,select,textarea){border:1px solid var(--line);border-radius:6px;padding:9px 10px;background:var(--bg);font:inherit;font-weight:400;color:var(--text);width:100%;min-width:0}
#work-edit textarea{resize:vertical;font-family:inherit}
#edit-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
#edit-context{color:var(--muted);margin:0;overflow-wrap:anywhere}
#edit-error{color:var(--red);overflow-wrap:anywhere}
#edit-close{width:32px;height:32px;display:grid;place-items:center}
.board-tools{flex-wrap:wrap}
.board-tools .primary,#work-edit .primary,.dk-body .primary{background:var(--accent);color:var(--bg);padding:8px 12px;border-radius:6px;font-weight:650}
.dk-body .primary{justify-self:start;align-self:start}
.board-tools .promptbtn[aria-pressed=true]{color:var(--accent);border-color:var(--accent);background:var(--tint)}
@media(max-width:640px){#work-edit :is(input,textarea,select){font-size:16px}body[data-view=kanban] #mainHead{flex-wrap:wrap;gap:6px}body[data-view=kanban] .board-tools{gap:6px;max-width:100%}}
`;

export const taskClient = String.raw`
async function humanPost(path,body) {
  const scope=chatKey();
  const response=await fetch('/api/human/form',{headers:{'x-agent-bus-ui':'read'},cache:'no-store'});
  const form=await response.json();
  if(scope!==chatKey())throw Error('Project changed. Review the destination before sending.');
  if(!response.ok||!form.write_token)throw Error('Reload this local dashboard before posting.');
  const result=await fetch('/api/human/'+path,{
    method:'POST',headers:{'content-type':'application/json','x-agent-bus-ui':form.write_token},
    body:JSON.stringify(body),cache:'no-store'
  });
  const data=await result.json();
  if(!result.ok||data.error)throw Error(data.error?.message||'Unable to save changes.');
  return data;
}
const editEl=id=>byId('edit-'+id);
const workEdit=byId('work-edit');
let editing=null;
editEl('close').innerHTML=glyph.x;
function closeEditor(){
  editing=null;
  if(workEdit.open)workEdit.close();
  editEl('form').reset();
  editEl('form').querySelectorAll('[data-saving]').forEach(el=>{el.disabled=false;delete el.dataset.saving});
}
workEdit.addEventListener('cancel',event=>{event.preventDefault();if(!editing?.busy)closeEditor()});
editEl('cancel').onclick=editEl('close').onclick=closeEditor;
function updateCandidateList(){
  const owner=editEl('owner'), previous=owner.value, existing=editing.task;
  const assigning=editing.path==='assign';
  const hidden=editing.path==='promote'||(!assigning&&editEl('state').value!=='open');
  editEl('owner-label').hidden=hidden;owner.disabled=hidden;owner.required=assigning;
  const candidates=ui.state.agents.filter(a=>(a.project??null)===editing.project&&(a.team||'')===editEl('team').value&&!a.paused&&
    (!editing.area||editing.area===a.area)&&(!existing?.required_capability||a.capabilities?.includes(existing.required_capability)));
  owner.replaceChildren(new Option(assigning?'Select an agent':'Unassigned',''),...candidates.map(a=>new Option(a.name,a.name)));
  if(candidates.some(a=>a.name===previous))owner.value=previous;
}
editEl('team').onchange=editEl('state').onchange=updateCandidateList;
function editWork(task=null,source=null){
  if(!ui.state||workEdit.open)return;
  const project=(task||source)?.project??(ui.sel.project==='__null__'?null:ui.sel.project);
  if(project==='*')return;
  const team=(task||source)?.team??(!task&&!source&&ui.sel.team!=='__null__'?ui.sel.team:null);
  const path=!task?'tasks':task.state==='backlog'?'promote':'assign';
  editing={task,path,project,area:(task||source)?.area,sourceId:source?.id,scope:chatKey(),busy:false};
  const creating=!task;
  editEl('heading').textContent=creating?'New task':path==='assign'?'Assign task':'Move to Ready';
  editEl('context').textContent=[project||'Unscoped',task?'#'+task.id+' '+task.title:source?'From message #'+source.id:''].filter(Boolean).join(' / ');
  editEl('submit').textContent=creating?'Create task':editEl('heading').textContent;
  editEl('error').textContent='';
  for(const key of ['title-label','body-label','meta'])editEl(key).hidden=!creating;
  editEl('title').disabled=!creating;
  const text=source?(ui.chat.full[source.id]||source.content_preview||''):'';
  editEl('title').value=text.split('\n')[0].slice(0,160);
  editEl('body').value=source?('Message #'+source.id+' from '+source.from_agent+'\n'+text).slice(0,10000):'';
  editEl('state').value=source?'backlog':'open';
  const teams=new Set((selectedProject()?.teams||[]).map(t=>t.team).filter(Boolean));
  if(team)teams.add(team);
  editEl('team').replaceChildren(new Option('No team',''),...Array.from(teams,t=>new Option(t,t)));
  editEl('team').value=team||'';
  editEl('team').disabled=!!(source||task||ui.sel.team);
  updateCandidateList();workEdit.showModal();
  editEl(creating?'title':path==='assign'?'owner':'submit').focus();
}
window.captureTask=id=>{
  const m=ui.chat.msgs.find(row=>row.id===id);
  if(m&&inScope(m))editWork(null,m);
};
editEl('form').onsubmit=async event=>{
  event.preventDefault();
  const op=editing;
  if(!op||op.busy||op.scope!==chatKey())return;
  const body={project:op.project,team:editEl('team').value||null};
  if(op.task)body.task_id=op.task.id;
  else Object.assign(body,{title:editEl('title').value.trim(),description:editEl('body').value.trim(),state:editEl('state').value,priority:Number(editEl('priority').value)});
  if(!editEl('owner').disabled&&editEl('owner').value)body.assignee=editEl('owner').value;
  if(op.sourceId)body.source_message_id=op.sourceId;
  const signature=JSON.stringify(body);
  if(op.signature!==signature){op.signature=signature;op.id=crypto.randomUUID()}
  body.request_id=op.id;
  op.busy=true;
  const lock=on=>editEl('form').querySelectorAll('button,input,select,textarea').forEach(el=>{
    if(on&&!el.disabled){el.disabled=true;el.dataset.saving='1'}
    if(!on&&el.dataset.saving){el.disabled=false;delete el.dataset.saving}
  });
  lock(true);
  try{
    const result=await humanPost(op.path,body);
    if(editing!==op||op.scope!==chatKey())return;
    lock(false);closeEditor();ui._kanbanSig=null;
    openTask(result.task.id);tick();
  }catch(e){
    if(editing!==op)return;
    lock(false);op.busy=false;editEl('error').textContent=e.message;
  }
};
function readyForPickup(t){return t.ready===true}
function taskEditButton(t){
  const label=t.state==='backlog'?'Move to Ready':readyForPickup(t)?'Assign task':'';
  return label?'<button class="primary" onclick="editWork(ui._currentTask)">'+label+'</button>':'';
}
`;
