import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const dir = mkdtempSync(join(tmpdir(),"local-discovery-panels-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
let server, browser, closeDb;
try {
  const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
  const bus = await tsImport("../src/bus.ts",import.meta.url);
  const db = await tsImport("../src/db.ts",import.meta.url);
  closeDb = db.closeDb;
  const { createUiServer } = await tsImport("../src/cli/ui.ts",import.meta.url);
  const scope = {project:"atlas",team:"core"}, thread_id = "shared & <tag>";
  bus.register({name:"reader",...scope});
  for (const [name,where] of [["writer",scope],["mobile",{...scope,area:"ios"}],
    ["foreign",{...scope,team:"ops"}],["outside",{...scope,project:"other"}],["unassigned",{project:"atlas"}]]) {
    bus.register({name,...where});
    bus.send({from:name,to:"reader",thread_id,content:name+" notes for release"});
    bus.createTask({...where,thread_id,requested_by:name,title:name+" verification <img>"});
  }
  db.getDb().prepare("UPDATE messages SET created_at=? WHERE from_agent=?").run(86400000,"writer");
  const request = bus.send({from:"writer",to:"reader",thread_id,content:"Please review the release.",work:{
    intent:"review_request",action_required:true,summary:"Review checklist",requested_action:"Check release notes"}});
  const note = {...scope,by_agent:"writer",expected_version:0,key:"release",kind:"lesson",status:"active",
    title:"Release checklist",summary:"Check the build",content:"Full note body"};
  bus.writeKnowledge(note);
  bus.writeKnowledge({...note,repo_id:"client",title:"Bound note"});
  server = createUiServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base = "http://127.0.0.1:"+server.address().port;
  const query = "?embed=1&project=atlas&team=core";
  const excluded = /outside verification|foreign verification|unassigned verification|outside notes|foreign notes|unassigned notes|Bound note|Full note body/i;
  for (const path of ["/thread-digest","/semantic","/history"]) {
    assert.equal((await fetch(base+path+query+"&team=ops")).status,400);
    assert.doesNotMatch(await (await fetch(base+path+query)).text(),excluded);
  }
  const unteamed = await (await fetch(base+"/thread-digest?embed=1&project=atlas")).text();
  assert.match(unteamed,/unassigned verification/);
  assert.doesNotMatch(unteamed,/writer verification|foreign verification/);
  browser = await chromium.launch({headless:true,channel:process.env.AGENT_BUS_BROWSER_CHANNEL});
  const errors = [];
  for (const [width,colorScheme] of [[320,"light"],[1240,"dark"]]) {
    const page = await browser.newPage({viewport:{width,height:860},colorScheme});
    page.setDefaultTimeout(4500);
    page.on("pageerror",error=>errors.push(error.message));
    const calls = [];
    page.on("request",req=>{ if(req.url().includes("/api/semantic/")) calls.push(req.url()); });
    async function check(label) {
      assert.equal(await page.locator("main img,main tag").count(),0);
      assert.doesNotMatch(await page.locator("main").innerText(),excluded);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label);
      if (process.env.AGENT_BUS_DISCOVERY_SHOTS) await page.screenshot({
        path:join(process.env.AGENT_BUS_DISCOVERY_SHOTS,label+"-"+width+".png")});
    }
    await page.goto(base+"/history"+query);
    assert.equal(await page.locator("#historyResults .day").count(),2);
    assert.doesNotMatch(await page.locator("main").innerText(),/mobile notes/);
    await check("history");
    await page.locator("#message-"+request.id).getByText("View in thread").click();
    await page.locator("article:target").getByText("Review checklist").waitFor();
    assert.match(await page.locator(".follow-up").innerText(),/Action requested/);
    assert.doesNotMatch(await page.locator("main").innerText(),/mobile verification/);
    await check("digest");
    await page.getByText("Back to recent threads").click();
    assert.equal(await page.locator("#recent a").count(),2);
    assert.equal(await page.locator("input[name=thread_id]").count(),0);
    await check("threads");
    await page.getByLabel("Area",{exact:true}).selectOption("ios");
    await page.getByRole("searchbox").fill("missing");
    await page.getByText("No recent threads match these filters.").waitFor();
    await page.getByRole("searchbox").fill("verification");
    await page.locator("#recent a:visible").click();
    assert.match(await page.locator("main").innerText(),/mobile verification/);
    assert.doesNotMatch(await page.locator("main").innerText(),/writer verification|Review checklist/);
    await page.goto(base+"/semantic"+query);
    await check("notes");
    await page.getByRole("button",{name:"Release checklist"}).click();
    assert.equal(await page.locator("[name=query]").inputValue(),note.title);
    assert.deepEqual(calls,[]);
    await page.getByRole("button",{name:"Search",exact:true}).click();
    await page.getByText(/Matched in preview: release/).waitFor();
    await check("matches");
    await page.close();
  }
  assert.deepEqual(errors,[]);
  console.log("PASS Local discovery: date groups, exact thread context, scoped tasks, filters and suggested note matches");
} finally {
  await browser?.close();
  server?.close();
  closeDb?.();
  rmSync(dir,{recursive:true,force:true});
}
