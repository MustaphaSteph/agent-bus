// Browser fragments for the Local workspace. The chat list repaints independently
// of the footer so a refresh never replaces the active editor or its selection.
export const composerCss = `
#mainFoot.chat-compose{display:block;padding:8px var(--gutter) max(12px,env(safe-area-inset-bottom));border:0;position:relative;min-height:0}
.chat-compose .cc-box{position:relative;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:6px}
.chat-compose .cc-box:focus-within{border-color:var(--accent)}
.chat-compose.cc-drop .cc-box{background:var(--tint);outline:2px dashed var(--accent)}
.chat-compose textarea{display:block;resize:none;background:transparent;color:var(--text);font:inherit;line-height:1.5;width:100%;padding:6px 8px;min-height:42px;max-height:min(22dvh,180px);border:0;outline:0}
.chat-compose textarea::placeholder{color:var(--soft)}
.cc-bar,.cc-meta,.cc-files,.cc-extras,.cc-reply,.cc-chip,.cc-target{display:flex;align-items:center;gap:6px;min-width:0}
.cc-meta,.cc-guard{padding:0 2px 6px;color:var(--muted);font-size:12px}
.cc-meta{justify-content:space-between;flex-wrap:wrap}
.cc-meta>span{display:inline-flex;gap:5px;align-items:center}
.cc-meta [role=status]:empty,.cc-meta [role=status]:not(:empty)+span{display:none}
.cc-meta [role=status]{overflow-wrap:anywhere;max-height:10dvh;overflow:auto;color:var(--accent)}
.cc-meta [role=status].cc-error,.cc-extras [role=alert]{color:var(--red)}
.cc-extras{font-size:12px;flex-wrap:wrap;gap:2px 6px;margin-top:4px;color:var(--muted)}
.cc-extras .cc-files{flex-basis:100%}
.cc-files{flex-wrap:wrap}
.cc-files:empty,.cc-reply:empty,.cc-extras [role=alert]:empty{display:none}
.cc-box .cc-files{max-height:13dvh;overflow:auto}
.cc-extras button,#mainFoot.chat-compose button,.cc-chip{display:inline-flex;align-items:center;justify-content:center;flex:none;gap:5px;font:inherit;color:var(--muted);border:0;background:none;border-radius:5px;padding:4px;min-height:28px;max-width:100%}
.cc-extras button:hover,#mainFoot.chat-compose button:hover{background:var(--panel-3);color:var(--text)}
#mainFoot.chat-compose button{min-width:34px;min-height:34px}
#mainFoot.chat-compose button:disabled,.cc-extras button:disabled{cursor:default;opacity:.5}
#mainFoot.chat-compose .cc-send{background:var(--accent);color:var(--bg);margin-left:auto;font-weight:600;font-size:13px;padding:6px 10px}
#mainFoot.chat-compose .cc-send:hover:not(:disabled){filter:brightness(1.1)}
.cc-target{margin-right:auto;color:var(--muted);font-size:13px;max-width:55%}
.cc-target select{border:1px solid var(--line);border-radius:5px;min-width:0;width:100%;padding:5px;color:var(--text);background:var(--panel);text-overflow:ellipsis}
.cc-target select.cc-broadcast{color:var(--amber);border-color:var(--amber)}
.cc-reply{border-left:2px solid var(--accent);padding-left:8px;font-size:13px;color:var(--muted);background:var(--tint)}
.cc-reply button{margin-left:auto}
.cc-chip,.cc-files button.cc-chip{border:1px solid var(--line);background:var(--panel-2);padding:3px 7px;font-size:12px}
.cc-files button.cc-chip{color:var(--blue);min-height:34px}
.cc-chip small{white-space:nowrap;color:var(--muted);font-size:11px}
.cc-chip bdi,.cc-reply span,.cc-menu bdi{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.cc-receipt{display:inline-flex;align-items:center;gap:4px;font-size:12px}
.cc-receipt svg,.cc-meta svg{width:14px;height:14px}
.cc-menu{position:absolute;bottom:100%;left:0;width:min(350px,100%);z-index:5;background:var(--panel);border:1px solid var(--line);border-radius:7px;box-shadow:0 5px 20px #0003;max-height:28dvh;overflow:auto;padding:4px}
#mainFoot.chat-compose .cc-menu button{width:100%;justify-content:start;gap:9px;text-align:left;color:var(--text)}
#mainFoot.chat-compose .cc-menu [aria-selected=true]{background:var(--tint);color:var(--accent)}
.cc-menu small{margin-left:auto;color:var(--muted)}
@media(max-width:600px),(pointer:coarse){
 #mainFoot.chat-compose{padding-inline:10px}
 .chat-compose textarea,.cc-target select{font-size:16px}
 .cc-bar{gap:2px}
 #mainFoot.chat-compose button,.cc-extras button{min-height:40px;min-width:40px}
 .cc-send span{display:none}
 .cc-target select{min-height:40px}
}
@media(max-height:480px){
 #mainFoot.chat-compose{padding-block:2px}
 .cc-box .cc-files{flex-wrap:nowrap}
 .chat-compose textarea{max-height:14dvh}
}
`;

export const composerClient = String.raw`
const localComposer=(()=>{
  const human='human:local-ui', drafts=new Map();
  let active=null;
  const v2=()=>document.documentElement?.dataset?.busV2==='true';
  const direct=()=>v2()?ui.chat.direct||'':'';
  const otherParty=m=>m.from_agent===human?m.to_agent:m.from_agent;
  const draftKey=key=>direct()?key+':'+direct():key;
  const tags=text=>Array.from(text.matchAll(/(?:^|[\s([{,])@([a-zA-Z0-9_.-]+)/g),m=>m[1].replace(/\.+$/,''));

  // Parse plain text once. Generated markup is never fed through a second replacement.
  function richChat(value) {
    function inline(line) {
      const tokens = /\x60([^\x60]+)\x60|\*\*([^*]+)\*\*|\[([^\]\[]{1,240})\]\((https?:\/\/[^\s<>"'()]+)\)|https?:\/\/[^\s<>"'()\[\]]+|(?:^|[\s(])@[\w.-]+/gi;
      let result = "", offset = 0;
      for (const match of line.matchAll(tokens)) {
        const [token, code, bold, label, href] = match;
        result += esc(line.slice(offset, match.index));
        offset = match.index + token.length;
        if (code) result += "<code>" + esc(code) + "</code>";
        else if (bold) result += "<strong>" + esc(bold) + "</strong>";
        else if (/^(?:[\s(])?@/.test(token)) {
          result += esc(token.slice(0, token.indexOf("@"))) + '<span class="v2c-tag">' + esc(token.trim().replace(/^\(/,"")) + "</span>";
        } else {
          const raw = href || token.replace(/[.,;:!?]$/, "");
          try {
            const url = new URL(raw);
            if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || /[\\\x00-\x1f]/.test(raw)) throw Error();
            result += '<a target="_blank" rel="noopener noreferrer" href="' + esc(url.href) + '" title="' + esc(url.hostname) + '">' +
              esc(label || raw) + '</a>' + (href ? "" : esc(token.slice(raw.length)));
          } catch { result += esc(token); }
        }
      }
      return result + esc(line.slice(offset));
    }
    const blocks = [];
    let fence = null, list = "";
    function endList() {
      if (list) blocks.push("</" + list + ">");
      list = "";
    }
    for (const line of String(value ?? "").split(/\r?\n/)) {
      if (/^\s*\x60{3}/.test(line)) {
        endList();
        if (fence) { blocks.push("<pre><code>" + esc(fence.join("\n")) + "</code></pre>"); fence = null; }
        else fence = [];
        continue;
      }
      if (fence) { fence.push(line); continue; }
      const item = /^\s*([-*+]|\d+[.)])\s+(.+)/.exec(line);
      const kind = item ? (/^\d/.test(item[1]) ? "ol" : "ul") : "";
      if (kind !== list) {
        endList();
        list = kind;
        if (list) blocks.push("<" + list + ">");
      }
      const title = /^#{1,6}\s+(.+)/.exec(line);
      if (item) blocks.push("<li>" + inline(item[2]) + "</li>");
      else if (title) blocks.push("<h3>" + inline(title[1]) + "</h3>");
      else if (line.startsWith("> ")) blocks.push("<blockquote>" + inline(line.slice(2)) + "</blockquote>");
      else blocks.push("<p>" + inline(line) + "</p>");
    }
    endList();
    if (fence) blocks.push("<pre><code>" + esc(fence.join("\n")) + "</code></pre>");
    return '<div class="v2c-rich">' + blocks.join("") + "</div>";
  }

  function previewable(file) {
    return /\.(md|markdown|txt)$/i.test(file.name) || /^image\/(png|jpeg|gif|webp)$/i.test(file.type);
  }
  function previewDraft(file) {
    const dialog = document.createElement("dialog");
    dialog.className = "v2c-preview";
    dialog.setAttribute("aria-label", "File preview");
    dialog.innerHTML = '<form method="dialog"><strong>' + esc(file.name) + '</strong><button>Close</button></form>';
    const body = document.createElement("div");
    dialog.append(body);
    document.body.append(dialog);
    let url;
    dialog.onclose = () => {
      if (url) URL.revokeObjectURL(url);
      dialog.remove();
    };
    dialog.showModal();
    if (/\.(md|markdown|txt)$/i.test(file.name)) {
      file.slice(0, 32768).text().then(text => {
        if (dialog.open) body.innerHTML = richChat(text) + (file.size > 32768 ? "<small>First 32 KiB shown</small>" : "");
      }).catch(() => { body.textContent = "Preview unavailable."; });
    } else {
      const image = new Image();
      image.alt = file.name;
      image.onerror = () => { body.textContent = "Preview unavailable."; };
      url = URL.createObjectURL(file);
      image.src = url;
      body.append(image);
    }
  }
  const members=()=>ui.state.agents.filter(a=>inScope(a)&&a.name!==human);
  const channelName=team=>team==='__null__'?'No team':team||'All teams';
  function conversationBar(toggle) {
    const agents=members(),name=direct();
    const stack=agents.slice(0,3).map(a=>agentBadge(a.name)).join('');
    return '<div class="v2c-bar"><button type="button" class="v2c-switch" aria-controls="v2c-rail" aria-label="Choose conversation">'+glyph.menu+'</button>'+
      (name?agentBadge(name):'<span class="v2c-hash">#</span>')+
      '<div class="v2c-title"><strong>'+esc(name||channelName(ui.sel.team))+'</strong><small>'+esc(projDisplay(ui.sel.project))+' · Visible to the workspace</small></div>'+
      '<span class="v2c-stack" title="'+agents.length+' agents in scope">'+stack+glyph.users+agents.length+'</span>'+toggle+'</div>';
  }
  function mountRail(card,on,signal) {
    const rail=document.createElement('nav');
    rail.id='v2c-rail';rail.className='v2c-rail';
    rail.setAttribute('aria-label','Chat conversations');
    card.prepend(rail);
    const head=byId('mainHead');
    function refreshRail() {
      if(!ui.state||signal.aborted)return;
      const {project,team}=ui.sel;
      const projects=project==='*'?ui.scopes.projects:[selectedProject()].filter(Boolean);
      const channels=projects.flatMap(p=>(p.teams||[]).map(t=>[projKey(p.project),projKey(t.team)]));
      if(!team||project==='*')channels.unshift([project,team]);
      if(!channels.some(([p,t])=>p===project&&t===team))channels.push([project,team]);
      const rows=channels.map(([p,t])=>{
        const label=(project==='*'&&p!=='*'?projDisplay(p)+' / ':'')+channelName(t);
        return '<button type="button" class="v2c-choice" data-channel="'+esc(JSON.stringify([p,t]))+'" aria-current="'+
          (!direct()&&project===p&&team===t)+'"><span class="v2c-hash">#</span><bdi>'+esc(label)+'</bdi></button>';
      }).join('');
      const agents=members().map(a=>{
        const state=a.listening?'listening':a.presence||'unknown';
        const name=esc(a.name);
        return '<div class="v2c-peer"><button type="button" class="v2c-choice" data-direct="'+name+'" aria-current="'+(direct()===a.name)+'" title="'+name+' · '+esc(state)+' · Workspace visible">'+
          '<span class="v2c-face" data-presence="'+esc(state)+'">'+agentBadge(a.name)+'</span><bdi>'+name+'</bdi></button>'+
          '<button type="button" class="v2c-mention" data-tag="'+name+'" title="Mention @'+name+'" aria-label="Mention @'+name+'">@</button></div>';
      }).join('');
      const html='<div class="v2c-heading">Chat<button type="button" class="v2c-switch" aria-label="Close conversations">'+glyph.x+'</button></div>'+
        '<h3>Channels</h3>'+rows+'<h3>Direct messages</h3>'+(agents||'<p>No agents here yet</p>');
      if(html!==rail.dataset.paint){
        const buttons=Array.from(rail.querySelectorAll('button'));
        const focused=buttons.indexOf(document.activeElement);
        rail.innerHTML=html;rail.dataset.paint=html;
        if(focused>=0)rail.querySelectorAll('button')[focused]?.focus({preventScroll:true});
      }
    }
    function closeRail() {
      rail.classList.remove('v2c-open');
      head.querySelector('.v2c-switch')?.focus();
    }
    on(head,'click',e=>{
      if(!e.target.closest('.v2c-switch'))return;
      refreshRail();rail.classList.add('v2c-open');
      rail.querySelector('[aria-current=true],.v2c-choice')?.focus();
    });
    on(rail,'keydown',e=>{if(e.key==='Escape')closeRail()});
    on(rail,'click',e=>{
      const button=e.target.closest('button');
      if(!button)return;
      closeRail();
      const {channel,direct:name,tag}=button.dataset;
      if(channel){
        const [p,t]=JSON.parse(channel);
        if(p===ui.sel.project&&t===ui.sel.team)switchDirect('');
        else pickTeam(p,t);
      }else if(tag)mention(tag);
      else if(name){
        const agent=members().find(a=>a.name===name);
        if(!agent)return;
        const p=projKey(agent.project),t=projKey(agent.team);
        if(p!==ui.sel.project||t!==ui.sel.team){
          pickTeam(p,t);
          ui.chat.direct=name;
        }else switchDirect(name);
      }
    });
    refreshRail();
    // A roster-only heartbeat does not repaint the message log.
    const timer=setInterval(refreshRail,4000);
    signal.addEventListener('abort',()=>{clearInterval(timer);rail.remove()});
  }
  function matches(m) {
    return !direct() || (m.from_agent===human || m.to_agent===human) && otherParty(m)===direct();
  }
  function format(raw) { return v2()?richChat(raw):md(raw); }
  function switchDirect(name) {
    ui.chat.direct=name;
    reset();
    renderChat('reset');
    byId('mainFoot').querySelector('textarea')?.focus();
  }
  if(typeof MutationObserver!=='undefined')new MutationObserver(()=>{
    if(ui.sel.view==='chat'&&ui.state){reset();renderChat('reset')}
  }).observe(document.documentElement,{attributes:true,attributeFilter:['data-bus-v2']});

  // Lucide static paths, as in the workspace icon subset.
  const icon=paths=>'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths+'</svg>';
  const clip=icon('<path d="M13.234 20.252 21 12.3a6 6 0 0 0-8.5-8.5L3.8 12.5a4 4 0 0 0 5.7 5.7l8.6-8.7a2 2 0 0 0-2.8-2.8l-8.7 8.6"/>');
  const reply=icon('<path d="m9 17-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>');
  const download=icon('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M12 3v12m5-5-5 5-5-5"/>');
  const send=icon('<path d="m22 2-7 20-4-9-9-4Z M22 2 11 13"/>');
  const size=n=>n<1024?n+' B':n<1048576?Math.ceil(n/1024)+' KiB':(n/1048576).toFixed(1)+' MiB';
  const fileLabel=f=>'<bdi>'+esc(f.name)+'</bdi><small>'+esc(size(f.size))+'</small>';
  function extras(m){
    if(!Number.isSafeInteger(m.id)||m.id<1)return '';
    const links=(m.attachments||[]).map((f,i)=>'<button type="button" class="cc-chip" data-file="'+i+'" title="Download '+esc(f.name)+'" aria-label="Download '+esc(f.name)+'">'+download+fileLabel(f)+'</button>').join('');
    const receipt=m.status==='answered'||m.replied_at?glyph['circle-check']+' Answered':
      m.status==='delivered'||m.delivered_at?glyph.check+' Delivered':glyph.clock+' Pending';
    return '<div class="cc-extras" data-message="'+m.id+'"><div class="cc-files">'+links+'</div>'+
      '<button type="button" data-reply>'+reply+'Reply</button>'+
      '<button type="button" data-capture>'+glyph['list-checks']+'Create task</button>'+
      '<span class="cc-receipt">'+receipt+'</span><span role="alert"></span></div>';
  }
  async function saveFile(file,button,signal){
    button.disabled=true;
    const error=button.closest('.cc-extras').querySelector('[role=alert]');
    error.textContent='';
    try{
      if(!/^\/api\/human\/attachments\/[a-zA-Z0-9_-]+$/.test(file.url)||file.url!=='/api/human/attachments/'+file.id)throw Error();
      const res=await fetch(file.url,{headers:{'x-agent-bus-ui':'read'},redirect:'error',cache:'no-store',signal});
      if(!res.ok)throw Error();
      const data=await res.blob();
      if(signal.aborted)return;
      const a=document.createElement('a');
      a.href=URL.createObjectURL(data.slice(0,data.size,'application/octet-stream'));
      a.download=file.name;
      try{a.click()}finally{setTimeout(()=>URL.revokeObjectURL(a.href),30000)}
    }catch{if(!signal.aborted)error.textContent='Download failed. Try again.'}
    finally{button.disabled=false}
  }
  function encode(file){
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onerror=reader.onabort=()=>reject(Error('Cannot read '+file.name));
      reader.onload=()=>resolve({name:file.name,data_base64:reader.result.split(',')[1]});
      reader.readAsDataURL(file);
    });
  }
  function reset(){
    if(!active)return;
    active.events.abort();
    active.foot.classList.remove('chat-compose','cc-drop');
    active.foot.replaceChildren();
    active=null;
  }
  const fresh=()=>({text:'',files:[],target:'',reply:null,request:null,busy:false,error:'',notice:''});
  function draft(key){
    if(!drafts.has(key))drafts.set(key,fresh());
    return drafts.get(key);
  }
  function edited(d){
    d.error=d.notice='';
    d.request=null;
  }
  function prefill(record,mention){
    if(!inScope(record))return;
    const project=projKey(record.project),team=projKey(record.team);
    const key=JSON.stringify([project,team]);
    if(direct()&&(key!==chatKey()||mention&&record.name!==direct()))ui.chat.direct='';
    const d=draft(draftKey(key));
    if(!d.busy){
      if(mention||d.reply?.id!==record.id){
        edited(d);
        d.target='';
        d.reply=mention?null:record;
        if(mention)d.text=(d.text?d.text.trimEnd()+' ':'')+'@'+record.name+' ';
      }
      d.focus=true;
    }
    if(ui.sel.view!=='chat'||chatKey()!==key){
      ui.sel.project=project;ui.sel.team=team;
      setView('chat');
    }else if(active?.key===key&&active.draft===d)active.refresh();
    else if(active?.key===key){reset();renderChat('reset')}
    else mount();
  }
  function mention(name){
    const agent=ui.state?.agents.find(a=>a.name===name);
    if(agent)prefill(agent,true);
  }
  function messageAction(e,signal){
    const button=e.target.closest('.cc-extras button');
    if(!button)return;
    const id=Number(button.closest('.cc-extras').dataset.message);
    const m=ui.chat.msgs.find(m=>m.id===id);
    if(!inScope(m))return;
    if(button.hasAttribute('data-capture'))window.captureTask(id);
    else if(button.hasAttribute('data-reply'))prefill(m,false);
    else if(button.hasAttribute('data-file'))saveFile(m.attachments[Number(button.dataset.file)],button,signal);
  }
  function mount(){
    if(ui.sel.view!=='chat')return;
    const key=chatKey(),foot=byId('mainFoot'),body=byId('mainBody');
    if(active?.key===key&&active.root.isConnected){active.poll();return}
    reset();
    const events=new AbortController(),{signal}=events;
    const on=(node,event,fn)=>node.addEventListener(event,fn,{signal});
    const current=()=>!signal.aborted&&ui.sel.view==='chat'&&chatKey()===key;
    const root=document.createElement('div');
    active={key,events,root,foot,refresh(){},poll(){}};
    foot.classList.add('chat-compose');
    foot.replaceChildren(root);
    on(body,'click',e=>{if(current())messageAction(e,signal)});
    const card=foot.parentElement;
    if(v2())mountRail(card,on,signal);
    const {project,team}=ui.sel;
    const exact=project&&project!=='*'&&team&&team!=='*';
    const d=exact?draft(draftKey(key)):null;
    active.draft=d;
    on(card,'dragover',e=>{
      if(!e.dataTransfer.types.includes('Files'))return;
      e.preventDefault();
      const allow=current()&&d&&!d.busy;
      e.dataTransfer.dropEffect=allow?'copy':'none';
      foot.classList.toggle('cc-drop',!!allow);
    });
    on(card,'dragleave',e=>{if(!card.contains(e.relatedTarget))foot.classList.remove('cc-drop')});
    on(card,'drop',e=>{
      foot.classList.remove('cc-drop');
      if(!e.dataTransfer.files.length)return;
      e.preventDefault();
      if(current()&&d&&!d.busy)addFiles(e.dataTransfer.files);
    });
    if(!exact){
      root.className='cc-guard';
      root.textContent=v2()?'Choose a channel or agent to send a message.':'Select a project and a specific team or No team to send messages.';
      return;
    }
    root.innerHTML='<div class="cc-meta"><span>'+glyph['user-round']+'You</span><span role="status" aria-live="polite"></span><span class="cc-count"></span></div>'+
      '<div class="cc-box"><div class="cc-menu" id="cc-mentions" role="listbox" aria-label="Agents" hidden></div>'+
      '<div class="cc-reply"></div><div class="cc-files"></div>'+
      '<textarea rows="1" enterkeyhint="send" aria-label="Message" aria-autocomplete="list" aria-controls="cc-mentions" placeholder="Write a message or @mention an agent"></textarea>'+
      '<div class="cc-bar"><input type="file" multiple hidden aria-label="Attachments">'+
      '<button type="button" data-attach title="Attach files" aria-label="Attach files">'+clip+'</button>'+
      '<button type="button" data-mention title="Mention agent" aria-label="Mention agent">@</button>'+
      '<label class="cc-target">To<select aria-label="Recipient"></select></label>'+
      '<button type="button" class="cc-send"></button></div></div>'+
      (v2()?'<div class="v2c-info"><span id="v2c-target" data-audience aria-live="polite"></span><span data-file-limit></span></div>':'');
    const find=s=>root.querySelector(s);
    const input=find('textarea'),menu=find('.cc-menu'),picker=find('input'),target=find('select');
    const status=find('[role=status]'),submit=find('.cc-send');
    if(v2()){
      input.setAttribute('aria-describedby','v2c-target');
      find('[data-attach]').title='Attach up to 4 files, 5 MiB in total';
    }
    const roster=()=>ui.state.agents.filter(a=>inScope(a)&&a.name!==human&&(!direct()||direct()===a.name));
    function pin(){
      if(ui.chat.atBottom!==false)body.scrollTop=body.scrollHeight;
    }
    function resize(){
      const top=input.scrollTop;
      input.style.height='auto';
      input.style.height=input.scrollHeight+'px';
      input.scrollTop=top;
      pin();
    }
    function feedback(){
      if(!current())return;
      status.classList.toggle('cc-error',!!d.error);
      status.textContent=d.busy?'Sending...':d.error||d.notice;
      const label=d.busy?'Sending':d.request?'Retry':'Send';
      submit.title=label;
      submit.setAttribute('aria-label',label);
      submit.innerHTML=(d.request&&!d.busy?glyph['refresh-cw']:send)+'<span>'+label+'</span>';
      submit.disabled=d.busy||(!d.text.trim()&&!d.files.length);
      if(v2()){
        const names=new Set(tags(d.text));
        const conflict=direct()&&Array.from(names).some(name=>name!==direct());
        const to=direct()||(d.reply?otherParty(d.reply):d.target);
        if(to)names.add(to);
        const audience=find('[data-audience]');
        const label=conflict?'Remove other mentions or open the team channel.':
          to==='*'?'To all agents in '+channelName(team):names.size?'To '+Array.from(names,n=>'@'+n).join(', '):'Choose an agent or type @';
        if(audience.textContent!==label)audience.textContent=label;
        audience.classList.toggle('v2c-warning',!!conflict);
        if(conflict)submit.disabled=true;
        find('[data-file-limit]').textContent=d.files.length
          ? d.files.length+' of 4 files · '+size(d.files.reduce((total,f)=>total+f.size,0))+' of 5 MiB · Shared when sent'
          : 'Up to 4 files · 5 MiB total';
        find('[data-attach]').disabled=d.busy||d.files.length>=4;
        input.placeholder=d.reply?'Reply to @'+otherParty(d.reply):to==='*'?'Message the whole team':to?'Message @'+to:'Write a message or type @ to choose an agent';
      }
    }
    function syncRoster(){
      const names=roster().map(a=>a.name).sort();
      const other=direct()||(d.reply&&otherParty(d.reply));
      const rows=other?[['','@'+other]]:[['',v2()?'@mentions':'Mentions'],...names.map(n=>[n,'@'+n]),['*',v2()?'All agents':'Everyone']];
      if(d.target&&d.target!=='*'&&!names.includes(d.target))rows.push([d.target,'@'+d.target+' (unavailable)']);
      options(target,rows,d.target);
      target.classList.toggle('cc-broadcast',d.target==='*');
      target.disabled=d.busy||!!d.reply||!!direct();
      return other;
    }
    function refresh(){
      if(!current())return;
      const other=syncRoster();
      input.readOnly=d.busy;
      if(input.value!==d.text)input.value=d.text;
      find('.cc-reply').innerHTML=d.reply?reply+'<span>Reply to <bdi>@'+esc(other)+'</bdi> &middot; '+esc(d.reply.content_preview.slice(0,120))+'</span>'+
        '<button type="button" title="Cancel reply" aria-label="Cancel reply" data-cancel>'+glyph.x+'</button>':'';
      find('.cc-files').innerHTML=d.files.map((f,i)=>'<span class="cc-chip">'+
        (v2()&&previewable(f)?'<button type="button" data-preview="'+i+'" title="Preview file">'+glyph['file-text']+fileLabel(f)+' Preview</button>':glyph['file-text']+fileLabel(f))+
        '<button type="button" data-remove="'+i+'" title="Remove '+esc(f.name)+'" aria-label="Remove '+esc(f.name)+'">'+glyph.x+'</button></span>').join('');
      for(const button of root.querySelectorAll('button:not(.cc-send)'))button.disabled=d.busy;
      feedback();
      resize();
      if(d.focus){
        d.focus=false;
        closeMenu();
        input.focus();
        input.setSelectionRange(d.text.length,d.text.length);
      }
    }
    let choices=[],index=0,start=0;
    function closeMenu(){
      choices=[];
      menu.hidden=true;
      input.removeAttribute('aria-activedescendant');
    }
    function highlight(next){
      index=(next+choices.length)%choices.length;
      Array.from(menu.children).forEach((node,i)=>node.setAttribute('aria-selected',String(i===index)));
      const selected=menu.children[index];
      input.setAttribute('aria-activedescendant',selected.id);
      selected.scrollIntoView({block:'nearest'});
    }
    function suggest(){
      const pos=input.selectionStart;
      const match=/(?:^|[\s([{,])@([\w.-]*)$/.exec(input.value.slice(0,pos));
      if(!match||input.selectionEnd!==pos||d.busy)return closeMenu();
      start=pos-match[1].length-1;
      const needle=match[1].toLowerCase();
      choices=roster().filter(a=>a.name.toLowerCase().includes(needle))
        .sort((a,b)=>Number(b.name.toLowerCase().startsWith(needle))-Number(a.name.toLowerCase().startsWith(needle))||a.name.localeCompare(b.name));
      if(!choices.length)return closeMenu();
      menu.innerHTML=choices.map((a,i)=>'<button type="button" tabindex="-1" role="option" id="cc-opt-'+i+'" data-option="'+i+'">'+agentBadge(a.name)+'<bdi>@'+esc(a.name)+'</bdi><small>'+esc(a.presence)+'</small></button>').join('');
      menu.hidden=false;
      highlight(0);
    }
    function change(){
      d.text=input.value;
      edited(d);
      feedback();
      resize();
    }
    function complete(i){
      if(!choices[i])return;
      const end=input.selectionEnd+input.value.slice(input.selectionEnd).match(/^[\w.-]* ?/)[0].length;
      input.setRangeText('@'+choices[i].name+' ',start,end,'end');
      closeMenu();
      input.focus();
      change();
    }
    on(input,'input',e=>{change();if(!e.isComposing)suggest()});
    on(input,'click',suggest);
    on(input,'blur',closeMenu);
    on(menu,'mousedown',e=>e.preventDefault());
    on(input,'keydown',e=>{
      if(e.isComposing||e.keyCode===229||d.busy)return;
      if(choices.length&&!e.shiftKey&&!e.ctrlKey&&!e.metaKey){
        if(['ArrowDown','ArrowUp','Escape','Tab','Enter'].includes(e.key)){
          e.preventDefault();e.stopPropagation();
          if(e.key==='Escape')closeMenu();
          else if(e.key==='Tab'||e.key==='Enter')complete(index);
          else highlight(index+(e.key==='ArrowDown'?1:-1));
          return;
        }
        closeMenu();
      }
      if(e.key==='Enter'&&!e.shiftKey&&!e.altKey){
        e.preventDefault();
        if(!e.repeat&&!submit.disabled)post();
      }
    });
    function addFiles(list){
      if(!list.length)return;
      const files=d.files.concat(Array.from(list));
      if(files.length>4)d.error='Up to 4 files per message.';
      else if(files.some(f=>!f.size))d.error='Empty files cannot be attached.';
      else if(files.reduce((sum,f)=>sum+f.size,0)>5242880)d.error='Attachments exceed 5 MiB total.';
      else{
        edited(d);
        d.files=files;
        refresh();
        input.focus();
        return;
      }
      feedback();
    }
    on(picker,'change',()=>{
      if(current()&&!d.busy)addFiles(picker.files);
      picker.value='';
    });
    on(root,'paste',e=>{
      if(!e.clipboardData?.files.length)return;
      e.preventDefault();
      if(current()&&!d.busy)addFiles(e.clipboardData.files);
    });
    on(target,'focus',syncRoster);
    on(target,'change',()=>{
      if(!current()||d.busy)return;
      edited(d);
      d.target=target.value;
      refresh();
      input.focus();
    });
    on(root,'click',e=>{
      const button=e.target.closest('button');
      if(!button||!current()||d.busy)return;
      const data=button.dataset;
      if('option' in data)return complete(Number(data.option));
      if(button===submit)return post();
      if('attach' in data)return picker.click();
      if('preview' in data)return previewDraft(d.files[Number(data.preview)]);
      if('mention' in data){
        input.focus();
        const before=input.value.slice(0,input.selectionStart);
        const prefix=before&&!/\s$/.test(before)?' @':'@';
        const suffix=/^[\w.-]/.test(input.value.slice(input.selectionEnd))?' ':'';
        input.setRangeText(prefix+suffix,input.selectionStart,input.selectionEnd,'end');
        const caret=before.length+prefix.length;
        input.setSelectionRange(caret,caret);
        change();suggest();return;
      }
      if('cancel' in data)d.reply=null;
      else if('remove' in data)d.files.splice(Number(data.remove),1);
      else return;
      edited(d);
      refresh();
      input.focus();
    });
    async function post(){
      if(!current()||d.busy||submit.disabled)return;
      closeMenu();
      const to=direct()||d.target;
      if(direct()&&tags(d.text).some(n=>n!==direct())){
        d.error='Open the team channel to include other agents.';
        feedback();
        return;
      }
      if(!to&&!d.reply&&!/(?:^|[\s([{,])@[\w.-]+/.test(d.text)){
        d.error='Choose a recipient or @mention an agent.';
        feedback();
        target.focus();
        return;
      }
      d.busy=true;
      d.error='';
      refresh();
      try{
        // Keep the exact encoded body for retries, even after a route change.
        if(!d.request){
          const payload={project:project==='__null__'?null:project,team:team==='__null__'?null:team,
            request_id:crypto.randomUUID(),content:d.text};
          if(to==='*')payload.broadcast=true;
          else if(to&&!d.reply)payload.to=[to];
          if(d.reply)payload.reply_to=d.reply.id;
          if(d.files.length)payload.attachments=await Promise.all(d.files.map(encode));
          d.request=payload;
        }
        const {messages}=await humanPost('send',d.request);
        Object.assign(d,fresh());
        d.notice=messages.length===1?'Sent to @'+messages[0].to_agent:'Sent to '+messages.length+' agents';
      }catch(error){
        d.error=error.message||'Message could not be sent.';
      }finally{
        d.busy=false;
        if(active?.draft===d&&chatKey()===key){
          if(!d.error)ui.chat.atBottom=true;
          active.refresh();
          if(!d.error)tick();
        }
      }
    }
    function count(){
      const n=body.querySelectorAll('.cc-extras').length,hidden=ui.chat.msgs.length-n;
      find('.cc-count').textContent=n+(ui.chat.hasMore?'+':'')+(n===1?' message':' messages')+(hidden?' ('+hidden+' hidden)':'');
    }
    active.poll=()=>{count();if(document.activeElement!==target)syncRoster()};
    active.refresh=refresh;
    count();
    refresh();
  }
  return {mount,reset,extras,mention,v2,conversationBar,matches,format,direct,replyTo:m=>prefill(m,false)};
})();
function mountComposer(){localComposer.mount()}
function resetComposer(){localComposer.reset()}
function chatExtras(m){return localComposer.extras(m)}
function mentionFromRoster(name){localComposer.mention(name)}
`;
