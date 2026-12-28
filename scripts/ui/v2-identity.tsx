import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Check, X } from 'lucide-react';
import { Appearance } from './v2-theme';

const marks={
  codex:'OpenAI',terminal:'Codex',
  claude:'Claude',pixel:'Claude Code',antigravity:'Antigravity',
  'terminal-night':'Codex night','pixel-night':'Claude night','antigravity-night':'Aurora',
  gemini:'Gemini',cursor:'Cursor',visor:'Visor',
  prism:'Prism',orbit:'Orbit',pilot:'Pilot'
};
const families={codex:'Codex',claude:'Claude',antigravity:'Antigravity',openai:'ChatGPT',dot:'Dot',muse:'Muse',grokbot:'Grok Bot',gemini:'Gemini',cursor:'Cursor',bus:'Agent Bus'};
const styles=['Scout','Headset','Coder','Crown','Beanie','Star'];
const dotStyles=['Beret','Headset','Shades','Reader','Sprout','Star'];
type Family=keyof typeof families;
const options=new Map(Object.keys(families).flatMap(f=>styles.map((_,i)=>['pal-'+f+'-'+i,f as Family] as const)));
const workspace=()=>document.querySelector<HTMLSelectElement>('#workspace-select')?.value;
let roster=new Map<string,Family>();
let currentWorkspace:string|undefined;
function identify(label:string):Family|undefined{
  const words=label.toLowerCase().split(/[^a-z0-9]+/);
  if(words.some(w=>/^dots?\d*$/.test(w)))return 'dot';
  for(const word of words){
    const key=word.replace(/\d+$/,'');
    if(key==='muse'||key==='metamuse')return 'muse';
    if(['grok','grokbot','grokbots','xai'].includes(key))return 'grokbot';
    if(key==='codex')return 'codex';
    if(['openai','gpt','chatgpt'].includes(key))return 'openai';
    if(['claude','anthropic','sonnet','opus','haiku','clawd'].includes(key))return 'claude';
    if(['antigravity','agy'].includes(key))return 'antigravity';
    if(key==='gemini'||key==='cursor')return key;
  }
}
export function setAvatarRoster(agents:{name:string;provider?:string;session_id?:string}[]){
  currentWorkspace=workspace();
  roster=new Map(agents.map(a=>{
    const provider=identify(a.provider||'');
    const named=identify(a.name);
    // A Dot may be registered under the general ChatGPT provider.
    const type=provider==='openai' && named==='dot'?'dot':provider||named||identify(a.session_id||'')||'bus';
    return [a.name,type];
  }));
}
function familyFor(name:string){
  return (currentWorkspace===workspace()?roster.get(name):undefined)||identify(name)||'bus';
}
const profileKey=()=>'agent-bus.profile.'+(document.getElementById('app')?.dataset.profile||'local');
const agentKey=(name:string)=>profileKey()+':'+JSON.stringify([document.querySelector<HTMLSelectElement>('#workspace-select')?.value,name]);
function read(key:string){
  try{return localStorage.getItem(key)||'';}catch{return '';}
}
function selection(name:string){
  const preference=read(agentKey(name));
  return Object.hasOwn(marks,preference)||options.has(preference)?preference:'auto';
}
function markFor(name:string){
  const preference=selection(name);
  return preference==='auto'?defaultMark(name):preference;
}
function defaultMark(name:string){
  const family=familyFor(name);
  if(name.toLowerCase()==='dot')return 'pal-dot-0';
  return 'pal-'+family+'-'+(hash(name.toLowerCase())%styles.length);
}
function hash(name:string){
  let n=0;
  for(const char of name)n=(31*n+char.charCodeAt(0))>>>0;
  return n;
}
function photo(){
  const value=read(profileKey());
  return /^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(value)?value:'';
}
// Only fixed mark names and browser-encoded JPEGs can enter the HTML adapters.
export function avatarMark(name:string|null|undefined,self=false){
  if(document.documentElement.dataset.busV2!=='true')return '';
  if(self){
    const image=photo();
    return image?'<img class="bus-photo" alt="" src="'+image+'">':'';
  }
  if(!name)return '';
  const node=document.createElement('span');
  node.className='bus-mark';
  node.setAttribute('aria-hidden','true');
  node.dataset.mark=markFor(name);
  node.dataset.agentName=name;
  node.dataset.tone=String(hash(name)%5);
  return node.outerHTML;
}
export function AgentMark({name}:{name:string}){
  return <span className="bus-mark" aria-hidden data-mark={markFor(name)} data-tone={hash(name)%5} data-agent-name={name}/>;
}
async function prepare(file:File){
  if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>5*1024*1024)throw Error('Choose a PNG, JPEG or WebP up to 5 MiB.');
  const bitmap=await createImageBitmap(file);
  try{
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=144;
    const context=canvas.getContext('2d')!;
    const side=Math.min(bitmap.width,bitmap.height);
    context.fillStyle='#ffffff';context.fillRect(0,0,144,144);
    context.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,144,144);
    return canvas.toDataURL('image/jpeg',.9);
  }finally{bitmap.close();}
}
export function Profile({name}:{name:string}){
  const dialog=useRef<HTMLDialogElement>(null);
  const file=useRef<HTMLInputElement>(null);
  const [preview,setPreview]=useState(photo);
  const [agent,setAgent]=useState('');
  const [agents,setAgents]=useState<string[]>([]);
  const [choice,setChoice]=useState('auto');
  const [family,setFamily]=useState<Family>('bus');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  function show(){
    setPreview(photo());setError('');setAgent('');
    const visible=Array.from(document.querySelectorAll<HTMLElement>('[data-agent-name]'),el=>el.dataset.agentName!).filter(Boolean);
    setAgents([...new Set([...visible,...(currentWorkspace===workspace()?roster.keys():[])])].sort());
    dialog.current?.showModal();
  }
  function save(){
    try{
      const key=agent?agentKey(agent):profileKey();
      const value=agent?(choice==='auto'?'':choice):preview;
      if(value)localStorage.setItem(key,value);
      else localStorage.removeItem(key);
      // Update open surfaces in place; do not reload or discard the user's draft.
      if(agent){
        for(const el of document.querySelectorAll<HTMLElement>('[data-agent-name]')){
          if(el.dataset.agentName===agent)el.dataset.mark=markFor(agent);
        }
      }else{
        for(const el of document.querySelectorAll<HTMLElement>('[data-self-avatar]')){
          const image=avatarMark('',true);
          if(image)el.innerHTML=image;
          else el.textContent=el.dataset.selfAvatar||'Y';
        }
      }
      dialog.current?.close();
    }catch{setError('This browser could not save the profile.');}
  }
  return <>
    <button className="v2-profile" type="button" onClick={show} title="Profile and agent icons" aria-label="Profile and agent icons">
      <span className="v2-photo" data-self-avatar={name.slice(0,1).toUpperCase()}>{photo()?<img className="bus-photo" alt="" src={photo()}/>:name.slice(0,1).toUpperCase()}</span>
      <span>{name}<small>Profile & theme</small></span><Camera size={15}/>
    </button>
    {createPortal(<dialog className="v2-profile-dialog" ref={dialog} aria-label="Profile and agent icons">
      <header><strong>Profile & icons</strong><button type="button" aria-label="Close profile" onClick={()=>dialog.current?.close()}><X size={18}/></button></header>
      <Appearance/>
      <label>Photo or mascot on this browser
        <select value={agent} disabled={busy} onChange={e=>{
          const name=e.target.value, selected=selection(name);
          setAgent(name);setChoice(selected);setFamily(options.get(selected)||familyFor(name));setError('');
        }}>
          <option value="">My profile</option>
          {agents.map(a=><option value={a} key={a}>@{a}</option>)}
        </select>
      </label>
      {agent?<div key={agent}>
        <button type="button" className="v2-automatic" aria-pressed={choice==='auto'} onClick={()=>{setChoice('auto');setFamily(familyFor(agent))}}>
          <span className="bus-mark" aria-hidden data-mark={defaultMark(agent)}/>Automatic · {families[familyFor(agent)]}
          {choice==='auto'&&<Check size={16}/>}
        </button>
        <label>Mascot family
          <select value={family} onChange={e=>{
            const next=e.target.value as Family;
            setFamily(next);setChoice('pal-'+next+'-0');
          }}>{Object.entries(families).map(([id,title])=><option key={id} value={id}>{title}</option>)}</select>
        </label>
        <div className="v2-mark-grid">{(family==='dot'?dotStyles:styles).map((title,i)=>{
          const id='pal-'+family+'-'+i;
          return <button key={id} type="button" aria-pressed={choice===id} onClick={()=>setChoice(id)}>
            <span className="bus-mark" aria-hidden data-mark={id}/>{title}
          </button>;
        })}</div>
        <details open={Object.hasOwn(marks,choice)}><summary>Classic icons</summary>
        <div className="v2-mark-grid">{Object.entries(marks).map(([option,title])=>
        <button key={option} type="button" aria-pressed={choice===option} onClick={()=>setChoice(option)}>
          <span className="bus-mark" aria-hidden data-tone={hash(agent)%5} data-mark={option}/>{title}
        </button>)}</div></details>
      </div>:<div className="v2-photo-row">
        <span className="v2-photo">{preview?<img alt="Profile preview" className="bus-photo" src={preview}/>:name.slice(0,1).toUpperCase()}</span>
        <input ref={file} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={async e=>{
          const selected=e.target.files?.[0];if(!selected)return;
          e.target.value='';setBusy(true);setError('');
          try{setPreview(await prepare(selected));}catch{setError('Choose a valid PNG, JPEG or WebP up to 5 MiB.');}
          finally{setBusy(false);}
        }}/>
        <button disabled={busy} type="button" onClick={()=>file.current?.click()}><Camera size={16}/>Choose photo</button>
        {preview&&<button disabled={busy} type="button" onClick={()=>setPreview('')}>Remove</button>}
      </div>}
      {error&&<p role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={save}><Check size={16}/>Save</button></footer>
    </dialog>,document.body)}
  </>;
}
