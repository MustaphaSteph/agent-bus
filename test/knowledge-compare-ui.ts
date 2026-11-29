import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir=mkdtempSync(join(tmpdir(),"bus-knowledge-compare-"));
process.env.AGENT_BUS_DIR=dir;
const bus=await import("../src/bus.js");
const {getDb,closeDb}=await import("../src/db.js");
const {createUiServer}=await import("../src/cli/ui.js");
const server=createUiServer();
const scope={project:"compare-ui",team:"reviewers",repo_id:"main"};
const key='decision&"42', revision={...scope,key,version:"2"};
const oldContent="Before\n<img src=x onerror=alert(1)>", newContent="After\n"+"unbroken".repeat(60);
const oldRef="https://example.invalid/ref?x=<before>", newRef="https://example.invalid/ref?x=<after>";
try {
  bus.register({name:"writer",project:scope.project,team:scope.team});
  const initial={...scope,key,by_agent:"writer",kind:"lesson" as const,status:"proposed" as const,
    title:"Original",summary:"Same summary",content:oldContent,paths:["old/file.ts"],evidence:[{source:"url" as const,ref:oldRef}]};
  const second={...initial,status:"active" as const,title:"Edited",content:newContent,paths:["new/file.ts"],evidence:[{source:"url" as const,ref:newRef}]};
  bus.writeKnowledge({...initial,expected_version:0});
  bus.writeKnowledge({...second,expected_version:1});
  bus.writeKnowledge({...second,expected_version:2});
  for(const other of [{project:"other-project"},{team:"other-team"},{repo_id:"other-repo"},{team:undefined,repo_id:undefined}]){
    for(const v of [0,1])bus.writeKnowledge({...initial,...other,status:"active",content:"Decoy "+v,title:"Decoy",expected_version:v});
  }
  // Simulate an incomplete imported history without disabling the append-only guards.
  getDb().prepare(`INSERT INTO knowledge_revisions(project,team,repo_id,key,version,kind,status,title,summary,content,paths,evidence,pinned,by_agent,created_at)
    VALUES (?,?,?,'gap',2,'lesson','active','Incomplete','','gap content','[]','[]',0,'writer',?)`)
    .run(scope.project,scope.team,scope.repo_id,Date.now());
  const changeCount=()=>getDb().prepare("SELECT total_changes()").pluck().get();
  const start=changeCount();
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const addr=server.address();assert(addr && typeof addr==="object");
  const base="http://127.0.0.1:"+addr.port,path="/api/context/compare";
  const url=(fields:Record<string,string>)=>base+path+"?"+new URLSearchParams(fields);
  const getHtml=async(fields:Record<string,string>)=>{
    const r=await fetch(url(fields));assert.equal(r.status,200);return (await r.json() as {html:string}).html;
  };
  const comparison=await getHtml(revision);
  for(const label of ["Changes from v1 to v2","Before (v1)","After (v2)","Status","Paths","Evidence","Content",
    "old/file.ts","new/file.ts","proposed","active","&lt;img","&lt;before&gt;","&lt;after&gt;"]) assert(comparison.includes(label),label);
  assert(!/Decoy|<img|href=|Same summary/.test(comparison));
  assert.match(await getHtml({...revision,version:"3"}),/No field changes/);
  assert.match(await getHtml({...revision,key:"gap"}),/Revision 1 was not found/);
  assert.match(await getHtml({...revision,version:"4"}),/Revision 4 was not found/);
  assert.match(await getHtml({project:scope.project,key,version:"2"}),/Decoy/);
  for(const r of [await fetch(url({...revision,version:"1"})),await fetch(url(revision)+"&team=other-team"),
      await fetch(url({...scope,key})),await fetch(url(revision),{method:"POST"})])assert.equal(r.status,400);
  console.log("PASS HTTP: exact consecutive revisions, escaped fields, nullable scope, missing history and no changes");

  if(process.argv.includes("--browser")){
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
    const browser=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL||"chrome"});
    try{
      for(const width of [1280,390]){
        const page=await browser.newPage({viewport:{width,height:820}});
        try{
          const reads:URL[]=[];
          await page.route("**/*",route=>{
            const u=new URL(route.request().url());assert.equal(u.origin,base);
            assert.equal(route.request().method(),"GET");if(u.pathname===path)reads.push(u);
            return route.continue();
          });
          await page.goto(base+"/#p=compare-ui&t=reviewers&v=knowledge");
          const box=page.locator("#ctxResults");
          const detail=box.getByRole("button",{name:"Edited",exact:true});
          const compare=box.getByRole("button",{name:"Compare with previous",exact:true});
          const prev=box.getByRole("button",{name:"Previous revision",exact:true});
          const panel=box.getByRole("region",{name:"Revision comparison"});
          await detail.click();await compare.waitFor();assert.equal(reads.length,0);
          await compare.click();await panel.getByText("No field changes.",{exact:true}).waitFor();
          assert.equal(reads[0]!.searchParams.get("version"),"3");
          await prev.click();await compare.waitFor();assert.equal(await compare.getAttribute("aria-expanded"),"false");
          assert.equal(reads.length,1);
          await compare.focus();await page.keyboard.press("Enter");
          await panel.getByRole("heading",{name:"Changes from v1 to v2"}).waitFor();
          assert.deepEqual(Object.fromEntries(reads[1]!.searchParams),revision);
          assert.equal(await compare.getAttribute("aria-expanded"),"true");
          for(const [label,oldValue,newValue] of [["Content",oldContent,newContent],["Status","proposed","active"],
              ["Evidence",oldRef,newRef],["Paths","old/file.ts","new/file.ts"]]){
            const section=panel.locator("section").filter({has:page.getByRole("heading",{name:label,exact:true})});
            assert.deepEqual(await section.locator("dt").allTextContents(),["Before (v1)","After (v2)"]);
            const values=await section.locator("dd").allTextContents();assert(values[0].includes(oldValue) && values[1].includes(newValue));
          }
          assert.equal(await panel.locator("img, a, script").count(),0);
          assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));
          await compare.click();assert.equal(await panel.count(),0);
          const routePattern="**/api/context/compare?**";
          await page.route(routePattern,route=>route.fulfill({status:500,json:{error:{message:"Comparison fixture error"}}}));
          await compare.click();await panel.getByText(/Unable to compare revisions: Comparison fixture error/).waitFor();
          await compare.click();await page.unroute(routePattern);

          // Navigate away while a success (desktop) or error (mobile) is in flight.
          let release!:()=>void;
          const hold=new Promise<void>(resolve=>{release=resolve;});
          await page.route(routePattern,async route=>{
            const response=await route.fetch();await hold;
            return width===390?route.fulfill({status:500,json:{error:{message:"late error sentinel"}}}):route.fulfill({response});
          });
          try{
            await Promise.all([page.waitForRequest(r=>new URL(r.url()).pathname===path),compare.click()]);
            await box.getByRole("button",{name:"Back to results"}).click();
            const form=page.locator("#ctxForm");await form.getByLabel("Team",{exact:true}).fill("other-team");
            await form.getByRole("button",{name:"Apply"}).click();await box.getByRole("button",{name:"Decoy",exact:true}).click();
            await box.getByRole("heading",{name:"Decoy",exact:true}).waitFor();
          } finally {release();}
          await page.waitForLoadState("networkidle");
          assert(!/late error sentinel|Changes from v1|Unable to compare/.test(await box.innerText()));
          assert.equal(await compare.getAttribute("aria-expanded"),"false");
          await prev.click();await box.getByText("Decoy 0",{exact:true}).waitFor();
          assert.equal(await compare.count(),0);
        } finally {await page.close();}
      }
      console.log("PASS desktop/mobile Chrome: explicit keyboard comparison, exact historical version, inert values, errors and stale scope");
    } finally {await browser.close();}
  }
  assert.equal(changeCount(),start,"comparison and navigation must not write");
} finally {
  server.closeAllConnections();if(server.listening)await new Promise<void>(r=>server.close(()=>r()));
  closeDb();rmSync(dir,{recursive:true,force:true});
}
