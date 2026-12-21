export const workspaceCss = `
:root {
 color-scheme:dark;
 --bg:#0b1016;--panel:#111820;--panel-2:#171f29;--panel-3:#212c38;
 --line:#293340;--line-soft:#202934;--text:#edf3fa;--muted:#a3b1c2;--soft:#91a1b4;
 --accent:#43ddc3;--blue:#81b8ff;--purple:#bea4fb;--amber:#f7c776;--red:#ff8b92;--green:#75dfa4;
 --tint:color-mix(in srgb,var(--accent) 11%,transparent);
 --mono:ui-monospace,SFMono-Regular,Menlo,monospace;
 --rail:224px;--bar:56px;--gutter:24px;
 font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
}
@media(prefers-color-scheme:light){
 :root{color-scheme:light;--bg:#fff;--panel:#f6f8fa;--panel-2:#eaf0f4;--panel-3:#dfe8ef;
 --line:#d4dde5;--line-soft:#e5ebf0;--text:#16202b;--muted:#506074;--soft:#607085;
 --accent:#007564;--blue:#1962af;--purple:#6946b5;--amber:#955700;--red:#ba303f;--green:#167046}
}
*{box-sizing:border-box;letter-spacing:0;scrollbar-color:var(--line) transparent;scrollbar-width:thin}
body{margin:0;background:var(--bg);color:var(--text);height:100dvh;overflow:hidden}
[hidden],.chat-foot:empty,.chat-head:empty{display:none!important}
button,select,input{font:inherit;color:inherit}
button{background:none;padding:0;border:none;cursor:pointer;text-align:left}
button,a{touch-action:manipulation}
button:focus-visible,a:focus-visible,select:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
svg{flex:none}
.top,.brand,.scope-bar,.picker,#cmdkBtn,.sync,.viewitem,.sync button,#plan-menu,.primary,.all-clear,.shortcut,.summary-group header,.summary-group header button{display:flex;align-items:center}
.top{height:var(--bar);border-bottom:1px solid var(--line);padding-right:22px;gap:20px;background:var(--bg)}
.brand{width:var(--rail);height:100%;flex:none;background:var(--panel);border-right:1px solid var(--line);padding-left:19px;gap:9px}
.brand h1{font-size:17px;font-weight:720}
.brand span{font-size:11px;color:var(--muted);border:1px solid var(--line);border-radius:5px;padding:1px 6px}
.scope-bar{gap:8px;min-width:0;flex:1}
.picker{position:relative;min-width:0;border-radius:6px;color:var(--muted)}
.picker:hover,#cmdkBtn:hover,.sync button:hover,.shortcut:hover{background:var(--panel-2);color:var(--text)}
.picker svg{position:absolute;pointer-events:none;left:9px}
.picker svg:last-child{left:auto;right:7px}
.picker select{appearance:none;min-width:0;max-width:260px;border:none;background:transparent;color:var(--text);cursor:pointer;padding:8px 28px 8px 32px;font-weight:600;text-overflow:ellipsis;border-radius:6px}
.picker.team select{padding-left:26px;font-weight:500;color:var(--muted)}
.picker option{background:var(--panel);color:var(--text)}
.slash{color:var(--soft);opacity:.6}
#cmdkBtn{gap:10px;background:var(--panel);color:var(--muted);border:1px solid var(--line);border-radius:7px;height:36px;padding:0 9px 0 12px;font-size:13px;width:clamp(185px,23%,350px)}
kbd{margin-left:auto;font:12px system-ui;color:var(--soft);border:1px solid var(--line);padding:0 5px;border-radius:4px}
.shell{display:grid;grid-template-columns:var(--rail) minmax(0,1fr);height:calc(100dvh - var(--bar));grid-template-rows:minmax(0,1fr)}
.sidebar{display:flex;flex-direction:column;min-height:0;background:var(--panel);border-right:1px solid var(--line)}
.navlist{padding:12px 10px;overflow:auto;overscroll-behavior:contain;flex:1;scroll-padding-block:10px}
.viewitem{color:var(--muted);width:100%;text-decoration:none;border-radius:6px;gap:10px;font-size:13.5px;font-weight:500;padding:6px 11px;min-height:34px;margin-bottom:1px}
.viewitem svg{color:var(--soft)}
.viewitem:hover{color:var(--text);background:var(--panel-2)}
.viewitem.active{font-weight:620;background:var(--tint);color:var(--accent);box-shadow:inset 3px 0 var(--accent)}
.viewitem:is(.active,:hover) svg{color:inherit}
.viewitem .c{margin-left:auto;font-size:12px;font-variant-numeric:tabular-nums}
#vc-attention:not(:empty){color:var(--amber);background:color-mix(in srgb,var(--amber) 12%,transparent);border-radius:5px;padding:1px 6px}
.s-grp{font-size:12px;color:var(--soft);font-weight:600;margin:12px 0 4px;padding:9px 10px 0;border-top:1px solid var(--line)}
.sync{color:var(--soft);border-top:1px solid var(--line);padding:5px 12px 5px 21px;gap:9px;font-size:12px;font-variant-numeric:tabular-nums}
.sync i{width:7px;height:7px;border-radius:50%;background:var(--green)}.sync.failed i{background:var(--red)}
.sync button{margin-left:auto;width:34px;height:34px;justify-content:center;border-radius:6px}
#plan-menu{display:none}
#embedded iframe,#embedded,#plan-panel,.center,.chat-card{width:100%;height:100%;border:none;min-height:0;min-width:0}
#embedded iframe{display:block}
.chat-card{display:flex;flex-direction:column}
.chat-head{padding:12px var(--gutter);min-height:60px;gap:10px;flex-wrap:wrap}
.chat-head :is(h2,.vt,.ttl){font-size:19px;line-height:1.35;font-weight:670;overflow-wrap:anywhere}
.chat-head .vsub,.view-head .vsub{font-size:13px;font-weight:450;color:var(--muted)}
.view-head,.chat-head .meta,.chat-head .ttl{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
.chat-foot{padding:10px var(--gutter)}
.chat-foot .count,.chat-foot .readonly,.tm,.tts{font:12px system-ui}
.primary{font-size:13px;color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 35%,transparent);background:var(--tint);border-radius:6px;gap:8px;padding:7px 12px;font-weight:600;white-space:nowrap}
.primary:hover{border-color:var(--accent)}
.scroller{min-height:0;overflow:auto;scrollbar-gutter:stable}
body[data-view=overview] .scroller{padding:0;scrollbar-gutter:auto}
body[data-view=overview] .chat-head{width:100%;max-width:1510px;margin-inline:auto}
.overview{padding:0 var(--gutter) 28px;max-width:1510px;margin:auto}
.scores{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));padding:16px 0;border-bottom:1px solid var(--line)}
.scores button{padding:0 0 0 24px;border-left:1px solid var(--line);color:var(--muted);font-size:13px}
.scores button:hover{color:var(--accent)}
.scores button:first-child{border:0;padding:0}
.scores strong{font-size:27px;display:block;color:var(--text);font-weight:620;line-height:1.3;font-variant-numeric:tabular-nums}
.scores .teal,.teal,.line-state.Doing,.line-state.Assigned{color:var(--accent)}
.scores .amber,.amber,.line-state.Review,.reason{color:var(--amber)}
.overview-cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(235px,30%);gap:32px}
.overview-cols>*{min-width:0}
.overview-cols aside{border-left:1px solid var(--line-soft);padding-left:26px}
.summary-group{padding-top:25px}
.summary-group header{justify-content:space-between;margin-bottom:9px;gap:8px}
.summary-group h3{font-size:15px;font-weight:650}
.summary-group header button{font-size:12px;color:var(--muted);gap:3px;min-height:30px;text-align:right}
.summary-group header button:hover{color:var(--accent)}
.summary-group header svg{width:14px}
.issue,.work-line,.recent,.roster{width:100%;display:grid;align-items:center;gap:11px;border-bottom:1px solid var(--line-soft);padding:13px 5px;font-size:13.5px}
.issue:hover,.work-line:hover,.recent:hover,.roster:hover,.grp:hover{background:var(--panel)}
.issue strong,.work-line strong,.recent strong,.roster strong{font-weight:570;overflow-wrap:anywhere}
.issue small,.recent small,.note small,.roster small{display:block;color:var(--muted);font-size:12.5px;margin-top:2px}
.issue{grid-template-columns:auto minmax(0,1fr) auto}
.issue svg,.recent time,.line-owner,.num,.note small{color:var(--soft);font-size:12px}
.reason{padding:3px 7px;font-size:11px;font-weight:600;border-radius:5px;text-transform:capitalize;background:color-mix(in srgb,currentColor 10%,transparent)}
.blocked .reason,.line-state.Blocked{color:var(--red)}
.review .reason{color:var(--purple)}
.line-state{display:flex;color:var(--soft)}
.work-line{grid-template-columns:17px auto minmax(0,1fr) auto 64px}
.work-line small{color:var(--muted);text-align:right}
.line-owner,.roster strong,.recent strong,.recent .to,.work-line strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.line-owner{max-width:120px}
.recent,.roster{grid-template-columns:auto minmax(0,1fr) auto}
.recent strong,.recent .to{display:inline-block;max-width:100%;vertical-align:middle}
.recent .to{font-size:12px;color:var(--soft);margin-left:4px}
.recent small{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
.roster{border:none;padding:8px 4px}
.roster .teal{color:var(--accent)}
.agent-icon{display:grid;place-items:center;width:32px;height:32px;font-weight:650;font-size:12px;border-radius:8px;color:light-dark(hsl(var(--h) 50% 31%),hsl(var(--h) 68% 78%));background:light-dark(hsl(var(--h) 42% 92%),hsl(var(--h) 28% 22%))}
.note{padding:10px 0;color:var(--muted);overflow-wrap:anywhere}
.all-clear,.quiet{gap:8px;padding:12px 0;color:var(--muted);font-size:13px}
.all-clear svg{color:var(--green)}
.shortcut{padding:9px 6px;gap:9px;color:var(--muted);font-size:13px;width:100%;border-radius:5px}
.shortcut svg:last-child{margin-left:auto}
.attention-list{padding:0 var(--gutter);overflow-wrap:anywhere}
.attention-list .reason{width:76px;text-align:center}
.trends{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px;border-bottom:1px solid var(--line);padding:16px var(--gutter)}
.trends div{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:4px 16px}
.trends span{grid-column:1/-1;color:var(--muted);font-size:12px}
.trends strong{font-size:21px;font-variant-numeric:tabular-nums}
.trends svg{width:100%;height:32px;color:var(--accent);overflow:visible}
.trends div:first-child svg{color:var(--blue)}.trends div:last-child svg{color:var(--purple)}

.grp{grid-template-columns:36px minmax(0,1fr);padding:10px var(--gutter) 5px}
.grp .head{flex-wrap:wrap;gap:5px 9px}
.grp .nm{font-size:14px}.grp .tm,.grp .role{font-size:12px}
.grp .bub{background:none;color:var(--text);border:none;padding:0;max-width:min(100%,85ch);font-size:14px;line-height:1.55}
.grp .bub .id{font-size:11px;font-family:inherit}
.recipient{color:var(--muted);font-size:13px}
.grp .bub .task-chip,.grp .bub .kpill{display:inline-block;font:12px system-ui;margin-top:5px;border-radius:5px}
.grp .bub .task-chip{margin-left:0}
.board-tools,.board-modes,.board-modes button{display:flex;align-items:center}
.board-tools{gap:10px}
.board-modes{border-radius:6px;padding:2px;background:var(--panel);border:1px solid var(--line)}
.board-modes button{justify-content:center;width:34px;height:29px;border-radius:4px;color:var(--muted)}
.board-modes button[aria-pressed=true]{background:var(--panel-3);color:var(--text)}
.board.list{display:block;height:auto;min-height:0;overflow:visible}
.board.list .bcol{height:auto;padding:0;background:none;border:none;margin:0 0 22px}
.board.list .bbody{overflow:visible}
.board.list .tcard{display:grid;align-items:center;grid-template-columns:42px minmax(0,1fr) minmax(95px,22%);gap:8px 12px;box-shadow:none;padding:12px 0;border:none;border-top:1px solid var(--line);border-radius:0;transform:none}
.board.list .tcard:hover{background:var(--panel)}
.board.list .tcard .trow:last-child{grid-column:2/-1}
.board.list .tcard :is(.ttitle,.tid,.trow){margin:0}
.board.list .tcard .mtag{display:none}
.board.list .trow:not(:has(.flag)):last-child{display:none}
.board .tcard .trow{overflow-wrap:anywhere}
.kind-row:has(.kpill.msg:only-child){display:none}
.grp .ava,.person .pava2{border-radius:8px}
.bub .bub-text code,.bub .quote{background:var(--panel-2);color:var(--text)}
.people,.tlfeed{padding:14px var(--gutter)}
.pgroup h4,.bcol .bname,.dsec{letter-spacing:0;text-transform:none;font-size:13px}
.pgroup{margin-bottom:24px}
.person{grid-template-columns:34px minmax(0,1fr) auto;padding:14px 0}
.person .pn{font-size:14px}.person .pm{font-size:12px}
.person .pn,.person .pm,.tlitem,.grp,.drawer-panel,.drawer-panel dd,.tcard,.issue{overflow-wrap:anywhere}
.tlitem .tx,.dmsg-b,.dec,.tcard .ttitle,.tcard .owner{color:var(--text);font-size:14px}
.tlitem .tts,.tlitem .tx .src{font-size:12px;letter-spacing:0;text-transform:none}
.board{grid-auto-columns:minmax(226px,1fr);padding:12px var(--gutter)}
.board .bcol{border-radius:8px;background:var(--panel);padding:10px;border:1px solid var(--line-soft);opacity:1}
.board .tcard{display:block;width:100%;background:var(--bg);border:1px solid var(--line);border-radius:7px}
.tcard .trow{flex-wrap:wrap}.tcard .owner{font-size:12px}
.promptbtn,.chip-toggle,.dangerbtn{font:12px system-ui;border-radius:6px;padding:7px 10px}
.pal-panel{border-radius:8px}.pal-row .ph{max-width:35%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pal-row{width:100%}
.tcard .agent-icon{width:20px;height:20px;border-radius:5px;font-size:10px;flex:none}
.tcard .tid,.tcard .ttitle{display:block}
.tcard .owner{min-width:0;overflow-wrap:anywhere}
.pal-row .pk{letter-spacing:0;font-size:11px;border-radius:5px;text-transform:none}
.dk-head{padding-top:25px}.dk-title{margin-top:15px}
@media(min-width:821px) and (max-height:850px){
 .navlist{padding-block:8px}
 .viewitem{padding-block:4px;min-height:30px}
 .s-grp{padding-top:6px;margin-block:7px 3px}
}
@media(max-width:1080px){
 :root{--rail:207px;--gutter:20px}
 .brand{padding-left:12px}.navlist{padding-inline:8px}
 .viewitem{gap:8px;font-size:13px;padding-inline:9px}
 .overview-cols{gap:16px}.overview-cols aside{padding-left:14px}
 .work-line{grid-template-columns:17px auto minmax(0,1fr) 65px;row-gap:4px}
 .work-line .line-owner{grid-column:3 / -1;grid-row:2;max-width:100%}
 .work-line small{grid-column:4;grid-row:1}
 .person .pacts{flex-wrap:wrap;max-width:185px}
}
@media(max-width:920px){
 .overview-cols{grid-template-columns:minmax(0,1fr)}.overview-cols aside{border:0;padding:0}
}
@media(max-width:820px){
 :root{--bar:56px;--gutter:16px}
 .top,body:has(.people) .top{padding:0 9px;gap:4px}
 .brand,.slash,#cmdkBtn span,#cmdkBtn kbd,.picker.project svg:first-child{display:none}
 #plan-menu,#cmdkBtn{width:40px;height:40px;border:none;background:none;justify-content:center;flex:none;padding:0;display:flex}
 .scope-bar{gap:2px}.picker.project select{padding-left:6px}.picker.team select{padding-left:21px}
 .picker.team svg:first-child{left:3px}
 .picker select{font-size:14px;width:100%;max-width:none;padding-right:22px;min-height:40px}
 .picker.project{flex:1.2}.picker.team{flex:1;border-left:1px solid var(--line);border-radius:0}
 body .shell,body:has(.people) .shell,body.context-view .shell{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
 body .sidebar,body:has(.people) .sidebar{display:none;position:fixed;inset:var(--bar) auto 0 0;max-height:none;width:min(290px,85%);z-index:30;box-shadow:0 8px 24px #0003}
 body.menu-open .sidebar{display:flex}
 body.menu-open .shell::before{content:"";position:fixed;inset:var(--bar) 0 0;background:#03070e66;z-index:29}
 .viewitem{min-height:42px;padding-inline:15px;font-size:14px;gap:12px}
 .sync button{height:40px;width:40px}
 .chat-head :is(.vt,.ttl,h2){font-size:17px}
 .scores button{font-size:12px;padding-left:12px}
 .person{grid-template-columns:34px minmax(0,1fr)}
 .person .pacts{grid-column:2;justify-content:flex-start;max-width:none}
 .chat-head .members{max-width:130px;overflow:hidden;padding-left:6px}
}
@media(max-width:530px){
 .attention-list .issue{grid-template-columns:minmax(0,1fr) auto;gap:6px}
 .attention-list .reason{width:auto;justify-self:start}
 .attention-list .issue svg{grid-column:2;grid-row:1/3}
 .attention-list .issue>span:nth-child(2){grid-column:1}
 .trends{gap:10px}.trends div{display:flex;align-items:start;flex-direction:column;justify-content:space-between}.trends span{min-height:36px}
 .board.list .tcard{grid-template-columns:36px minmax(0,1fr)}
 .board.list .tcard .trow{grid-column:2}
 .scores{grid-template-columns:1fr 1fr;gap:14px;padding:16px 0}
 .scores button:nth-child(odd){padding:0;border:0}
 .scores strong{font-size:23px}
 .chat-head{min-height:58px;padding:12px var(--gutter)}
 .chat-head .vt{flex-wrap:wrap;gap:4px}
 .summary-group{padding-top:15px}
 .work-line strong{white-space:normal}
 .grp{grid-template-columns:29px minmax(0,1fr);padding-inline:12px;gap:8px}
 .grp .ava{width:28px;height:28px}
 .grp .bub{font-size:14px}
 .board{grid-auto-columns:min(82%,285px);scroll-snap-type:x proximity}
 .bcol{scroll-snap-align:center}
 .primary{padding:6px 8px;font-size:12px}
 .chat-head .meta{gap:5px}
 .pal-panel{top:8vh}.pal-panel input{font-size:16px}
}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation:none!important;transition:none!important}}
`;
