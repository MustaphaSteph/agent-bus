import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bus-edit-reservations-ui-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer({ project: "foreign-project", team: "foreign-team" });
const scope = { project: "editing", team: "reviewers", repo_id: "main" };
const hostile = 'src/<img src=x onerror="alert(1)">.ts';
type Scope = { project: string; team?: string; repo_id: string };
const seed = (paths: string[], s: Scope = scope, by_agent = "editor") =>
  bus.reserveEdits({ ...s, paths, by_agent, request_id: randomUUID(), ttl_seconds: 900, allow_conflicts: false }).reservation;
try {
  bus.register({ name: "editor", project: scope.project, team: scope.team });
  const now = Date.now;
  try {
    Date.now = () => now() - 3600000;
    seed(["expired-only"]);
  } finally { Date.now = now; }
  const released = seed(["released-only"]);
  bus.updateEditReservation({ ...scope, by_agent: "editor", reservation_id: released.id, expected_version: released.version, action: "release" });
  const oldest = seed(["oldest-page"]);
  for (let i = 0; i < 29; i++) seed(["work/" + i]);
  const latest = seed([hostile, "vendor/" + "long".repeat(100)]);
  for (const [label, s] of [
    ["foreign-team", { ...scope, team: "foreign-team" }], ["foreign-repo", { ...scope, repo_id: "other" }],
    ["foreign-project", { ...scope, project: "foreign-project" }], ["unteamed", { project: scope.project, repo_id: scope.repo_id }],
  ] as const) {
    bus.register({ name: label, project: s.project, ...("team" in s ? { team: s.team } : {}) });
    seed([label + "-only"], s, label);
  }
  const changes = () => getDb().prepare("SELECT total_changes()").pluck().get();
  const start = changes();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port, path = "/api/context/edit-reservations";
  const url = (fields: Record<string, string>) => base + path + "?" + new URLSearchParams(fields);
  const html = async (fields: Record<string, string>) => {
    const response = await fetch(url(fields)); assert.equal(response.status, 200);
    return (await response.json() as { html: string }).html;
  };
  const active = await html(scope);
  assert.match(active, /Advisory only/); assert.match(active, /Read at \d{4}-/);
  assert.match(active, /State at read<\/dt><dd>active/);
  assert(active.includes(`#${latest.id} / editor`)); assert.match(active, /&lt;img/);
  assert.doesNotMatch(active, /<img|foreign-|unteamed-only|expired-only|released-only|oldest-page/);
  const cursor = active.match(/data-reservation-cursor="(\d+)"/)?.[1]; assert(cursor);
  const next = await html({ ...scope, before_id: cursor });
  assert(next.includes(`#${oldest.id} / editor`)); assert.doesNotMatch(next, /data-reservation-cursor|&lt;img/);
  assert.match(await html({ ...scope, before_id: "1" }), /No further matching/);
  assert.match(await html({ ...scope, state: "expired" }), /expired-only/);
  assert.match(await html({ ...scope, state: "released" }), /released-only/);
  const all = await html({ ...scope, state: "all", limit: "100" });
  assert.match(all, /expired-only/); assert.match(all, /released-only/); assert.match(all, /oldest-page/);
  const unteamed = await html({ project: scope.project, repo_id: scope.repo_id });
  assert.match(unteamed, /unteamed-only/); assert.doesNotMatch(unteamed, /editor|foreign-/);
  assert.match(await html({ ...scope, repo_id: "empty" }), /No matching reservations/);
  for (const invalid of [
    url({ project: scope.project }), url({ repo_id: scope.repo_id }), url({ ...scope, team: "*" }), url({ ...scope, team: "" }),
    url({ ...scope, repo_id: "*" }), url({ ...scope, project: "*" }), url({ ...scope, state: "invalid" }), url({ ...scope, area: "other" }),
    url(scope) + "&team=foreign-team", url({ ...scope, before_id: "-1" }), url({ ...scope, limit: "101" }),
  ]) assert.equal((await fetch(invalid)).status, 400, invalid);
  assert.equal((await fetch(url(scope), { method: "POST" })).status, 400);
  console.log("PASS exact-scope HTTP reads, state, exclusive cursor, escaping and invalid inputs");

  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const browser = await chromium.launch({ channel: process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome" });
    try {
      for (const width of [1280, 390]) {
        const page = await browser.newPage({ viewport: { width, height: 820 } });
        const pattern = "**/api/context/edit-reservations?**";
        const reads: URL[] = [];
        try {
          await page.route("**/*", route => {
            const request = route.request(), u = new URL(request.url());
            assert.equal(u.origin, base); assert.equal(request.method(), "GET");
            if (u.pathname === path) reads.push(u);
            return route.continue();
          });
          await page.goto(base + "/#p=editing&t=reviewers&v=git");
          const form = page.locator("#ctxForm"), box = page.locator("#ctxResults");
          const apply = form.getByRole("button", { name: "Apply" });
          const repo = form.getByLabel("Repository", { exact: true });
          await form.getByLabel("Git view").selectOption("edit-reservations");
          await box.getByText(/Select a repository/).waitFor(); assert.equal(reads.length, 0);
          await repo.fill(scope.repo_id); await apply.click();
          await box.getByText(hostile, { exact: true }).waitFor(); assert.equal(await box.locator("img,script").count(), 0);
          assert.deepEqual(Object.fromEntries(reads[0]!.searchParams), { ...scope, state: "active" });
          await box.getByText("1 more path", { exact: true }).click();
          assert(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1));
          const more = box.getByRole("button", { name: "Load more reservations" });
          await page.route(pattern, route => route.fulfill({ status: 500, json: { error: { message: "Page temporarily unavailable" } } }), { times: 1 });
          await more.click(); await box.getByText("Page temporarily unavailable").waitFor();
          assert.equal(await box.locator(".ctx-reservation").count(), 30);
          await more.click(); await box.getByText("oldest-page").waitFor();
          assert.equal(await box.locator(".ctx-reservation").count(), 31); assert.equal(await more.count(), 0);
          assert.equal(reads.at(-1)!.searchParams.get("before_id"), cursor);
          const state = form.getByLabel("Reservation state");
          for (const value of ["expired", "released"]) {
            await state.selectOption(value); await apply.click();
            await box.getByText(value + "-only", { exact: true }).waitFor();
            assert.equal(await box.locator(".ctx-reservation").count(), 1);
            assert(!reads.at(-1)!.searchParams.has("before_id"));
          }

          // Release the old response only after the new exact scope has rendered.
          let release!: () => void;
          const hold = new Promise<void>(resolve => { release = resolve; });
          await page.route(pattern, async route => {
            const response = await route.fetch(); await hold;
            if (width === 390) await route.fulfill({ status: 500, json: { error: { message: "stale scope error" } } });
            else await route.fulfill({ response });
          }, { times: 1 });
          try {
            await state.selectOption("active");
            await Promise.all([page.waitForRequest(r => new URL(r.url()).pathname === path), apply.click()]);
            await box.getByText("Loading...").waitFor();
            if (width === 390) await form.getByLabel("Team", { exact: true }).fill("foreign-team");
            else await repo.fill("other");
            await apply.click();
            await box.getByText(width === 390 ? "foreign-team-only" : "foreign-repo-only", { exact: true }).waitFor();
          } finally { release(); }
          await page.waitForLoadState("networkidle");
          assert.equal(await box.locator(".ctx-reservation").count(), 1);
          assert.doesNotMatch(await box.innerText(), /stale scope error|oldest-page|editor/);
        } finally { await page.close(); }
      }
      console.log("PASS desktop/mobile Chrome: explicit repository, paging retry, filters, inert paths, stale success and error");
    } finally { await browser.close(); }
  }
  assert.equal(changes(), start, "reservation navigation must not mutate data");
} finally {
  server.closeAllConnections(); if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  closeDb(); rmSync(dir, { recursive: true, force: true });
}
