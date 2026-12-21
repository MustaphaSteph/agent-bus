import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const previous = process.env.AGENT_BUS_DIR, cwd = process.cwd();
const dir = mkdtempSync(join(tmpdir(), "bus-approved-plans-ui-"));
process.env.AGENT_BUS_DIR = dir;
process.chdir(dir);
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer();
let sequence = 0;
function fixture() {
  const n = ++sequence, project = "plan-ui-" + n, team = "core", owner = "owner-" + n, worker = "worker-" + n;
  const scope = { project, team, repo_id: "app" }, taskScope = { project, team, area: "source" };
  bus.register({ ...taskScope, name: owner });
  bus.register({ ...taskScope, name: worker, session_id: "fixture" });
  const task = bus.createTask({ ...taskScope, requested_by: owner, title: "Inspect scoped work" });
  bus.assignTask({ task_id: task.id, to_agent: worker });
  bus.updateTask({ task_id: task.id, agent: worker, state: "working" });
  const content = "Full plan source\n" + "Exact source content. ".repeat(600) + '\n<img src=x onerror="window.injected=true">\nEND OF EXACT REVISION';
  const write = (version = 0, extra = {}) => bus.writeKnowledge({ ...scope, key: "release", kind: "plan", status: "proposed",
    title: "Release plan", summary: "Inspect rollout and effects", content, by_agent: owner, expected_version: version, ...extra });
  const knowledge = write();
  const approve = (version = 1, head = 0) => bus.approvePlanAsLocalOperator({ ...scope, key: "release",
    expected_knowledge_version: version, expected_approval_id: head, task_ids: [task.id], reason: "Fixture operator decision" });
  return { scope, taskScope, owner, worker, task, knowledge, content, write, approve };
}
const durable = () => ["approved_plan_revisions", "approved_plan_tasks", "execution_attempts", "execution_work_events", "agents"]
  .map(table => getDb().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());

try {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const params = (input: Record<string, unknown>) => new URLSearchParams(Object.entries(input).filter(([, v]) => v !== null).map(([k, v]) => [k, String(v)]));
  const get = async (action: string, input: Record<string, unknown>) => {
    const r = await fetch(base + "/api/approved-plans/" + action + "?" + params(input), { headers: { "x-agent-bus-ui": "read" } });
    return { status: r.status, data: await r.json() as any };
  };
  const post = async (action: string, input: unknown, token: string, extra: Record<string, string> = {}) => {
    const r = await fetch(base + "/api/approved-plans/" + action, { method: "POST", headers: {
      origin: base, "content-type": "application/json", "x-agent-bus-ui": token, ...extra }, body: JSON.stringify(input) });
    return { status: r.status, data: await r.json() as any };
  };
  const inspection = async (f: ReturnType<typeof fixture>, version = 1, head = 0) => {
    const input = { ...f.scope, key: "release", expected_knowledge_version: version, expected_approval_id: head };
    const result = await get("source", input); assert.equal(result.status, 200, JSON.stringify(result));
    return { action: "approve", ...input, inspection: result.data.inspection,
      confirmed_source_reviewed: true, task_ids: [f.task.id], reason: "Inspected full revision" };
  };
  const confirmation = async (input: unknown, token: string) => {
    const p = await post("preview", input, token); assert.equal(p.status, 200, JSON.stringify(p));
    return { confirmation: p.data.confirmation, confirmed: true };
  };
  const f = fixture(), current = await get("current", f.scope), token = current.data.write_token;
  assert.equal(current.status, 200); assert.equal(current.data.current, null);
  const initial = durable();
  for (const headers of [{ origin: "https://untrusted.example" }, { "x-agent-bus-ui": "read" },
    { "content-type": "text/plain" }, { "sec-fetch-site": "cross-site" }, { referer: "https://untrusted.example/" }])
    assert.equal((await post("preview", {}, token, headers)).status, 403);
  assert.equal((await fetch(base + "/api/approved-plans/current?" + params(f.scope))).status, 403);
  assert.equal((await fetch(base + "/api/approved-plans/current?" + params(f.scope), { method: "POST" })).status, 405);
  assert.equal((await get("current", { ...f.scope, unknown: "x" })).status, 400);
  assert.equal((await fetch(base + "/api/approved-plans/current?" + params(f.scope) + "&team=other", { headers: { "x-agent-bus-ui": "read" } })).status, 400);
  assert.equal((await post("preview?team=other", {}, token)).status, 400);
  assert.equal((await post("preview", {}, token, { "content-encoding": "gzip" })).status, 400);
  assert.deepEqual(durable(), initial);

  const input = await inspection(f), source = await get("source", { ...f.scope, key: "release", expected_knowledge_version: 1, expected_approval_id: 0 });
  assert.equal(source.data.source.content, f.content);
  for (const patch of [{ inspection: "forged" }, { confirmed_source_reviewed: false }, { by_agent: "fake-human" },
    { task_ids: [f.task.id, f.task.id] }, { task_ids: [Number.MAX_SAFE_INTEGER + 1] }, { task_ids: [] , reason: " " }])
    assert.equal((await post("preview", { ...input, ...patch }, token)).status, 400);
  const approvedPreview = await confirmation(input, token);
  assert.deepEqual(durable(), initial, "inspection and preview are read-only");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 16 * 60_000;
    assert.equal((await post("confirm", approvedPreview, token)).status, 400, "expired preview rejects");
  } finally { Date.now = realNow; }
  const [encoded] = approvedPreview.confirmation.split(".");
  const forged = encoded + "." + createHmac("sha256", token).update(encoded!).digest("hex");
  assert.equal((await post("confirm", { confirmation: forged, confirmed: true }, token)).status, 400, "browser token cannot sign receipts");
  assert.equal((await post("confirm", { ...approvedPreview, confirmed: false }, token)).status, 400);
  const approved = await post("confirm", approvedPreview, token); assert.equal(approved.status, 200, JSON.stringify(approved));
  const approvalId = approved.data.current.id;
  assert.equal(approved.data.current.approval.approved_by.actor, "human:local-ui");
  assert.equal(approved.data.tasks[0].needs_reconciliation, 1);
  assert.equal(getDb().prepare("SELECT count(*) FROM agents WHERE name='human:local-ui'").pluck().get(), 0);
  assert.equal((await post("confirm", approvedPreview, token)).status, 400, "no repeated approval");
  const effectInput = { ...f.scope, task_id: f.task.id, expected_approval_id: approvalId };
  const effectRead = await get("effects", effectInput); assert.equal(effectRead.status, 200, JSON.stringify(effectRead));
  const reconciliation = { action: "reconcile", ...effectInput, inspection: effectRead.data.inspection,
    confirmed_effects_reviewed: true, reason: "Inspected files and external effects" };
  assert.equal((await post("preview", { ...reconciliation, confirmed_effects_reviewed: false }, token)).status, 400);
  const reconciled = await post("confirm", await confirmation(reconciliation, token), token);
  assert.equal(reconciled.status, 200, JSON.stringify(reconciled)); assert.equal(reconciled.data.tasks[0].needs_reconciliation, 0);

  const stale = fixture(), oldInput = await inspection(stale), staleConfirm = await confirmation(oldInput, token);
  stale.write(1);
  assert.equal((await post("preview", oldInput, token)).status, 400);
  assert.equal((await post("confirm", staleConfirm, token)).status, 400);
  assert.equal(bus.getApprovedPlan(stale.scope).current, null);
  const fresh = await inspection(stale, 2), competing = await confirmation(fresh, token);
  const staleHead = stale.approve(2).current!.id;
  assert.equal((await post("confirm", competing, token)).status, 400);
  stale.write(2);
  const successor = await inspection(stale, 3, staleHead);
  assert.equal((await post("preview", { ...successor, task_ids: [] }, token)).status, 400, "successor cannot drop existing tasks");
  const moved = fixture(), moveConfirm = await confirmation(await inspection(moved), token);
  bus.deleteTeam({ project: moved.scope.project, team: moved.scope.team, force: true });
  assert.equal((await post("confirm", moveConfirm, token)).status, 400);
  assert.equal(bus.getApprovedPlan(moved.scope).current, null);

  const uncertain = fixture();
  const running = bus.changeWorkAttempt({ ...uncertain.taskScope, task_id: uncertain.task.id, agent: uncertain.worker, session_id: "fixture", action: "start" });
  const uncertainHead = uncertain.approve().current!.id;
  const uInput = { ...uncertain.scope, task_id: uncertain.task.id, expected_approval_id: uncertainHead };
  const uRead = await get("effects", uInput); assert.equal(uRead.status, 200);
  assert.equal(uRead.data.attempts[0].state, "needs_reconciliation");
  const uRequest = { action: "reconcile", ...uInput, inspection: uRead.data.inspection, confirmed_effects_reviewed: true, reason: "Inspected old effects" };
  assert.equal((await post("preview", uRequest, token)).data.error.code, "ATTEMPT_UNCERTAIN");
  bus.changeWorkAttempt({ ...uncertain.taskScope, task_id: uncertain.task.id, agent: uncertain.worker, session_id: "fixture",
    action: "reconcile", attempt_id: running.attempt!.id, outcome: "retry", summary: "Owner separately inspected effects" });
  assert.equal((await post("preview", uRequest, token)).status, 400, "old effects inspection cannot be reused after attempt reconciliation");
  uRequest.inspection = (await get("effects", uInput)).data.inspection;
  assert.equal((await post("confirm", await confirmation(uRequest, token), token)).status, 200);

  const noTasks = fixture();
  const empty = await confirmation({ ...await inspection(noTasks), task_ids: [] }, token);
  assert.equal((await post("confirm", empty, token)).data.tasks.length, 0, "explicit empty declaration supported");
  const changed = fixture(), changedPreview = await confirmation(await inspection(changed), token);
  bus.updateTask({ task_id: changed.task.id, agent: changed.worker, state: "blocked", blocked_reason: "Changed after preview" });
  assert.equal((await post("confirm", changedPreview, token)).status, 400, "changed task snapshot rejects");
  const movedEffect = fixture(), movedHead = movedEffect.approve().current!.id;
  const me = { ...movedEffect.scope, task_id: movedEffect.task.id, expected_approval_id: movedHead };
  const meRead = await get("effects", me);
  const mePreview = await confirmation({ action: "reconcile", ...me, inspection: meRead.data.inspection,
    confirmed_effects_reviewed: true, reason: "Inspected before move" }, token);
  bus.deleteTeam({ project: movedEffect.scope.project, team: movedEffect.scope.team, force: true });
  assert.equal((await post("confirm", mePreview, token)).status, 400, "moved task cannot be reconciled in old scope");
  assert.equal((await get("effects", me)).status, 400, "old-scope effects read rejects");
  console.log("PASS HTTP: exact scope/full source, origin/token/header guards, strict fields, read-only preview, signed confirmation, stale version/head/moved task, separate effects reconciliation, no fake agent");

  // Editor lists are read-only, exact-scope and use the same read guards as current/source/effects.
  {
    const e = fixture(), before = durable();
    e.write(1, { content: "Second revision" });
    bus.writeKnowledge({ ...e.scope, repo_id: "other", key: "other-repo-plan", kind: "plan", status: "proposed", title: "Other repo", summary: "x", content: "x", by_agent: e.owner, expected_version: 0 });
    bus.writeKnowledge({ project: e.scope.project, team: e.scope.team, key: "project-level-plan", kind: "plan", status: "active", title: "Project level", summary: "x", content: "x", by_agent: e.owner, expected_version: 0 });
    bus.writeKnowledge({ ...e.scope, key: "not-a-plan", kind: "lesson", status: "active", title: "Lesson", summary: "x", content: "x", by_agent: e.owner, expected_version: 0 });
    bus.writeKnowledge({ ...e.scope, key: "archived-plan", kind: "plan", status: "archived", title: "Archived", summary: "x", content: "x", by_agent: e.owner, expected_version: 0 });
    const listed = await get("plans", e.scope);
    assert.equal(listed.status, 200, JSON.stringify(listed));
    assert.deepEqual(listed.data.plans.map((p: any) => [p.key, p.version, p.status]), [["release", 2, "proposed"]]);
    assert.equal(listed.data.truncated, false); assert.equal(listed.data.plans[0].content, undefined, "list is previews only");
    assert.deepEqual((await get("plans", { ...e.scope, repo_id: null })).data.plans.map((p: any) => p.key), ["project-level-plan"]);
    assert.deepEqual((await get("plans", { ...e.scope, repo_id: "other" })).data.plans.map((p: any) => p.key), ["other-repo-plan"]);
    assert.deepEqual((await get("plans", { ...e.scope, team: null })).data.plans, []);
    const sameTeam = bus.createTask({ ...e.taskScope, area: "other-area", requested_by: e.owner, title: "Same team, other area" });
    bus.register({ project: e.scope.project, team: "elsewhere", name: "elsewhere-" + e.owner });
    const otherTeam = bus.createTask({ project: e.scope.project, team: "elsewhere", requested_by: "elsewhere-" + e.owner, title: "Other team" });
    bus.register({ project: e.scope.project, name: "solo-" + e.owner });
    const teamless = bus.createTask({ project: e.scope.project, requested_by: "solo-" + e.owner, title: "No team" });
    assert.equal(teamless.team, null);
    const scoped = await get("tasks", e.scope);
    assert.equal(scoped.status, 200, JSON.stringify(scoped));
    assert.deepEqual(scoped.data.tasks.map((t: any) => t.id), [sameTeam.id, e.task.id]);
    assert.equal(scoped.data.total, 2); assert.deepEqual(scoped.data.declared_task_ids, []);
    assert.deepEqual((await get("tasks", { ...e.scope, team: null })).data.tasks.map((t: any) => t.id), [teamless.id], "null team means no team, not all teams");
    assert(!scoped.data.tasks.some((t: any) => t.id === otherTeam.id));
    e.approve(2, 0);
    assert.deepEqual((await get("tasks", e.scope)).data.declared_task_ids, [e.task.id]);
    for (const action of ["plans", "tasks"]) {
      assert.equal((await fetch(base + "/api/approved-plans/" + action + "?" + params(e.scope))).status, 403, action + " needs the UI read header");
      assert.equal((await fetch(base + "/api/approved-plans/" + action + "?" + params(e.scope), { headers: { "x-agent-bus-ui": "read", "sec-fetch-site": "cross-site" } })).status, 403);
      assert.equal((await fetch(base + "/api/approved-plans/" + action + "?" + params(e.scope), { method: "POST", headers: { "x-agent-bus-ui": "read" } })).status, 405);
      assert.equal((await get(action, { ...e.scope, unknown: "x" })).status, 400);
      assert.equal((await get(action, { ...e.scope, project: "*" })).status, 400);
    }
    const afterApproval = durable(); await get("plans", e.scope); await get("tasks", e.scope);
    assert.deepEqual(durable(), afterApproval, "editor reads never write");
    assert.notDeepEqual(before, afterApproval);
  }
  console.log("PASS HTTP editor lists: exact project/team/repository plans (no archived, other kinds or repos), exact-team tasks with null team, declared IDs, read guards, no writes");

  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const browser = await chromium.launch({ channel: process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome", headless: true });
    const screenshots = mkdtempSync(join(tmpdir(), "approved-plans-screens-"));
    try {
      for (const width of [375, 768, 1440]) {
        const b = fixture(), context = await browser.newContext({ viewport: { width, height: 900 } }), page = await context.newPage();
        page.setDefaultTimeout(10000);
        const errors: string[] = [], writes: string[] = [];
        page.on("pageerror", e => errors.push(e.message));
        page.on("request", r => { if (r.method() === "POST") writes.push(r.url()); });
        await context.route("**/*", route => { assert.equal(new URL(route.request().url()).origin, base); return route.continue(); });
        const load = async () => {
          await page.goto(base + "/approved-plans?" + params(b.scope));
          await page.locator("#workspace").waitFor({ state: "visible" });
        };
        const inspect = async (version = 1) => {
          await page.locator('#sourceForm [name="key"]').fill("release");
          await page.locator('#sourceForm [name="expected_knowledge_version"]').fill(String(version));
          await page.getByRole("button", { name: "Inspect full revision", exact: true }).press("Enter");
          await page.locator("#approvalForm").waitFor({ state: "visible" });
          assert.equal(await page.locator("#source h3:focus").count(), 1);
          assert.equal(await page.locator("#source .source-body").textContent(), b.content);
          assert.equal(await page.locator("#source img").count(), 0);
          assert.equal(await page.evaluate(() => Object.hasOwn(window, "injected")), false);
        };
        const preview = async () => {
          await page.locator('#approvalForm [name="task_ids"]').fill(String(b.task.id));
          await page.locator('#approvalForm [name="reason"]').fill("Reviewed exact full source and affected tasks");
          await page.locator('#approvalForm [name="reviewed"]').check();
          await page.getByRole("button", { name: "Preview approval", exact: true }).press("Enter");
          await page.locator("#previewSection").waitFor({ state: "visible" });
          assert.equal(await page.locator("#previewSection h2:focus").count(), 1);
        };
        const confirm = async () => {
          await page.locator('#confirmForm [name="confirmed"]').check();
          await page.locator("#confirm").click();
        };
        const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px overflow`);
        try {
          await load(); await fits(); assert.equal(writes.length, 0);
          await page.screenshot({ path: join(screenshots, `current-${width}.png`) });
          await inspect();
          await page.locator('#approvalForm [name="task_ids"]').fill(String(b.task.id));
          await page.locator('#approvalForm [name="reason"]').fill("Reason without confirmation");
          await page.getByRole("button", { name: "Preview approval", exact: true }).click();
          assert.equal(writes.length, 0, "explicit source consent required");
          await page.locator('#approvalForm [name="task_ids"]').fill("1, 1");
          await page.locator('#approvalForm [name="reviewed"]').check();
          await page.locator("#approvalForm button.primary").press("Enter");
          assert.equal(await page.locator('#approvalForm [aria-invalid=true]:focus').count(), 1);
          assert.equal(writes.length, 0, "invalid IDs stay local");
          await preview();
          await page.keyboard.press("Escape");
          assert.equal(await page.locator("#approvalForm button.primary:focus").count(), 1);
          await preview(); await fits();
          await page.screenshot({ path: join(screenshots, `approval-preview-${width}.png`) });
          await page.locator('#approvalForm [name="reason"]').fill("Changed preview reason");
          assert.equal(await page.locator("#previewSection").isVisible(), false);
          await preview(); b.write(1); await confirm();
          await page.locator("#error").getByText(/STALE/).waitFor();
          assert.equal(bus.getApprovedPlan(b.scope).current, null);
          await inspect(2); await preview(); await confirm();
          await page.locator("#status").getByText(/Change recorded/).waitFor();
          await page.getByRole("button", { name: "Inspect effects for task #" + b.task.id, exact: true }).waitFor();
          assert.equal(bus.getApprovedPlan(b.scope).tasks.length, 1);
          await page.getByRole("button", { name: "Inspect effects for task #" + b.task.id, exact: true }).click();
          await page.locator("#reconcileForm").waitFor({ state: "visible" });
          assert.equal(await page.locator("#effects h3:focus").count(), 1);
          await page.locator('#reconcileForm [name="reason"]').fill("Inspected actual files; no unresolved attempts");
          await page.locator('#reconcileForm [name="reviewed"]').check();
          await page.getByRole("button", { name: "Preview reconciliation", exact: true }).click();
          await page.locator("#previewSection").waitFor({ state: "visible" }); await fits();
          await page.screenshot({ path: join(screenshots, `reconciliation-preview-${width}.png`) });
          await confirm(); await page.locator("#current").getByText(/Task #\d+ \/ Reconciled/).waitFor();
          const beforeReload = writes.length; await load(); assert.equal(writes.length, beforeReload, "reload never submits");
          // Delayed success and error reads must not repopulate after leaving and returning to a scope.
          for (const error of [false, true]) {
            await page.locator('#sourceForm [name="key"]').fill("release");
            await page.locator('#sourceForm [name="expected_knowledge_version"]').fill("2");
            let release!: () => void, entered!: () => void;
            const hold = new Promise<void>(r => { release = r; }), began = new Promise<void>(r => { entered = r; });
            await page.route("**/api/approved-plans/source?**", async route => {
              const response = await route.fetch(); entered(); await hold;
              await route.fulfill(error ? { status: 400, json: { error: { message: "STALE READ ERROR" } } } : { response });
            }, { times: 1 });
            await page.getByRole("button", { name: "Inspect full revision", exact: true }).click(); await began;
            await page.locator('#scope [name="team"]').fill("elsewhere");
            await page.locator('#scope [name="team"]').fill(b.scope.team); release();
            await page.waitForLoadState("networkidle");
            assert.equal(await page.locator("#workspace").isVisible(), false);
            assert.equal(await page.locator("#source").textContent(), "");
            assert(!(await page.locator("#error").textContent())?.includes("STALE READ ERROR"));
            await load();
          }
          // Delayed submission responses are ignored after navigation; the committed write is not retried.
          for (const error of [false, true]) {
            const state = bus.getApprovedPlan(b.scope), version = state.current!.approval.plan.version + 1;
            b.write(version - 1); await load(); await inspect(version); await preview();
            let release!: () => void, entered!: () => void;
            const hold = new Promise<void>(r => { release = r; }), began = new Promise<void>(r => { entered = r; });
            await page.route("**/api/approved-plans/confirm", async route => {
              const response = await route.fetch(); entered(); await hold;
              await route.fulfill(error ? { status: 500, json: { error: { message: "STALE WRITE ERROR" } } } : { response });
            }, { times: 1 });
            await confirm(); await began;
            const postCount = writes.length;
            await page.evaluate(() => { location.hash = "left-review"; });
            await page.locator("#workspace").waitFor({ state: "hidden" }); release();
            await page.waitForLoadState("networkidle");
            assert.equal(await page.locator("#workspace").isVisible(), false);
            assert.equal(await page.locator("#status").textContent(), "");
            assert(!(await page.locator("#error").textContent())?.includes("STALE WRITE ERROR"));
            assert.equal(writes.length, postCount);
            assert.equal(bus.getApprovedPlan(b.scope).current!.approval.plan.version, version);
            await load(); assert.equal(writes.length, postCount);
          }
          // A lost response while still on the form also requires an explicit fresh read, never retry.
          const last = bus.getApprovedPlan(b.scope).current!, nextVersion = last.approval.plan.version + 1;
          b.write(nextVersion - 1); await load(); await inspect(nextVersion); await preview();
          await page.route("**/api/approved-plans/confirm", async route => { await route.fetch(); await route.abort("failed"); }, { times: 1 });
          await confirm(); await page.locator("#error").getByText(/fetch/i).waitFor();
          assert.equal(bus.getApprovedPlan(b.scope).current!.approval.plan.version, nextVersion);
          assert.equal(await page.locator("#previewSection").isVisible(), false);
          const lostPosts = writes.length; await load(); assert.equal(writes.length, lostPosts);
          assert.deepEqual(errors, []);
          console.log(`PASS Chrome ${width}px: full source, XSS escaping, explicit consent, changed preview invalidation, stale rejection, approval/reconciliation success, stale read/write success+error after navigation, no auto-submit, bounded layout`);
        } finally { await context.close(); }
      }
      // Approval editor: plan list, changes since approval and task picker never submit anything.
      for (const width of [375, 1440]) {
        const e = fixture(); e.approve(1, 0); e.write(1, { content: "Second revision" });
        const extra = bus.createTask({ ...e.taskScope, requested_by: e.owner, title: "Second affected task" });
        const context = await browser.newContext({ viewport: { width, height: 900 } }), page = await context.newPage();
        page.setDefaultTimeout(10000);
        const errors: string[] = [], writes: string[] = [];
        page.on("pageerror", err => errors.push(err.message));
        page.on("request", r => { if (r.method() === "POST") writes.push(r.url()); });
        try {
          await page.goto(base + "/approved-plans?" + params(e.scope));
          await page.locator("#planList [data-plan]").first().waitFor();
          const listed = page.locator("#planList [data-plan]");
          assert.equal(await listed.count(), 1);
          assert.match(await listed.textContent() ?? "", /Changed since approval \(v1 to v2\)/);
          await listed.press("Enter");
          await page.waitForFunction(() => /added, \d+ removed/.test(document.querySelector("#changes")?.textContent || ""));
          await page.keyboard.press("Tab");
          assert.equal(await page.locator("#changes .diff:focus").count(), 1);
          assert.equal(await page.locator('#sourceForm [name="expected_knowledge_version"]').inputValue(), "2");
          assert.equal(await listed.getAttribute("aria-current"), "true");
          const changes = await page.locator("#changes").textContent() ?? "";
          assert(changes.includes("Changes since approval #" + bus.getApprovedPlan(e.scope).current!.id)); assert.match(changes, /release: version 1 to version 2/);
          assert.deepEqual(await page.locator('#changes [data-diff="add"]').allTextContents(), ["+ Second revision"]);
          assert.equal(await page.locator('#changes [data-diff="del"]').count(), 4);
          assert.equal(await page.locator("#source img").count(), 0);
          assert.equal(await page.evaluate(() => Object.hasOwn(window, "injected")), false);
          await page.waitForFunction(id => document.querySelector('#taskOptions [data-task="' + id + '"]'), extra.id);
          const ids = page.locator('#approvalForm [name="task_ids"]');
          const declared = page.locator('#taskOptions [data-task="' + e.task.id + '"]'), other = page.locator('#taskOptions [data-task="' + extra.id + '"]');
          assert.equal(await ids.inputValue(), String(e.task.id), "declared tasks are prefilled");
          assert.equal(await declared.isChecked(), true); assert.equal(await declared.isDisabled(), true); assert.equal(await other.isChecked(), false);
          await other.check(); assert.equal(await ids.inputValue(), e.task.id + ", " + extra.id);
          await ids.fill(String(e.task.id)); assert.equal(await other.isChecked(), false);
          await ids.fill(e.task.id + ", 999999"); await other.check();
          assert.equal(await ids.inputValue(), e.task.id + ", " + extra.id + ", 999999", "typed IDs outside the list are kept");
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), width + "px editor overflow");
          await page.locator("#changes").scrollIntoViewIfNeeded(); await page.screenshot({ path: join(screenshots, `editor-${width}.png`), fullPage: true });
          assert.equal(writes.length, 0, "browsing, comparing and picking never submit");
          assert.equal(bus.getApprovedPlan(e.scope).current!.approval.plan.version, 1);
          assert.deepEqual(errors, []);
          console.log(`PASS Chrome ${width}px editor: plan list badge, changes since approval, task picker sync, no submissions`);
        } finally { await context.close(); }
      }
      console.log("Screenshots: " + screenshots);
    } finally { await browser.close(); }
  }
} finally {
  server.closeAllConnections(); if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  closeDb(); process.chdir(cwd); rmSync(dir, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
}
