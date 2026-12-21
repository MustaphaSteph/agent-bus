// This view receives already-scoped rosters and a versioned read/write adapter.
export const teamDeskCss = `
.team-open,.team-desk button{font:inherit;font-size:13px;cursor:pointer;color:var(--text);border:1px solid var(--line);background:var(--bg);border-radius:7px;padding:7px 12px;min-height:36px}
.team-open:hover,.team-desk button:hover{border-color:var(--accent,var(--cyan))}
.team-desk{color:var(--text);background:var(--panel,var(--bg));width:min(580px,95vw);max-height:90dvh;border:1px solid var(--line);border-radius:8px;padding:0;margin:auto;overflow:auto;overscroll-behavior:contain;font-size:14px}
.team-desk::backdrop{background:rgb(0 0 0/.55)}
.team-desk header,.team-desk footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 18px;position:sticky;top:0;background:inherit;border-bottom:1px solid var(--line);z-index:1}
.team-desk footer{top:auto;bottom:0;border-top:1px solid var(--line);border-bottom:0}
.team-desk h2{font-size:18px;margin:0;font-weight:650}
.team-desk form{display:grid;padding:0 18px 18px;gap:14px}
.team-desk label{display:grid;gap:6px;min-width:0;font-size:13px;font-weight:600;margin:0}
.team-desk :is(select,textarea){border-radius:6px;border:1px solid var(--line);background:var(--bg);color:var(--text);padding:9px;width:100%;font:inherit;font-weight:400;box-sizing:border-box;resize:vertical}
.team-desk .peer-row{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);align-items:center;gap:12px;border-top:1px solid var(--line);padding-top:12px;overflow-wrap:anywhere}
.team-desk :is(small,details,p){display:block;color:var(--muted);font-size:13px;overflow-wrap:anywhere;margin:0}
.team-desk details p{padding:8px 0;border-bottom:1px solid var(--line)}
.team-desk summary{cursor:pointer;color:var(--text)}
.team-desk .scope{padding:12px 18px}
.team-desk button[type=submit]{background:var(--accent,var(--cyan));color:var(--bg);font-weight:650}
.team-desk button:disabled{opacity:.55;cursor:default}
.team-desk [role=status]{flex:1;font-size:13px;overflow-wrap:anywhere}
.team-desk [role=status].error{color:var(--red,#da6666)}
.team-desk [hidden]{display:none}
@media(max-width:640px){.team-desk :is(select,textarea){font-size:16px}.team-desk button,.team-open{min-height:42px}.team-desk .peer-row{grid-template-columns:1fr;gap:6px}}
`;

export const teamDeskScript = String.raw`
function closeTeamDesk(){
  const dialog=document.querySelector('dialog.team-desk');
  if(dialog){dialog.close();dialog.remove()}
}
function openTeamDesk({groups,editable,current,request}){
  closeTeamDesk();
  const dialog=document.createElement('dialog');
  dialog.className='team-desk';
  dialog.setAttribute('aria-labelledby','team-heading');
  dialog.innerHTML='<header><h2 id="team-heading">Team roles</h2><button type="button" aria-label="Close team roles">Close</button></header>'+
    '<div class="scope"><select aria-label="Team scope"></select></div><form id="team-roles"></form>'+
    '<footer><span role="status"></span><button type="button" hidden>Reload</button><button form="team-roles" type="submit" disabled>Save</button></footer>';
  const [close,reload,save]=dialog.querySelectorAll('button');
  const form=dialog.querySelector('form'),status=dialog.querySelector('[role=status]'),picker=dialog.querySelector('select');
  const add=(parent,tag,text)=>{
    const node=document.createElement(tag); node.textContent=text; parent.append(node); return node;
  };
  groups.forEach(({scope},index)=>picker.add(new Option([scope.project,scope.team||'No team',scope.area].filter(Boolean).join(' / '),index)));
  let generation=0;
  const note=(text,error=false)=>{status.textContent=text;status.classList.toggle('error',error)};
  dialog.syncRoster=versions=>{
    const group=groups[picker.selectedIndex];
    if(!group?.roster||versions?.[group.key]===group.roster)return;
    generation++;
    form.replaceChildren();form.onsubmit=null;
    save.disabled=true;reload.hidden=true;picker.disabled=false;
    note('Roster changed. Reopen Team roles to review the current agents.',true);
  };
  async function loadRoles(){
    const id=++generation, group=groups[picker.selectedIndex];
    const valid=()=>dialog.open && id===generation && current();
    form.replaceChildren(); form.onsubmit=null; reload.hidden=true; save.disabled=true;
    if(!group){note('Select a project with agents first.');return}
    note('Loading team…');
    const {scope,agents}=group;
    function failed(error){
      if(!valid())return;
      note(error.message||'Unable to load team roles.',true);
      save.disabled=true;reload.hidden=false;picker.disabled=false;
    }
    try{
      const snapshot=await request(scope,undefined,undefined,group.roster);
      if(!valid())return;
      const names=new Set(agents.map(a=>a.name));
      const missing=[snapshot.coordinator,...Object.keys(snapshot.roles)].some(name=>name&&!names.has(name));
      const canEdit=editable&&!missing;
      note(missing?'Roster changed. Refresh the Agents page.':canEdit?'':'View only',missing);
      const lead=add(add(form,'label','Coordinator'),'select','');
      lead.disabled=!canEdit;
      lead.add(new Option('No coordinator',''));
      for(const {name} of agents)lead.add(new Option(name,name));
      lead.value=snapshot.coordinator||'';
      add(form,'p','Coordination does not change access. Each peer can take work. List one responsibility per line.');
      const fields=new Map();
      for(const agent of agents){
        const row=add(form,'div',''); row.className='peer-row';
        const title=add(row,'div','');add(title,'strong',agent.name);
        const caps=agent.capabilities;
        add(title,'small',(Array.isArray(caps)?caps.join(' · '):caps)||agent.role||'');
        const field=add(row,'textarea','');
        field.setAttribute('aria-label','Responsibilities for '+agent.name);
        field.rows=2;field.disabled=!canEdit;field.placeholder='Responsibilities';
        field.value=Object.hasOwn(snapshot.roles,agent.name)?snapshot.roles[agent.name].join('\n'):'';
        fields.set(agent.name,field);
      }
      if(snapshot.history.length){
        const details=add(form,'details','');add(details,'summary','Change history');
        for(const event of snapshot.history){
          const assignments=Object.entries(event.roles).map(([peer,labels])=>peer+': '+labels.join(', '));
          const entry=add(details,'p',['Coordinator: '+(event.coordinator||'None'),...assignments].join(' · '));
          add(entry,'small',new Date(event.at).toLocaleString()+' · '+event.actor);
        }
      }
      save.disabled=!canEdit;
      form.onsubmit=async event=>{
        event.preventDefault();
        if(!valid()||save.disabled||!canEdit)return;
        const roles=Object.fromEntries([...fields].map(([name,field])=>[name,field.value.split('\n').map(s=>s.trim()).filter(Boolean)]).filter(([,labels])=>labels.length));
        picker.disabled=save.disabled=lead.disabled=true;
        for(const field of fields.values())field.disabled=true;
        note('Saving…');
        try{
          await request(scope,{expected_version:snapshot.version,coordinator:lead.value||null,roles},snapshot.writeToken,group.roster);
          if(!valid())return;
          picker.disabled=false;
          await loadRoles();
          if(dialog.open && generation===id+1 && !save.disabled)note('Saved');
        }catch(error){failed(error)}
      };
    }catch(error){failed(error)}
  }
  save.hidden=!editable;
  close.onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  picker.onchange=reload.onclick=loadRoles;
  document.body.append(dialog);dialog.showModal();loadRoles();
}
`;
