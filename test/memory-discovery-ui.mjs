import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
const dir = mkdtempSync(join(tmpdir(), "agent-bus-memory-discovery-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
let browser, server, closeDb;
try {
  const bus = await tsImport("../src/bus.ts", import.meta.url);
  ({ closeDb } = await tsImport("../src/db.ts", import.meta.url));
  const { createUiServer } = await tsImport("../src/cli/ui.ts", import.meta.url);
  for (const [project, team, marker] of [["one","core","Inside"],["two","core","Outside"],["one","ops","Other"],["one",undefined,"Unassigned"]]) {
    const scope = { project, team }, by_agent = "author-" + marker, to = "reader-" + marker;
    for (const name of [by_agent,to]) bus.register({ ...scope, name });
    bus.send({ from: by_agent, to, content: marker + " message <img>" });
    bus.recordDecision({ ...scope, by_agent, decision: marker + " decision" });
    const entry = { ...scope, by_agent, expected_version: 0, key: "memo", kind: "lesson",
      status: "active", title: marker + " memo", summary: "Summary <img>", content: "Full source only" };
    bus.writeKnowledge({ ...entry, pinned: true });
    bus.writeKnowledge({ ...entry, repo_id: "app", title: "Bound memo" });
    bus.writeKnowledge({ ...entry, key: "draft", status: "proposed", title: "Draft memo" });
  }
  bus.recordDecision({ project:"one", team:"core", area:"local", by_agent:"author-Inside", decision:"Area-specific decision" });
  server = createUiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const scope = "?project=one&team=core&embed=1";
  browser = await chromium.launch({ headless:true, channel:process.env.AGENT_BUS_BROWSER_CHANNEL });
  const page = await browser.newPage({ viewport:{ width:375, height:820 } });
  page.setDefaultTimeout(4000);
  const errors = [], requests = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (request.url().includes("/api/semantic/")) requests.push(request.url());
  });
  const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const excluded = /Outside|Other memo|Other message|Other decision|Unassigned|Full source only|<img>/;
  for (const route of ["/history","/semantic"]) {
    const raw = await (await fetch(base + route + scope)).text();
    assert.doesNotMatch(raw, excluded);
    assert.match(raw, /Inside/);
    const blank = await (await fetch(base + route + "?project=one&embed=1")).text();
    assert.match(blank, /Unassigned/);
    assert.doesNotMatch(blank, /Inside|Outside|Other memo|Other message/);
    assert.equal((await fetch(base + route + scope + "&team=ops")).status,400);
    assert.doesNotMatch(await (await fetch(base + route + "?embed=1&project=*")).text(), /Inside|Outside|Unassigned/);
  }
  await page.goto(base + "/history" + scope);
  const history = page.locator("#historyResults");
  assert.match(await history.innerText(), /Inside message/);
  assert.match(await history.innerText(), /Inside decision/);
  assert.doesNotMatch(await history.innerText(), /Area-specific/);
  await fits();
  await history.getByRole("link",{name:/Open decision/}).click();
  await page.getByRole("heading",{name:"Inside decision"}).waitFor();
  await page.getByText("Back to results").click();
  assert.match(await history.innerText(), /Inside decision/);
  await page.getByLabel("Area",{exact:true}).fill("local");
  assert.equal(await history.count(),0);
  await page.locator("#clear").click();
  await history.getByText("Area-specific decision").waitFor();
  assert.doesNotMatch(await history.innerText(), /Inside message|Inside decision/);
  await page.goto(base + "/semantic" + scope);
  assert.doesNotMatch(await page.content(), /Bound memo|Draft memo|Full source only/);
  await fits();
  await page.getByRole("button",{name:"Inside memo"}).click();
  assert.equal(await page.locator("[name=query]").inputValue(),"Inside memo");
  assert.equal(await page.locator("#suggestions").count(),0);
  assert.deepEqual(requests,[]);
  await page.reload();
  await page.locator("[name=repo_mode]").selectOption("named");
  assert.equal(await page.locator("#suggestions").count(),0);
  await page.goto(base + "/#v=knowledge&p=one&t=core");
  const results = page.locator("#ctxResults");
  await results.getByText("Bound memo").waitFor();
  await fits();
  await page.setViewportSize({width:1280,height:820});
  await page.locator("[data-browse=pinned]").click();
  await results.getByText("Inside memo").waitFor();
  assert.doesNotMatch(await results.innerText(), /Bound memo|Draft memo|Outside|Other memo|Unassigned memo/);
  await page.locator("#ctxForm [name=repo_id]").fill("app");
  await page.locator("#ctxForm [type=submit]").click();
  await results.getByText("No pinned entries match these filters.").waitFor();
  assert.doesNotMatch(await results.innerText(), /Inside memo|Bound memo/);
  await page.locator("[data-browse=brief]").click();
  await results.getByText("Active knowledge").waitFor();
  assert.match(await results.innerText(), /Bound memo/);
  assert.doesNotMatch(await results.innerText(), /Inside memo/);
  await fits();
  assert.deepEqual(errors,[]);
  console.log("PASS scoped memory discovery, history source, local recall previews and mobile layout");
} finally {
  await browser?.close();
  server?.close();
  closeDb?.();
  rmSync(dir,{recursive:true,force:true});
}
