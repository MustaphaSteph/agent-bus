import { reportLink } from "../core/autonomy-input.js";

export const autonomyCss = `
.au { --au-accent:var(--accent); --au-panel:var(--panel) }
body[data-view=autonomy] .scroller { padding:0 }
#autonomy-refresh { display:grid; place-items:center; width:34px; height:34px; color:var(--muted); border-radius:6px }
#autonomy-refresh:hover { background:var(--panel-2); color:var(--text) }
.au { container-type:inline-size; font-size:14px; line-height:1.5; overflow-wrap:anywhere; letter-spacing:0 }
.au :is(h2,h3,p) { margin:0; letter-spacing:0 }
.au h2 { font-size:17px; font-weight:670 }
.au h3 { font-size:14px; font-weight:650 }
.au small,.au label,.au .au-note,.au summary { font-size:13px; color:var(--muted) }
.au-bar,.au-line,.au-actions,.au-head { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
.au-head { justify-content:space-between; margin:26px 0 6px }
.au-head h2 { display:flex; gap:9px; align-items:center }
.au-head small { font-weight:500; font-variant-numeric:tabular-nums }
.au-bar { border-block:1px solid var(--line); padding:15px 0; gap:12px 28px }
.au-bar>div { min-width:0 }
.au-bar strong { display:block; font-size:15px }
.au-bar .au-actions { margin-left:auto }
.au-meter { display:flex; gap:3px; width:109px; margin:5px 0 1px }
.au-meter i { flex:1; height:4px; border-radius:1px; background:var(--line) }
.au-meter .au-on { background:var(--au-accent) }
.au-grid { display:grid; grid-template-columns:minmax(0,1.25fr) minmax(0,1fr); gap:40px }
.au-row { display:flex; flex-wrap:wrap; align-items:center; gap:10px; border-bottom:1px solid var(--line); padding:13px 0 }
.au-text { flex:1 1 190px; min-width:0 }
.au-row small { display:block; margin-top:3px }
.au-row .au-actions { max-width:100%; overflow-wrap:anywhere }
.au-row .au-actions button { max-width:100%; white-space:normal; overflow-wrap:anywhere; height:auto; min-height:34px }
.au-bad,.au .au-error { color:var(--red) }
.au-good { color:var(--green) }
.au-warn { color:var(--amber) }
.au a,.au .au-highlight { color:var(--au-accent) }
.au .au-count { font-size:13px; font-weight:650; font-variant-numeric:tabular-nums; color:var(--au-accent) }
.au a { text-underline-offset:3px }
.au summary { cursor:pointer; width:fit-content; padding:6px 0 }
.au details { width:100%; min-width:0 }
.au code { font:12px/1.45 ui-monospace,monospace; white-space:normal }
.au-note { padding:12px 0 }
.au-note:empty { display:none }
.au button,.au input,.au select { font:inherit; font-size:13px; background:var(--au-panel); color:var(--text); border:1px solid var(--line); border-radius:6px; padding:6px 11px; min-height:34px; max-width:100% }
.au button { cursor:pointer; font-weight:600; text-align:center }
.au button:hover:not(:disabled),.au :is(button,select,input):focus-visible { border-color:var(--au-accent) }
.au button.au-highlight { background:color-mix(in srgb,var(--au-accent) 9%,transparent); border-color:color-mix(in srgb,var(--au-accent) 32%,var(--line)) }
.au button:disabled { opacity:.55; cursor:default }
.au form { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; padding:16px 0; border-bottom:1px solid var(--line) }
.au label { display:grid; gap:4px; min-width:0 }
.au input,.au select { min-width:0; width:100%; font-size:14px }
.au .au-wide { grid-column:1/-1 }
.au :is(summary,input,select,h2):focus-visible { outline:2px solid var(--au-accent); outline-offset:2px }
@media (max-width:700px),(pointer:coarse) {
 #autonomy-refresh,.au button,.au-row .au-actions button,.au input,.au select,.au summary { min-height:44px }
 #autonomy-refresh,.au button { min-width:44px }
 .au summary { padding-block:12px }
}
@container (max-width:760px) {
 .au-grid { grid-template-columns:minmax(0,1fr); gap:0 }
 .au-bar { gap:10px 22px }
}
@container (max-width:480px) {
 .au-bar .au-actions { width:100%; margin-left:0 }
 .au form { grid-template-columns:minmax(0,1fr) }
 .au input,.au select { font-size:16px }
 .au-row { align-items:flex-start }
}
`;

export const autonomyScript = String.raw`
function mountAutonomy() {
  const key = chatKey(), {project,team} = ui.sel;
  const scope = !project || ["*","__null__"].includes(project) || team==="*" ? null :
    {project,...(team && team!=="__null__" ? {team} : {})};
  byId("mainHead").innerHTML = '<div class="view-head"><h2>Autonomy</h2>'+
    '<button id="autonomy-refresh" title="Refresh autonomy" aria-label="Refresh autonomy">'+glyph["refresh-cw"]+'</button></div>';
  byId("mainBody").innerHTML = '<div class="overview"><div id="autonomy-content"></div></div>';
  byId("mainBody").scrollTop = 0;
  const current = () => ui.sel.view==="autonomy" && key===chatKey();
  async function request(action,token) {
    const url = "/api/autonomy"+(action ? "" : "?"+new URLSearchParams(scope));
    const response = await fetch(url,action ? {
      method:"POST",headers:{"content-type":"application/json","x-agent-bus-ui":token},
      body:JSON.stringify({...scope,...action}),cache:"no-store"
    } : {cache:"no-store",headers:{"x-agent-bus-ui":"read"}});
    const data = await response.json();
    if (!response.ok) throw Object.assign(Error(data.error?.message || "Autonomy unavailable."),{status:response.status});
    return data;
  }
  autonomyPanel(byId("autonomy-content"),byId("autonomy-refresh"),scope,current,esc,request,
    token => ({operator:!!token,report:!!token}));
}

// A mount owns one exact project/team. Never reuse controls or request results across mounts.
function autonomyPanel(root, refresh, scope, current, esc, request, access) {
  const levels = ["Observe","Suggest","Implement","Verify","Deliver","Low-risk merge"];
  const status = document.createElement("div"), content = document.createElement("div");
  status.className = "au-note";
  status.setAttribute("role","status");
  root.replaceChildren(status,content);
  root.className = "au";
  refresh.disabled = !scope;
  if (!scope) {
    status.textContent = "Select a named project to view autonomy.";
    return;
  }
  let busy = false, token = "";
  const valid = () => status.isConnected && current();
  function note(message, error = false) {
    status.textContent = message;
    status.classList.toggle("au-error", error);
  }
  async function load(input) {
    if (!valid() || busy) return;
    const active = document.activeElement;
    const section = active.closest("section")?.dataset.section;
    const opener = active.closest("form")?.dataset.form;
    const restore = active===refresh || content.contains(active);
    busy = refresh.disabled = true;
    content.inert = true;
    content.setAttribute("aria-busy","true");
    note(input ? "Updating..." : "Loading autonomy...");
    try {
      const data = await request(input,token);
      if (!valid()) return;
      if (data.error) throw Error(data.error.message || "Request failed.");
      if (data.project !== scope.project || (data.team ?? null) !== (scope.team ?? null) ||
          !["tasks","routes","lessons","signals","receipts"].every(key => Array.isArray(data[key]))) {
        content.replaceChildren();
        throw Error("Unexpected overview. Refresh this project.");
      }
      if (!input || data.write_token !== undefined) token = data.write_token || "";
      render(data,access(token));
      const messages = {policy:"Policy saved.",route:"Task assigned.",signal:"Report recorded.",
        recover:"Task reassigned.",escalate:"Owner question recorded.",
        decide:input?.approve ? "Lesson approved." : "Lesson dismissed.",promote:"Task created."};
      note(messages[input?.action] || "");
    } catch (error) {
      if (!valid()) return;
      if (!input || [401,403,404,409].includes(error.status) ||
          ["route","recover","escalate"].includes(input.action)) content.replaceChildren();
      note(error.message || "Autonomy unavailable. Refresh to retry.",true);
      status.scrollIntoView({block:"nearest"});
    } finally {
      if (valid()) {
        busy = refresh.disabled = content.inert = false;
        content.removeAttribute("aria-busy");
        if (restore && document.activeElement===document.body) {
          const target = status.classList.contains("au-error") ? refresh :
            opener ? content.querySelector('[data-opener="'+opener+'"]') :
            section ? content.querySelector('[data-section="'+section+'"] h2') : refresh;
          (target || refresh).focus();
        }
      }
    }
  }
  refresh.onclick = () => load();
  function safeUrl(value) {
    if (typeof value !== "string" || value.length > ${reportLink.max} || !${reportLink.syntax}.test(value)) return "";
    try {
      const url = new URL(value);
      if (${reportLink.host}.test(url.hostname) && !${reportLink.local}.test(url.hostname)) return url.href;
    } catch {}
    return "";
  }
  function row(title, meta, actions = "") {
    return '<div class="au-row"><div class="au-text"><h3>'+title+'</h3><small>'+meta+'</small></div>'+
      (actions ? '<div class="au-actions">'+actions+'</div>' : '')+'</div>';
  }
  function group(title, rows, empty, extra = "") {
    return '<section data-section="'+title+'"><div class="au-head"><h2 tabindex="-1">'+title+' <small>'+rows.length+'</small></h2>'+extra+'</div>'+
      (rows.join("") || '<p class="au-note">'+empty+'</p>')+'</section>';
  }
  function render(data, {operator, report}) {
    const {tasks,routes,signals,lessons,receipts,coordinator,agents = [],level = 1,gate} = data;
    const actions = [];
    function button(label, input, primary = true) {
      const index = actions.push(input)-1;
      const toggle = input==="signal" || input==="policy" ?
        ' data-opener="'+input+'" aria-expanded="false" aria-controls="au-'+input+'"' : "";
      return '<button type="button"'+toggle+' data-au="'+index+'" class="'+(primary ? 'au-highlight' : '')+'">'+label+'</button>';
    }
    const names = [...new Set([...agents,coordinator].filter(Boolean))];
    const policy = '<div class="au-bar"><div><small>Autonomy level</small><strong>'+esc(level)+' &middot; '+esc(levels[level])+'</strong>'+
      '<div class="au-meter" aria-hidden="true">'+levels.map((_,i)=>'<i class="'+(i<=level?'au-on':'')+'"></i>').join("")+'</div></div>'+
      '<div><small>Coordinator</small><strong>'+esc(coordinator || "Unassigned")+'</strong></div>'+
      '<div class="au-actions"><small>'+(operator ? 'Human only' : 'Read-only policy')+'</small>'+
      (operator ? button("Edit policy","policy",false) : '')+'</div></div>';
    const save = label => '<div class="au-wide au-actions"><button type="submit" class="au-highlight">'+label+'</button>'+
      button("Cancel","cancel",false)+'</div>';
    const policyForm = operator ? '<form hidden id="au-policy" data-form="policy"><label>Autonomy level<select name="level">'+
      levels.map((name,i)=>'<option value="'+i+'" '+(i===level?'selected':'')+'>'+i+' &middot; '+name+'</option>').join("")+
      '</select></label><label>Coordinator<select name="coordinator"><option value="">Unassigned</option>'+
      names.map(name=>'<option '+(name===coordinator?'selected':'')+' value="'+esc(name)+'">'+esc(name)+'</option>').join("")+
      '</select></label>'+save("Save policy")+'</form>' : "";
    const signalForm = report && level>=1 ? '<form hidden id="au-signal" data-form="signal">'+
      '<label>Source<input required maxlength="50" name="source"></label>'+
      '<label>External ID<input required maxlength="150" name="external_id"></label>'+
      '<label class="au-wide">Title<input required maxlength="200" name="title"></label>'+
      '<label class="au-wide">HTTPS URL (optional)<input type="url" maxlength="${reportLink.max}" name="url"></label>'+
      '<div class="au-wide au-error" id="au-invalid" role="alert" hidden></div>'+save("Record report")+'</form>' : "";
    const active = tasks.filter(t=>!["completed","failed","canceled"].includes(t.state));
    const attention = Array.isArray(data.attention) ? data.attention : [];
    const flagged = new Set(attention.map(item=>item.task_id));
    const blocked = active.filter(t=>!flagged.has(t.id) && (t.blocker || t.state==="blocked")).map(t=>
      row('<span class="au-bad">#'+esc(t.id)+'</span> '+esc(t.title),
        '<span class="au-bad">'+esc(t.blocker || "Blocked")+'</span> &middot; '+esc(t.owner || "Unassigned")));
    const lesson = l => row(esc(l.title),esc(l.recipe)+' &middot; '+esc(l.count)+' failures',
      l.status==="pending" ? operator ?
        button("Approve",{action:"decide",group_id:l.id,approve:true})+
        button("Dismiss",{action:"decide",group_id:l.id,approve:false},false) : '<small>Pending approval</small>'
        : '<small>'+esc(l.status)+'</small>');
    const pending = lessons.filter(l=>l.status==="pending").map(lesson);
    const history = lessons.filter(l=>l.status!=="pending").map(lesson);
    const byTask = new Map(tasks.map(t=>[t.id,t]));
    const issues = attention.map(item=>{
      const task = byTask.get(item.task_id);
      const version = {task_id:item.task_id,expected_updated_at:item.updated_at};
      const reason = item.kind==="conflict" ? "Conflict" : item.kind==="stalled" ? "Stalled" : "Blocked";
      const ready = operator && task && Number.isSafeInteger(item.updated_at);
      const ask = item.question_id ? '<a href="#v=questions&'+new URLSearchParams({p:scope.project,t:scope.team||""})+'">Question #'+esc(item.question_id)+'</a>' :
        ready && level>=1 ? button("Ask owner",{action:"escalate",...version},false) : "";
      const offer = item.kind==="stalled" && item.agent && item.owner && item.owner===task?.owner &&
        ready && level>=2 && !item.question_id ?
        button("Reassign to "+esc(item.agent),{action:"recover",...version,agent:item.agent,expected_owner:item.owner}) : "";
      return row('<span class="au-warn">'+reason+'</span> &middot; #'+esc(item.task_id)+' '+esc(task?.title || ""),
        (item.owner ? '<b>'+esc(item.owner)+'</b> &middot; ' : '')+esc(item.reason),ask+offer);
    });
    const currentTasks = active.filter(t=>!t.blocker && t.state!=="blocked" &&
      (t.owner || ["claimed","assigned","working","in_progress"].includes(t.state))).map(t=>
        row('#'+esc(t.id)+' '+esc(t.title),'<b>'+esc(t.owner || "Unassigned")+'</b> &middot; '+esc(t.state.replaceAll("_"," "))));
    const assignments = routes.map(r=>{
      const task = byTask.get(r.task_id);
      return row('#'+esc(r.task_id)+' '+esc(task?.title),
        '<b class="au-highlight">'+esc(r.agent)+'</b> &middot; '+esc(r.reason),
        operator && level>=2 && task && !task.owner && !task.blocker && task.state==="open"
          ? button("Assign",{action:"route",task_id:r.task_id,agent:r.agent})
          : operator && level<2 ? '<small>Requires level 2</small>' : "");
    });
    const reports = signals.map(s=>{
      const link = safeUrl(s.url);
      const title = link ? '<a target="_blank" rel="noopener noreferrer" href="'+esc(link)+'">'+esc(s.title)+'</a>' : esc(s.title);
      return row(title,'<span class="au-count">'+esc(s.count)+(s.count===1?' report':' reports')+'</span> &middot; '+esc(s.source),
        s.task_id != null ? '<small>Task #'+esc(s.task_id)+'</small>' : operator && level>=1 ?
          button("Promote",{action:"promote",group_id:s.id}) : "");
    });
    const tests = receipts.map(r=>{
      const result = r.passed===true ? '<span class="au-good">Passed</span>' : '<span class="au-bad">Failed</span>';
      const duration = r.duration_ms == null ? '' : ' &middot; '+esc(r.duration_ms)+' ms';
      return row(result+' &middot; '+esc(r.recipe)+' &middot; #'+esc(r.task_id),esc(r.summary)+
        '<details><summary><code>'+esc(r.revision.slice(0,12))+'</code>'+duration+'</summary>'+
        esc(new Date(r.created_at).toLocaleString())+'<br>Revision: <code>'+esc(r.revision)+'</code>'+
        (r.digest ? '<br>Digest: <code>'+esc(r.digest)+'</code>' : '')+'</details>');
    });
    const gateStatus = gate ? '<section><div class="au-head"><h2>Delivery gate</h2>'+
      (gate.allowed ? '<b class="au-good">Allowed</b>' : '<b class="au-warn">Held</b>')+
      '</div><small>'+gate.reasons.map(esc).join("<br>")+'</small></section>' : "";
    content.innerHTML = policy+policyForm+'<div class="au-grid"><div>'+
      group("Needs attention",issues.concat(blocked),"No blockers or stalled assignments.")+
      group("Decision queue",pending,"No lessons awaiting approval.",'<small>Lessons</small>')+
      group("Suggested assignments",assignments,"No recommendations.")+
      group("Current assignments",currentTasks,"No assigned tasks.")+
      '</div><div>'+group("Reports",reports,"No reports.",signalForm ? button("Add report","signal",false) : "")+
      signalForm+group("Tests",tests,"No test receipts.",'<small>Operator reported</small>')+gateStatus+
      (history.length ? group("Lesson decisions",history,"") : "")+'</div></div>';
    content.querySelectorAll(".au-row").forEach((row,i)=>{
      const title = row.querySelector("h3");
      title.id = "au-row-"+i;
      row.querySelectorAll("button").forEach(b=>b.setAttribute("aria-describedby",title.id));
    });
    function setForm(action) {
      note("");
      const previous = content.querySelector("form:not([hidden])")?.dataset.form;
      for (const form of content.querySelectorAll("form")) {
        const key = form.dataset.form;
        form.hidden = key!==action;
        const button = content.querySelector('[data-opener="'+key+'"]');
        button.setAttribute("aria-expanded",String(!form.hidden));
        if (!form.hidden) form.querySelector("input,select").focus();
        else {
          form.reset();
          clearInvalid(form);
          if (!action && previous===key) button.focus();
        }
      }
    }
    function clearInvalid(form) {
      const error = form.querySelector('[role="alert"]');
      if (error) error.hidden = true;
      for (const field of form.querySelectorAll("[aria-invalid]")) {
        field.removeAttribute("aria-invalid");
        field.removeAttribute("aria-describedby");
      }
    }
    content.oninput = event => {
      if (event.target.hasAttribute("aria-invalid")) clearInvalid(event.target.form);
    };
    content.onkeydown = event => {
      if (event.key==="Escape" && !busy && event.target.closest("form")) {
        event.preventDefault();
        event.stopPropagation();
        setForm(null);
      }
    };
    content.onclick = event => {
      const target = event.target.closest("button[data-au]");
      if (!target || !valid() || busy || !content.contains(target)) return;
      const action = actions[target.dataset.au];
      if (action?.action==="recover" &&
          !confirm("Reassign task #"+action.task_id+" from "+action.expected_owner+" to "+action.agent+"? This does not stop a running session.")) return;
      if (typeof action !== "string") return load(action);
      setForm(action==="cancel" || target.getAttribute("aria-expanded")==="true" ? null : action);
    };
    content.onsubmit = event => {
      event.preventDefault();
      const form = event.target;
      if (form.hidden || busy || !valid()) return;
      const fields = Object.fromEntries(new FormData(form));
      if (form.dataset.form==="policy" && operator) {
        load({action:"policy",level:Number(fields.level),coordinator:fields.coordinator});
      } else if (form.dataset.form==="signal" && report) {
        const {source,external_id,title,url} = fields;
        const invalid = [...form.querySelectorAll("input")].find(field=>
          field.name==="url" ? url && !safeUrl(url) : !field.value.trim() || field.value.length>field.maxLength);
        if (invalid) {
          clearInvalid(form);
          const error = form.querySelector('[role="alert"]');
          error.hidden = false;
          error.textContent = invalid.name==="url" ? "Links must use HTTPS and a public domain, without credentials, queries or fragments." :
            "Enter a nonblank value of up to "+invalid.maxLength+" characters.";
          invalid.setAttribute("aria-invalid","true");
          invalid.setAttribute("aria-describedby",error.id);
          invalid.focus();
          return;
        }
        load({action:"signal",source:source.trim(),external_id:external_id.trim(),title:title.trim(),...(url ? {url} : {})});
      }
    };
  }
  load();
}
`;
