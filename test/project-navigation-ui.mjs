import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
const dir = mkdtempSync(join(tmpdir(), "agent-bus-project-navigation-"));
process.env.AGENT_BUS_DIR = dir;
process.env.AGENT_BUS_MEMORY_MAINTENANCE = "1";
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;

// Shared team, knowledge keys and Git identities make missing scope filters observable.
const first = { project: "studio", team: "core", marker: "Apricot" };
const second = { project: "workshop", team: "core", marker: "Blueberry" };
const scopes = [first, second, { project: second.project, team: "ops", marker: "Coconut" }];

function seed(bus, { project, team, marker }) {
  const scope = { project, team };
  const by_agent = "writer-" + marker.toLowerCase();
  const to = "reader-" + marker.toLowerCase();
  for (const name of [by_agent, to]) bus.register({ ...scope, name });
  bus.send({ from: by_agent, to, content: marker + " conversation" });
  bus.openQuestion({...scope,by_agent,key:"release",question:marker+" ready to release?",decision_maker:"Owner"});
  bus.recordDecision({...scope,by_agent,decision:marker+" green light",source:{
    kind:"external_quote",author:"Reviewer",text:"Proceed",reference:"Team meeting",occurred_at:1000}});
  const entry = { ...scope, by_agent, expected_version: 0 };
  bus.writeKnowledge({ ...entry, key: "release-note", kind: "lesson", status: "active",
    title: marker + " checklist", summary: "Release checklist", content: "Check the preview." });
  const task = bus.createTask({ ...scope, requested_by: by_agent, title: marker + " verification" });
  bus.writeKnowledge({ ...entry, key: "live:release", kind: "plan", status: "proposed",
    title: marker + " plan", summary: "Release plan", content: "## Verify\n- #" + task.id });
  bus.recordGitObservation({ ...scope, by_agent, repo_id: "app", clone_id: "laptop", worktree_id: "main",
    observation: {
      observed_at: Date.now(), head: "a".repeat(40), branch: "feature/" + marker,
      target_ref: "origin/main", target_sha: "b".repeat(40), upstream: null, upstream_sha: null,
      dirty: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }, changed_paths: [],
      ahead: null, behind: null, target_ancestor: false, consistent: true, errors: [],
      coverage: { files_truncated: false, ignored_files: false, remote: "cached" },
      dirty_fingerprint: "f".repeat(64),
    } });
}

async function onlyLocal(panel, scope, expected) {
  await panel.getByText(expected).first().waitFor();
  const text = await panel.innerText();
  for (const other of scopes) {
    if (other !== scope) assert(!text.includes(other.marker), other.marker + " leaked into " + expected);
  }
}

async function checkSearch(page, view, scope) {
  const frame = page.frameLocator("iframe:visible");
  const history = view === "history";
  const form = frame.locator(history ? 'form[action="/history/search"]' : "#search-form");
  const query = form.locator('input[name="query"]');
  await query.waitFor();
  const url = new URL(await query.evaluate(() => location.href));
  assert.equal(url.origin, new URL(page.url()).origin);
  assert.equal(url.pathname, "/" + view);
  for (const key of ["project", "team"]) {
    assert.deepEqual(url.searchParams.getAll(key), [scope[key]]);
    assert.equal(await form.locator(`input[name="${key}"]`).inputValue(), scope[key]);
  }
  const term = history ? "conversation" : "checklist";
  await query.fill(term);
  await form.getByRole("button", { name: history ? "Search history" : "Search", exact: true }).click();
  await onlyLocal(frame.locator(history ? "#historyResults" : "#results"), scope, scope.marker + " " + term);
}

let server, browser, closeDb;
try {
  const bus = await tsImport("../src/bus.ts", import.meta.url);
  ({ closeDb } = await tsImport("../src/db.ts", import.meta.url));
  const { createUiServer } = await tsImport("../src/cli/ui.ts", import.meta.url);
  for (const scope of scopes) seed(bus, scope);
  server = createUiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL });
  const errors = [];
  async function open(width, path) {
    const page = await browser.newPage({ viewport: { width, height: 880 } });
    page.setDefaultTimeout(9000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base + path);
    return page;
  }

  const page = await open(1440, "/#p=studio&t=core&v=overview");
  const project = page.locator("select#project-picker");
  const team = page.locator("select#team-picker");
  const sidebar = page.locator("#cockpit-sidebar");
  await onlyLocal(page.locator("#mainBody"), first, "Apricot verification");
  await sidebar.locator('[data-view="chat"]').click();
  await onlyLocal(page.locator("#mainBody"), first, "Apricot conversation");
  assert.equal(await project.inputValue(), first.project);
  assert.equal(await team.inputValue(), first.team);
  await project.selectOption(second.project);
  await team.selectOption(second.team);
  await onlyLocal(page.locator("#mainBody"), second, "Blueberry conversation");
  assert.equal(await project.inputValue(), second.project);
  assert.equal(await team.inputValue(), second.team);

  await sidebar.locator("#live-plans").click();
  const plans = page.locator("#plan-panel");
  await onlyLocal(plans, second, "Blueberry plan");
  await plans.locator('a[href*="plan_key"]').filter({ hasText: "Blueberry plan" }).click();
  await onlyLocal(plans, second, "Blueberry verification");
  await sidebar.getByText("More views",{exact:true}).click();
  await sidebar.locator('[data-view="jobs"]').click();
  await plans.getByText("No proposals match these filters.").waitFor();
  const switchedJobs = page.waitForRequest(req=>new URL(req.url()).pathname==="/memory-jobs" && new URL(req.url()).searchParams.get("team")==="ops");
  await team.selectOption("ops");
  assert.equal(new URL((await switchedJobs).url()).searchParams.get("project"), second.project);
  await team.selectOption(second.team);
  await plans.getByText("No proposals match these filters.").waitFor();
  for (const [view, expected] of [["git", "feature/Blueberry"], ["knowledge", "Blueberry checklist"],
    ["decisions","Blueberry green light"], ["questions","Blueberry ready to release?"]]) {
    await sidebar.locator(`[data-view="${view}"]`).click();
    await onlyLocal(page.locator("#ctxResults"), second, expected);
    const form=page.locator("#ctxForm");
    assert.equal(await form.locator('[name=project]:visible,[name=team]:visible,[type=submit]:visible').count(),0);
    if(view==="git"){
      await form.getByRole("button",{name:"Filters"}).click();
      await form.locator("[name=repo_id]").fill("missing");
      await page.getByText("No Git updates here yet").waitFor();
      await form.locator("[name=repo_id]").fill("app");
      await onlyLocal(page.locator("#ctxResults"),second,expected);
    } else {
      const search=form.getByRole("searchbox",{name:"Search",exact:true});
      await search.fill("never-matches");
      await page.waitForFunction(()=>document.querySelector("#ctxStamp").innerText.startsWith("Loaded"));
      assert(!(await page.locator("#ctxResults").innerText()).includes(expected));
      await search.fill("");
      await onlyLocal(page.locator("#ctxResults"),second,expected);
      await search.fill("pending-search");
    }
    await team.selectOption("ops");
    await onlyLocal(page.locator("#ctxResults"),scopes[2],expected.replace("Blueberry","Coconut"));
    await project.selectOption(first.project);
    await onlyLocal(page.locator("#ctxResults"),first,expected.replace("Blueberry","Apricot"));
    await project.selectOption(second.project);
    await team.selectOption(second.team);
    await onlyLocal(page.locator("#ctxResults"),second,expected);
  }
  for (const view of ["history", "semantic"]) {
    await sidebar.locator(`[data-view="${view}"]`).click();
    await checkSearch(page, view, second);
  }
  // Switching projects must also replace an already-loaded search and its results.
  await project.selectOption(first.project);
  await team.selectOption(first.team);
  await checkSearch(page, "semantic", first);
  await page.locator("#cmdkBtn").click();
  await page.locator("#palIn").fill("conversation");
  assert(!(await page.locator("#palList").innerText()).includes("Blueberry"));
  await page.locator("#palIn").press("Enter");
  await onlyLocal(page.frameLocator("iframe").locator("#historyResults"), first, "Apricot conversation");
  await sidebar.locator('[data-view="activity"]').click();
  await page.locator(".trends").waitFor();
  await sidebar.locator('[data-view="kanban"]').click();
  await page.getByRole("button", {name:"List", exact:true}).click();
  await page.locator(".board.list .tcard").first().click();
  await onlyLocal(page.locator(".drawer-panel"), first, "Apricot verification");
  await page.keyboard.press("Escape");
  // Hold a response in flight, switch projects, and then return old content.
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route("**/api/messages?*", async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("project") !== first.project) return route.continue();
    const response = await route.fetch();
    started();
    await blocked;
    await route.fulfill({ response });
  }, {times: 1});
  await sidebar.locator('[data-view="chat"]').click();
  await waiting;
  const late = page.waitForResponse(response => response.url().includes("/api/messages?project=studio"));
  await project.selectOption(second.project);
  await team.selectOption(second.team);
  await onlyLocal(page.locator("#mainBody"), second, "Blueberry conversation");
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await onlyLocal(page.locator("#mainBody"), second, "Blueberry conversation");
  await page.close();

  const mobile = await open(375, "/plans?project=studio&team=core");
  const menu = mobile.locator("#plan-menu");
  const nav = mobile.locator("#cockpit-sidebar");
  await onlyLocal(mobile.locator("#plan-panel"), first, "Apricot plan");
  await nav.waitFor({ state: "hidden" });
  await menu.click();
  await nav.waitFor();
  await mobile.keyboard.press("Escape");
  await nav.waitFor({ state: "hidden" });
  await menu.click();
  await nav.getByText("More views",{exact:true}).click();
  await nav.locator('[data-view="history"]').click();
  await checkSearch(mobile, "history", first);
  await menu.click();
  await nav.locator('[data-view="kanban"]').click();
  await onlyLocal(mobile.locator(".board.list"), first, "Apricot verification");
  await nav.waitFor({ state: "hidden" });
  assert(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log("PASS project navigation: scoped conversations, plans, Git, knowledge, embedded searches and mobile menu");
} finally {
  await browser?.close();
  server?.close();
  closeDb?.();
  rmSync(dir, { recursive: true, force: true });
}
