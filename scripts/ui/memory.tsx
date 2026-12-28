import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Bell, BookOpen, Brain, Check, ChevronRight, CircleCheck, History, ListFilter, MessageSquareText } from 'lucide-react';
import { ArrowRight, ArrowRightLeft, ClipboardList, FileText, Pin, Plus, Search, UserRound, X } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { m, useReducedMotion } from 'motion/react';
import { Button } from './primitives';

type Page<T> = {items:T[];more?:boolean}|null;
type Stamp = {created_at?:number;updated_at?:number;task_id?:number|null};
type Contribution = Stamp & {id:number;kind:string;by_agent:string;content:string;pinned:boolean;agent?:string;thread_id?:string;area?:string;supersedes_id?:number};
type Note = Stamp & {key:string;repo_id?:string;title:string;kind:string;version:number;summary:string;pinned:boolean;by_agent:string;source?:string;evidence_count?:number};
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
  data:{questions:Page<Question>;knowledge:Page<Note>;pins:Page<Note>;decisions:Page<Decision>;digest:Page<Thread>;
    contributions?:Page<Contribution>;scope?:{project:string;team?:string;area?:string}};
  navigate:(view: View|'retry'|'history'|'recall'|'brief',item?:RecordItem)=>void;
  openTask?:(id:number,host:HTMLElement,trigger:HTMLButtonElement)=>void|(()=>void);
  canRecall?:boolean;
  start?:Partial<Record<'knowledge'|'questions'|'decisions',()=>void>>;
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
function observeMode(notify:()=>void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-bus-v2']});
  return () => observer.disconnect();
}

export function Memory(props:MemoryProps) {
  const {data,navigate,heading:Title}=props;
  const notebook = useSyncExternalStore(observeMode,()=>document.documentElement.dataset.busV2==='true',()=>false);
  const reduced=useReducedMotion();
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
  return <m.div initial={reduced?false:{opacity:0.82}} animate={{opacity:1}} transition={{duration:0.15}} data-compact={compact}>
    <div className="mem-head">
      <Title tabIndex={-1}>Project memory</Title>
      <div className="mem-tools">
        <Button variant="outline" data-mem-view="history" onClick={()=>navigate('history')}><History size={16}/>Message history</Button>
        {(!notebook || props.canRecall!==false) && <Button variant="outline" data-mem-view="recall" onClick={()=>navigate('recall')}><Brain size={16}/>Find related notes</Button>}
        {notebook && <Button variant="outline" data-mem-view="brief" onClick={()=>navigate('brief')}><ClipboardList size={16}/>Project brief</Button>}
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
    {notebook ? <Notebook key={JSON.stringify([data.scope?.project,data.scope?.team,data.scope?.area])} {...props} compact={compact}/> : <>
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
    </>}
  </m.div>;
}

const sections = {all:'Recent', pinned:'Pinned', notes:'Notes', handoffs:'Handoffs', questions:'Questions', decisions:'Decisions', digest:'Conversations'};
type Section = keyof typeof sections;
const prompts:Record<Section,{heading:string;empty:string;hint:string;view:View|'history'|'brief';action:string}>={
  all:{heading:'Latest updates',empty:'No active notes yet.',hint:'Notes, decisions and conversations will appear here as your team works.',view:'knowledge',action:'Browse saved notes'},
  pinned:{heading:'Pinned for the team',empty:'Nothing pinned yet',hint:'Pinned notes and handoffs stay together here for quick reference.',view:'knowledge',action:'Browse saved notes'},
  notes:{heading:'Recent notes',empty:'No recent notes',hint:'Older notes and previous versions are in the full collection.',view:'knowledge',action:'Browse saved notes'},
  handoffs:{heading:'Recent handoffs',empty:'No handoffs yet',hint:'The project brief brings together the latest work and next steps.',view:'brief',action:'Read project brief'},
  questions:{heading:'Waiting for an answer',empty:'No open questions',hint:'Past questions and answers are in the question list.',view:'questions',action:'Browse questions'},
  decisions:{heading:'Current decisions',empty:'No current decisions',hint:'The decision log also includes earlier choices and what replaced them.',view:'decisions',action:'Open decision log'},
  digest:{heading:'Recent conversations',empty:'No recent conversations',hint:'Search message history for earlier discussions.',view:'history',action:'Search message history'},
};
const newLabels={questions:'Ask a question',decisions:'Record a decision',knowledge:'Add a note'};
const library={knowledge:'Saved notes',questions:'Questions and answers',decisions:'Decision log',digest:'Conversations'};
type Entry = {
  id:string; section:Exclude<Section,'all'|'pinned'>; title:string; summary?:string;
  label:string; author:string; byline?:string; pinned?:boolean; source:string; stamp:Stamp;
  link?:{view:View; record:RecordItem}; blockers?:number[];
};

function notebookEntries(data:MemoryProps['data']) {
  const entries:Entry[]=[];
  const seen=new Set<string>();
  for (const n of [...data.knowledge?.items||[],...data.pins?.items||[]]) {
    const id=JSON.stringify([n.repo_id??null,n.key]);
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({id,section:n.kind==='handoff'?'handoffs':'notes',title:n.title||n.key,summary:n.summary,
      label:n.kind.replaceAll('_',' '),author:n.by_agent,pinned:n.pinned,stamp:n,
      source:['Version '+n.version,n.repo_id,n.key,n.source,n.evidence_count ? n.evidence_count+(n.evidence_count===1?' reference':' references') : ''].filter(Boolean).join(' · '),
      link:{view:'knowledge',record:n}});
  }
  const memories=data.contributions?.items||[];
  const replaced=new Set(memories.map(m=>m.supersedes_id));
  for (const m of memories) {
    const title=m.content.trim().split('\n',1)[0] || 'Memory #'+m.id;
    entries.push({id:'memory:'+m.id,section:m.kind==='handoff'?'handoffs':'notes',title,
      summary:m.content.trim().slice(title.length).trim(),author:m.by_agent,stamp:m,pinned:!!m.pinned,
      label:m.kind.replaceAll('_',' ')+(replaced.has(m.id)?' · Replaced':''),
      source:['Agent memory #'+m.id,m.agent&&'For '+m.agent,m.supersedes_id&&'Replaces #'+m.supersedes_id].filter(Boolean).join(' / '),
      link:m.thread_id && m.thread_id!=='*' ? {view:'digest',record:{thread_id:m.thread_id,area:m.area,from_agent:m.by_agent,content_preview:''}} : undefined});
  }
  for (const q of data.questions?.items||[]) {
    entries.push({id:'question:'+q.id,section:'questions',title:q.question,label:'Open question',
      author:q.requested_by,summary:'Waiting for '+q.decision_maker,blockers:q.blocking_task_ids,
      stamp:q,source:'Owner question #'+q.id,link:{view:'questions',record:q}});
  }
  for (const d of data.decisions?.items||[]) {
    entries.push({id:'decision:'+d.id,section:'decisions',title:d.decision,summary:d.rationale,
      label:'Current decision',author:d.by_agent,stamp:d,source:'Decision log #'+d.id,link:{view:'decisions',record:d}});
  }
  for (const t of data.digest?.items||[]) {
    entries.push({id:JSON.stringify(['thread',t.area,t.thread_id]),section:'digest',
      title:t.content_preview || 'Conversation with an attachment',label:'Conversation',author:t.from_agent,byline:t.sender_name,
      stamp:t,source:'Thread / '+t.thread_id,link:{view:'digest',record:t}});
  }
  const time=(e:Entry)=>e.stamp.updated_at||e.stamp.created_at||0;
  return entries.sort((a,b)=>time(b)-time(a));
}

const icons={notes:FileText,handoffs:ArrowRightLeft,questions:Bell,decisions:CircleCheck,digest:MessageSquareText};
const links={knowledge:'Read note',questions:'Review question',decisions:'View decision',digest:'Read conversation'};
function ContributionRow({entry,compact,navigate,openTask,filterAuthor}:{
  entry:Entry;compact:boolean;filterAuthor:(author:string)=>void
} & Pick<MemoryProps,'navigate'|'openTask'>) {
  const {section,title,summary,label,pinned,link,stamp,author,byline,blockers}=entry;
  const Icon=icons[section];
  const host=useRef<HTMLDivElement>(null);
  const cleanup=useRef<(()=>void)|undefined>(undefined);
  useEffect(()=>()=>cleanup.current?.(),[]);
  const [expanded,expand]=useState(false);
  const tasks=new Set(blockers);
  if (stamp.task_id) tasks.add(stamp.task_id);
  const memory=entry.id.startsWith('memory:');
  return <li className="mn-row" data-kind={section}>
    <span className="mn-icon"><Icon size={17} aria-hidden/></span>
    <div className="mn-body">
      <div className="mn-byline">
        <span>{label}</span>
        {pinned && <Pin aria-label="Pinned" size={13}/>}
        <button type="button" title={'Filter by '+author} onClick={()=>filterAuthor(author)}>{byline||author}</button>
        <When item={stamp}/>
      </div>
      <button type="button" className="mn-title" data-mem-row={memory?'memory':link?.view}
        aria-expanded={memory?expanded:undefined} onClick={()=>!memory && link ? navigate(link.view,link.record) : expand(!expanded)}>
        <strong>{title}</strong>
        <ChevronRight size={16} aria-hidden/>
      </button>
      {!compact && summary && !expanded && <p className="mn-summary">{summary}</p>}
      <div className="mn-meta">
        <button type="button" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
          {expanded?'Hide details':memory?'Read more':'Source'}<ChevronRight size={13} aria-hidden/>
        </button>
        {link && <button type="button" onClick={()=>navigate(link.view,link.record)}>{links[link.view]} <ArrowRight size={13} aria-hidden/></button>}
        {[...tasks].map(id=>{
          const text=(blockers?.includes(id)?'Blocking ':'Task ')+'#'+id;
          return openTask?<button type="button" key={id} onClick={event=>{
            if (!host.current) return;
            cleanup.current?.();
            cleanup.current=openTask(id,host.current,event.currentTarget)||undefined;
          }}>{text}</button>:<span key={id}>{text}</span>;
        })}
      </div>
      {expanded && <div className="mn-source">
        {summary && <p>{summary}</p>}
        <p>{entry.source} · {author}</p>
      </div>}
      <div ref={host}/>
    </div>
  </li>;
}

function Notebook({data,navigate,openTask,compact,heading,start}:MemoryProps & {compact:boolean}) {
  const [author,setAuthor]=useState('');
  const [query,setQuery]=useState('');
  const [section,setSection]=useState<Section>('all');
  const H=heading==='h1'?'h2':'h3';
  const items=notebookEntries(data);
  const counts=new Map<string,number>();
  for (const item of items) counts.set(item.author,(counts.get(item.author)||0)+1);
  if (author && !counts.has(author)) counts.set(author,0);
  const authors=[...counts].sort(([a,n],[b,m])=>m-n || a.localeCompare(b));
  const terms=query.toLowerCase().trim().split(/\s+/);
  const matches=items.filter(item=>{
    if (author && author!==item.author) return false;
    if (!query) return true;
    const text=[item.title,item.summary,item.author,item.byline,item.label,item.source,
      item.stamp.task_id && '#'+item.stamp.task_id,...(item.blockers||[]).map(id=>'#'+id)].join(' ').toLowerCase();
    return terms.every(term=>text.includes(term));
  });
  const group=(key:Section)=>matches.filter(item=>key==='all'||(key==='pinned'?item.pinned:item.section===key));
  const rows=group(section);
  const clear=()=>{setQuery('');setAuthor('');};
  const filtered=!!(query||author);
  const prompt=prompts[section];
  const create=section==='questions'||section==='all'?'questions':section==='decisions'?'decisions':section==='notes'?'knowledge':null;
  const errors:string[]=(Object.keys(views) as View[]).filter(v=>data[v]===null).map(v=>library[v]);
  if (data.pins===null) errors.push('Pinned notes');
  if (data.contributions===null) errors.push('Agent memories');
  return <div className="mn-book">
    <div className="mn-controls">
      <label className="mn-search">
        <Search size={16} aria-hidden/>
        <input type="search" value={query} onChange={e=>setQuery(e.target.value)} aria-label="Search recent memory" placeholder="Search recent memory"/>
      </label>
      <label className="mn-author">
        <UserRound size={16} aria-hidden/>
        <select aria-label="Filter by author" value={author} onChange={e=>setAuthor(e.target.value)}>
          <option value="">All authors</option>
          {authors.map(([id,count])=><option key={id} value={id}>{id} ({count})</option>)}
        </select>
      </label>
      {filtered && <button type="button" onClick={clear}><X size={14}/>Clear filters</button>}
    </div>
    <nav className="mn-tabs" aria-label="Memory filters">
      {(Object.keys(sections) as Section[]).map(key=><button key={key} type="button" aria-pressed={key===section} onClick={()=>setSection(key)}>
        {sections[key]} <span>{group(key).length}</span>
      </button>)}
    </nav>
    {errors.length>0 && <div className="mn-warning" role="alert">Couldn't load: {errors.join(', ')}. <button type="button" onClick={()=>navigate('retry')}>Try again</button></div>}
    <div className="mn-layout">
      <div>
        <div className="mn-heading">
          <H>{prompt.heading}</H>
          {create && start?.[create] && <button type="button" onClick={start[create]}><Plus size={15}/>{newLabels[create]}</button>}
          {rows.length>0 && section!=='all' && <button type="button" onClick={()=>navigate(prompt.view)}>{prompt.action}<ArrowRight size={14}/></button>}
        </div>
        <span className="mn-live" role="status">{rows.length} {rows.length===1?'result':'results'}</span>
        {rows.length ? <ul className="mn-feed">{rows.map(entry=>
          <ContributionRow key={entry.id} entry={entry} compact={compact} navigate={navigate} openTask={openTask} filterAuthor={setAuthor}/>
        )}</ul> : <div className="mn-empty">
          <BookOpen size={26} aria-hidden/>
          {filtered?<><H>No matches in {sections[section].toLowerCase()}</H>
            <p>Try fewer words or choose another author.</p>
            {matches.length>0 && <button type="button" onClick={()=>setSection('all')}>Show matches in Recent <ArrowRight size={15}/></button>}</>
          :<><H>{errors.length?'Some updates are missing':prompt.empty}</H>
            {!errors.length && <p>{prompt.hint}</p>}</>}
          <button type="button" onClick={()=>navigate(prompt.view)}>{prompt.action} <ArrowRight size={15}/></button>
        </div>}
      </div>
      <aside className="mn-side" aria-label="Memory library">
        {data.scope && <p>{[data.scope.project,data.scope.team||'No team',data.scope.area].filter(Boolean).join(' / ')}</p>}
        <H>Project library</H>
        {(['knowledge','questions','decisions','digest'] as const).map(view=>{
          const Icon=views[view].icon;
          return <button key={view} type="button" data-mem-view={view} onClick={()=>navigate(view)}>
            <Icon size={16}/>{library[view]}<ChevronRight size={14}/>
          </button>;
        })}
        {authors.length>0 && <div className="mn-people">
          <H>Recent contributors</H>
          {authors.map(([id,count])=><button key={id} type="button" aria-pressed={author===id} onClick={()=>setAuthor(author===id?'':id)}>
            <span>{id.slice(0,2).toUpperCase()}</span>{id}<b>{count}</b>
          </button>)}
        </div>}
      </aside>
    </div>
  </div>;
}
