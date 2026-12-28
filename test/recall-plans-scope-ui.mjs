import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
const dir = mkdtempSync(join(tmpdir(), "bus-header-scope-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
let server, browser, closeDb;
try {
  const bus = await tsImport("../src/bus.ts", import.meta.url);
  ({ closeDb } = await tsImport("../src/db.ts", import.meta.url));
  const { createUiServer } = await tsImport("../src/cli/ui.ts", import.meta.url);
  const records = [
    ["studio", "core", "Orange"], ["studio", "ops", "Blue"],
    ["studio", undefined, "Green"], ["tools", "core", "Silver"],
  ];
  for (const [project, team, marker] of records) {
    bus.register({ project, team, name: marker });
    const note = { project, team, by_agent: marker, kind: "plan", status: "active",
      title: marker + " launch", summary: "Launch notes", content: "Test plan", expected_version: 0 };
    bus.writeKnowledge({ ...note, key: "launch" });
    bus.writeKnowledge({ ...note, repo_id: "app", key: "mobile", title: marker + " mobile" });
  }
  server = createUiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL });
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [], posts = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", r => {
    if (r.method() === "POST" && /\/api\/(semantic|approved-plans)\//.test(r.url()))
      posts.push([new URL(r.url()).pathname, r.postDataJSON()]);
  });
  const frame = page.frameLocator("#embedded iframe");
  for (const view of ["semantic", "approved"]) {
    await page.goto(base + "/?ui=v2#p=studio&t=core&v=" + view);
    const list = frame.locator(view === "semantic" ? "#suggestions" : "#planList");
    const check = async marker => {
      await list.getByText(marker + " launch", { exact: false }).first().waitFor();
      const text = await list.innerText();
      for (const [, , other] of records) if (marker !== other) assert(!text.includes(other), text);
      assert(!text.includes("mobile"));
      assert.equal(await frame.locator('[name=project]:visible,[name=team]:visible,#scope button:visible').count(), 0);
    };
    await check("Orange");
    await page.locator("#team-picker").selectOption("ops");
    await check("Blue");
    await page.locator("#team-picker").selectOption("__null__");
    await check("Green");
    await page.locator("#project-picker").selectOption("tools");
    await check("Silver");
    if (view === "semantic") {
      assert.deepEqual(posts, []);
      // A restored hidden field must not override the new header.
      await frame.locator('[name=team]').evaluate(input => { input.value = "ops"; });
      await frame.locator('[name=query]').fill("launch");
      await frame.locator("#search-button").click();
      await frame.locator("#results").getByText("Silver launch").first().waitFor();
      assert.equal(posts[0][0], "/api/semantic/search");
      assert.equal(posts[0][1].team, "core");
      assert.equal(posts[0][1].refresh_index, false);
    } else {
      const repo = frame.locator('#scope [name=repo_id]');
      await repo.fill("app");
      await list.getByText("Silver mobile").first().waitFor();
      assert(!(await list.innerText()).includes("Silver launch"));
      await repo.fill("");
      await check("Silver");
    }
  }
  assert.equal(posts.length, 1);
  assert.deepEqual(errors, []);
  console.log("PASS header-bound recall and plans, teamless isolation, repository refresh and explicit search only");
} finally {
  await browser?.close();
  server?.close();
  closeDb?.();
  rmSync(dir, { recursive: true, force: true });
}
