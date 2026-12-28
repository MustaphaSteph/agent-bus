import { Activity, ArrowRight, CheckCircle2, CircleAlert, CircleDashed, Clock3, FlaskConical, MessageSquare, NotebookText, Users, ListTodo, Plus, UserPlus, GitPullRequest, type LucideIcon } from 'lucide-react';
import { useState, useId, useRef } from 'react';
import { AgentMark } from './v2-identity';
import { ChevronRight, GitBranch, MessageCircleQuestion, Monitor } from 'lucide-react';

type Task = {id:number; title:string; lane:string; owner?:string; closed:boolean; flags:string[]; at:number};
type Peer = {name:string; status:string; live:boolean; last?:number; connection?:string; role?:string};
type Entry = {at:number; actor?:string; title:string; detail?:string; kind:'task'|'chat'|'test'|'memory'; open:()=>void};
type Page = 'attention'|'agents'|'tasks'|'activity'|'plans'|'git'|'setup'|'memory'|'chat'|'questions';
export type OverviewProps = {
  scope:string; tasks:Task[]; agents:Peer[]; activity:Entry[]; questions:{title:string;open:()=>void}[];
  notes:{label:string;title:string;open:()=>void}[];
  ready:number; onReady:()=>void;
  note?:string; warning?:string; create?:()=>void; navigate:(page:Page)=>void;
  inspect:(name:string)=>void; open:(id:number)=>void;
};

const icons = {task:ListTodo,chat:MessageSquare,test:FlaskConical,memory:NotebookText};
function time(at?:number) {
  if(!at||!Number.isFinite(new Date(at).getTime()))return null;
  const mins=Math.max(0,Math.floor((Date.now()-at)/60000));
  return <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>
    {mins<1?'Now':mins<60?mins+'m':mins<1440?Math.floor(mins/60)+'h':new Date(at).toLocaleDateString(undefined,{month:'short',day:'numeric'})}
  </time>;
}
function History({entries}:{entries:Entry[]}) {
  const hours=Array<number>(24).fill(0);
  const now=Date.now();
  for(const entry of entries){
    const index=23-Math.floor((now-entry.at)/3600000);
    if(index>=0 && index<24) hours[index]++;
  }
  const max=Math.max(...hours,1);
  const label=hours.reduce((sum,n)=>sum+n,0)+' recorded events in the last 24 hours (recent feed)';
  return <span className="v2-bars" role="img" aria-label={label} title={label}>
    {hours.map((n,i)=><i key={i} style={{height:n?Math.max(4,22*n/max):2,opacity:n?1:0.22}}/>)}
  </span>;
}
function Trend({timestamps,label}:{timestamps:number[];label:string}){
  const id=useId();
  const now=Date.now();
  const points=Array<number>(24).fill(0);
  for(const at of timestamps){
    const index=23-Math.floor((now-at)/3600000);
    if(index>=0&&index<24)points[index]++;
  }
  const peak=Math.max(1,...points);
  const path=points.map((v,i)=>(i?'L':'M')+(i*4)+' '+(30-v*26/peak)).join(' ');
  return <svg className="v2-trend" viewBox="0 0 92 34" role="img" aria-label={label}>
    <title>{label}</title>
    <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
      <stop stopColor="currentColor" stopOpacity=".22"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/>
    </linearGradient></defs>
    <path d={path+' L92 34H0Z'} fill={'url(#'+id+')'}/>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/>
  </svg>;
}
function metric(label:string,value:number,Icon:LucideIcon,action:()=>void,tone:string,timestamps:number[],caption:string,total?:number,disabled=false){
  return <button key={label} onClick={action} className={'v2-metric '+tone} disabled={disabled}>
    <span><Icon size={16}/>{label}</span><strong>{value}{total!=null&&<small> / {total}</small>}</strong>
    <Trend timestamps={timestamps} label={caption+' by hour, last 24h (recent records)'}/>
  </button>;
}
function More({title,action}:{title:string;action:()=>void}){
  return <button className="v2-more" onClick={action}>{title}<ArrowRight size={14}/></button>;
}
export function Overview({tasks,agents,activity,questions,notes,note,warning,create,navigate,inspect,open,ready,onReady}:OverviewProps){
  const [filter,setFilter]=useState('All');
  const progress=useRef<HTMLElement>(null);
  function showTasks(lane:string){
    setFilter(lane);
    const target=progress.current;
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  const [kind,setKind]=useState('all');
  const peers=agents.slice().sort((a,b)=>Number(b.live)-Number(a.live)||(b.last||0)-(a.last||0));
  const current=tasks.filter(t=>!t.closed);
  const flagged=current.filter(t=>t.flags.length);
  const lanes=[...new Set(tasks.map(t=>t.lane))];
  const selected=lanes.includes(filter)?filter:'All';
  const summary=(entry:Entry)=>entry.kind==='chat'
    ? (entry.title||'Attachment').split('\n').find(line=>line.trim())?.replace(/^#{1,6}\s+/,'').replace(/\*\*|\x60/g,'').slice(0,145)
    : entry.title;
  const visible=tasks.filter(t=>selected==='All'||t.lane===selected)
    .sort((a,b)=>Number(a.closed)-Number(b.closed)||Number(!!b.flags.length)-Number(!!a.flags.length)||b.at-a.at);
  const feed=activity.slice().sort((a,b)=>b.at-a.at);
  const entries=feed.filter(e=>kind==='all'||kind===e.kind);
  const done=tasks.filter(t=>t.lane==='Done');
  const review=current.filter(t=>t.lane==='Review');
  const fresh=!tasks.length&&!agents.length&&!notes.length&&!questions.length&&!feed.length&&!note&&!warning;
  if(fresh)return <div className="v2-dashboard">
    <div className="v2-tools"><h1>Project overview</h1></div>
    <section className="v2-start">
      <h2>Start with your team or a task</h2>
      <button onClick={()=>navigate('setup')}><UserPlus/><span>Add agent<small>Bring an assistant into this project.</small></span><ArrowRight/></button>
      {create&&<button onClick={create}><ListTodo/><span>New task<small>Describe the work now and assign it later.</small></span><ArrowRight/></button>}
      <button onClick={()=>navigate('chat')}><MessageSquare/><span>Conversations<small>Ask a question or share a file with the team.</small></span><ArrowRight/></button>
    </section>
  </div>;
  return <div className="v2-dashboard">
    <div className="v2-tools"><h1>Project overview</h1>
      <button onClick={()=>navigate('setup')}><UserPlus size={16}/>Add agent</button>
      {create&&<button onClick={create}><Plus size={16}/>New task</button>}
    </div>
    {warning&&<p role="alert">{warning}</p>}
    <div className="v2-metrics">
      {metric('Connected agents',agents.filter(a=>a.live).length,Users,()=>navigate('agents'),'mint',
        feed.filter(e=>agents.some(a=>a.name===e.actor)).map(e=>e.at),'Agent events',agents.length)}
      {metric('Open tasks',current.length,ListTodo,()=>navigate('tasks'),'blue',current.map(t=>t.at),'Open tasks by last update')}
      {metric('In review',review.length,GitBranch,()=>showTasks('Review'),'purple',review.map(t=>t.at),'Review tasks by last update',undefined,!review.length)}
      {metric('Completed',done.length,CheckCircle2,()=>showTasks('Done'),'green',done.map(t=>t.at),'Completed tasks by last update',undefined,!done.length)}
    </div>
    <div className="v2-cols">
      <div>
        <section>
          <header><h2>Agent activity <small>Last 24h</small></h2><More title="All agents" action={()=>navigate('agents')}/></header>
          {!peers.length&&<p>No agents in this selection.</p>}
          {peers.slice(0,7).map(peer=>{
            const owned=current.filter(t=>t.owner===peer.name);
            const task=owned.find(t=>t.lane==='Doing')||owned[0];
            return <button className="v2-peer" key={peer.name} onClick={()=>inspect(peer.name)}>
              <span className="v2-face" data-live={peer.live}><AgentMark name={peer.name}/></span>
              <span className="v2-name">{peer.name}<small title={peer.role}>
                {peer.connection==='Local bus'?<Monitor size={13}/>:null}
                {peer.connection||peer.role||'Agent'}</small></span>
              <span className="v2-current"><span className={peer.live?'v2-live':''}>{peer.status.toLowerCase()==='stale'?'No recent check-in':peer.status}</span>
                <small>{task?task.title+(owned.length>1?' +'+(owned.length-1):''):'No active task'}</small></span>
              <History entries={feed.filter(e=>e.actor===peer.name)}/>
              <small>{time(peer.last)}</small><ChevronRight size={15}/>
            </button>;
          })}
        </section>
        <section ref={progress} className="v2-task-focus" tabIndex={-1} aria-label="Task progress">
          <header><h2>Task progress</h2><More title="View plan" action={()=>navigate('plans')}/></header>
          {tasks.length>0&&<>
            <div className="v2-spread"><small>Current selection</small><span>{done.length} of {tasks.length} complete <b>{Math.round(done.length*100/tasks.length)}%</b></span></div>
            <div className="v2-progress">{lanes.map(l=><span key={l} data-lane={l} style={{flex:tasks.filter(t=>t.lane===l).length}}/>)}</div>
            <div className="v2-filters">{['All',...lanes].map(l=><button key={l} aria-pressed={l===selected} onClick={()=>setFilter(l)}><i data-lane={l}/>{l} {l==='All'?tasks.length:tasks.filter(t=>t.lane===l).length}</button>)}</div>
          </>}
          <header><h2>{selected==='All'?'All tasks':selected}</h2><More title="Task board" action={()=>navigate('tasks')}/></header>
          {visible.slice(0,7).map(t=><button className="v2-line" key={t.id} onClick={()=>open(t.id)}>
            <small>#{t.id}</small><span>{t.title}<small>{t.owner||'Unassigned'}</small></span><small>{t.lane}</small>
          </button>)}
          {!visible.length&&<p>No tasks here yet.</p>}
          <div className="v2-spread">
            <More title={'Ready · '+ready} action={onReady}/>
          </div>
        </section>
        <section>
          <header><h2>Delivery</h2><More title="Code & reviews" action={()=>navigate('git')}/></header>
          {feed.filter(e=>e.kind==='test').slice(0,4).map((e,i)=><button key={i} className="v2-line" onClick={e.open}>
            <FlaskConical size={16}/><span>{e.title}<small>{e.detail}</small></span>{time(e.at)}</button>)}
          {!feed.some(e=>e.kind==='test')&&<p>No test reports in recent activity.</p>}
          <button className="v2-line" onClick={()=>navigate('git')}><GitPullRequest size={16}/>Branches & pull requests<ArrowRight size={15}/></button>
        </section>
      </div>
      <aside>
        <section>
          <header><h2>Needs attention</h2><More title="View all" action={()=>navigate('attention')}/></header>
          {note&&<p role="status">{note}</p>}
          {questions.slice(0,3).map((q,i)=><button className="v2-line" onClick={q.open} key={i}><MessageCircleQuestion size={16}/><span>Decision needed<small>{q.title}</small></span><ChevronRight size={14}/></button>)}
          {flagged.slice(0,Math.max(2,5-questions.length)).map(t=><button className="v2-line" onClick={()=>open(t.id)} key={t.id}>
            {t.lane==='Review'?<GitBranch size={16}/>:<CircleAlert size={16}/>}<span>{t.title}<small>#{t.id} · {t.flags.map(flag=>flag.toLowerCase()==='stale'?'No recent update':flag.charAt(0)+flag.slice(1).toLowerCase()).join(' · ')} · {t.owner||'Unassigned'}</small></span><ChevronRight size={14}/>
          </button>)}
          {!flagged.length&&!questions.length&&!note&&!warning&&<p><CheckCircle2 size={16}/> No outstanding alerts</p>}
        </section>
        <section>
          <header><h2>Recent activity</h2><More title="Timeline" action={()=>navigate('activity')}/></header>
          <div className="v2-filters">{([['all','All',Activity],['task','Tasks',CircleDashed],['chat','Chat',MessageSquare],['test','Tests',FlaskConical],['memory','Memory',NotebookText]] as const).map(([id,label,Icon])=>
            <button key={id} aria-pressed={kind===id} onClick={()=>setKind(id)}><Icon size={13}/>{label}</button>)}</div>
          {entries.slice(0,5).map((e,i)=>{
            const Icon=icons[e.kind];
            return <button key={i} data-kind={e.kind} className="v2-line" onClick={e.open}>
              {e.actor&&agents.some(a=>a.name===e.actor)?<AgentMark name={e.actor}/>:<Icon size={16}/>}
              <span>{e.actor&&<b>{e.actor} </b>}{summary(e)}<small>{e.detail}</small>{time(e.at)}</span>
            </button>;
          })}
          {!entries.length&&<p><Clock3 size={15}/> No recent events</p>}
        </section>
        <section>
          <header><h2>Project memory</h2><More title="Explore" action={()=>navigate('memory')}/></header>
          {notes.map((n,i)=><button key={i} className="v2-line" onClick={n.open}>
            <NotebookText size={15}/><span><small>{n.label}</small>{n.title}</span><ArrowRight size={14}/></button>)}
          {!notes.length&&<p>No recent decisions or pinned notes.</p>}
        </section>
      </aside>
    </div>
  </div>;
}
