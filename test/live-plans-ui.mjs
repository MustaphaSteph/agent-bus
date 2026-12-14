import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {tsImport} from "tsx/esm/api";
const dir=mkdtempSync(join(tmpdir(),"agent-bus-live-browser-"));
process.env.AGENT_BUS_DIR=dir;
const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
const bus=await tsImport("../src/bus.ts",import.meta.url);
const {createUiServer}=await tsImport("../src/cli/ui.ts",import.meta.url);
const {closeDb}=await tsImport("../src/db.ts",import.meta.url);
const server=createUiServer();
server.listen(0,"127.0.0.1");
await once(server,"listening");
const base="http://127.0.0.1:"+server.address().port;
let browser;
try{
  const s={project:"studio",team:"core"};
  bus.register({...s,name:"codex"});
  const names=["Verify the template migration","Preserve line breaks","Cross-check existing templates","Compare preview and export","Audit accessibility"];
  const ids=names.map(title=>bus.createTask({...s,requested_by:"codex",title}).id);
  bus.claimTask({task_id:ids[0],agent:"codex"});
  const plan={...s,key:"live:editor",by_agent:"codex",kind:"plan",status:"proposed",title:"Scenes work plan",
    summary:"Keep existing templates editable while adding new typography controls.",expected_version:0,
    content:"## Template reliability\n- #1\n- #2\n- #3\n## Verification\n- #4\n- #5"};
  bus.writeKnowledge(plan);
  assert.equal((await fetch(base+"/api/plans?project=studio&view=plan")).status,403);
  browser=await chromium.launch({headless:true});
  const errors=[];
  for(const width of [375,1120,1440]){
    const page=await browser.newPage({viewport:{width,height:880},colorScheme:width===375?"dark":"light"});
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(9000);
    await page.goto(base+"/plans?project=studio&team=core");
    await page.locator("#cockpit-sidebar").waitFor({state:"attached"});
    if(width===375){
      await page.locator("#plan-menu").click();
      await page.locator("#cockpit-sidebar").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("#cockpit-sidebar").waitFor({state:"hidden"});
    }
    await page.locator('a[href*="plan_key"]').first().click();
    await page.locator("progress").waitFor();
    assert.equal(await page.locator(".task").count(),5);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert(await page.locator("#plan-panel #scroll").evaluate(el=>el.scrollWidth<=el.clientWidth));
    const search=page.getByRole("searchbox",{name:"Search tasks"});
    await search.fill("export");
    assert.equal(await page.locator(".task").count(),1);
    await search.fill("");
    await page.getByRole("button",{name:"Collapse all phases"}).click();
    assert.equal(await page.locator(".phase[open]").count(),0);
    await page.locator('[data-phase="1"]').click();
    assert.equal(await page.locator('.phase[open]').count(),1);
    await page.locator('[data-fold="0"] summary').first().click();
    await page.locator('#plan-panel h1').scrollIntoViewIfNeeded();
    if(process.env.AGENT_BUS_UI_ARTIFACTS)await page.screenshot({path:join(process.env.AGENT_BUS_UI_ARTIFACTS,"plans-"+width+".png")});
    await page.getByRole("button",{name:"Working"}).click();
    assert.equal(await page.locator(".task").count(),1);
    await page.locator(".task summary").click();
    await page.getByText("Deployment unknown.").waitFor();
    await page.getByRole("button",{name:"Follow plan"}).click();
    await page.getByRole("button",{name:"Mark seen"}).click();
    await page.getByText("No new events.").waitFor();
    plan.expected_version++;
    bus.writeKnowledge({...plan,title:"Revised <img src=x> "+width});
    await page.getByRole("heading",{name:"Revised <img src=x> "+width}).waitFor();
    assert.equal(await page.locator("#plan-panel img").count(),0);
    assert.equal(await page.locator(".task[open]").count(),1);
    await page.reload();
    await page.getByRole("button",{name:"Following"}).waitFor();
    await page.getByText("Plan revised").first().waitFor();
    await page.locator("#plan-panel #home").click();
    await page.getByRole("heading",{name:"Project catch-up"}).waitFor();
    await page.goBack();
    await page.locator("#plan-panel progress").waitFor();
    await page.close();
  }
  assert.deepEqual(errors,[]);
  console.log("PASS live plan UI desktop and mobile: scope, filters, details, following, persisted cursor, revision polling, escaping");
}finally{
  await browser?.close();
  server.close();
  closeDb();
  rmSync(dir,{recursive:true,force:true});
}
