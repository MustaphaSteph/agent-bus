import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "tsx/esm/api";

const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
const dir = mkdtempSync(join(tmpdir(), "bus-library-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
const unregister = register();
let browser, server, closeDb;
try {
  const bus = await import("../src/bus.ts");
  ({ closeDb } = await import("../src/db.ts"));
  const { createUiServer } = await import("../src/cli/ui.ts");
  for (const [project, team, by_agent] of [["studio","core","Avery"],["studio","other","HiddenTeam"],
    ["studio",undefined,"HiddenUnassigned"],["other","core","HiddenProject"]]) {
    const scope = { project, team, by_agent };
    bus.register({ project, team, name: by_agent });
    const task = bus.createTask({ project, team, requested_by: by_agent, title:"Validate the rollout" });
    const entry = { ...scope, kind:"plan", status:"active", expected_version:0, task_id:task.id,
      summary:"Keep the previous version available during the rollout.", content:"Full text only in detail" };
    bus.writeKnowledge({ ...entry, key:"rollout", title:"Release checklist", pinned:true,
      paths:["src/release.ts"], evidence:[{ source:"commit", ref:"adcd123" }] });
    bus.writeKnowledge({ ...entry, key:"checks", kind:"lesson", title:"Recovery checks",
      summary:"Check the staging replica before switching traffic." });
    bus.recordDecision({ ...scope, decision:"Retain the old deployment", rationale:"Allow a quick rollback." });
    bus.recordDecision({ ...scope, decision:"Start with a limited release", rationale:"Keep the initial rollout small.", task_id:task.id });
    bus.openQuestion({ ...scope, key:"window", question:"Which release window should we use?",
      decision_maker:"Release owner", blocking_task_ids:[task.id] });
  }
  server = createUiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ channel:process.env.AGENT_BUS_BROWSER_CHANNEL });
  for (const [width, colorScheme] of [[1280,"light"],[320,"dark"]]) {
    const page = await browser.newPage({ viewport:{ width, height:850 }, colorScheme });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const results = page.locator("#ctxResults");
    const form = page.locator("#ctxForm");
    const fits = async () => assert(await page.evaluate(() =>
      ["html","#mainBody","#ctxForm","#ctxResults"].every(selector => {
        const node = document.querySelector(selector);
        return node.scrollWidth <= node.clientWidth + 1;
      })));
    async function visit(view, heading, first) {
      await page.goto(base + "/#p=studio&t=core&v=" + view);
      await page.locator("#mainHead").getByRole("heading", {name:heading}).waitFor();
      await results.getByRole("button", {name:first}).waitFor();
      assert.equal(await results.locator("article h3").first().textContent(), first);
      assert.doesNotMatch(await results.textContent(), /Hidden|Full text only/);
      assert.match(await results.innerText(), /Avery/);
      await fits();
      if (view !== "knowledge") {
        assert.equal(await page.locator("#mainHead #ctxNewGoal").count(), 0);
        await page.locator("#mainFoot").getByRole("button", {name:"New goal"}).waitFor();
      }
    }
    await visit("knowledge", "Saved knowledge", "Recovery checks");
    await form.getByLabel("Kind").selectOption("plan");
    await results.getByText("Release checklist").waitFor();
    assert.doesNotMatch(await results.innerText(), /Recovery checks/);
    for (const label of ["Pinned","Task #1","1 path","1 reference"]) assert((await results.innerText()).includes(label));
    await results.getByText("Release checklist").click();
    await results.getByText("src/release.ts").waitFor();
    assert.match(await results.innerText(), /adcd123/);
    assert(await results.locator("[data-context-back]").evaluate(el => el === document.activeElement));
    await fits();
    await page.keyboard.press("Enter");
    await results.getByText("Release checklist").waitFor();
    assert(await form.getByRole("searchbox").evaluate(el => el === document.activeElement));
    await visit("decisions", "Decision log", "Start with a limited release");
    assert.match(await results.innerText(), /Why: Keep the initial rollout small/);
    await form.getByLabel("Decision status").selectOption("superseded");
    await results.getByText(/No decisions match/).waitFor();
    await visit("questions", "Questions for owners", "Which release window should we use?");
    const heading = await page.locator("#mainHead h2").boundingBox();
    const action = await page.locator("#mainHead").getByRole("button", {name:"New question"}).boundingBox();
    assert(action.y < heading.y + heading.height && action.y + action.height > heading.y);
    assert.match(await results.innerText(), /Waiting on Release owner/);
    assert.match(await results.innerText(), /Tasks requiring an answer/);
    await results.getByRole("button", {name:"Answer",exact:true}).click();
    await page.locator("#ctxQuestionEditor").getByLabel("Decision summary").waitFor();
    await page.getByRole("button", {name:"Discard",exact:true}).click();
    await form.getByLabel("Question state").selectOption("cancelled");
    await results.getByText(/No owner questions match/).waitFor();
    await page.getByRole("button", {name:"New goal"}).click();
    await page.locator("#ctxGoalEditor").waitFor();
    assert.deepEqual(errors, []);
    await page.close();
    console.log("PASS",width,colorScheme,"scoped library previews, filters, detail, answer and discard");
  }
} finally {
  await browser?.close();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  closeDb?.();
  unregister();
  rmSync(dir,{ recursive:true, force:true });
}
