import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir=mkdtempSync(join(tmpdir(),"goal-attempt-ui-"));
process.env.AGENT_BUS_DIR=dir;
const bus=await import("../src/bus.js");
const {getDb,closeDb}=await import("../src/db.js");
const {createUiServer}=await import("../src/cli/ui.js");
const {renderGoalStatus}=await import("../src/cli/context-ui.js");
const server=createUiServer();
const scope={project:"goal-attempts",team:"reviewers"}, full={...scope,area:"work"};
const holder={agent:"worker",session_id:"fixture-session"};
try{
  bus.register({...scope,name:"lead"});bus.register({...full,name:"requester"});bus.register({...full,name:holder.agent,session_id:holder.session_id});
  const task=(title:string,area?:string)=>bus.createTask({...scope,area,title,requested_by:area===full.area?"requester":"lead"});
  for(let i=0;i<121;i++)task("Board fixture "+i);
  const linked=task("Outside the board",full.area),noArea=task("No area assigned");
  const moved=[task("Old desktop title","desk"),task("Old mobile title","desk")];
  const key={...full,task_id:linked.id};bus.assignTask({task_id:linked.id,to_agent:holder.agent});
  const obs=(branch:string,head:string,dirty:boolean,taskId=linked.id)=>bus.recordGitObservation({...scope,
    repo_id:"repo",clone_id:"fixture-clone",worktree_id:"reused-tree",by_agent:"worker",task_id:taskId,
    observation:{observed_at:Date.now(),head,branch,target_ref:"origin/main",target_sha:null,target_ancestor:null,upstream:null,upstream_sha:null,
      changed_paths:dirty?["src/a.ts"]:[],ahead:null,behind:null,consistent:true,errors:[],
      coverage:{files_truncated:false,ignored_files:false,remote:"cached"},
      dirty:{staged:0,unstaged:dirty?1:0,untracked:0,conflicted:0},dirty_fingerprint:"f".repeat(64)}});
  function finish(summary:string,git_observation_id?:number){
    const s=bus.changeWorkAttempt({...key,...holder,action:"start"});
    bus.changeWorkAttempt({...key,...holder,action:"finish",attempt_id:s.attempt!.id,lease_token:s.lease_token,
      outcome:"succeeded",summary,git_observation_id});
    return s.attempt!.id;
  }
  const more=()=>bus.send({from:"requester",to:"worker",content:"Fixture request",work:{intent:"request",
    action_required:true,task_id:linked.id,summary:"Next step",requested_action:"Inspect fixture"}});
  const one=obs("before/<img>","a".repeat(40),false),a=finish("First report",one.id);
  more();const two=obs("second/branch","b".repeat(40),true),b=finish("Second report",two.id);
  more();const c=finish("No evidence");more();const d=finish("Unresolvable citation");
  obs("LATEST-MUST-NOT-APPEAR","c".repeat(40),true);
  // Simulate a retained but mismatched reference. It cannot resolve to another task's snapshot.
  const foreign=obs("FOREIGN-SNAPSHOT","d".repeat(40),false,noArea.id);
  getDb().prepare("UPDATE execution_attempts SET git_observation_id=? WHERE id=?").run(foreign.id,d);
  const goal={...scope,by_agent:"lead",goal_id:"rollout",title:"Rollout goal",expected_version:0,
    data:{owner:"lead",objective:"Check reports",summary:"Historical summary",next_action:"Review",state:"active" as const,
      task_ids:[linked.id,noArea.id,...moved.map(t=>t.id)]}};
  bus.writeGoalStatus(goal);bus.writeGoalStatus({...goal,expected_version:1,data:{...goal.data,summary:"Newer summary"}});
  const historical=bus.getGoalStatus({...scope,goal_id:goal.goal_id,version:1});
  const [visible]=historical.linked_tasks;assert(visible && "lookup" in visible);assert.deepEqual(visible.lookup,key);
  for(const bad of [undefined,{...key,task_id:noArea.id},{...key,team:"elsewhere"},{...key,area:"*"}]){
    const html=renderGoalStatus({...historical,linked_tasks:[{...visible,lookup:bad!}]});
    assert(!html.includes("data-goal-attempts") && !html.includes(linked.title));
  }
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const addr=server.address();assert(addr && typeof addr==="object");const base="http://127.0.0.1:"+addr.port;
  const timeline="/api/tasks/"+linked.id+"/work-attempts";
  const rev="/api/context/detail?"+new URLSearchParams({...scope,key:"__goal_status__/rollout",version:"1"});
  const changes=()=>getDb().prepare("SELECT total_changes()").pluck().get();
  let baseline=changes();
  const detail=await (await fetch(base+rev)).json();
  assert(detail.html.includes("Historical summary") && !detail.html.includes("First report"));
  assert(!bus.listTasks({...scope,include_terminal:true,limit:120}).some(t=>t.id===linked.id));
  const pageData=await (await fetch(base+timeline+"?"+new URLSearchParams(full))).json();
  assert.deepEqual(pageData.attempts.map((v:{git_observation_id:number|null})=>v.git_observation_id),[foreign.id,null,two.id,one.id]);
  assert.equal(pageData.attempts[0].git_observation,null);
  assert(!JSON.stringify(pageData).includes("LATEST-MUST-NOT-APPEAR") && !JSON.stringify(pageData).includes("FOREIGN-SNAPSHOT"));
  assert.equal((await fetch(base+timeline+"?"+new URLSearchParams(scope))).status,400);
  assert.equal(changes(),baseline);
  console.log("PASS HTTP: exact nonboard lookup, two pinned citations, no-citation and unavailable projections");

  if(process.argv.includes("--browser")){
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
    const browser=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL||"chrome"});
    try {
      for(const [idx,width] of [1280,390].entries()){
        const page=await browser.newPage({viewport:{width,height:820}});
        try {
          const reads:URL[]=[];
          await page.route("**/*",route=>{
            const u=new URL(route.request().url());assert.equal(u.origin,base);assert.equal(route.request().method(),"GET");
            if(/^\/api\/tasks\/\d+/.test(u.pathname)){assert(u.pathname.endsWith("/work-attempts"));reads.push(u);}
            return route.continue();
          });
          await page.goto(base+"/#p=goal-attempts&t=reviewers&v=knowledge");
          const box=page.locator("#ctxResults");
          await box.getByRole("button",{name:"Rollout goal"}).click();
          await box.getByRole("button",{name:"Previous revision"}).click();
          await box.getByText("Historical summary",{exact:true}).waitFor();
          const panel=(id:number)=>box.locator("[data-goal-attempts]").filter({hasText:"Work attempts for task #"+id});
          const work=panel(linked.id),toggle=work.locator("summary");assert.equal(reads.length,0);
          await toggle.focus();await page.keyboard.press("Enter");
          const attempt=(id:number)=>work.getByRole("region",{name:"Attempt #"+id,exact:true});
          await attempt(a).waitFor();assert.deepEqual(Object.fromEntries(reads[0]!.searchParams),full);
          for(const [n,g,state] of [[a,one,"reported clean"],[b,two,"reported dirty"]] as const){
            const text=await attempt(n).innerText();
            for(const v of ["Historical Git observation #"+g.id,g.repo_id,g.clone_id,g.worktree_id,g.by_agent,
              new Date(g.observation.observed_at).toISOString(),g.observation.head,g.observation.branch,state])assert(text.includes(v!),String(v));
          }
          await attempt(c).getByText("No Git observation cited.",{exact:true}).waitFor();
          await attempt(d).getByText("Cited Git observation #"+foreign.id+" unavailable.",{exact:true}).waitFor();
          assert(!/LATEST-MUST-NOT-APPEAR|FOREIGN-SNAPSHOT/.test(await work.innerText()));
          assert.equal(await work.locator("img, a").count(),0);assert(await work.evaluate(el=>el.scrollWidth<=el.clientWidth));
          const nullPanel=panel(noArea.id);await nullPanel.locator("summary").click();await nullPanel.getByText("No attempts.").waitFor();
          assert.deepEqual(Object.fromEntries(reads.at(-1)!.searchParams),scope);
          assert.equal(changes(),baseline);
          const moving=moved[idx]!;
          getDb().prepare("UPDATE tasks SET team='elsewhere',title='MOVED PRIVATE TITLE' WHERE id=?").run(moving.id);
          baseline=changes();
          await panel(moving.id).locator("summary").click();await box.getByText("Task #"+moving.id+" unavailable in this scope.",{exact:true}).waitFor();
          assert(!(await box.innerText()).includes(moving.title));assert(!(await box.innerText()).includes("MOVED PRIVATE TITLE"));
          assert.equal(reads.at(-1)!.searchParams.get("team"),scope.team);

          await toggle.click(); // Close, then delay the next explicit read across a revision switch.
          let release!:()=>void;const held=new Promise<void>(r=>{release=r;});
          await page.route("**"+timeline+"?**",async route=>{
            const response=await route.fetch();await held;
            return width===390?route.fulfill({status:400,json:{error:{code:"TASK_NOT_FOUND",message:"stale private error"}}}):route.fulfill({response});
          });
          try {
            await Promise.all([page.waitForRequest(r=>new URL(r.url()).pathname===timeline),toggle.click()]);
            await box.getByRole("button",{name:"Latest revision"}).click();
            await box.getByText("Newer summary",{exact:true}).waitFor();
          } finally {release();}
          await page.waitForLoadState("networkidle");
          assert.equal(await toggle.count(),1);assert.equal(await work.evaluate(el=>el.open),false);
          assert(!/First report|stale private error|MOVED PRIVATE TITLE/.test(await box.innerText()));
          assert.equal(changes(),baseline);
        } finally {await page.close();}
      }
      console.log("PASS desktop/mobile Chrome: explicit historical-goal drilldown, exact Git observations, moved task and stale responses");
    } finally {await browser.close();}
  }
} finally {
  server.closeAllConnections();if(server.listening)await new Promise<void>(r=>server.close(()=>r()));
  closeDb();rmSync(dir,{recursive:true,force:true});
}
