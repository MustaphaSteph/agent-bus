import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitAttentionResult } from "../src/core/git-attention.js";

const previousDir=process.env.AGENT_BUS_DIR,dir=mkdtempSync(join(tmpdir(),"bus-git-attention-ui-"));
process.env.AGENT_BUS_DIR=dir;
const bus=await import("../src/bus.js");
const {getDb,closeDb}=await import("../src/db.js");
const {createUiServer}=await import("../src/cli/ui.js");
const {renderGitAttention}=await import("../src/cli/git-attention-ui.js");
const {GIT_ATTENTION_REASONS}=await import("../src/core/git-attention.js");
const server=createUiServer({project:"not-inherited",team:"not-inherited"});
const scope={project:"recovery",team:"dev",repo_id:"main"},target="refs/heads/main";
const head="a".repeat(40),later="b".repeat(40),resultSha="c".repeat(40),hostile='<img src=x onerror="alert(1)">';
const input={...scope,target_ref:target};
type Scope={project:string;team?:string;repo_id:string};
function observe(tree:string,patch:Record<string,unknown>={},task_id?:number,s:Scope=scope){
  return bus.recordGitObservation({...s,by_agent:"worker",clone_id:"laptop",worktree_id:tree,task_id,observation:{
    observed_at:Date.now()-1000,head,branch:"topic",upstream:"origin/topic",upstream_sha:later,
    target_ref:target,target_sha:later,ahead:1,behind:0,target_ancestor:false,consistent:true,errors:[],
    coverage:{files_truncated:false,ignored_files:false,remote:"cached"},
    dirty:{staged:1,unstaged:0,untracked:0,conflicted:0},changed_paths:["PRIVATE-PATH-NOT-IN-COMPOSITE"],...patch,
  }});
}
const query=(fields:object)=>new URLSearchParams(Object.entries(fields).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)]));
const nextParams=(html:string)=>Object.fromEntries(new URLSearchParams(html.match(/data-recovery-page="([^"]+)"/)![1]!.replaceAll("&amp;","&")));
try{
  bus.register({name:"worker",project:scope.project,team:scope.team,area:"work",session_id:"fixture-session"});
  bus.register({name:"other-agent",project:scope.project,team:"other"});
  const task=bus.createTask({project:scope.project,team:scope.team,area:"work",requested_by:"worker",title:"PRIVATE-TASK-TITLE "+hostile});
  bus.assignTask({task_id:task.id,to_agent:"worker"});
  const work={project:scope.project,team:scope.team,area:"work",task_id:task.id,agent:"worker",session_id:"fixture-session"};
  const start=bus.changeWorkAttempt({...work,action:"start"});assert(start.attempt);
  const pinned=observe("finish-checkout",{},task.id);
  bus.changeWorkAttempt({...work,action:"finish",attempt_id:start.attempt.id,lease_token:start.lease_token,
    outcome:"succeeded",summary:"PRIVATE-ATTEMPT-SUMMARY",git_observation_id:pinned.id});
  bus.updateTask({agent:"worker",task_id:task.id,state:"completed"});
  observe("finish-checkout",{head:later,observed_at:Date.now()},task.id);
  const put=(patch:Record<string,unknown>)=>bus.recordGitDelivery({...scope,by_agent:"worker",request_id:randomUUID(),expected_version:0,
    observation_id:pinned.id,observed_at:Date.now(),milestone:"integrated",target_ref:target,outcome:"succeeded",
    summary:"PRIVATE-DELIVERY-SUMMARY",evidence:[{source:"test",ref:"disposable fixture"}],integration_method:"squash",result_revision:resultSha,...patch}).record;
  put({});put({expected_version:1,outcome:"failed"});put({milestone:"pushed",integration_method:undefined,result_revision:undefined});
  const legacy=bus.createTask({project:scope.project,team:scope.team,requested_by:"worker",title:"Legacy task"});
  bus.assignTask({task_id:legacy.id,to_agent:"worker"});
  observe("legacy",{branch:hostile,upstream:null,upstream_sha:null,ahead:null,behind:null},legacy.id);
  bus.updateTask({agent:"worker",task_id:legacy.id,state:"completed"});
  const missing=bus.createTask({project:scope.project,team:scope.team,area:"work",requested_by:"worker",title:"Missing finish"});
  bus.assignTask({task_id:missing.id,to_agent:"worker"});
  observe("missing-finish",{},missing.id);
  const missingWork={...work,task_id:missing.id},started=bus.changeWorkAttempt({...missingWork,action:"start"});assert(started.attempt);
  bus.changeWorkAttempt({...missingWork,action:"finish",attempt_id:started.attempt.id,lease_token:started.lease_token,outcome:"succeeded",summary:"No finish citation"});
  bus.updateTask({agent:"worker",task_id:missing.id,state:"completed"});
  const clean=observe("clean",{dirty:{staged:0,unstaged:0,untracked:0,conflicted:0},changed_paths:[],ahead:0,target_ancestor:true});
  const stale=observe("stale",{observed_at:Date.now()-3600000});
  const detached=observe("detached",{branch:null,target_ref:"refs/heads/other"});
  const reserve=(path:string)=>bus.reserveEdits({...scope,by_agent:"worker",request_id:randomUUID(),paths:[path],ttl_seconds:60}).reservation;
  const now=Date.now;let expired:ReturnType<typeof reserve>;
  try{Date.now=()=>now()-3600000;expired=reserve("src/"+hostile+".ts");}finally{Date.now=now;}
  // More than one candidate window of active reservations precedes the expired record.
  for(let i=0;i<65;i++)bus.reserveEdits({...scope,by_agent:"worker",request_id:randomUUID(),paths:["active/"+i],ttl_seconds:3600});
  for(const [name,s] of [["TEAM",{...scope,team:"other"}],["PROJECT",{...scope,project:"other"}],
    ["REPO",{...scope,repo_id:"other"}],["UNTEAMED",{project:scope.project,repo_id:scope.repo_id}]] as const)
    observe("FOREIGN-"+name,{branch:"FOREIGN-"+name},undefined,s);
  getDb().prepare(`INSERT INTO git_observations(project,team,repo_id,clone_id,worktree_id,by_agent,observed_at,recorded_at,observation)
    VALUES (?,?,?,?,?,?,?,?,?)`).run("malformed",scope.team,scope.repo_id,"legacy-clone","broken","worker",Date.now(),Date.now(),'{"raw":"PRIVATE-CORRUPT-BLOB"');

  const sample=bus.gitAttention(input),first=sample.items[0]!;
  const extreme:GitAttentionResult={...sample,as_of:Number.MAX_SAFE_INTEGER,items:[{...first,reasons:[...GIT_ATTENTION_REASONS],
    observation:{...first.observation!,observed_at:Number.MAX_SAFE_INTEGER,stale:null},
    attempt:{id:123,state:"succeeded",finished_at:Number.MAX_SAFE_INTEGER},
    reservation:{id:124,version:1,holder:"worker",expires_at:Number.MAX_SAFE_INTEGER,path_count:1},
    delivery:{pushed:{id:125,version:1,observation_id:1,outcome:"unknown",observed_at:Number.MAX_SAFE_INTEGER,result_revision:null,integration_method:null},integrated:null}}]};
  const rendered=renderGitAttention(extreme,query(input));
  assert.match(rendered,/class="git-report-strip" hidden/);
  assert.match(rendered,/Reported: push unknown \/ integration unknown/);
  assert.match(rendered,/Read at Unknown/);assert.match(rendered,/Freshness at read<\/dt><dd>Unknown/);
  assert.match(rendered,/Finished<\/dt><dd>Unknown/);assert.match(rendered,/Expired at<\/dt><dd>Unknown/);
  assert.match(rendered,/Observed<\/dt><dd>Unknown/);
  for(const reason of GIT_ATTENTION_REASONS)assert(!rendered.includes(">"+reason+"<"),"translate "+reason);
  for(const text of ["cannot be read safely","incomplete or inconsistent","not proof of abandonment","cached upstream snapshot",
    "not evidence of the revision at attempt finish","No later report or start observation","older success is not current evidence"])
    assert(rendered.includes(text),text);
  console.log("PASS render: reason translations, nullable freshness, out-of-Date-range timestamps are unknown");

  const changes=()=>getDb().prepare("SELECT total_changes()").pluck().get(),baseline=changes();
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const addr=server.address();assert(addr&&typeof addr==="object");const base="http://127.0.0.1:"+addr.port,path="/api/context/git-attention";
  const read=async(fields:object=input,endpoint="git-attention",status=200)=>{
    const r=await fetch(base+"/api/context/"+endpoint+"?"+query(fields));assert.equal(r.status,status,await r.clone().text());
    assert.equal(r.headers.get("cache-control"),"no-store");return (await r.json()).html as string;
  };
  const html=await read();
  assert.match(html,/Stale at read/);
  assert.match(html,/Uncommitted changes/);
  for(const text of ["Inventory is incomplete","Candidates inspected on this page","not a live filesystem","not clearance",
    "Snapshot reported local changes","Ahead of the cached upstream","Stale / current state unknown","detached HEAD","Evidence for the selected target is unknown"])
    assert(html.includes(text),text);
  assert(!/PRIVATE-|FOREIGN-|<img|data-ka|data-goal-edit/.test(html));assert.match(html,/&lt;img/);
  const tasks=await read({...input,section:"completed_tasks"});
  for(const text of [head,resultSha,"Latest attempt&#39;s cited finish observation","Legacy task report, not a finish citation",
    "Latest attempt has no usable cited finish revision","Latest integration report says failed"])assert(tasks.includes(text),text);
  assert(!tasks.includes("PRIVATE-"));
  const taskDetail=await read({project:scope.project,team:scope.team,area:"work",task_id:task.id},"git-attention-task");
  assert.match(taskDetail,/PRIVATE-TASK-TITLE &lt;img/);assert(!taskDetail.includes("<img"));assert.match(taskDetail,/data-recovery-attempts/);
  for(const s of [{team:"other"},{project:"other"},{area:"other"},{area:undefined}])
    assert.match(await read({project:scope.project,team:scope.team,area:"work",task_id:task.id,...s},"git-attention-task"),/Task unavailable in this scope/);
  const empty=await read({...input,section:"expired_reservations"});
  assert.match(empty,/Candidates inspected on this page: 64/);assert.match(empty,/No qualifying records in this candidate window/);
  assert(!empty.includes("ctx-recovery-item"));
  const expiration=await read(nextParams(empty));assert.match(expiration,/Expired reservation #/);assert(!expiration.includes("src/"));
  const reservation=await read({...scope,reservation_id:expired!.id},"git-attention-reservation");
  assert.match(reservation,/src\/&lt;img/);assert(!reservation.includes("<img"));
  assert.match(await read({...scope,team:"other",reservation_id:expired!.id},"git-attention-reservation"),/unavailable in this scope/);
  const tiny=await read({...input,budget_chars:512});assert.match(tiny,/Next record exceeds/);
  const retry=nextParams(tiny);assert.equal(retry.before_cursor,undefined);assert(Number(retry.budget_chars)>512);
  const expanded=await read(retry);assert.match(expanded,new RegExp("Worktree observation #"+sample.items[0]!.id));
  const one=await read({...input,limit:1});const next=nextParams(one);assert(next.before_cursor);
  assert(!((await read(next)).includes("Worktree observation #"+first.id+"</h3>")));
  for(const change of [{repo_id:"other"},{team:"other"},{project:"other"},{target_ref:"other"},{section:"completed_tasks"},{stale_after_ms:1000}])
    await read({...next,...change},"git-attention",400);
  assert.match(await read({project:scope.project,repo_id:scope.repo_id,target_ref:target}),/FOREIGN-UNTEAMED/);
  assert.match(await read({...input,repo_id:"absent"}),/No matching records at this read/);
  const unreadable=await read({...input,project:"malformed"});assert.match(unreadable,/cannot be read safely/);assert(!unreadable.includes("PRIVATE-CORRUPT-BLOB"));
  for(const bad of [{project:undefined},{repo_id:undefined},{target_ref:undefined},{team:"*"},{team:""},{target_ref:" main "},
    {section:"other"},{before_cursor:"123"},{limit:0},{budget_chars:511},{stale_after_ms:999},{unexpected:"x"}])await read({...input,...bad},"git-attention",400);
  assert.equal((await fetch(base+path+"?"+query(input)+"&team=other")).status,400);
  assert.equal((await fetch(base+path+"?"+query(input),{method:"POST"})).status,400);
  assert.equal(changes(),baseline,"all HTTP reads are pure");
  console.log("PASS HTTP: exact scope, finish/legacy/missing provenance, corrected outcomes, sparse windows, budget retry, cursor binding and scoped inspections");

  if(process.argv.includes("--browser")){
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
    const browser=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL||"chrome"});
    const screenshots=mkdtempSync(join(tmpdir(),"bus-git-attention-screens-"));
    try{
      for(const width of [1280,375]){
        const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(10000);
        const reads:URL[]=[],errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
        await page.route("**/*",route=>{
          const r=route.request(),u=new URL(r.url());assert.equal(u.origin,base,"never fetch evidence URLs");
          assert.equal(r.method(),"GET","recovery and attempts must be strictly read-only");reads.push(u);return route.continue();
        });
        const form=page.locator("#ctxForm"),box=page.locator("#ctxResults");
        const section=form.getByLabel("Review section",{exact:true}),repo=form.getByLabel("Repository",{exact:true}),targetInput=form.getByLabel("Target ref",{exact:true});
        const mode=form.getByLabel("Git view",{exact:true});
        try{
          await page.goto(base+"/#p=recovery&t=dev&v=git");
          await mode.selectOption("git-attention");await box.getByText(/Select an exact repository and target/).waitFor();
          assert.equal(reads.filter(u=>u.pathname===path).length,0);
          await repo.fill(scope.repo_id);await targetInput.fill(target);await targetInput.press("Enter");
          await box.getByRole("heading",{name:"Recovery review / Worktrees",exact:true}).waitFor();
          assert.equal(await box.locator("img,script").count(),0);assert(!/PRIVATE-|FOREIGN-/.test(await box.innerText()));
          assert(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1));
          await form.getByLabel("Repository",{exact:true}).scrollIntoViewIfNeeded();
          await page.screenshot({path:join(screenshots,`recovery-controls-${width}.png`),fullPage:true});
          const row=(id:number)=>box.locator(".ctx-recovery-item").filter({has:page.getByRole("heading",{name:"Worktree observation #"+id,exact:true})});
          const cleanRow=row(clean.id);await cleanRow.getByText("No listed concerns in this snapshot; not clearance.",{exact:true}).waitFor();
          await cleanRow.getByRole("button",{name:"Inspect worktree",exact:true}).click();
          await cleanRow.getByRole("region",{name:"Inspect worktree",exact:true}).getByText("clean",{exact:true}).waitFor();
          const worktreeRequest=reads.filter(u=>u.pathname==="/api/context/git"&&u.searchParams.has("clone_id")).at(-1)!;
          assert.equal(worktreeRequest.searchParams.get("repo_id"),scope.repo_id);assert.equal(worktreeRequest.searchParams.get("worktree_id"),"clean");
          await cleanRow.getByRole("button",{name:"Inspect worktree",exact:true}).click();
          await form.getByLabel("Page budget (characters)",{exact:true}).fill("512");
          await box.getByText(/Next record exceeds this page budget/).waitFor();
          await box.getByRole("button",{name:/Load next record/}).click();await box.locator(".ctx-recovery-item").first().waitFor();
          assert.equal(reads.filter(u=>u.pathname===path).at(-1)!.searchParams.has("before_cursor"),false);
          await form.getByLabel("Page budget (characters)",{exact:true}).fill("12000");
          await section.selectOption("expired_reservations");await box.getByText(/No qualifying records in this candidate window/).waitFor();
          const pattern="**/api/context/git-attention?**";
          await page.route(pattern,route=>route.fulfill({status:500,json:{error:{message:"Temporary recovery read failure"}}}),{times:1});
          await box.getByRole("button",{name:"Continue recovery review",exact:true}).click();
          await box.getByRole("button",{name:"Retry recovery page",exact:true}).waitFor();
          assert.match(await box.innerText(),/^Temporary recovery read failure/);
          await box.getByRole("button",{name:"Retry recovery page",exact:true}).click();
          await box.getByRole("heading",{name:"Expired reservation #"+expired!.id,exact:true}).waitFor();
          await box.getByRole("button",{name:"Inspect reservation",exact:true}).click();
          await box.getByText("src/"+hostile+".ts",{exact:true}).waitFor();assert.equal(await box.locator("img").count(),0);
          await section.selectOption("completed_tasks");
          const taskRow=box.locator(".ctx-recovery-item").filter({has:page.getByRole("heading",{name:"Task recorded completed #"+task.id,exact:true})});
          await taskRow.getByText(head,{exact:true}).waitFor();assert.equal(await taskRow.getByText(later,{exact:true}).count(),2,"only cached upstream/target, not substituted finish HEAD");
          await taskRow.getByRole("button",{name:"Inspect delivery evidence",exact:true}).click();
          const delivery=taskRow.getByRole("region",{name:"Inspect delivery evidence",exact:true});
          await delivery.getByText("PRIVATE-DELIVERY-SUMMARY").first().waitFor();
          const deliveryRequest=reads.filter(u=>u.pathname==="/api/context/git-delivery").at(-1)!;
          assert.equal(deliveryRequest.searchParams.get("revision"),head);assert.equal(deliveryRequest.searchParams.get("target_ref"),target);
          await taskRow.getByRole("button",{name:"Inspect task and attempts",exact:true}).click();
          const taskDetail=taskRow.getByRole("region",{name:"Inspect task and attempts",exact:true});
          await taskDetail.getByRole("heading",{name:"Task #"+task.id+" / PRIVATE-TASK-TITLE "+hostile,exact:true}).waitFor();
          const attemptReads=()=>reads.filter(u=>u.pathname===`/api/tasks/${task.id}/work-attempts`);
          assert.equal(attemptReads().length,0);await taskDetail.getByText("Work attempts",{exact:true}).click();
          await taskDetail.getByRole("region",{name:"Attempt #"+start.attempt.id,exact:true}).waitFor();
          assert.equal(attemptReads()[0]!.searchParams.get("area"),"work");
          assert.equal(await taskDetail.getByRole("button",{name:/start|renew|finish|reconcile|release|assign/i}).count(),0);
          assert(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1));
          await taskRow.getByRole("heading").first().scrollIntoViewIfNeeded();
          await page.screenshot({path:join(screenshots,`recovery-${width}.png`),fullPage:true});

          // Invalidate in-flight pages on target, section, repository, and team changes.
          for(const filter of ["target_ref","section","repo_id","team"]){
            let release!:()=>void,entered!:()=>void;const hold=new Promise<void>(r=>{release=r;}),begun=new Promise<void>(r=>{entered=r;});
            await page.route(pattern,async route=>{const response=await route.fetch();entered();await hold;
              await route.fulfill(width===375?{status:500,json:{error:{message:"STALE RECOVERY FAILURE"}}}:{response});},{times:1});
            try{
              await targetInput.press("Enter");await begun;
              if(filter==="section")await section.selectOption("worktrees");
              else if(filter==="team"){
                await page.locator("#team-picker").selectOption("other");
                await mode.selectOption("git-attention");
                await repo.fill(scope.repo_id);await targetInput.fill(target);
              }else await form.locator(`[name=${filter}]`).fill(filter==="target_ref"?"refs/heads/unobserved":"other");
              await box.getByRole("region",{name:"Recovery review",exact:true}).waitFor();
            }finally{release();}
            await page.waitForLoadState("networkidle");
            assert.doesNotMatch(await box.innerText(),/STALE RECOVERY FAILURE/);
            await box.getByRole("region",{name:"Recovery review",exact:true}).waitFor();
            assert(!reads.filter(u=>u.pathname===path).at(-1)!.searchParams.has("before_cursor"));
          }
          assert.deepEqual(errors,[]);console.log(`PASS Chrome ${width}px: keyboard, sparse/budget/error paging, exact read-only inspect links, stale filter success/error and responsive wrapping`);
        }catch(error){console.error("Recovery browser state:",await box.innerText(),errors);throw error;}
        finally{await page.close();}
      }
      console.log("Screenshots: "+screenshots);
    }finally{await browser.close();}
  }
  assert.equal(changes(),baseline,"no recovery HTTP/browser read mutates the disposable database");
}finally{
  server.closeAllConnections();if(server.listening)await new Promise<void>(r=>server.close(()=>r()));
  closeDb();rmSync(dir,{recursive:true,force:true});
  if(previousDir===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previousDir;
}
