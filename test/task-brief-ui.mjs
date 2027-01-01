import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
const dir = mkdtempSync(join(tmpdir(), "agent-bus-brief-ui-"));
process.env.AGENT_BUS_DIR = dir;
let server, browser, closeDb;
try {
  const bus = await tsImport("../src/bus.ts", import.meta.url);
  ({ closeDb } = await tsImport("../src/db.ts", import.meta.url));
  const { createUiServer } = await tsImport("../src/cli/ui.ts", import.meta.url);
  const scope = { project: "shop", team: "web" };
  for (const name of ["lead", "builder", "checker"]) bus.register({ ...scope, name });
  const words = "make signup easier, people are leaving. don't touch the login page! <img src=x onerror=window.hacked=1>";
  const { task } = bus.delegate({ ...scope, from: "lead", to_agent: "builder", title: "Shorter signup", review_required: true, brief: {
    user_request: words, goal: "More visitors finish signup", done_when: ["Signup needs only an email", "Login page is unchanged"],
    limits: ["Do not edit login.js"], known: ["The form is in signup.js"], unsure: ["They may also want Google sign-in"] } });
  const plain = bus.createTask({ ...scope, requested_by: "lead", title: "Plain task", description: "No brief here" });
  let pull_request = {url:"https://github.com/example/project/pull/2",review:"NO_DECISION"};
  // Optional live probe: caller owns cleanup; never target a default branch.
  if (process.env.BUS_PR_LIVE_REPO) {
    const {execFileSync} = await import("node:child_process");
    const repo=process.env.BUS_PR_LIVE_REPO, base=process.env.BUS_PR_TEST_BASE, head=process.env.BUS_PR_TEST_HEAD;
    assert(/^task-pr-[a-f0-9-]+-base$/.test(base) && head===base.replace(/-base$/,"-work"));
    const gh = (...args)=>execFileSync("gh",args,{encoding:"utf8"}).trim();
    assert.notEqual(gh("api","repos/"+repo,"--jq",".default_branch"),base);
    const existing=JSON.parse(gh("pr","list","--repo",repo,"--head",head,"--base",base,"--json","url"));
    const url=existing[0]?.url || gh("pr","create","--repo",repo,"--base",base,"--head",head,
      "--title","Agent-owned task PR proof","--body","Isolated task assignment smoke test. Do not merge.");
    const observed=JSON.parse(gh("pr","view",url,"--json","url,reviewDecision"));
    pull_request={url:observed.url,review:observed.reviewDecision || "NO_DECISION"};
  }
  assert.throws(()=>bus.updateTask({agent:"lead",task_id:task.id,pull_request}));
  assert.throws(()=>bus.updateTask({agent:"builder",task_id:task.id,pull_request:{...pull_request,url:"javascript:alert(1)"}}));
  bus.updateTask({agent:"builder",task_id:task.id,pull_request});
  server = createUiServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  browser = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL });
  const errors = [];
  const open = async (width, id, scheme) => {
    const page = await browser.newPage({ viewport: { width, height: 1100 }, colorScheme: scheme });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/#p=shop&t=web&v=kanban`);
    await page.waitForFunction(() => typeof window.openTask === "function");
    await page.evaluate((task) => window.openTask(task), id);
    await page.locator("#drawer .dk-title").waitFor();
    return page;
  };
  let page = await open(1280, task.id), panel = page.locator("#drawer .task-brief");
  assert.equal(await page.locator("#drawer a").filter({hasText:"#"+pull_request.url.split("/").pop()}).getAttribute("href"),pull_request.url);
  assert.match(await page.locator("#drawer").innerText(), /Reported by builder/);
  assert((await page.locator("#drawer").innerText()).includes("Review: "+pull_request.review.toLowerCase().replaceAll("_"," ")));
  assert((await panel.innerText()).includes(words), "the user's words are shown as text");
  assert.match(await panel.innerText(), /Waiting for builder to confirm/);
  assert.equal(await panel.getByText("Not checked yet").count(), 2);
  assert.equal(await panel.locator("img").count(), 0);
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.copied = text; } } }); });
  await page.getByRole("button", { name: "Copy agent prompt" }).click();
  await page.waitForFunction(() => typeof window.copied === "string");
  assert.match(await page.evaluate(() => window.copied), /acknowledge_task with understanding/);
  await page.close();
  bus.acknowledgeTask({ agent: "builder", task_id: task.id, response: "claimed", understanding: "Cut signup to email only and leave login alone." });
  bus.updateTask({ agent: "builder", task_id: task.id, state: "working", done_check: [{ item: 1, met: "yes", proof: "npm test: signup with only an email passes" }, { item: 2, met: "no", proof: "A shared style changed" }] });
  bus.submitReview({ reviewer: "checker", task_id: task.id, approved: false, solves_request: "partly", notes: "Restore the login style" });
  for (const [width, scheme] of [[1280, "light"], [390, "dark"]]) {
    page = await open(width, task.id, scheme); panel = page.locator("#drawer .task-brief");
    const text = await panel.innerText();
    for (const part of ["Cut signup to email only", "Met: npm test", "Not met: A shared style", "Partly, says checker", "Google sign-in"]) assert(text.includes(part), part);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scrolling");
    if (process.env.BRIEF_SHOTS) await page.screenshot({ path: join(process.env.BRIEF_SHOTS, `brief-${width}.png`) });
    await page.close();
  }
  page = await open(1280, plain.id);
  assert.equal(await page.locator("#drawer .task-brief").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS task brief panel: exact words, safe text, progress, review answer, phone width, plain tasks unchanged");
} finally {
  await browser?.close(); if (server) await new Promise((done) => server.close(done)); closeDb?.(); rmSync(dir, { recursive: true, force: true });
}
