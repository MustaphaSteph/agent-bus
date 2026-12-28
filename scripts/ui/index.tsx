import './picker';
import './v2-shell';
export { avatarMark, setAvatarRoster } from './v2-identity';
export { timeline, handoff } from './v2-work';
import { Overview, type OverviewProps } from './v2-overview';
import './help';
import { createRoot, type Root } from 'react-dom/client';
import { type ReactNode, useState } from 'react';
import { flushSync } from 'react-dom';
import * as Popover from '@radix-ui/react-popover';
import * as Tabs from '@radix-ui/react-tabs';
import { Activity, ArrowRight, Ban, CircleDashed, X } from 'lucide-react';
import { LazyMotion, domAnimation, m, MotionConfig } from 'motion/react';
import { Worklist, type Task } from './worklist';
import { Memory, type MemoryProps } from './memory';
import { Button, Tip } from './primitives';

const roots = new WeakMap<HTMLElement,Root>();
function mount(host:HTMLElement, content:ReactNode) {
  let root=roots.get(host);
  if(!root) {
    root=createRoot(host);
    roots.set(host,root);
  }
  root.render(<MotionConfig reducedMotion="user"><LazyMotion features={domAnimation}>{content}</LazyMotion></MotionConfig>);
}

// Remove portals and event handlers before a scope change can display new data.
export function clear(host:HTMLElement|null) {
  if(!host)return;
  roots.get(host)?.unmount();
  roots.delete(host);
}
type ScopeProps = {scope:string; tasks:Task[]; onAction?:(id:number)=>void; onOpen:(id:number)=>void};
function Pulse({tasks,onOpen}:ScopeProps) {
  const [open,setOpen]=useState(false);
  const groups=[
    {key:'blocked',label:'Blocked',icon:Ban,items:tasks.filter(t=>t.state==='blocked')},
    {key:'working',label:'Working',icon:Activity,items:tasks.filter(t=>['working','claimed'].includes(t.state))},
    {key:'open',label:'Unassigned',icon:CircleDashed,items:tasks.filter(t=>['open','backlog'].includes(t.state)&&!t.pending_assignee&&!t.claimed_by)}
  ];
  const blocked=groups[0].items.length;
  const start=groups.find(g=>g.items.length)?.key || 'working';
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Tip label="Task status"><Popover.Trigger asChild>
      <Button variant="ghost" size="sm" aria-label="Task status" className="bus-pulse">
        <Activity size={17} aria-hidden/><span>{blocked?blocked+' blocked':'Task status'}</span>{blocked>0&&<i/>}
      </Button>
    </Popover.Trigger></Tip>
    <Popover.Portal>
      <Popover.Content asChild sideOffset={9} align="end" collisionPadding={10} aria-label="Task status">
        <m.section initial={{opacity:0,y:-3}} animate={{opacity:1,y:0}} transition={{duration:0.14}} className="bus-flyout">
          <header className="tw:flex tw:items-center tw:justify-between">
            <strong>Task status</strong>
            <Popover.Close asChild><Button variant="ghost" size="icon" aria-label="Close task status"><X size={16}/></Button></Popover.Close>
          </header>
          <Tabs.Root defaultValue={start}>
            <Tabs.List aria-label="Filter tasks by status" className="tw:flex tw:gap-1">
              {groups.map(g=><Tabs.Trigger value={g.key} key={g.key}>{g.label} <b>{g.items.length}</b></Tabs.Trigger>)}
            </Tabs.List>
            {groups.map(g=><Tabs.Content value={g.key} key={g.key}>
              {!g.items.length&&<p>No {g.label.toLowerCase()} tasks.</p>}
              {g.items.map(t=><button type="button" className="bus-pulse-task" key={t.id} onClick={()=>{
                flushSync(()=>setOpen(false));
                onOpen(t.id);
              }}>
                <g.icon size={16} aria-hidden/><span>{t.title}<small>#{t.id} · {t.claimed_by||t.pending_assignee||'Unassigned'}</small></span><ArrowRight size={15}/>
              </button>)}
            </Tabs.Content>)}
          </Tabs.Root>
        </m.section>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
export function pulse(host:HTMLElement,props:ScopeProps) {
  mount(host,<Pulse key={props.scope} {...props}/>);
}
export function table(host:HTMLElement,props:ScopeProps) {
  mount(host,<Worklist key={props.scope} {...props}/>);
}
export function memory(host:HTMLElement,props:MemoryProps) {
  mount(host,<Memory {...props}/>);
}
export function overview(host:HTMLElement,props:OverviewProps) {
  mount(host,<Overview key={props.scope} {...props}/>);
}
