import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "tsx/esm/api";

const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
const dir = mkdtempSync(join(tmpdir(), "agent-bus-brief-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
const unregister = register();
let browser, server, closeDb;
try {
  const bus = await import("../src/bus.ts");
  ({ closeDb } = await import("../src/db.ts"));
  const { createUiServer } = await import("../src/cli/ui.ts");
  const scope = { project: "studio", team: "core" };
  const by_agent = "writer";
  bus.register({ ...scope, name: by_agent });
  const title = 'Release <img src=x onerror="throw 1">';
  const summary = "Check </p><script>throw 2</script> & review";
  const key = "release<&\"'";
  const entry = { ...scope, by_agent, title, summary, expected_version: 0, kind: "plan",
    key, status: "active", content: "PRIVATE body" };
  bus.writeKnowledge(entry);
  bus.writeKnowledge({ ...entry, repo_id: "client", title: "Client release" });
  bus.recordTestResult({ ...scope, by_agent, command: "PRIVATE command", status: "failed", output_summary: "Release check" });
  for (const [project, team, name] of [["studio", "design", "designer"], ["other", "core", "peer"]]) {
    bus.register({ project, team, name });
    bus.createTask({ project, team, requested_by: name, title: "PRIVATE release" });
  }
  server = createUiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  for (const query of ["query=%20", "query=" + "x".repeat(501), "query=a&query=b"]) {
    const response = await fetch(base + "/api/context/brief?" + new URLSearchParams(scope) + "&" + query);
    assert.equal(response.status, 400);
  }
  browser = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL });
  for (const width of [1280, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: width === 320, hasTouch: width === 320 });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base + "/#p=studio&t=core&v=knowledge");
    const form = page.locator("#ctxForm");
    const results = page.locator("#ctxResults");
    const search = form.getByRole("searchbox", { name: "Search brief" });
    const submit = async query => {
      await search.fill(query);
      await search.press("Enter");
    };
    await form.getByRole("searchbox", { name: "Search", exact: true }).fill("unrelated");
    await form.getByRole("button", { name: "Project brief" }).click();
    const overview = results.getByRole("heading", { name: "Active knowledge" });
    await overview.waitFor();
    assert.equal(await search.inputValue(), "");
    const request = page.waitForRequest("**/api/context/brief?*");
    await submit("  Release  ");
    assert.deepEqual(Object.fromEntries(new URL((await request).url()).searchParams), { ...scope, query: "Release" });
    await results.getByText("2 matches", { exact: true }).waitFor();
    assert.equal(await form.getByLabel("Repository").getAttribute("placeholder"), "Project-level only");
    const row = results.getByRole("article").filter({ hasText: key + "@1" });
    assert.equal(await row.locator("code").textContent(), key + "@1");
    assert.equal(await row.locator("h3").textContent(), title);
    assert.equal(await row.locator(".ctx-summary").textContent(), summary);
    const time = await row.locator("time").getAttribute("datetime");
    assert.equal(new Date(time).toISOString(), time);
    assert.match(await results.innerText(), /reported/);
    assert.match(await results.innerText(), /not authority/);
    assert.doesNotMatch(await results.textContent(), /PRIVATE|Client release/);
    assert.equal(await results.locator("img,script").count(), 0);
    await row.locator("summary").press("Enter");
    await row.locator("pre").waitFor();
    assert.deepEqual(JSON.parse(await row.locator("pre").innerText()), {
      tool: "knowledge_get", input: { ...scope, key, version: 1 },
    });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 &&
      document.querySelector("#ctxResults").scrollWidth <= document.querySelector("#ctxResults").clientWidth + 1));
    await submit("unmatchedterm");
    await results.getByText(/No matches/).waitFor();
    await form.getByRole("button", { name: "Clear search" }).click();
    await overview.waitFor();

    // Hold a real response until a different repository's results have rendered.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route("**/api/context/brief?*", async route => {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    }, { times: 1 });
    const pending = page.waitForRequest("**/api/context/brief?*");
    await submit("Release");
    const delayed = await pending;
    await form.getByLabel("Repository").fill("client");
    assert.equal(await search.inputValue(), "");
    await submit("Release");
    const client = results.getByRole("heading", { name: "Client release" });
    await client.waitFor();
    const finished = page.waitForEvent("requestfinished", req => req === delayed);
    release();
    await finished;
    assert.match((await (await delayed.response()).json()).html, /&lt;img/);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await client.isVisible());
    for (const [picker, value] of [["team", "design"], ["project", "other"]]) {
      await search.fill("Release now");
      await page.locator("#" + picker + "-picker").selectOption(value);
      await overview.waitFor();
      assert.equal(await form.locator("[name=mode]").inputValue(), "brief");
      assert.equal(await search.inputValue(), "");
      assert.equal(await client.count(), 0);
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS ${width}px: default brief, evidence, escaping, lookup, scope and delayed response`);
  }
} finally {
  await browser?.close();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  closeDb?.();
  unregister();
  rmSync(dir, { recursive: true, force: true });
}
