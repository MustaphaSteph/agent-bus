import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const dir = mkdtempSync(join(tmpdir(), "history-thread-scope-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
let server, browser, db;
try {
  const bus = await tsImport("../src/bus.ts", import.meta.url);
  db = await tsImport("../src/db.ts", import.meta.url);
  const { createUiServer } = await tsImport("../src/cli/ui.ts", import.meta.url);
  const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
  const scopes = [
    { project: "atlas", team: "core", marker: "Apricot" },
    { project: "atlas", team: "ops", marker: "Cherry" },
    { project: "atlas", marker: "Kiwi" },
    { project: "studio", team: "core", marker: "Melon" },
  ];
  for (const { marker, ...scope } of scopes) {
    const from = marker.toLowerCase(), to = from + "-reader";
    bus.register({ name: from, ...scope });
    bus.register({ name: to, ...scope });
    bus.send({ from, to, content: marker + " release notes", thread_id: "shared" });
  }
  bus.register({ name: "tablet", project: "atlas", team: "core", area: "mobile" });
  bus.send({ from: "tablet", to: "apricot-reader", content: "Tablet release notes", thread_id: "mobile" });
  const snapshot = () => db.getDb().prepare("SELECT * FROM messages ORDER BY id").all();
  const before = snapshot();
  server = createUiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  page.setDefaultTimeout(8000);
  const errors = [], writes = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const request = route.request();
    if (new URL(request.url()).origin !== base) return route.abort();
    if (request.method() !== "GET") {
      writes.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
  const frame = page.frameLocator("#embedded iframe");
  async function verify(selector, scope) {
    const rows = frame.locator(selector);
    await rows.filter({ hasText: scope.marker + " release notes" }).waitFor();
    const text = await rows.innerText();
    for (const other of scopes) if (other !== scope) assert(!text.includes(other.marker), text);
    assert.equal(await frame.locator('input[name=project]:visible,input[name=team]:visible,.scope:visible').count(), 0);
    const url = new URL(await rows.evaluate(() => location.href));
    assert.deepEqual(url.searchParams.getAll("project"), [scope.project]);
    assert.equal(url.searchParams.get("team") || null, scope.team ?? null);
    assert.equal(url.searchParams.get("embed"), "1");
  }
  for (const [view, selector] of [["history","#historyResults"], ["digest","#recent"]]) {
    await page.goto(base + "/#p=atlas&t=core&v=" + view);
    await verify(selector, scopes[0]);
    if (view === "history") {
      const query = frame.locator('input[name=query]');
      await query.fill("missing");
      await frame.locator("#historyResults .empty").filter({ hasText: "No matches for these filters." }).waitFor();
      await query.fill("release");
      await verify(selector, scopes[0]);
      await frame.getByRole("link", { name: /Open message/ }).first().click();
      await verify("pre.message", scopes[0]);
    } else {
      await frame.locator("#recent a").filter({ hasText: "Apricot release notes" }).click();
      await verify("#digest-results", scopes[0]);
    }
    for (const scope of scopes.slice(1,3)) {
      await page.locator("#team-picker").selectOption(scope.team ?? "__null__", { force: true });
      await verify(selector, scope);
    }
    await page.locator("#project-picker").selectOption("studio", { force: true });
    await verify(selector, scopes[3]);
  }
  await page.goto(base + "/thread-digest/page?embed=1&project=atlas&team=core&area=mobile&thread_id=mobile");
  await page.getByRole("link", { name: "Back to recent threads" }).click();
  assert.equal(new URL(page.url()).searchParams.get("area"), "mobile");
  assert.equal(await page.locator("#recent a").count(), 1);
  assert.match(await page.locator("#recent").innerText(), /Tablet release notes/);
  assert.equal(await page.locator("#picker select").count(), 0);
  await page.getByRole("searchbox").fill("missing");
  assert.equal(await page.locator("#recent a:visible").count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  assert.deepEqual(snapshot(), before);
  console.log("PASS header-driven history and threads: automatic search, exact scopes, source navigation and read-only switches");
} finally {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
  db?.closeDb();
  rmSync(dir, { recursive: true, force: true });
}
