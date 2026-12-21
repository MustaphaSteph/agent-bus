import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const dir = await mkdtemp(join(tmpdir(),"autonomy-ui-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
const scope = { project:"studio", team:"core" };
const second = { project:"mobile", team:"core" };
const unteamed = { project:"archive" };
function overview(selected) {
  return {
    team:null,...selected,level:2,coordinator:null,agents:["Ada","Bo"],
    tasks:[
      {id:1,title:selected.project+" release",state:"blocked",owner:"Bo",blocker:"Review required"},
      {id:2,title:"Update checklist",state:"open",owner:null,blocker:null},
      {id:3,title:"Run regression tests",state:"working",owner:"Ada",blocker:null},
      {id:7,title:"Review build",state:"claimed",owner:"Bo",blocker:null},
    ],
    attention:[{task_id:7,kind:"stalled",reason:"Inactive for 45 minutes",owner:"Bo",agent:"Ada",updated_at:99}],
    routes:[{task_id:2,agent:"Ada",reason:"Matches docs"}],
    signals:[
      {id:4,title:"Export timeout",source:"Support",count:3,url:"https://example.com/4",task_id:null},
      {id:8,title:"Private query",source:"Support",count:1,url:"https://example.com/?token=synthetic",task_id:8},
      {id:9,title:"Local host",source:"Support",count:1,url:"https://127.0.0.1",task_id:9},
      {id:10,title:"Long link",source:"Support",count:1,url:"https://example.com/".padEnd(1025,"x"),task_id:10},
      {id:5,title:"<img onerror=alert(1)>",source:"Portal",count:1,url:"javascript:alert(1)",task_id:7},
    ],
    lessons:[{id:6,title:"Retry failed exports",recipe:"smoke",count:2,status:"pending"}],
    receipts:[{task_id:1,recipe:"smoke",revision:"abcd1234",passed:false,summary:"Export timed out",
      duration_ms:620,digest:"digest-1",created_at:1700000000000}],
    gate:{allowed:false,reasons:["Verified PR facts required."]},
  };
}

let server, closeDb;
async function dashboard() {
  const { register } = await tsImport("../src/bus.ts",import.meta.url);
  ({ closeDb } = await tsImport("../src/db.ts",import.meta.url));
  const { createUiServer } = await tsImport("../src/cli/ui.ts",import.meta.url);
  for (const selected of [scope,second,unteamed]) register({ ...selected,name:"fixture-"+selected.project });
  server = createUiServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base = "http://127.0.0.1:"+server.address().port;
  return {
    start:base+"/#p=studio&v=autonomy&t=core", noTeam:base+"/#p=archive&v=autonomy",
    path:"/api/autonomy", nav:'.viewitem[data-view="autonomy"]',
    fallback(route,url) {
      if (url.origin===base && route.request().method()==="GET") return route.continue();
      return route.abort();
    },
  };
}

let browser;
try {
  const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
  const app = await dashboard();
  browser = await chromium.launch({headless:true,channel:process.env.AGENT_BUS_BROWSER_CHANNEL});
  const page = await browser.newPage({viewport:{width:1300,height:900},serviceWorkers:"block",reducedMotion:"reduce"});
  page.setDefaultTimeout(5000);
  const errors = [], posts = [], reads = [];
  page.on("pageerror",error=>errors.push(error.message));
  // Exercise the actual loopback API before intercepting requests for race tests.
  await page.goto(app.start);
  const live = page.locator("#autonomy-content");
  const liveButton = name=>live.getByRole("button",{name,exact:true});
  await liveButton("Edit policy").click();
  await live.locator('[name="level"]').selectOption("3");
  await liveButton("Save policy").click();
  await live.getByText("Policy saved.").waitFor();
  await liveButton("Add report").click();
  const liveUrl = "https://tracker.example.com/issues/44";
  for(const [key,value] of Object.entries({source:"issue",external_id:"44",title:"Verify export",url:liveUrl}))
    await live.locator('[name="'+key+'"]').fill(value);
  await liveButton("Record report").click();
  await liveButton("Promote").click();
  await liveButton("Assign").click();
  await live.getByText("Task assigned.").waitFor();
  await page.reload();
  await live.getByText(/fixture-studio.*claimed/).waitFor();
  assert.equal(await live.getByRole("link",{name:"Verify export"}).getAttribute("href"),liveUrl);
  await page.goto("about:blank");
  let delay, mismatch = false, readOnly = false, level = 2;
  await page.route("**/*",async route=>{
    const req = route.request(), url = new URL(req.url());
    if (!url.pathname.endsWith("/autonomy")) return app.fallback(route,url);
    const input = req.method()==="POST" ? req.postDataJSON() : null;
    const {project,team} = input || Object.fromEntries(url.searchParams);
    if (input) {
      posts.push({path:url.pathname+url.search,input});
      if (req.headers()["x-agent-bus-ui"]!=="mock-token") errors.push("Missing write token");
    } else reads.push([url.pathname,Object.fromEntries(url.searchParams)]);
    const data = overview({project,team:team ?? null});
    data.level = level;
    if (input?.action==="route") data.routes = [];
    if (input?.action==="recover") data.attention=[];
    if (input?.action==="escalate") data.attention[0].question_id=11;
    if (input?.action==="decide") data.lessons[0].status = input.approve ? "approved" : "dismissed";
    if (input?.action==="promote") data.signals[0].task_id = 22;
    if (input?.action==="policy") Object.assign(data,{level:input.level,coordinator:input.coordinator});
    if (mismatch) data.team = "other";
    if (delay) {
      const hold = delay;
      delay = null;
      hold.started();
      await hold.wait;
    }
    await route.fulfill({json:readOnly || input ? data : {...data,write_token:"mock-token"}});
  });
  const root = page.locator("#autonomy-content");
  const button = name=>root.getByRole("button",{name,exact:true});
  const refresh = page.getByRole("button",{name:"Refresh autonomy"});
  const post = async (label,input)=>{
    await button(label).click();
    await root.locator('[role="status"]').filter({hasText:/saved|assigned|recorded|approved|dismissed|created/}).waitFor();
    assert.deepEqual(posts.at(-1),{path:app.path,input:{...scope,...input}});
  };
  await page.goto(app.start);
  await root.getByText("studio release",{exact:false}).waitFor();
  assert.equal(await page.locator(app.nav).getAttribute("aria-current"),"page");
  assert.deepEqual(reads[0],[app.path,scope]);
  assert.match(await root.innerText(),/3 reports/);
  assert.match(await root.innerText(),/Operator reported/);
  assert.match(await root.innerText(),/Ada .* working/);
  assert.equal(await root.locator("img,a").count(),1);
  assert.equal(await root.locator("a").getAttribute("href"),"https://example.com/4");
  assert.doesNotMatch(await root.innerHTML(),/token=synthetic/);
  assert.equal(await root.getByRole("button",{name:/merge/i}).count(),0);
  await root.locator("summary").click();
  assert.match(await root.innerText(),/digest-1/);
  for (const width of [1300,375,320]) {
    await page.setViewportSize({width,height:850});
    const edit=button("Edit policy");
    await edit.press("Enter");
    assert.equal(await edit.getAttribute("aria-expanded"),"true");
    assert.equal(await page.locator(":focus").getAttribute("name"),"level");
    await page.keyboard.press("Escape");
    assert.equal(await edit.getAttribute("aria-expanded"),"false");
    assert(await edit.evaluate(b=>b===document.activeElement));
    await button("Add report").press("Space");
    await button("Cancel").press("Enter");
    assert(await button("Add report").evaluate(b=>b===document.activeElement));
    assert(await root.evaluate(node=>node.scrollWidth<=node.clientWidth));
    if (process.env.AUTONOMY_SCREENSHOTS)
      await page.screenshot({animations:"disabled",path:join(process.env.AUTONOMY_SCREENSHOTS,"local-"+width+".png")});
  }
  await page.setViewportSize({width:1300,height:900});
  page.once("dialog",dialog=>dialog.dismiss());
  const recovery = button("Reassign to Ada");
  assert.match(await root.locator("#"+await recovery.getAttribute("aria-describedby")).innerText(),/#7 Review build/);
  await recovery.press("Enter");
  assert.equal(posts.length,0);
  page.once("dialog",dialog=>dialog.accept());
  await post("Reassign to Ada",{action:"recover",task_id:7,agent:"Ada",expected_owner:"Bo",expected_updated_at:99});
  assert.match(await page.locator(":focus").innerText(),/^Needs attention/);
  await refresh.click();
  await post("Ask owner",{action:"escalate",task_id:7,expected_updated_at:99});
  await root.getByText("Question #11").waitFor();
  assert.equal(await button("Reassign to Ada").count(),0);
  await post("Assign",{action:"route",task_id:2,agent:"Ada"});
  assert.equal(await button("Assign").count(),0);
  await post("Approve",{action:"decide",group_id:6,approve:true});
  assert.equal(await button("Dismiss").count(),0);
  await post("Promote",{action:"promote",group_id:4});
  await root.getByText("Task #22").waitFor();
  await post("Dismiss",{action:"decide",group_id:6,approve:false});
  await button("Edit policy").click();
  await root.locator('[name="level"]').selectOption("3");
  await root.locator('[name="coordinator"]').selectOption("Bo");
  await post("Save policy",{action:"policy",level:3,coordinator:"Bo"});
  await root.locator("strong").filter({hasText:/3 .* Verify/}).waitFor();
  await button("Edit policy").click();
  await root.locator('[name="coordinator"]').selectOption("");
  await post("Save policy",{action:"policy",level:3,coordinator:""});
  await button("Add report").click();
  assert.deepEqual(await root.locator("input").evaluateAll(nodes=>nodes.map(n=>n.maxLength)),[50,150,200,1024]);
  const report = {source:"QA",external_id:"BUG-9",title:"Timeout",url:"https://example.com/9".padEnd(1024,"x")};
  for (const [key,value] of Object.entries(report)) await root.locator('[name="'+key+'"]').fill(value);
  const beforeInvalid = posts.length;
  for (const url of ["http://example.com", "https://name@example.com/", "https://127.0.0.1",
    "https://example.com/?token=synthetic", "https://example.com/#secret", "https://bad..example.com",
    "https://host.internal", report.url+"x"]) {
    // Set the value directly so the length case also exercises validation beyond maxlength.
    await root.locator('[name="url"]').evaluate((node,value)=>{node.value=value;},url);
    await button("Record report").click();
    await root.getByText(/Links must use HTTPS/).waitFor();
    assert.equal(await root.locator('[aria-invalid="true"]:focus').getAttribute("name"),"url");
    assert.equal(posts.length,beforeInvalid);
  }
  await root.locator('[name="url"]').fill(report.url);
  await post("Record report",{action:"signal",...report});

  // A mutation completing after project selection must not replace the new overview.
  const started = Promise.withResolvers(), hold = Promise.withResolvers();
  delay = {started:started.resolve,wait:hold.promise};
  const finished = page.waitForResponse(r=>r.url().endsWith(app.path) && r.request().method()==="POST");
  await button("Assign").click();
  await started.promise;
  assert(await refresh.isDisabled());
  await page.locator("#project-picker").selectOption(second.project);
  await root.getByText(/mobile release/).waitFor();
  hold.resolve();
  await (await finished).finished();
  assert.doesNotMatch(await root.innerText(),/studio release/);
  assert.equal(posts.length,10);
  mismatch = true;
  await refresh.click();
  await root.getByText(/Unexpected overview/).waitFor();
  assert.equal(await root.locator("button").count(),0);
  mismatch = false;
  level = 1;
  await page.goto(app.noTeam);
  await root.getByText(/archive release/).waitFor();
  assert.deepEqual(reads.at(-1),[app.path,unteamed]);
  assert.equal(await button("Assign").count(),0);
  await button("Add report").click();
  const minimal = {source:"QA",external_id:"BUG-10",title:"Missing team"};
  for (const [key,value] of Object.entries(minimal)) await root.locator('[name="'+key+'"]').fill(value);
  await button("Record report").click();
  await root.getByText("Report recorded.").waitFor();
  assert.deepEqual(posts.at(-1),{path:app.path,input:{...unteamed,action:"signal",...minimal}});
  level = 2;
  readOnly = true;
  await refresh.click();
  await root.getByText("Read-only policy").waitFor();
  assert.equal(await root.locator("button").count(),0);
  assert.deepEqual(errors,[]);
  console.log("Autonomy dashboard checks passed.");
} finally {
  await browser?.close();
  if (server?.listening) await new Promise(resolve=>server.close(resolve));
  closeDb?.();
  await rm(dir,{recursive:true,force:true});
}
