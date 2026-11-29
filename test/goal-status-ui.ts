import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-goal-ui-"));
const previous = process.env.AGENT_BUS_DIR; process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer();
let browser: { close(): Promise<void> } | undefined;
try {
  const scope = { project: "atlas", team: "engineering" };
  bus.register({ name: "codex-pm", ...scope }); bus.register({ name: "reviewer", ...scope });
  const first = bus.send({ from: "codex-pm", to: "reviewer", content: "Please review" });
  const hostile = '<img src=x onerror="window.__unsafe=true">';
  const base = { ...scope, by_agent: "codex-pm", goal_id: "release", title: "Reliable delivery release", expected_version: 0,
    data: { owner: "codex-pm", objective: "Verify the release without changing production.", summary: "Implementation ready. Independent review is pending.", state: "review" as const,
      environment: "Local fixture", source_revision: "a".repeat(40), next_action: "Review failed-receipt recovery before requesting release approval.",
      done: ["Receipt recovery implemented"], blockers: ["Independent review pending"], risks: [hostile], waiting_on: ["reviewer"], pending_questions: ["Which release window should we use?"],
      checks: [{ label: "Recovery tests", result: "passed" as const, evidence: [{ source: "test" as const, ref: "test://fixture/receipts" }] }],
      evidence: [{ source: "url" as const, ref: "https://example.test/evidence", label: "Fixture evidence" }, { source: "url" as const, ref: "javascript:alert(1)" }],
      coverage: { threads: [{ thread_id: first.thread_id!, through_message_id: first.id }] } } };
  bus.writeGoalStatus(base);
  bus.writeGoalStatus({ ...base, expected_version: 1, data: { ...base.data, summary: "Recovery tests passed. Independent review is pending." } });
  bus.send({ from: "reviewer", to: "codex-pm", thread_id: first.thread_id!, content: "One follow-up question" });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const query = new URLSearchParams(scope);
  const list = await (await fetch(`${origin}/api/context/goals?${query}`)).json() as { html: string };
  assert.match(list.html, /Reliable delivery release/); assert.doesNotMatch(list.html, /__unsafe/);
  const detailParams = new URLSearchParams({ ...scope, key: "__goal_status__/release" });
  const detail = await (await fetch(`${origin}/api/context/detail?${detailParams}`)).json() as { html: string };
  for (const label of ["Maintainer", "Next action", "Reported checks", "Activity coverage", "1 updates not yet reflected", "Previous revision"]) assert(detail.html.includes(label), label);
  assert.match(detail.html, /&lt;img/); assert.doesNotMatch(detail.html, /<img|href="javascript:/);
  assert.match(detail.html, /href="https:\/\/example.test\/evidence"/);
  const foreign = await (await fetch(`${origin}/api/context/goals?project=atlas&team=other`)).json() as { html: string };
  assert.doesNotMatch(foreign.html, /Reliable delivery/);
  console.log("PASS goal UI routes: current status, escaped content/safe links, unreflected activity, revisions and scope isolation");
  const getForm = async (query: string, headers: Record<string, string> = { "x-agent-bus-ui": "read" }) => fetch(`${origin}/api/context/goal-form?${query}`, { headers });
  const rawStatus = (path: string, method: string, headers: Record<string, string>, body?: string) => new Promise<number>((resolve, reject) => {
    const request = httpRequest(origin + path, { method, headers }, response => { response.resume(); response.on("end", () => resolve(response.statusCode!)); });
    request.on("error", reject); request.end(body);
  });
  assert.equal((await getForm(query.toString(), {})).status, 403);
  assert.equal(await rawStatus("/api/context/goal-form?" + query, "GET", { "x-agent-bus-ui": "read", host: "evil.invalid" }), 403);
  for (const host of [`user@127.0.0.1:${address.port}`, `127.0.0.1:${address.port}/bad`, `127.0.0.1:${address.port}?bad`, `127.0.0.1:${address.port}#bad`]) {
    assert.equal(await rawStatus("/api/context/goal-form?" + query, "GET", { "x-agent-bus-ui": "read", host }), 403);
  }
  const formInfo = await (await getForm(query.toString())).json() as { write_token: string; html: string };
  const write = async (body: unknown, headers: Record<string, string> = {}) => ({ status: await rawStatus("/api/context/goal-write", "POST",
    { origin, "content-type": "application/json", "x-agent-bus-ui": formInfo.write_token, ...headers }, JSON.stringify(body)) });
  const human = { project: "empty", goal_id: "human", title: "Human-only goal", expected_version: 0,
    data: { objective: "Plan a project", summary: "Start without agents", state: "planned", next_action: "Invite a reviewer" } };
  const otherServer = createUiServer();
  try {
    await new Promise<void>(resolve => otherServer.listen(0, "127.0.0.1", resolve));
    const otherAddress = otherServer.address(); assert(otherAddress && typeof otherAddress === "object");
    const otherOrigin = `http://127.0.0.1:${otherAddress.port}`;
    const otherForm = await (await fetch(`${otherOrigin}/api/context/goal-form?${query}`, { headers: { "x-agent-bus-ui": "read" } })).json() as { write_token: string };
    assert.notEqual(otherForm.write_token, formInfo.write_token);
    assert.equal((await fetch(`${otherOrigin}/api/context/goal-write`, { method: "POST", headers: {
      origin: otherOrigin, "content-type": "application/json", "x-agent-bus-ui": formInfo.write_token,
    }, body: JSON.stringify(human) })).status, 403, "UI tokens cannot cross server instances");
  } finally {
    otherServer.closeAllConnections();
    await new Promise<void>((resolve, reject) => otherServer.close(error => error ? reject(error) : resolve()));
  }
  for (const headers of [{ origin: "" }, { origin: "https://evil.invalid" }, { "x-agent-bus-ui": "wrong" }, { "sec-fetch-site": "cross-site" }, { "content-type": "text/plain" }, { host: "evil.invalid" }]) {
    assert.equal((await write(human, headers)).status, 403);
  }
  for (const patch of [{ by_agent: "codex-pm" }, { source: "user" }, { data: { ...human.data, owner: "codex-pm" } }, { takeover: true }]) assert.equal((await write({ ...human, ...patch })).status, 400);
  assert.equal((await write(human)).status, 200);
  const saved = bus.getGoalStatus({ project: "empty", goal_id: "human" });
  assert.equal(saved.data?.owner, "human:local-ui"); assert.equal(saved.record?.by_agent, "human:local-ui");
  assert.deepEqual(saved.writer, { kind: "local_operator", takeover: false });
  assert.equal(bus.directory({ project: "empty" }).length, 0);
  assert.equal((await write(human)).status, 409);
  const { owner: _owner, ...takeoverData } = bus.getGoalStatus({ ...scope, goal_id: "release" }).data!;
  const take = { ...scope, goal_id: "release", title: base.title, expected_version: 2, data: takeoverData };
  assert.equal((await write(take)).status, 400);
  assert.equal((await write({ ...take, takeover: true })).status, 200);
  const taken = bus.getGoalStatus({ ...scope, goal_id: "release" });
  assert.equal(taken.record?.version, 3); assert.deepEqual(taken.writer, { kind: "local_operator", takeover: true });
  assert.deepEqual(taken.data?.coverage, takeoverData.coverage);
  assert.throws(() => bus.writeGoalStatus({ ...base, expected_version: 3 }), /GOAL_OWNER_REQUIRED/);
  assert.throws(() => bus.writeGoalStatus({ ...base, by_agent: "human:local-ui", expected_version: 3, data: taken.data! }), /reserved/);
  assert.throws(() => bus.writeKnowledge({ ...scope, by_agent: "human:local-ui", key: taken.record!.key, kind: "goal_status", status: "active", title: "Spoof", summary: "Spoof", content: JSON.stringify(taken.data), expected_version: 3 }), /reserved/);
  assert.equal((await write({ ...take, expected_version: 3, data: { ...takeoverData, coverage: { threads: [], tasks: [] } } })).status, 400);
  const { getDb } = await import("../src/db.js");
  assert.throws(() => getDb().prepare("DELETE FROM local_goal_authorship").run(), /append-only/);
  closeDb();
  assert.equal(bus.getGoalStatus({ ...scope, goal_id: "release" }).writer?.takeover, true, "Authorship survives reopen and idempotent migration");
  assert.equal(bus.getGoalStatus({ ...scope, goal_id: "release", version: 1 }).writer?.kind, "agent");
  assert.equal((await getForm(query + "&goal_id=release&version=1")).status, 400);
  console.log("PASS Local operator goals: empty project, explicit takeover, durable attribution, CAS, coverage/evidence guards, reserved actor and loopback/origin/token/JSON protections");
  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const instance = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL }); browser = instance;
    const page = await instance.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    const output = process.env.AGENT_BUS_UI_ARTIFACTS || mkdtempSync(join(tmpdir(), "agent-bus-goal-screenshots-")); mkdirSync(output, { recursive: true });
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await page.goto(`${origin}/#p=atlas&t=engineering&v=knowledge`);
      await page.getByLabel("View", { exact: true }).selectOption("goals");
      await page.getByRole("button", { name: "Reliable delivery release", exact: true }).click();
      await page.getByRole("heading", { name: "Activity coverage", exact: true }).waitFor();
      assert.equal(await page.locator("#ctxForm").isVisible(), false);
      assert(await page.getByRole("heading", { name: "Next action", exact: true }).evaluate((node: HTMLElement) => node.getBoundingClientRect().bottom < window.innerHeight));
      assert.equal(await page.locator(".ctx-goal img").count(), 0);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `overflow at ${width}`);
      await page.screenshot({ path: join(output, `goal-${width}.png`), fullPage: true });
      await page.locator('[data-goal-age]').evaluate((node: HTMLElement) => node.dataset.goalAge = "300001");
      await page.waitForFunction(() => document.querySelector('[data-goal-age]')?.textContent?.includes("Stale /"));
      await page.getByRole("button", { name: "Previous revision", exact: true }).click();
      await page.waitForFunction(() => [...document.querySelectorAll(".ctx-goal dt")].find(node => node.textContent === "Revision")?.nextElementSibling?.textContent === "2");
      await page.getByRole("button", { name: "Previous revision", exact: true }).click();
      await page.getByText("Implementation ready. Independent review is pending.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Latest revision", exact: true }).click();
      await page.getByText("Recovery tests passed. Independent review is pending.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Back to results", exact: true }).click();
      await page.getByRole("button", { name: "Reliable delivery release", exact: true }).waitFor();
      assert.equal(await page.locator("#ctxForm").isVisible(), true);
    }
    page.on("dialog", async (dialog: { accept(): Promise<void> }) => dialog.accept());
    await page.getByRole("button", { name: "Reliable delivery release", exact: true }).click();
    await page.getByRole("button", { name: "Edit goal", exact: true }).click();
    const editor = page.locator("#ctxGoalEditor");
    await editor.waitFor();
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await editor.getByLabel("Current summary", { exact: true }).fill("Human review in progress");
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `goal editor overflow at ${width}`);
      await page.screenshot({ path: join(output, `goal-editor-${width}.png`), fullPage: true });
    }
    await editor.getByRole("button", { name: "Save goal", exact: true }).click(); await editor.waitFor({ state: "detached" });
    assert.equal(bus.getGoalStatus({ ...scope, goal_id: "release" }).record?.version, 4);
    assert.deepEqual(bus.getGoalStatus({ ...scope, goal_id: "release" }).data?.checks, taken.data?.checks);
    await page.getByRole("button", { name: "Edit goal", exact: true }).click();
    await editor.getByLabel("Current summary", { exact: true }).fill("Preserve this draft");
    bus.writeLocalGoalStatus({ ...take, expected_version: 4, data: { ...takeoverData, summary: "Concurrent operator update" } });
    await editor.getByRole("button", { name: "Save goal", exact: true }).click();
    await page.getByText("Version conflict. Your draft is preserved. Review the latest revision.", { exact: true }).waitFor();
    assert(await editor.getByRole("button", { name: "Save goal", exact: true }).isDisabled());
    await editor.getByRole("button", { name: "Review latest revision", exact: true }).click();
    await page.getByText(/Latest revision v5/).waitFor();
    assert.equal(await editor.getByLabel("Current summary", { exact: true }).inputValue(), "Preserve this draft");
    await editor.getByRole("button", { name: "Use latest revision", exact: true }).click();
    assert.equal(await editor.getByLabel("Current summary", { exact: true }).inputValue(), "Concurrent operator update");
    await editor.getByLabel("Archived", { exact: true }).check();
    await editor.getByRole("button", { name: "Save goal", exact: true }).click(); await editor.waitFor({ state: "detached" });
    assert.equal(bus.getGoalStatus({ ...scope, goal_id: "release" }).record?.status, "archived");
    await page.getByRole("button", { name: "Back to results", exact: true }).click();
    await page.getByRole("button", { name: "New goal", exact: true }).click(); await editor.waitFor();
    await editor.getByLabel("Goal ID", { exact: true }).fill("browser-created");
    await editor.getByLabel("Title", { exact: true }).fill("Browser goal");
    await editor.getByLabel("Objective", { exact: true }).fill("Track current work");
    await editor.getByLabel("Current summary", { exact: true }).fill("A human draft");
    await editor.getByLabel("Next action", { exact: true }).fill("Inspect the evidence");
    await editor.getByRole("button", { name: "Save goal", exact: true }).click(); await editor.waitFor({ state: "detached" });
    assert.equal(bus.getGoalStatus({ ...scope, goal_id: "browser-created" }).record?.version, 1);
    const changeScope = async (project: string, team: string) => {
      await page.locator('.viewitem[data-view="git"]').click(); await page.locator('.viewitem[data-view="knowledge"]').click();
      const filters = page.locator("#ctxForm"); await filters.locator('[name="project"]').fill(project); await filters.locator('[name="team"]').fill(team);
      await filters.getByRole("button", { name: "Apply", exact: true }).click();
    };
    const fillDraft = async (id: string) => {
      await page.getByRole("button", { name: "New goal", exact: true }).click(); await editor.waitFor();
      await editor.getByLabel("Goal ID", { exact: true }).fill(id); await editor.getByLabel("Title", { exact: true }).fill("Scope-specific goal");
      await editor.getByLabel("Objective", { exact: true }).fill("Keep the correct scope"); await editor.getByLabel("Current summary", { exact: true }).fill("Unsubmitted current draft");
      await editor.getByLabel("Next action", { exact: true }).fill("Check current state");
    };
    for (const status of [200, 403]) {
      await changeScope("atlas", "engineering"); await fillDraft("delayed-" + status);
      let start!: () => void, release!: () => void, done!: () => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const released = new Promise<void>(resolve => { release = resolve; });
      const finished = new Promise<void>(resolve => { done = resolve; });
      await page.route("**/api/context/goal-write", async (route: { fetch(): Promise<{ body(): Promise<Buffer> }>; fulfill(options: unknown): Promise<void> }) => {
        const body = status === 200 ? await (await route.fetch()).body() : JSON.stringify({ error: { message: "STALE_FAILURE" } });
        start(); await released; await route.fulfill({ status, contentType: "application/json", body }); done();
      });
      await editor.getByRole("button", { name: "Save goal", exact: true }).click(); await started;
      await changeScope("new-scope", ""); await fillDraft("new-draft-" + status);
      release(); await finished; await page.waitForTimeout(100);
      assert.equal(await editor.getByLabel("Goal ID", { exact: true }).inputValue(), "new-draft-" + status);
      assert.equal(await editor.getByLabel("Current summary", { exact: true }).inputValue(), "Unsubmitted current draft");
      assert.equal(await page.locator("#ctxGoalNotice").textContent(), "");
      assert(!(await editor.getByRole("button", { name: "Save goal", exact: true }).isDisabled()));
      await page.unroute("**/api/context/goal-write");
    }
    await changeScope("atlas", "engineering");
    // A repository-scoped goal remains editable when discovered through an all-repositories view.
    bus.writeLocalGoalStatus({ ...human, ...scope, repo_id: "specific-repo", goal_id: "repo-goal", title: "Repository goal" });
    await page.locator("#ctxForm").getByRole("button", { name: "Apply", exact: true }).click();
    await page.getByRole("button", { name: "Repository goal", exact: true }).click();
    await page.getByRole("button", { name: "Edit goal", exact: true }).click();
    await editor.getByLabel("Current summary", { exact: true }).fill("Exact repo preserved");
    await editor.getByRole("button", { name: "Save goal", exact: true }).click(); await editor.waitFor({ state: "detached" });
    assert.equal(bus.getGoalStatus({ ...scope, repo_id: "specific-repo", goal_id: "repo-goal" }).record?.version, 2);
    assert.equal(bus.getGoalStatus({ ...scope, goal_id: "repo-goal" }).record, null);
    // These links are newer than either saved revision, and the discovery form has no repo or area.
    const linked = { ...scope, repo_id: "specific-repo", goal_id: "repo-goal" };
    bus.register({ ...scope, area: "quality", name: "area-reviewer" });
    const questions: number[] = [], decisions: number[] = [];
    const prior = bus.recordDecision({ ...linked, area: "quality", by_agent: "area-reviewer", decision: "Original review policy" });
    for (let i = 0; i < 12; i++) {
      const actor = i % 2 ? { by_agent: "area-reviewer", area: "quality" } : { by_agent: "codex-pm" };
      questions.unshift(bus.openQuestion({ ...linked, ...actor, key: "gate-" + i, question: "Review gate " + i + "? " + hostile,
        decision_maker: "Release owner" }).question.id);
      if (i < 8) decisions.unshift(bus.recordDecision({ ...linked, ...actor, decision: "Policy " + i + ": " + hostile,
        rationale: "Detailed rationale " + i, ...(i === 7 ? { supersedes_id: prior.id } : {}) }).id);
    }
    await page.getByRole("button", { name: "Previous revision" }).click();
    await page.getByText("These links are current, not a snapshot of revision 1.", { exact: true }).waitFor();
    await page.setViewportSize({ width: 375, height: 960 });
    const linkList = (kind: string) => page.locator(`[data-goal-list="${kind}"]`);
    const rows = (kind: string) => linkList(kind).locator("details[data-goal-link]");
    const ids = (kind: string) => rows(kind).evaluateAll((nodes: HTMLElement[]) =>
      nodes.map(node => Number(new URLSearchParams(node.dataset.goalLink).get("id"))));
    const olderQ = page.getByRole("button", { name: "Older questions" });
    const olderD = page.getByRole("button", { name: "Older decisions" });
    assert.deepEqual(await ids("question"), questions.slice(0, 5));
    assert.deepEqual(await ids("decision"), decisions.slice(0, 5));
    const expanded = rows("question").first();
    await expanded.locator("summary").click();
    await expanded.getByRole("heading", { name: "Question history" }).waitFor();
    await expanded.getByText("Release owner", { exact: true }).waitFor();
    assert.equal(await expanded.locator("[data-question-action]").count(), 0);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "expanded live goal overflow");
    await page.screenshot({ path: join(output, "goal-live-history-375.png"), fullPage: true });

    type Intercept = { fetch(): Promise<{ body(): Promise<Buffer> }>; fulfill(options: unknown): Promise<void> };
    const questionPage = "**/api/context/goal-links?*kind=question*";
    let releasePage!: () => void;
    const pending = new Promise<void>(resolve => { releasePage = resolve; });
    await page.route(questionPage, async (route: Intercept) => {
      const body = await (await route.fetch()).body(); await pending;
      await route.fulfill({ contentType: "application/json", body });
    }, { times: 1 });
    const paging = page.waitForRequest(questionPage); await olderQ.click(); await paging;
    assert(await olderQ.isDisabled());
    await olderD.click();
    await rows("decision").nth(7).waitFor();
    assert.deepEqual(await ids("decision"), decisions);
    assert.deepEqual(await ids("question"), questions.slice(0, 5));
    assert.equal(await olderD.count(), 0);
    const decision = rows("decision").first();
    await decision.locator("summary").click();
    await decision.getByText("Detailed rationale 7", { exact: true }).waitFor();
    await decision.getByRole("button", { name: "Supersedes #" + prior.id }).click();
    await decision.getByRole("heading", { name: "Original review policy" }).waitFor();
    releasePage(); await rows("question").nth(9).waitFor();
    await olderQ.click(); await rows("question").nth(11).waitFor();
    assert.deepEqual(await ids("question"), questions);
    assert.equal(await olderQ.count(), 0);
    assert(await expanded.getByRole("heading", { name: "Question history" }).isVisible());
    assert.equal(await page.locator(".ctx-goal img").count(), 0);
    assert.equal(await page.locator("[data-goal-edit]").count(), 0);
    await page.getByRole("button", { name: "Latest revision" }).click();
    await page.getByRole("button", { name: "Edit goal" }).waitFor();
    assert.deepEqual(await ids("question"), questions.slice(0, 5));
    const fail = (route: Intercept) => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":{"message":"Page unavailable"}}' });
    await page.route(questionPage, fail, { times: 1 });
    await olderQ.click(); await linkList("question").getByText("Page unavailable").waitFor();
    assert.deepEqual(await ids("question"), questions.slice(0, 5));
    assert(!(await olderQ.isDisabled()));

    let finish!: () => void;
    const hold = new Promise<void>(resolve => { finish = resolve; });
    await page.route(questionPage, async (route: Intercept) => { await hold; await fail(route); }, { times: 1 });
    const retry = page.waitForRequest(questionPage); await olderQ.click(); await retry;
    await page.getByRole("button", { name: "Edit goal" }).click();
    await editor.getByLabel("Current summary", { exact: true }).fill("Unsaved goal summary");
    const response = page.waitForResponse(questionPage); finish(); await (await response).finished();
    assert.equal(await editor.getByLabel("Current summary", { exact: true }).inputValue(), "Unsaved goal summary");
    assert.equal(await page.getByText("Page unavailable").count(), 0);
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Repository goal", exact: true }).click();
    const questionDetail = "**/api/context/questions?*embedded=1*";
    let showDetail!: () => void;
    const delayedDetail = new Promise<void>(resolve => { showDetail = resolve; });
    await page.route(questionDetail, async (route: Intercept) => {
      const body = await (await route.fetch()).body(); await delayedDetail;
      await route.fulfill({ contentType: "application/json", body });
    }, { times: 1 });
    const expanding = page.waitForRequest(questionDetail); await expanded.locator("summary").click(); await expanding;
    await page.getByRole("button", { name: "Back to results", exact: true }).click();
    await page.getByRole("button", { name: "Repository goal", exact: true }).waitFor();
    const arriving = page.waitForResponse(questionDetail); showDetail(); await (await arriving).finished();
    assert.equal(await page.getByRole("heading", { name: "Question history" }).count(), 0);
    assert.equal(await page.locator("#ctxForm [name=repo_id]").inputValue(), "");
    console.log("PASS live goal links: historical revision, scoped inline details and lineage, independent overlapping pages, exhausted cursors, retry and late response during goal edit");
    console.log("PASS Local browser late success/error isolation and exact repository binding from broad discovery");
    console.log("PASS Local browser operator create/edit/archive, retained evidence, revision conflict review/reload and responsive forms");
    assert.deepEqual(errors, []);
    console.log(`PASS browser goal navigation/revisions and overflow at 375/768/1440; screenshots: ${output}`);
  }
  if (process.argv.includes("--preview")) {
    console.log(`Local goal preview: ${origin}`);
    console.log(`Disposable storage: ${dir}. Select Knowledge to inspect or edit fixture goals. Ctrl+C cleans up.`);
    await new Promise<void>(resolve => {
      const stop = () => { process.off("SIGINT", stop); process.off("SIGTERM", stop); resolve(); };
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
    });
  }
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  closeDb(); rmSync(dir, { recursive: true, force: true }); if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
}
