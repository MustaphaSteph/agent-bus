import { useState } from 'react';
import type { ReactNode } from 'react';
import { Bell, BookOpen, Brain, Check, ChevronRight, CircleCheck, History, ListFilter, MessageSquareText } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { m } from 'motion/react';
import { Button } from './primitives';

type Page<T> = {items:T[];more?:boolean}|null;
type Stamp = {created_at?:number;updated_at?:number};
type Note = Stamp & {key:string;repo_id?:string;title:string;kind:string;version:number;summary:string;pinned:boolean;by_agent:string};
type Question = Stamp & {id:number;question:string;decision_maker:string;requested_by:string;blocking_task_ids?:number[]};
type Decision = Stamp & {id:number;decision:string;rationale?:string;task_id?:number;by_agent:string};
type Thread = Stamp & {thread_id:string;content_preview:string;sender_name?:string;from_agent:string;area?:string};
type RecordItem = Note|Question|Decision|Thread;
const views = {
  questions:{label:'Open questions',icon:Bell,color:'var(--amber)'},
  knowledge:{label:'Active notes',icon:BookOpen,color:'var(--mh-accent)'},
  decisions:{label:'Current decisions',icon:CircleCheck,color:'var(--mh-violet)'},
  digest:{label:'Recent threads',icon:MessageSquareText,color:'var(--mh-blue)'}
};
type View = keyof typeof views;
export type MemoryProps = {
  data:{questions:Page<Question>;knowledge:Page<Note>;pins:Page<Note>;decisions:Page<Decision>;digest:Page<Thread>};
  navigate:(view: View|'retry'|'history'|'recall',item?:RecordItem)=>void;
  heading:'h1'|'h2';
};

function When({item}:{item:Stamp}) {
  const stamp=item.updated_at||item.created_at;
  if (!stamp) return null;
  const date = new Date(stamp);
  if (!Number.isFinite(+date)) return null;
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{date.toLocaleDateString(undefined,{
    month:'short',day:'numeric',year:date.getFullYear()===new Date().getFullYear()?undefined:'numeric'
  })}</time>;
}
export function Memory({data,navigate,heading:Title}:MemoryProps) {
  const H=Title==='h1'?'h2':'h3';
  const [compact,setCompact] = useState(false);
  const {questions,knowledge,pins,decisions,digest}=data;
  const recent=knowledge?.items.filter(n=>!pins?.items.some(p=>p.key===n.key && p.repo_id===n.repo_id))||[];
  function row(view:View,item:RecordItem,title:string,summary:string|undefined,state:string,author:string) {
    const Icon=views[view].icon;
    const key='id' in item?item.id:'thread_id' in item?JSON.stringify([item.area,item.thread_id]):JSON.stringify([item.repo_id,item.key]);
    return <button type="button" className="mem-row" key={key} data-mem-row={view} onClick={()=>navigate(view,item)}>
      <Icon size={17} aria-hidden/>
      <span className="mem-copy"><strong>{title}</strong>
        {!compact&&summary&&summary!==title&&<span className="mem-summary">{summary}</span>}
        <span className="mem-meta"><b>{state}</b>{author&&<span>{author}</span>}<When item={item}/></span>
      </span>
      <ChevronRight size={16} aria-hidden/>
    </button>;
  }
  function note(n:Note) {
    return row('knowledge',n,n.title||n.key,n.summary,(n.pinned?'Pinned · ':'')+n.kind.replaceAll('_',' ')+' · v'+n.version,n.by_agent);
  }
  function group(rank:number,view:View,title:string,rows:ReactNode[]|undefined,empty:ReactNode) {
    return <section style={{'--rank':rank,'--ink':views[view].color} as React.CSSProperties}>
      <div className="mem-title"><H>{title}</H>
        <button type="button" data-mem-view={view} aria-label={'View all '+views[view].label.toLowerCase()} onClick={()=>navigate(view)}>View all<ChevronRight size={15}/></button>
      </div>
      {rows===undefined?<p className="mem-empty" role="alert">Preview unavailable. <button type="button" onClick={()=>navigate('retry')}>Retry</button></p>:
        rows.length?rows:<p className="mem-empty">{empty}</p>}
    </section>;
  }
  const pinned=pins?.items.length!==0&&group(3,'knowledge','Pinned knowledge',pins?.items.slice(0,2).map(note),null);
  const showLatest=!knowledge?.items.length||recent.length>0;
  return <m.div initial={{opacity:0.82}} animate={{opacity:1}} transition={{duration:0.15}} data-compact={compact}>
    <div className="mem-head">
      <Title tabIndex={-1}>Project memory</Title>
      <div className="mem-tools">
        <Button variant="outline" data-mem-view="history" onClick={()=>navigate('history')}><History size={16}/>Message history</Button>
        <Button variant="outline" data-mem-view="recall" onClick={()=>navigate('recall')}><Brain size={16}/>Find related notes</Button>
        <Menu.Root>
          <Menu.Trigger asChild><Button size="icon" variant="ghost" aria-label="Display options" title="Display options"><ListFilter size={16}/></Button></Menu.Trigger>
          <Menu.Portal><Menu.Content className="bus-flyout mem-display" align="end" sideOffset={6} collisionPadding={8}>
            <Menu.RadioGroup value={compact?'Compact':'Detailed'} onValueChange={v=>setCompact(v==='Compact')}>
              {['Detailed','Compact'].map(label=><Menu.RadioItem key={label} value={label}>{label}<Menu.ItemIndicator><Check size={15}/></Menu.ItemIndicator></Menu.RadioItem>)}
            </Menu.RadioGroup>
          </Menu.Content></Menu.Portal>
        </Menu.Root>
      </div>
    </div>
    <div className="mem-counts">{(Object.keys(views) as View[]).map(view=>{
      const page=data[view],{label,color,icon:Icon}=views[view];
      return <button type="button" data-mem-view={view} key={view} onClick={()=>navigate(view)} style={{'--ink':color} as React.CSSProperties}>
        <Icon aria-hidden/><strong>{page?page.items.length+(page.more?'+':''):'…'}</strong><span>{label}</span>
      </button>;
    })}</div>
    <div className="mem-grid">
      <div>
        {group(1,'questions','Needs your attention',questions?.items.slice(0,3).map(q=>row('questions',q,q.question,undefined,'Waiting on '+q.decision_maker,
          q.blocking_task_ids?.length?'Blocking '+q.blocking_task_ids.map(id=>'#'+id).join(', '):'Asked by '+q.requested_by)),'No questions are waiting for an owner.')}
        {showLatest?group(2,'knowledge','Latest updates',knowledge?recent.slice(0,5).map(note):undefined,
          <>No active notes yet. <button type="button" onClick={()=>navigate('knowledge')}>Open saved knowledge</button></>):pinned}
      </div>
      <div>
        {showLatest&&pinned}
        {group(4,'decisions','Recent decisions',decisions?.items.slice(0,3).map(d=>row('decisions',d,d.decision,d.rationale,d.task_id?'Task #'+d.task_id:'Current',d.by_agent)),
          <>No current decisions. <button type="button" onClick={()=>navigate('decisions')}>Open decision log</button></>)}
        {group(5,'digest','Recent discussions',digest?.items.slice(0,3).map(t=>row('digest',t,t.content_preview||'Conversation with an attachment',undefined,t.sender_name||t.from_agent,'')),
          <>No recent threads. <button type="button" onClick={()=>navigate('history')}>Browse messages</button></>)}
      </div>
    </div>
  </m.div>;
}
