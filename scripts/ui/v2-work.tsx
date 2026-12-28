type EventRow = {type:string;at:number;author?:string;link?:string;open?:()=>void};
const enabled=()=>document.documentElement.dataset.busV2==='true';
// Local replaces the list and toolbar on refresh. Keep only this view's filters.
const filters=new WeakMap<HTMLElement,{scope:string;category:string;query:string}>();

function button(label:string, click:()=>void) {
  const element=document.createElement('button');
  element.type='button';
  element.textContent=label;
  element.onclick=click;
  return element;
}

// Enhance native timeline rows without losing the app's scope checks or disclosure state.
export function timeline(list:HTMLElement|null, scope:string, events:EventRow[]){
  if(!list?.parentElement||!enabled())return;
  const parent=list.parentElement;
  let bar=list.previousElementSibling as HTMLElement|null;
  if(!bar?.classList.contains('v2-events')){
    bar=document.createElement('div');
    bar.className='v2-events';
    list.before(bar);
    bar.innerHTML='<input type="search" aria-label="Filter activity" placeholder="Search activity or people"><div role="group" aria-label="Event type"></div><output></output><p class="v2-no-events" hidden>No activity matches these filters. </p>';
    const toolbar=bar;
    toolbar.querySelector('p')!.append(button('Clear filters',()=>{
      toolbar.dataset.category='all';
      const input=toolbar.querySelector('input')!;
      input.value='';
      input.dispatchEvent(new Event('input'));
      input.focus();
    }));
  }
  const search=bar.querySelector('input')!;
  if(bar.dataset.scope!==scope){
    bar.dataset.scope=scope;
    const saved=filters.get(parent);
    bar.dataset.category=saved?.scope===scope?saved.category:'all';
    search.value=saved?.scope===scope?saved.query:'';
  }
  const kinds=[['all','All'],['task_event','Tasks'],['message','Messages'],['test_result','Tests'],['decision','Decisions'],['memory','Memory']];
  const rows=Array.from(list.querySelectorAll<HTMLElement>(':scope > li:not(.empty-row)'));
  rows.forEach((row,i)=>{
    row.querySelector('.v2-event-link')?.remove();
    const event=events[i];
    if(event?.link && event.open){
      const action=button(event.link,event.open);
      action.className='v2-event-link';
      row.lastElementChild?.append(action);
    }
  });
  const apply=()=>{
    const query=search.value.trim().toLowerCase();
    filters.set(parent,{scope,category:bar.dataset.category||'all',query:search.value});
    let count=0;
    let day='';
    for(const pill of bar.querySelectorAll('button'))pill.setAttribute('aria-pressed',String(bar.dataset.category===pill.dataset.type));
    rows.forEach((row,i)=>{
      const event=events[i];
      if(!event)return;
      const visible=(bar.dataset.category==='all'||event.type===bar.dataset.category)&&
        (!query||[event.author,row.textContent].join(' ').toLowerCase().includes(query));
      row.hidden=!visible;
      if(!visible)return;
      const date=new Date(event.at).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'});
      if(date!==day)row.dataset.date=date;
      else delete row.dataset.date;
      day=date;
      count++;
    });
    bar.querySelector('output')!.textContent=count+' of '+rows.length+(rows.length===1?' update':' updates');
    bar.querySelector('p')!.hidden=count!==0||!rows.length;
  };
  const group=bar.querySelector('div')!;
  if(!group.childElementCount){
    for(const [type,title] of kinds){
      const chip=button(title,()=>{bar.dataset.category=type;search.dispatchEvent(new Event('input'));});
      chip.dataset.type=type;
      group.append(chip);
    }
  }
  search.oninput=apply;
  apply();
}

type RecordTask={id:number;title:string;project?:string;team?:string;area?:string;state:string;phase?:string;
  claimed_by?:string;pending_assignee?:string;review_required?:boolean;review_state?:string;reviewed_by?:string;
  blocked_reason?:string;result?:string;final_answer?:string;updated_at?:number};
type Report={by_agent?:string;command:string;status:string;created_at:number};
export function handoff(host:HTMLElement|null,t:RecordTask,tests:Report[]){
  if(!host||!enabled())return;
  const last=tests.slice().sort((a,b)=>b.created_at-a.created_at)[0];
  const reviewer=t.reviewed_by;
  const owner=t.claimed_by;
  const distinct=reviewer && owner && reviewer!==owner;
  const review=t.review_state&&t.review_state!=='none'?t.review_state.replaceAll('_',' '):t.review_required?'Pending':'Not requested';
  const next=t.state==='blocked'?'Resolve the blocker':t.state==='failed'?'Check what failed':
    t.state==='canceled'?'Canceled':t.state==='backlog'?'Move to Ready':
    t.review_state==='changes_requested'?'Address review feedback':
    t.state==='completed'?'Completed':t.pending_assignee?'Waiting for acceptance':
    !owner?'Choose an owner':t.review_required && t.review_state!=='approved'?'Review needed':'Continue work';
  const text=[
    '#'+t.id+' '+t.title,
    t.project&&'Project: '+[t.project,t.team,t.area].filter(Boolean).join(' / '),
    'Status: '+[t.state,t.phase].filter(Boolean).join(' / ').replaceAll('_',' '),
    'Owner: '+(owner||'Unassigned'), t.pending_assignee&&'Waiting for: '+t.pending_assignee,
    t.updated_at&&'Updated: '+new Date(t.updated_at).toISOString(),
    t.state==='blocked'&&t.blocked_reason&&'Blocked: '+t.blocked_reason,
    (t.result||t.final_answer)&&'Reported outcome: '+(t.result||t.final_answer)!.slice(0,800),
    'Latest test report: '+(last?[last.status,last.command,last.by_agent].filter(Boolean).join(' · '):'None in this view'),
    'Review: '+[review,reviewer,distinct&&'different reviewer'].filter(Boolean).join(' · '),
    'Next: '+next
  ].filter(Boolean).join('\n');
  const previous=host.querySelector<HTMLDetailsElement>(':scope > .v2-handoff');
  const details=document.createElement('details');
  details.dataset.task=String(t.id);
  details.open=previous?.dataset.task===String(t.id)&&previous.open;
  details.className='v2-handoff';
  const summary=document.createElement('summary');
  summary.textContent='Handoff';
  const step=document.createElement('strong');
  step.textContent=next;
  summary.append(step);
  const preview=document.createElement('pre');
  preview.textContent=text;
  const result=document.createElement('output');
  const copy=button('Copy handoff',async()=>{
    try{await navigator.clipboard.writeText(text);result.textContent='Copied';}
    catch{
      if(!details.isConnected)return;
      const selection=window.getSelection();
      selection?.selectAllChildren(preview);
      result.textContent='Copy unavailable. Copy the text above manually.';
    }
  });
  const footer=document.createElement('div');
  footer.append(copy,result);
  details.append(summary,preview,footer);
  if(previous)previous.replaceWith(details);
  else host.append(details);
}
