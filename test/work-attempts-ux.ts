import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir=mkdtempSync(join(tmpdir(),"work-attempts-ux-")), cwd=process.cwd(), prev=process.env.AGENT_BUS_DIR;
process.env.AGENT_BUS_DIR=dir;process.chdir(dir);
const bus=await import("../src/bus.js");
const {getDb,closeDb}=await import("../src/db.js");
const {createUiServer}=await import("../src/cli/ui.js");
const server=createUiServer();
let browser:{close():Promise<void>}|undefined;
try {
  const scope={project:"fixture",team:"core",area:"desk"}, holder={agent:"worker",session_id:"worker-session"};
  bus.register({...scope,name:"owner"});bus.register({...scope,name:holder.agent,session_id:holder.session_id});
  const task=bus.createTask({...scope,requested_by:"owner",title:"Attempt fixture",review_required:true});
  bus.assignTask({task_id:task.id,to_agent:holder.agent});
  const key={...scope,task_id:task.id}, db=getDb();
  const flags=["--project",scope.project,"--team",scope.team,"--area",scope.area,"--task-id",String(task.id)];
  const identity=["--agent",holder.agent,"--session-id",holder.session_id];
  const cli=(args:string[],ok=true,input?:string)=>{
    const r=spawnSync(process.execPath,["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("../src/cli/index.ts",import.meta.url)),...args],
      {cwd:dir,input,encoding:"utf8",timeout:15000,env:{...process.env,AGENT_BUS_DIR:dir,HOME:dir,NO_COLOR:"1"}});
    assert.ifError(r.error); if(ok)assert.equal(r.status,0,r.stderr);else assert.notEqual(r.status,0);
    return ok?r.stdout:r.stderr+r.stdout;
  };
  const read=(...args:string[])=>JSON.parse(cli(["work-attempts",...flags,...args]));
  const update=(action:string,...args:string[])=>["work-attempt-update",...flags,...identity,"--action",action,...args];
  const file=join(dir,"lease"), out=["--lease-token-out",file], input=["--lease-token-file",file];
  const snapshots=()=>JSON.stringify(["execution_work_events","execution_attempts","execution_scope_resolutions","messages","tasks","task_events"].map(
    table=>db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all()));
  const initial=snapshots();
  assert.equal(read().pending_event_count,1);
  for(const pair of [["--task-id","2junk"],["--before-event-id","0"],["--before-id","1e0"],["--limit","21"],["--team","*"],["--area","elsewhere"]])
    cli(["work-attempts",...flags,...pair],false);
  for(const pair of [["--plan-revision","1.2"],["--lease-s","9007199254740992"],["--session-id","wrong"],["--lease-token","not-a-real-token"]])
    cli(update("start",...out,...pair),false);
  assert(!existsSync(file));assert.equal(snapshots(),initial);
  const started=cli(update("start",...out,"--plan-revision","7")), token=readFileSync(file,"utf8");
  assert.match(token.trim(),/^[a-zA-Z0-9._~-]{32,128}$/);
  const attempt=JSON.parse(started).attempt, selected=["--attempt-id",String(attempt.id)];
  assert.equal(attempt.plan_revision,7);assert(!started.includes(token.trim()));assert.equal(statSync(file).mode & 0o777,0o600);
  cli(update("start",...out),false);assert.equal(readFileSync(file,"utf8"),token);
  assert.equal(JSON.parse(cli(update("renew",...selected,...input))).attempt.state,"running");
  assert(!JSON.stringify(read()).includes(token.trim()));assert(!JSON.stringify(read()).includes("token_hash"));
  const finished=cli(update("finish",...selected,"--lease-token-file","-","--outcome","succeeded","--summary","First report"),true,token);
  assert(!finished.includes(token.trim()));assert.equal(JSON.parse(finished).attempt.state,"succeeded");
  const source=()=>bus.send({from:"owner",to:holder.agent,content:"FULL MESSAGE ONLY",work:{intent:"request",action_required:true,
    task_id:task.id,summary:"Inspect",requested_action:"Inspect fixture"}});
  source();
  const start=()=>bus.changeWorkAttempt({...key,...holder,action:"start"});
  const uncertain=start().attempt!;
  db.prepare("UPDATE execution_attempts SET lease_until=1 WHERE id=?").run(uncertain.id);
  assert.equal(JSON.parse(cli(update("reconcile","--attempt-id",String(uncertain.id),"--outcome","blocked","--summary","Observed externally"))).attempt.state,"blocked");
  const report="Text <img src=x> "+ "x".repeat(200);
  for(let i=0;i<7;i++){
    source();const run=start();
    bus.changeWorkAttempt({...key,...holder,action:"finish",attempt_id:run.attempt!.id,lease_token:run.lease_token,outcome:"succeeded",summary:report});
  }
  let sourceId=0;for(let i=0;i<21;i++)sourceId=source().id;
  const first=read(), older=read("--before-id",String(first.next_before_id),"--before-event-id",String(first.next_before_event_id));
  assert.equal(first.work_events.length,20);assert.equal(first.attempts.length,8);
  assert.equal(first.work_events[0].source_message_id,sourceId);assert(older.work_events[0].id<first.next_before_event_id);
  assert.deepEqual(older.attempts.map((a:{id:number})=>a.id),[attempt.id]);assert(!JSON.stringify(first).includes("FULL MESSAGE ONLY"));

  const moved=bus.createTask({...scope,requested_by:"owner",title:"Transferred fixture"});
  bus.assignTask({task_id:moved.id,to_agent:holder.agent});
  bus.changeWorkAttempt({...key,...holder,task_id:moved.id,action:"start"});
  const fresh={project:"newscope"}, mover={agent:"newholder",session_id:"newsession"};
  bus.register({...fresh,name:mover.agent,session_id:mover.session_id});
  db.prepare("UPDATE tasks SET project=?,team=NULL,area=NULL,claimed_by=? WHERE id=?").run(fresh.project,mover.agent,moved.id);
  const movedFlags=["--project",fresh.project,"--task-id",String(moved.id)], nextIdentity=["--agent",mover.agent,"--session-id",mover.session_id];
  const transfer=JSON.parse(cli(["work-attempts",...movedFlags])), gate=transfer.scope_gate_event_id;assert(gate>0);
  assert.equal(transfer.attempts.length,0);assert(!JSON.stringify(transfer).includes(holder.session_id));
  const blockedFile=join(dir,"unused");
  cli(["work-attempt-update",...movedFlags,...nextIdentity,"--action","start","--lease-token-out",blockedFile],false);
  assert(!existsSync(blockedFile));
  const resolveGate=()=>{
    const args=["work-attempt-update",...movedFlags,...nextIdentity,"--action","reconcile","--scope-event-id",String(gate),"--outcome","retry","--summary","External effects inspected"];
    cli([...args,"--attempt-id",String(uncertain.id)],false);
    const resolved=JSON.parse(cli(args));assert.deepEqual(Object.keys(resolved),["scope_gate"]);assert.equal(resolved.scope_gate.id,gate);
  };
  console.log("PASS isolated CLI: exact task scope, strict numbers, start/renew/finish, private file and stdin, independent cursors, uncertain attempt reconciliation");

  if(process.argv.includes("--browser")){
    bus.writeKnowledge({project:scope.project,team:scope.team,key:"plan:timeline",expected_version:0,by_agent:"owner",
      kind:"plan",status:"proposed",title:"Timeline plan",summary:"Review pending work",content:"Inspect effects before the next attempt."});
    bus.approvePlanAsLocalOperator({project:scope.project,team:scope.team,repo_id:null,key:"plan:timeline",
      expected_knowledge_version:1,expected_approval_id:0,task_ids:[task.id],reason:"Browser fixture approval"});
    const approvedPage=read();
    const before=snapshots();
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const addr=server.address();assert(addr && typeof addr==="object");const origin="http://127.0.0.1:"+addr.port;
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const instance=await chromium.launch({headless:true,channel:process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome"});browser=instance;
    const page=await instance.newPage({viewport:{width:390,height:840}});page.setDefaultTimeout(7000);
    const reads:URL[]=[];
    await page.route("**/*",(route:{request():{url():string,method():string};abort():Promise<void>;continue():Promise<void>})=>{
      const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
      assert.equal(route.request().method(),"GET");if(u.pathname.endsWith("/work-attempts"))reads.push(u);
      return route.continue();
    });
    const timeline=page.locator("#workAttempts"), summary=timeline.locator("summary");
    const open=async(id:number)=>{
      const project=id===moved.id?fresh.project:scope.project;
      await page.waitForFunction((p:string)=>Array.from(document.querySelectorAll<HTMLOptionElement>("#project-picker option")).some(o=>o.value===p),project);
      await page.evaluate(({project,id}:{project:string;id:number})=>{
        const picker=document.querySelector<HTMLSelectElement>("#project-picker")!;
        if(picker.value!==project){
          picker.value=project;
          picker.dispatchEvent(new Event("change",{bubbles:true}));
        }
        (window as any).openTask(id);
      },{project,id});
      await summary.waitFor();
    };
    await page.goto(origin);await open(task.id);assert.equal(reads.length,0);
    await summary.click();await timeline.getByText(report,{exact:false}).first().waitFor();
    await timeline.getByText("Plan change awaiting operator reconciliation",{exact:true}).waitFor();
    for(const width of [375,768,1440]){
      await page.setViewportSize({width,height:840});
      assert(await timeline.evaluate((el:HTMLElement)=>el.scrollWidth<=el.clientWidth),"plan gate should fit the timeline");
    }
    await page.setViewportSize({width:390,height:840});
    assert.equal(reads[0]!.searchParams.toString(),"project=fixture&team=core&area=desk");assert.equal(await timeline.locator("img").count(),0);
    assert(await timeline.evaluate((el:HTMLElement)=>el.scrollWidth<=el.clientWidth));
    await timeline.getByText("message #"+sourceId,{exact:false}).waitFor();
    await timeline.getByRole("button",{name:"Older attempts"}).click();await timeline.getByText("First report",{exact:false}).waitFor();
    await timeline.getByRole("button",{name:"Older work events"}).click();await timeline.getByText(" / assigned",{exact:false}).waitFor();
    assert.equal(reads.at(-1)!.searchParams.get("before_id"),String(approvedPage.next_before_id));
    assert.equal(reads.at(-1)!.searchParams.get("before_event_id"),String(approvedPage.next_before_event_id));
    assert(await timeline.getByText("First report",{exact:false}).isVisible());
    await timeline.getByRole("button",{name:"Latest timeline"}).click();await timeline.getByText(report,{exact:false}).first().waitFor();
    // Delay an actual read at the browser boundary, then switch to the NULL-scoped task.
    for(const error of [false,true]){
      await open(task.id);
      await page.evaluate((fail:boolean)=>{
        const w=window as any,api=w.api;w.api=async(path:string)=>{
          if(!path.includes("/work-attempts"))return api(path);
          w.api=api;const result=await api(path);await new Promise<void>(r=>w.releaseAttempt=r);
          setTimeout(()=>w.staleSettled=true,0);
          if(fail)throw Error("stale failure");return result;
        };w.staleSettled=false;w.releaseAttempt=null;
      },error);
      await summary.click();await page.waitForFunction(()=>!!(window as any).releaseAttempt);
      await open(moved.id);await summary.click();await timeline.getByText("Scope transfer notice #"+gate,{exact:false}).waitFor();
      assert.equal(reads.at(-1)!.searchParams.toString(),"project=newscope");
      await page.evaluate(()=>(window as any).releaseAttempt());await page.waitForFunction(()=>(window as any).staleSettled);
      assert(!(await timeline.textContent()).includes(report));assert(!(await timeline.textContent()).includes("stale failure"));
      assert(await timeline.getByText("No attempts.").isVisible());
    }
    const endpoint=origin+"/api/tasks/"+task.id+"/work-attempts?project=fixture";
    for(const u of [endpoint,endpoint+"&team=core&area=desk&before_event_id=1e2"]){const r=await fetch(u);assert.equal(r.status,400);}
    assert.equal((await fetch(endpoint,{method:"POST"})).status,405);assert.equal(snapshots(),before);
    resolveGate();const recorded=snapshots();
    await open(moved.id);await summary.click();await timeline.getByText("Report: retry by newholder / External effects inspected",{exact:false}).waitFor();
    assert(!(await timeline.textContent()).includes("start is blocked"));assert.equal(snapshots(),recorded);
    console.log("PASS isolated mobile Chrome: on-demand exact scope including NULLs, independent pagination, escaped reports, transfer notice and resolution, stale success/error and no writes");
  }else resolveGate();
  const after=JSON.parse(cli(["work-attempts",...movedFlags]));assert.equal(after.scope_gate_event_id,null);assert.equal(after.attempts.length,0);
  assert(after.work_events.some((e:{resolution_summary:string})=>e.resolution_summary==="External effects inspected"));assert.equal(bus.getTask(moved.id).state,"claimed");
  console.log("PASS isolated transfer CLI: explicit notice resolution, report visible, no execution or task completion");
} finally {
  await browser?.close();if(server.listening){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  closeDb();process.chdir(cwd);if(prev===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=prev;
  rmSync(dir,{recursive:true,force:true});
}
