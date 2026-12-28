import { Monitor, Moon, Sun } from 'lucide-react';
import { useSyncExternalStore } from 'react';

const root=document.documentElement;
const modes={light:Sun,dark:Moon,system:Monitor};
type Mode=keyof typeof modes;
const key='agent-bus.theme';
const mode=(value:unknown):Mode=>value==='dark'||value==='light'?value:'system';
const current=()=>mode(root.dataset.theme);
function apply(value:Mode){
  if(value==='system')delete root.dataset.theme;
  else root.dataset.theme=value;
}
export function initializeTheme(){
  try { apply(mode(localStorage.getItem(key))); } catch {}
  window.addEventListener('storage',event=>{
    if(event.key===key||event.key===null)apply(mode(event.newValue));
  });
}
function select(value:Mode){
  try {
    if(value==='system')localStorage.removeItem(key);
    else localStorage.setItem(key,value);
  } catch {}
  apply(value);
  document.dispatchEvent(new Event('bus:appearance'));
}
function subscribe(refresh:()=>void){
  const observer=new MutationObserver(refresh);
  observer.observe(root,{attributes:true,attributeFilter:['data-theme']});
  const media=matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change',refresh);
  return ()=>{observer.disconnect();media.removeEventListener('change',refresh);};
}
const isDark=()=>current()==='dark'||(current()==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);
export function QuickTheme(){
  const dark=useSyncExternalStore(subscribe,isDark);
  const label=dark?'Use light theme':'Use dark theme';
  return <button type="button" aria-label={label} title={label} onClick={()=>select(dark?'light':'dark')}>
    {dark?<Sun size={16}/>:<Moon size={16}/>}
  </button>;
}
export function Appearance(){
  const value=useSyncExternalStore(subscribe,current);
  return <div className="v2-appearance" role="group" aria-label="Color theme">
    {(Object.keys(modes) as Mode[]).map(id=>{
      const Icon=modes[id];
      return <button key={id} type="button" aria-pressed={id===value} onClick={()=>select(id)}>
        <Icon size={15}/>{id[0].toUpperCase()+id.slice(1)}
      </button>;
    })}
  </div>;
}
