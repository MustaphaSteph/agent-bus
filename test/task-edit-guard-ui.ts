import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

const previousDir = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(), "bus-task-edit-guard-ui-"));
process.env.AGENT_BUS_DIR = dir;
const { taskEditGuardScript } = await import("../src/cli/work-attempts-ui.js");
const format = runInNewContext(taskEditGuardScript + ";({guard:taskEditGuardLines,binding:editBindingLines})") as {
  guard(input: unknown): string[]; binding(input: unknown): string[] | null;
};
const at = Date.now(), hostile = 'src/<img src=x onerror="alert(1)">.ts';
const binding = { repo_id: "repo", reservation_id: 1, accepted_version: 2, paths: [hostile],
  bound_by: "worker", bound_at: at };
const redacted = { cross_team: true, paths: [hostile], reservation_id: 987654, by_agent: "FOREIGN-IDENTITY",
  team: "FOREIGN-TEAM", expires_at: at, secret: "FOREIGN-SECRET" };
const guard = { binding, status: "active", as_of: at, expires_at: at + 60000, advisory: true,
  conflicts: [{ reservation_id: 5, by_agent: "peer", expires_at: at + 30000, paths: [hostile] }, redacted], conflicts_truncated: true };
try {
  for (const status of ["active","expired","released","stale","conflicted","override"]) {
    const text = format.guard({ ...guard, status }).join("\n");
    assert(text.includes("at read")); assert(text.includes(new Date(at).toISOString()));
    assert(text.includes("not edit permission")); assert(text.includes(hostile));
    assert(text.includes("Same-team overlap: reservation #5 / peer"));
    assert(text.includes("Other-team overlap")); assert(text.includes("warnings truncated"));
    assert.doesNotMatch(text, /FOREIGN-|987654/);
  }
  const withheld = format.guard({ ...guard, status:"stale", binding:null }).join("\n");
  assert.match(withheld, /details withheld/); assert.doesNotMatch(withheld, /repo|worker|peer|FOREIGN-|src\//);
  assert.match(format.guard({ ...guard, expires_at:null }).join("\n"), /expires at: Unknown/);
  assert.match(format.guard({ ...guard, conflicts:Array(101).fill(redacted), conflicts_truncated:false }).join("\n"), /warnings truncated/);
  for (const invalid of [null, { ...guard, advisory:false }, { ...guard, as_of:NaN }, { ...guard, binding:{} }])
    assert.match(format.guard(invalid).join("\n"), /unavailable/);
  assert.equal(format.binding({ ...binding, paths:Array(101).fill("x") }), null);
  console.log("PASS render contract: all statuses, read-time expiry, pinned task paths, malformed data and bounded redaction");

  if (!process.argv.includes("--render-only")) {
    const bus = await import("../src/bus.js");
    const { getDb, closeDb } = await import("../src/db.js");
    const { createUiServer } = await import("../src/cli/ui.js");
    const server = createUiServer();
    const scope = { project:"guard-ui", team:"review", area:"work" }, holder = { agent:"worker", session_id:"guard-session" };
    try {
      bus.register({ ...scope, name:"requester" });bus.register({ ...scope, name:holder.agent, session_id:holder.session_id });
      const task = bus.createTask({ ...scope, requested_by:"requester", title:"Guarded editing", mode:"edit_files", edit_scope:[hostile] });
      const reservation = bus.reserveEdits({ project:scope.project, team:scope.team, repo_id:"repo", by_agent:holder.agent,
        task_id:task.id, paths:["src/","extra-advisory/"], request_id:randomUUID(), ttl_seconds:900 }).reservation;
      const reference = { repo_id:"repo", reservation_id:reservation.id, expected_version:reservation.version };
      const claim = { agent:holder.agent, task_id:task.id, edit_reservation:reference };
      bus.claimTask(claim);
      const work = { ...scope, ...holder, task_id:task.id };
      const started = bus.changeWorkAttempt({ ...work, action:"start" });
      assert(started.attempt);
      const sourceBinding = (started.attempt as unknown as {edit_reservation:typeof binding}).edit_reservation;
      assert(sourceBinding, "Backend must provide the pinned edit_reservation before integration can pass");
      bus.changeWorkAttempt({ ...work, action:"finish", attempt_id:started.attempt.id, lease_token:started.lease_token,
        outcome:"succeeded", summary:"Reported fixture completion" });
      const replacement = bus.reserveEdits({ project:scope.project, team:scope.team, repo_id:"repo", by_agent:holder.agent,
        task_id:task.id, paths:["src/"], request_id:randomUUID(), ttl_seconds:900, allow_conflicts:true }).reservation;
      bus.register({name:"foreign-worker",project:scope.project,team:"foreign-team"});
      bus.reserveEdits({project:scope.project,team:"foreign-team",repo_id:"repo",by_agent:"foreign-worker",paths:["src/"],
        request_id:randomUUID(),allow_conflicts:true});
      bus.send({from:"requester",to:holder.agent,content:"Fixture follow-up",work:{intent:"request",action_required:true,
        task_id:task.id,summary:"Next task batch",requested_action:"Inspect the next fixture batch"}});
      const fresh = bus.changeWorkAttempt({ ...work, action:"start", edit_reservation:{
        repo_id:"repo", reservation_id:replacement.id, expected_version:replacement.version } });
      assert(fresh.attempt);
      const legacy = bus.createTask({ ...scope, requested_by:"requester", title:"Legacy task" });
      const moved = bus.createTask({ ...scope, requested_by:"requester", title:"Moved task", mode:"edit_files", edit_scope:["other/"] });
      const moving = bus.reserveEdits({ project:scope.project, team:scope.team, repo_id:"repo", by_agent:holder.agent,
        task_id:moved.id, paths:["other/"], request_id:randomUUID() }).reservation;
      const claimMoved = {agent:holder.agent,task_id:moved.id,edit_reservation:{repo_id:"repo",reservation_id:moving.id,expected_version:1}};
      bus.claimTask(claimMoved);
      getDb().prepare("UPDATE tasks SET area='new-area' WHERE id=?").run(moved.id);
      const changes = () => getDb().prepare("SELECT total_changes()").pluck().get();
      const baseline = changes();
      await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
      const addr=server.address();assert(addr && typeof addr==="object");const base="http://127.0.0.1:"+addr.port;
      const endpoint="/api/tasks/"+task.id+"/work-attempts";
      const read = async (id=task.id, s=scope) => {
        const response=await fetch(base+"/api/tasks/"+id+"/work-attempts?"+new URLSearchParams(s));
        assert.equal(response.status,200);return response.json();
      };
      const pageData=await read();
      assert.equal(pageData.edit_guard.status,"override");assert.equal(pageData.edit_guard.binding.reservation_id,replacement.id);
      assert.deepEqual(pageData.edit_guard.conflicts.find((c:{cross_team?:boolean})=>c.cross_team),{cross_team:true,paths:[hostile]});
      assert(!JSON.stringify(pageData).includes("foreign-worker"));assert(!JSON.stringify(pageData).includes("foreign-team"));
      assert.deepEqual(pageData.attempts.find((a:{id:number})=>a.id===started.attempt!.id).edit_reservation,sourceBinding);
      assert(!("edit_guard" in await read(legacy.id)));
      const movedPage=await read(moved.id,{...scope,area:"new-area"});
      assert.equal(movedPage.edit_guard.status,"stale");assert.equal(movedPage.edit_guard.binding,null);
      const clock=Date.now;
      try {
        Date.now=()=>replacement.expires_at+1;
        const expired=await read();assert.equal(expired.edit_guard.status,"expired");
        assert.equal(expired.edit_guard.expires_at,replacement.expires_at);
      }finally{Date.now=clock;}
      assert.equal(changes(),baseline);
      console.log("PASS real HTTP: refreshed binding, immutable attempt citation, expiry, redacted conflicts, legacy omission and moved-scope withholding");
      if(process.argv.includes("--browser")){
        const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
        const browser=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL||"chrome"});
        try {
          for(const width of [1280,375]){
            const page=await browser.newPage({viewport:{width,height:820}});
            try {
              await page.route("**/*",route=>{
                assert.equal(new URL(route.request().url()).origin,base);assert.equal(route.request().method(),"GET");return route.continue();
              });
              await page.goto(base+"/#p=guard-ui&t=review&v=kanban");
              const open=async(id:number)=>{
                await page.evaluate(id=>(window as any).openTask(id),id);
                await page.locator("#workAttempts summary").waitFor();
              };
              await open(task.id);
              const panel=page.locator("#workAttempts"),toggle=panel.locator("summary");
              await toggle.click();
              const current=panel.getByRole("region",{name:"Current advisory edit guard"});
              await current.getByText(/Conflict override at read/).waitFor();
              const pinned=panel.getByRole("region",{name:"Attempt #"+started.attempt!.id,exact:true}).getByRole("region",{name:"Pinned edit reservation"});
              assert((await pinned.innerText()).includes("Reservation #"+reservation.id+" /"));
              assert((await current.innerText()).includes("Reservation #"+replacement.id+" /"));
              assert((await current.innerText()).includes("Other-team overlap"));
              assert(!(await current.innerText()).includes("extra-advisory"));
              assert.equal(await panel.locator("img,a,script").count(),0);
              assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
              // Exercise every DTO state using the actual timeline and its existing request boundary.
              for(const status of ["active","expired","released","stale","conflicted","override"]){
                await toggle.click();
                await page.route("**"+endpoint+"?**",route=>route.fulfill({json:{...pageData,edit_guard:{...guard,status}}}),{times:1});
                await toggle.click();await current.getByText(new RegExp("As of "+new Date(at).toISOString().replace(/[.*+?^${}()|[\]\\]/g,"\\$&"))).waitFor();
                assert.doesNotMatch(await current.innerText(),/FOREIGN-|987654/);
                assert.equal(await current.locator("img").count(),0);
              }
              await toggle.click();
              await page.route("**"+endpoint+"?**",route=>route.fulfill({status:500,json:{error:{message:"Temporary guard read failure"}}}),{times:1});
              await toggle.click();await panel.getByText("Temporary guard read failure",{exact:true}).waitFor();
              assert(!(await panel.innerText()).includes("Reservation #"));
              await panel.getByRole("button",{name:"Latest timeline"}).click();
              await current.getByText(/Conflict override at read/).waitFor();
              await open(legacy.id);await toggle.click();await panel.getByText("No attempts.",{exact:true}).waitFor();
              assert.equal(await current.isVisible(),false);
              await open(moved.id);await toggle.click();await current.getByText(/prior binding details withheld/).waitFor();
              assert(!(await current.innerText()).includes("repo"));
              await open(task.id);
              let release!:()=>void;const held=new Promise<void>(r=>{release=r;});
              await page.route("**"+endpoint+"?**",async route=>{
                const response=await route.fetch();await held;
                if(width===375)await route.fulfill({status:400,json:{error:{message:"late private guard error"}}});
                else await route.fulfill({response});
              },{times:1});
              try {
                await Promise.all([page.waitForRequest(r=>new URL(r.url()).pathname===endpoint),toggle.click()]);
                await open(legacy.id);await toggle.click();await panel.getByText("No attempts.",{exact:true}).waitFor();
              }finally{release();}
              await page.waitForLoadState("networkidle");
              assert.doesNotMatch(await panel.innerText(),/Reservation #|late private guard error/);
              assert.equal(changes(),baseline);
            }finally{await page.close();}
          }
          console.log("PASS Chrome 375/1280: literal paths, advisory states, pinned citations, legacy/moved task and stale success/error");
        }finally{await browser.close();}
      }
      bus.updateEditReservation({project:scope.project,team:scope.team,repo_id:"repo",by_agent:holder.agent,
        reservation_id:replacement.id,expected_version:replacement.version,action:"release"});
      const afterRelease=changes(),releasedPage=await read();
      assert.equal(releasedPage.edit_guard.status,"released");
      assert.deepEqual(releasedPage.attempts.find((a:{id:number})=>a.id===started.attempt!.id).edit_reservation,sourceBinding);
      assert.equal(changes(),afterRelease);console.log("PASS real HTTP: release changes live guard, not historical citation; reads do not write");
    }finally{
      server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
      closeDb();
    }
  }
} finally {
  if(previousDir===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previousDir;
  rmSync(dir,{recursive:true,force:true});
}
