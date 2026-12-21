import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const dir = await mkdtemp(join(tmpdir(), "activity-people-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
let server, browser, closeDb;
try {
  const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
  const { register, send } = await tsImport("../src/bus.ts", import.meta.url);
  ({ closeDb } = await tsImport("../src/db.ts", import.meta.url));
  const { createUiServer } = await tsImport("../src/cli/ui.ts", import.meta.url);
  const scope = { project: "studio", team: "core" };
  for (const name of ["editor", "reviewer"]) register({ ...scope, name });
  const other = { project: "mobile", team: "core" };
  for (const name of ["outside", "unrelated"]) register({ ...other, name });
  send({ ...other, from: "outside", to: "unrelated", content: "Other project" });
  send({ ...scope, from: "editor", to: "reviewer", content: "x".repeat(520) + "<b>end</b>" });
  server = createUiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ channel: process.env.AGENT_BUS_BROWSER_CHANNEL });
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const req = route.request();
    if (new URL(req.url()).origin === origin && req.method() === "GET") return route.continue();
    errors.push(req.method() + " " + req.url());
    return route.abort();
  });
  const main = page.locator("#mainBody");
  const fits = async () => assert(await page.locator("#mainHead,#mainBody,.pacts").evaluateAll(nodes =>
    nodes.every(node => node.scrollWidth <= node.clientWidth)));
  const focused = async control => assert(await control.evaluate(node =>
    node === document.activeElement && getComputedStyle(node).outlineStyle !== "none"));
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 780 });
    await page.goto(origin + "/#p=studio&t=core&v=activity");
    const summary = main.locator(".activity-feed summary");
    await summary.press("Enter");
    await focused(summary);
    assert.match(await main.innerText(), /<b>end<\/b>/);
    assert.doesNotMatch(await main.innerText(), /Other project/);
    await fits();
    await page.keyboard.press("Space");
    assert.doesNotMatch(await main.innerText(), /<b>end<\/b>/);

    await page.goto(origin + "/#p=studio&t=core&v=people");
    const reviewer = main.getByRole("group", { name: "reviewer", exact: true });
    await reviewer.getByRole("button", { name: "Mention reviewer" }).focus();
    await page.keyboard.press("Tab");
    const remove = reviewer.getByRole("button", { name: "Remove reviewer" });
    await focused(remove);
    assert.doesNotMatch(await main.innerText(), /outside|unrelated/);
    await fits();
    if (width === 320) {
      assert((await remove.boundingBox()).height >= 44);
      register({ ...scope, name: "late-arrival" });
      await main.getByText("late-arrival", { exact: true }).waitFor();
      await focused(remove);
    }
    page.once("dialog", dialog => dialog.dismiss());
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await focused(reviewer.getByRole("button", { name: "Check receiving path" }));
  }
  assert.deepEqual(errors, []);
  console.log("Activity and agents: scoped keyboard, refresh and reflow checks passed.");
} finally {
  await browser?.close();
  server?.closeAllConnections();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  closeDb?.();
  await rm(dir, { recursive: true, force: true });
}
