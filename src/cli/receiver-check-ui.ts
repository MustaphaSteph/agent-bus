export const receiverCheckDialog = `<dialog id="receiverCheckDialog" aria-labelledby="receiverCheckHeading">
  <header><h2 id="receiverCheckHeading">Receiving path diagnostic</h2><button type="button" data-receiver-close>Close</button></header>
  <div data-receiver-body></div></dialog>`;

export const receiverCheckCss = `
#receiverCheckDialog{width:min(520px,calc(100vw - 24px));max-height:calc(100dvh - 24px);padding:18px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);overflow:auto}
#receiverCheckDialog::backdrop{background:#0009}#receiverCheckDialog header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
#receiverCheckDialog h2{font-size:17px}#receiverCheckDialog p{margin:10px 0;line-height:1.5;font-size:13px;overflow-wrap:anywhere}
#receiverCheckDialog :is(button,select,input){font:inherit;letter-spacing:0}#receiverCheckDialog :is(button,select,input[type=number]){background:var(--panel-2);color:var(--text);border:1px solid var(--line);padding:8px;border-radius:5px}
#receiverCheckDialog button{cursor:pointer}#receiverCheckDialog button:disabled{opacity:.5;cursor:default}
#receiverCheckDialog label{display:block;margin:12px 0;font-size:13px;line-height:1.5}#receiverCheckDialog select{display:block;margin-top:5px;width:100%}
#receiverCheckDialog input[type=number]{width:90px;margin-left:8px}#receiverCheckDialog input[type=checkbox]{margin-right:8px}
#receiverCheckDialog dl{display:grid;grid-template-columns:120px minmax(0,1fr);gap:8px;font-size:12px;margin:14px 0}
#receiverCheckDialog dt{color:var(--muted)}#receiverCheckDialog dd{margin:0;overflow-wrap:anywhere}#receiverCheckDialog [role=alert]{color:var(--red)}
.receiver-check-button{background:transparent;border:1px solid var(--line);border-radius:5px;padding:5px 8px;color:var(--text);font-size:11px;cursor:pointer}
.receiver-check-state{font-weight:650;text-transform:capitalize}#receiverCheckDialog .receiver-check-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
@media(max-width:1000px){body:has(.people) .kpis{display:none}body:has(.people) .brand{width:auto}body:has(.people) .tr{min-width:0}}
@media(max-width:600px){body:has(.people) .shell{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}body:has(.people) .sidebar{max-height:100px;overflow:auto}body:has(.people) .right{display:none}body:has(.people) .metrics-strip,body:has(.people) .kpis{display:none}body:has(.people) .center{min-width:0;padding:6px}.person{grid-template-columns:34px minmax(0,1fr)}.person .pacts{grid-column:2;justify-content:flex-start;flex-wrap:wrap}.person .pn,.person .pm{overflow-wrap:anywhere}.people{padding:8px}#receiverCheckDialog dl{grid-template-columns:100px minmax(0,1fr)}}
@media(max-width:600px){body:has(.people) .top{padding:0 8px;gap:8px}body:has(.people) .brand{width:auto;flex:none;gap:6px}body:has(.people) .brand h1{font-size:14px;white-space:nowrap}body:has(.people) .brand .ey,body:has(.people) .clock{display:none}body:has(.people) .tr{min-width:0;gap:6px}body:has(.people) .cmdk{max-width:120px}body:has(.people) .view-head{flex-wrap:wrap;gap:6px}}
`;

export function receiverCheckClientJs() { return String.raw`
var receiverDiagnostics={active:null,sequence:0};
function receiverSelection(){return JSON.stringify([ui.sel.project,ui.sel.team,ui.sel.view]);}
function receiverVisible(a){return ui.sel.view==='people' && (ui.sel.project==='*'||ui.sel.project===a.project) &&
  (!ui.sel.team||(ui.sel.team==='__null__'?a.team===null:ui.sel.team===a.team));}
function receiverScope(a){var s={agent:a.name,project:a.project};if(a.team!==null)s.team=a.team;if(a.area!==null)s.area=a.area;return s;}
function receiverKey(s){return 'agent-bus:receiver-check:'+JSON.stringify([s.agent,s.project,s.team||null,s.area||null]);}
function receiverIdentity(a){return a?JSON.stringify([a.name,a.project,a.team,a.area,a.session_id,a.paused,a.removed_at,a.registered_at]):null;}
function receiverSafeId(v){return Number.isSafeInteger(v)&&v>0;}
function receiverForm(r,d){
  var object=function(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);};
  var literal=function(v){return typeof v==='string'&&v.length>0&&v.length<=128&&v===v.trim()&&v!=='*'&&!/[\p{Cc}\p{Cf}\u2028\u2029\uD800-\uDFFF]/u.test(v);};
  var i=r&&r.input;
  if(!object(r)||Object.keys(r).some(function(k){return ['input','write_token'].indexOf(k)<0;})||
    typeof r.write_token!=='string'||!/^[0-9a-f]{64}$/.test(r.write_token)||!object(i)||
    Object.keys(i).some(function(k){return ['agent','project','team','area','target_generation','request_id'].indexOf(k)<0;})||
    typeof i.agent!=='string'||!/^[A-Za-z0-9_.-]{1,64}$/.test(i.agent)||!literal(i.project)||
    (Object.hasOwn(i,'team')&&!literal(i.team))||(Object.hasOwn(i,'area')&&!literal(i.area))||
    i.agent!==d.scope.agent||i.project!==d.scope.project||i.team!==d.scope.team||i.area!==d.scope.area||
    !receiverSafeId(i.target_generation)||typeof i.request_id!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(i.request_id))throw new Error('Invalid diagnostic form response');
  return {input:i,write_token:r.write_token};
}
function receiverSaved(scope){try{var saved=JSON.parse(sessionStorage.getItem(receiverKey(scope))||'null'),b=saved&&saved.body;
  if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(function(k){return ['agent','project','team','area','target_generation','request_id','receiving_mode','ttl_s','allow_model_turn'].indexOf(k)<0;})||
    b.agent!==scope.agent||b.project!==scope.project||(b.team||null)!==(scope.team||null)||(b.area||null)!==(scope.area||null)||
    !receiverSafeId(b.target_generation)||typeof b.request_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.request_id)||
    ['codex-listen','claude-channel'].indexOf(b.receiving_mode)<0||!Number.isInteger(b.ttl_s)||b.ttl_s<10||b.ttl_s>300||b.allow_model_turn!==true)return null;
  return {body:b,check_id:receiverSafeId(saved.check_id)?saved.check_id:null};}catch(e){return null;}}
function receiverSave(d,onlySame){try{var key=receiverKey(d.scope),saved=receiverSaved(d.scope);if(onlySame&&saved&&saved.body.request_id!==d.body.request_id)return;sessionStorage.setItem(key,JSON.stringify({body:d.body,check_id:d.result?d.result.check_id:d.checkId||null}));}catch(e){}}
function receiverView(r,d){
  var time=function(v){return Number.isSafeInteger(v)&&v>=0&&v<=8640000000000000;};
  if(!r||Array.isArray(r)||!receiverSafeId(r.check_id)||!receiverSafeId(r.message_id)||(d.checkId!=null&&r.check_id!==d.checkId)||
    (r.reply_id!==null&&(!receiverSafeId(r.reply_id)||r.reply_id===r.message_id))||
    r.agent!==d.scope.agent||r.project!==d.scope.project||r.team!==(d.scope.team||null)||r.area!==(d.scope.area||null)||r.by_agent!=='operator:local-ui'||
    r.proof_kind!=='native_reply_and_ack'||!d.body||r.requested_receiving_mode!==d.body.receiving_mode||
    ['codex-listen','claude-channel'].indexOf(r.requested_receiving_mode)<0||
    ['queued','replied','passed','failed','expired','stale'].indexOf(r.state)<0||typeof r.binding_current!=='boolean'||
    !time(r.started_at)||!time(r.expires_at)||r.expires_at<r.started_at||
    (r.replied_at!==null&&!time(r.replied_at))||(r.acknowledged_at!==null&&!time(r.acknowledged_at)))throw new Error('Invalid diagnostic response');
  var replied=r.reply_id!==null,acked=r.acknowledged_at!==null;
  if(replied!==(r.replied_at!==null)||(replied&&r.replied_at<r.started_at)||
    (acked&&(!replied||r.acknowledged_at<r.replied_at)))throw new Error('Invalid diagnostic response');
  var timely=replied&&acked&&r.replied_at<=r.expires_at&&r.acknowledged_at<=r.expires_at;
  var reason={queued:null,replied:null,passed:null,failed:'reply_mismatch',expired:'proof_expired',stale:'binding_changed'};
  if(r.reason!==reason[r.state]||r.binding_current!==(r.state!=='stale')||
    (r.state==='passed'&&!timely)||(r.state==='queued'&&(replied||acked))||
    (r.state==='replied'&&(!replied||acked||r.replied_at>r.expires_at))||
    (r.state==='failed'&&!replied)||(r.state==='expired'&&timely))throw new Error('Invalid diagnostic response');
  return r;
}
function receiverClose(){receiverDiagnostics.sequence++;receiverDiagnostics.active=null;var dialog=document.getElementById('receiverCheckDialog');if(dialog.open)dialog.close();dialog.querySelector('[data-receiver-body]').replaceChildren();}
function receiverCurrent(d,n){return receiverDiagnostics.active===d && receiverDiagnostics.sequence===n && d.selection===receiverSelection() && document.getElementById('receiverCheckDialog').open;}
function receiverRequest(path,body,token){return fetch('/api/receiver-check/'+path,{method:body?'POST':'GET',headers:body?{'content-type':'application/json','x-agent-bus-ui':token}:{'x-agent-bus-ui':'read'},body:body?JSON.stringify(body):undefined,cache:'no-store'}).then(function(r){return r.json().then(function(v){if(!r.ok||v.error){var error=new Error(v.error?v.error.message:'Diagnostic unavailable');error.status=r.status;throw error;}return v;});});}
function receiverTime(at){if(at===null||at===undefined)return 'Not recorded';var date=new Date(at);return Number.isFinite(date.getTime())?date.toLocaleString():'Unknown';}
function receiverPaint(d){
  if(receiverDiagnostics.active!==d)return;
  var box=document.getElementById('receiverCheckDialog').querySelector('[data-receiver-body]');
  var heading='<p><strong>'+esc(d.scope.agent)+'</strong><br>'+esc(d.scope.project)+' / '+esc(d.scope.team||'(no team)')+' / '+esc(d.scope.area||'(no area)')+'</p>';
  var notice='<p>Local operator action, not an authenticated human identity. A result is historical receiving-path evidence, not current listening, vendor identity or real-host attestation.</p>';
  if(d.loading){box.innerHTML=heading+'<p role="status">Loading diagnostic...</p>';return;}
  var error=d.error?'<p role="alert">'+esc(d.error)+'</p>':'';
  if(d.result){var r=d.result;box.innerHTML=heading+notice+error+'<p class="receiver-check-state" role="status">'+esc(r.state)+'</p>'+
    '<p>Check #'+esc(r.check_id)+' / message #'+esc(r.message_id)+(r.reply_id?' / reply #'+esc(r.reply_id):'')+'</p>'+
    '<dl><dt>Read at</dt><dd>'+esc(receiverTime(d.readAt))+'</dd><dt>Binding at read</dt><dd>'+(r.binding_current?'Current':'Changed or unavailable')+'</dd>'+
    '<dt>Started</dt><dd>'+esc(receiverTime(r.started_at))+'</dd><dt>Proof deadline</dt><dd>'+esc(receiverTime(r.expires_at))+'</dd><dt>Native reply</dt><dd>'+esc(receiverTime(r.replied_at))+'</dd><dt>Acknowledged</dt><dd>'+esc(receiverTime(r.acknowledged_at))+'</dd></dl>'+
    '<p>'+esc(({binding_changed:'The captured target binding is no longer current.',reply_mismatch:'The native reply did not exactly match the challenge.',proof_expired:'The proof deadline ended. The queued message was not canceled.'})[r.reason]||'Only an exact native reply and explicit acknowledgement can pass.')+'</p>'+
    '<div class="receiver-check-actions"><button type="button" data-receiver-refresh '+(d.pending?'disabled':'')+' title="Refresh diagnostic">&#8635; Refresh</button>'+(['passed','failed','expired','stale'].indexOf(r.state)>=0?'<button type="button" data-receiver-new '+(d.pending?'disabled':'')+'>New test</button>':'')+'</div>';
    box.querySelector('[data-receiver-refresh]').onclick=function(){receiverRead(d);};
    var again=box.querySelector('[data-receiver-new]');if(again)again.onclick=function(){receiverOpen(d.scope,true);};return;
  }
  if(!d.form){box.innerHTML=heading+error+'<button type="button" data-receiver-reopen>Reload diagnostic</button>';box.querySelector('button').onclick=function(){receiverOpen(d.scope,false);};return;}
  box.innerHTML=heading+notice+error+'<form data-receiver-form><label for="receiverSetup">Requested setup</label><select id="receiverSetup" name="receiving_mode" required '+(d.body?'disabled':'')+'><option value="">Choose setup</option><option value="codex-listen">Codex listener</option><option value="claude-channel">Claude channel</option></select>'+
    '<label>Proof window (seconds)<input name="ttl_s" type="number" min="10" max="300" value="120" required '+(d.body?'disabled':'')+'></label>'+
    '<p>This enqueues one model-turn test and may incur model cost. The proof deadline does not cancel the queued request; it may still run afterward. No automatic diagnostic retries.</p>'+
    '<label><input name="consent" type="checkbox" required>I authorize one model-turn test for this target.</label><button type="submit" '+(d.pending?'disabled':'')+'>'+(d.pending?'Sending...':d.body?'Retry same request':'Start one test')+'</button></form>';
  var form=box.querySelector('form');form.elements.receiving_mode.value=d.body?d.body.receiving_mode:d.mode||'';form.elements.ttl_s.value=d.body?d.body.ttl_s:d.ttl||120;form.elements.consent.checked=!!d.consent;
  if(d.rejected){var reopen=document.createElement('button');reopen.type='button';reopen.textContent='Reopen diagnostic';reopen.onclick=function(){receiverOpen(d.scope,true);};box.appendChild(reopen);}
  form.onchange=function(){d.mode=form.elements.receiving_mode.value;d.ttl=Number(form.elements.ttl_s.value);d.consent=form.elements.consent.checked;};
  form.onsubmit=function(e){e.preventDefault();if(!form.reportValidity()||!form.elements.consent.checked||d.pending)return;d.consent=true;
    if(!d.body)d.body=Object.assign({},d.form,{receiving_mode:form.elements.receiving_mode.value,ttl_s:Number(form.elements.ttl_s.value),allow_model_turn:true});
    receiverSave(d);d.pending=true;d.error=null;var n=++receiverDiagnostics.sequence;receiverPaint(d);
    receiverRequest('start',d.body,d.token).then(function(result){d.result=receiverView(result,d);d.checkId=result.check_id;d.readAt=Date.now();receiverSave(d,true);if(!receiverCurrent(d,n))return;d.pending=false;receiverPaint(d);}).catch(function(e){if(!receiverCurrent(d,n))return;d.pending=false;d.rejected=e.status===400;d.error=e.message+' Retry uses the same request ID and cannot enqueue a duplicate.';receiverPaint(d);});};
}
function receiverRead(d){if(d.pending||(!d.result&&!d.checkId))return;d.pending=true;d.error=null;var n=++receiverDiagnostics.sequence;receiverPaint(d);var q=Object.assign({},d.scope,{check_id:d.result?d.result.check_id:d.checkId});delete q.agent;
  receiverRequest('get?'+new URLSearchParams(q)).then(function(r){if(!receiverCurrent(d,n))return;d.result=receiverView(r,d);d.pending=false;d.loading=false;d.readAt=Date.now();receiverSave(d,true);receiverPaint(d);}).catch(function(e){if(!receiverCurrent(d,n))return;d.pending=false;d.loading=false;d.error='Refresh failed: '+e.message+(d.result?'. Displaying the last read, not current readiness.':'');receiverPaint(d);});}
function receiverOpen(scope,fresh){
  receiverClose();var dialog=document.getElementById('receiverCheckDialog'),a=(ui.state.agents||[]).find(function(v){return v.name===scope.agent;}),d={scope:scope,identity:receiverIdentity(a),selection:receiverSelection(),loading:true,result:null,body:null};
  receiverDiagnostics.active=d;var n=++receiverDiagnostics.sequence;dialog.showModal();receiverPaint(d);
  if(!fresh){var saved=receiverSaved(scope);if(saved){d.body=saved.body;d.checkId=saved.check_id;}}
  if(d.checkId){receiverRead(d);return;}
  receiverRequest('form?'+new URLSearchParams(scope)).then(function(r){if(!receiverCurrent(d,n))return;var validated=receiverForm(r,d);d.loading=false;d.form=validated.input;d.token=validated.write_token;receiverPaint(d);}).catch(function(e){if(!receiverCurrent(d,n))return;d.loading=false;d.error=e.message;receiverPaint(d);});
}
function receiverCheckSync(){
  var d=receiverDiagnostics.active;if(d&&(d.selection!==receiverSelection()||d.identity!==receiverIdentity((ui.state.agents||[]).find(function(a){return a.name===d.scope.agent;}))))receiverClose();
  if(ui.sel.view!=='people')return;
  document.querySelectorAll('.person').forEach(function(row){if(row.querySelector('[data-receiver-agent]'))return;var name=row.querySelector('.pn').textContent;
    var a=(ui.state.agents||[]).find(function(v){return v.name===name;});if(!a||!a.project||!receiverVisible(a))return;
    var button=document.createElement('button');button.type='button';button.className='receiver-check-button';button.dataset.receiverAgent=a.name;button.textContent='Check receiving path';
    button.onclick=function(){var current=(ui.state.agents||[]).find(function(v){return v.name===name;});if(current&&receiverVisible(current))receiverOpen(receiverScope(current),false);};row.querySelector('.pacts').appendChild(button);
  });
}
document.getElementById('receiverCheckDialog').querySelector('[data-receiver-close]').onclick=receiverClose;
document.getElementById('receiverCheckDialog').addEventListener('cancel',function(e){e.preventDefault();receiverClose();});
`; }
