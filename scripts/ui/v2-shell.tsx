import { createRoot } from 'react-dom/client';
import { ChevronDown, PanelsTopLeft, Settings, Layers, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { initializeTheme, QuickTheme } from './v2-theme';
import { Profile } from './v2-identity';

const key='agent-bus.interface';
const root=document.documentElement;
const url=new URL(location.href);
let version=url.searchParams.get('ui');
try {
  version=version||localStorage.getItem(key);
} catch {}
const v2=version!=='v1';
root.dataset.busV2=String(v2);
if(v2)initializeTheme();

function toggle(){
  const next=v2?'v1':'v2';
  const destination=new URL(location.href);
  try {
    localStorage.setItem(key,next);
    destination.searchParams.delete('ui');
  } catch { destination.searchParams.set('ui',next); }
  if(destination.href===location.href)location.reload();
  else location.replace(destination);
}
function navigation(side:Element,local:boolean){
  const nav=side.querySelector<HTMLElement>('.navlist,.sidebar-scroll');
  if(!nav)return;
  const links=Array.from(nav.querySelectorAll<HTMLElement>('.viewitem,.nav-item'));
  const key=(link:HTMLElement)=>link.dataset.viewLink||link.dataset.view||link.id;
  const rows=new Map(links.map(el=>[key(el),el]));
  const channels=nav.querySelector('#conversation-list');
  const rail=document.createElement('div');
  rail.className='v2-rail';
  if(local){
    const switcher=document.createElement('button');
    switcher.type='button';switcher.className='v2-project-switch';
    switcher.setAttribute('aria-label','Switch project');
    switcher.onclick=()=>{
      const picker=document.getElementById('project-picker');
      if(document.body.classList.contains('menu-open'))document.getElementById('plan-menu')?.click();
      picker?.focus();picker?.click();
    };
    rail.append(switcher);
    const display=createRoot(switcher);
    const update=()=>{
      const text=(id:string)=>document.querySelector<HTMLSelectElement>('#'+id)?.selectedOptions[0]?.textContent;
      display.render(<><i><Layers size={17}/></i><span>{text('project-picker')||'Project'}<small>{text('team-picker')||'All teams'}</small></span><ChevronDown size={15}/></>);
    };
    update();
    for(const id of ['project-picker','team-picker']){
      const select=document.getElementById(id)!;
      select.addEventListener('change',update);
      new MutationObserver(update).observe(select,{childList:true,attributes:true,attributeFilter:['title']});
    }
  }
  const group=(title:string)=>{
    const heading=document.createElement('h2');
    heading.textContent=title;
    rail.append(heading);
  };
  function move(target:HTMLElement,id:string,label?:string){
    const link=rows.get(id);
    if(!link)return;
    const text=link.querySelector('span:not(.c,.count)');
    if(label&&text)text.textContent=label;
    if(!link.title)link.title=text?.textContent||'';
    target.append(link);
    rows.delete(id);
  }
  group('Project');
  move(rail,'overview');
  move(rail,'chat');
  move(rail,local?'kanban':'tasks','Tasks');
  move(rail,local?'plans':'live-plans','Plans');
  move(rail,'attention','Needs attention');
  group('Workspace');
  move(rail,local?'people':'agents');
  move(rail,'git','Code & reviews');
  move(rail,'memory','Project memory');
  move(rail,'activity');
  const extra=document.createElement('details');
  extra.className='v2-other';
  const summary=document.createElement('summary');
  extra.append(summary);
  createRoot(summary).render(<><Layers size={17}/>More views<ChevronDown size={14}/></>);
  const subgroup=(target:HTMLElement,title:string,ids:string[])=>{
    if(!ids.some(id=>rows.has(id)))return;
    const heading=document.createElement('h3');
    heading.textContent=title;
    target.append(heading);
    for(const id of ids)move(target,id);
  };
  subgroup(extra,'Planning',['approved','approved-plans','autonomy']);
  subgroup(extra,'Project memory',['knowledge','project-context','history','semantic','recall','decisions','questions','digest','jobs','memory-jobs-link']);
  rail.append(extra);
  const settings=document.createElement('details');
  settings.className='v2-other v2-preferences';
  const config=document.createElement('summary');
  settings.append(config);
  createRoot(config).render(<><Settings size={17}/>Settings<ChevronDown size={14}/></>);
  if(!local){
    subgroup(settings,'Team',['team-setup','connect','cloud-sessions','workers']);
    subgroup(settings,'Workspace',['members','message-retention','semantic-settings','new-workspace']);
  }
  for(const id of rows.keys())move(settings,id);
  rail.append(settings);
  if(channels)rail.append(channels);
  nav.replaceChildren(rail);
  const brand=document.querySelector(local?'.top .brand':'.sidebar-head');
  if(brand){
    const collapse=document.createElement('button');
    collapse.className='v2-collapse';collapse.type='button';
    const icon=createRoot(collapse);
    const render=()=>{
      const tiny=root.classList.contains('v2-mini');
      collapse.title=tiny?'Expand sidebar':'Collapse sidebar';
      collapse.setAttribute('aria-label',collapse.title);
      icon.render(tiny?<PanelLeftOpen size={16}/>:<PanelLeftClose size={16}/>);
    };
    render();
    collapse.onclick=()=>{root.classList.toggle('v2-mini');render();};
    brand.append(collapse);
  }
  const crumb=document.createElement('span');
  crumb.className='v2-crumb';
  document.querySelector('#cmdkBtn')?.before(crumb);
  const current=()=>{
    const active=rail.querySelector<HTMLElement>('[aria-current=page]');
    const section=active?.closest('details');
    if(section&&!section.open)section.open=true;
    crumb.textContent=active?.querySelector('span')?.textContent||'';
  };
  current();
  new MutationObserver(current).observe(rail,{subtree:true,attributes:true,attributeFilter:['aria-current']});
}
function install(){
  const side=document.querySelector('#cockpit-sidebar,#sidebar');
  if(!side || !document.getElementById('project-picker'))return;
  const local=side.id==='cockpit-sidebar';
  const host=document.createElement('div');
  host.className='bus-version';
  const label=v2?'Switch to classic':'Use new interface';
  side.insertBefore(host,side.querySelector('.sync,.sidebar-foot'));
  createRoot(host).render(<>
    <button type="button" onClick={toggle} title={label}><PanelsTopLeft size={15}/>{label}</button>
    {v2&&local&&<QuickTheme/>}
  </>);
  if(!v2)return;
  const profile=document.createElement('div');
  profile.className='bus-profile';
  if(local)side.append(profile);
  else side.querySelector('.sidebar-foot')?.prepend(profile);
  const name=side.querySelector('.me strong')?.textContent||'You';
  createRoot(profile).render(<Profile name={name}/>);
  document.getElementById('workspace-select')?.addEventListener('change',()=>document.querySelector<HTMLDialogElement>('.v2-profile-dialog')?.close());
  navigation(side,local);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install,{once:true});
else install();
