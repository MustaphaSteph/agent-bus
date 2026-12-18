import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bus-knowledge-commit-ui-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer();
const scope = { project: "commit-ui", team: "editors", repo_id: "main" };
const short = "abcdef1", long = short + "a".repeat(57);
const filter = { ...scope, query: "needle", path: "src/a.ts", kind: "lesson", status: "active", commit: short.toUpperCase() };

try {
  bus.register({ name: "writer", project: scope.project, team: scope.team });
  const entry = { ...scope, by_agent: "writer", expected_version: 0, kind: "lesson" as const, status: "active" as const,
    summary: "needle", content: "Reported ref " + short, paths: [filter.path], evidence: [{source: "commit" as const, ref: short}] };
  const write = (key: string, patch: Partial<Parameters<typeof bus.writeKnowledge>[0]> = {}) =>
    bus.writeKnowledge({ ...entry, key, title: key, ...patch });
  const keys = Array.from({length: 32}, (_, i) => "hit-" + i);
  for (const key of keys) write(key);
  write("long-only", {evidence: [{source: "commit", ref: long}]});
  write("text-only", {evidence: [{source: "other", ref: short}]});
  write("wrong-kind", {kind: "plan"}); write("wrong-status", {status: "archived"});
  write("wrong-path", {paths: ["b.ts"]}); write("wrong-term", {summary: "different"});
  write("wrong-repo", {repo_id: "other"}); write("wrong-team", {team: "other"});
  write("other-project", {project: "other"});
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address(); assert(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port;
  const params = new URLSearchParams(filter);
  const search = (p: URLSearchParams) => fetch(base + "/api/context/knowledge?" + p);
  const seen: string[] = [];
  do {
    const r = await search(params); assert.equal(r.status, 200);
    const {html} = await r.json() as {html:string};
    const rows = Array.from(html.matchAll(/data-knowledge-key="([^"]+)"/g), m => m[1]!);
    assert(rows.length && rows.every(k => keys.includes(k) && !seen.includes(k)));
    seen.push(...rows);
    const next = /data-context-cursor="(\d+)"/.exec(html)?.[1];
    if (!next) break;
    params.set("before_cursor", next);
  } while (seen.length <= keys.length);
  assert.deepEqual(seen, [...keys].reverse());
  assert(params.has("before_cursor"));
  for (const invalid of ["abc123", "a".repeat(65), "abcdefg", " abcdef1"]) {
    assert.equal((await search(new URLSearchParams({...filter, commit: invalid}))).status, 400);
  }
  const ambiguous = new URLSearchParams(filter); ambiguous.append("commit", long);
  assert.equal((await search(ambiguous)).status, 400);
  console.log("PASS HTTP: exact citation, intersecting filters, scope, pagination and invalid input");

  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const browser = await chromium.launch({channel: process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome"});
    try {
      const page = await browser.newPage({viewport: {width: 390, height: 840}});
      const requests: URL[] = [];
      await page.route("**/*", route => {
        const u = new URL(route.request().url()); assert.equal(u.origin, base);
        assert.equal(route.request().method(), "GET");
        if (u.pathname.startsWith("/api/context/")) requests.push(u);
        return route.continue();
      });
      await page.goto(base + "/#p=commit-ui&t=editors&v=knowledge");
      const form = page.locator("#ctxForm"), results = page.locator("#ctxResults");
      await form.getByText("More filters", {exact: true}).click();
      const cited = form.getByLabel("Cited commit", {exact: true});
      const apply = form.getByRole("button", {name: "Apply", exact: true});
      const item = (key: string) => results.locator('[data-knowledge-key="' + key + '"]');
      await form.getByLabel("Repository").fill(scope.repo_id);
      await form.getByLabel("Search", {exact:true}).fill(filter.query);
      await form.getByLabel("Path", {exact:true}).fill(filter.path);
      await form.getByLabel("Kind").selectOption(filter.kind);
      await form.getByLabel("Status", {exact:true}).selectOption(filter.status);
      for (const invalid of ["abcdef", long+"a", "abcdefg"]) {
        await cited.fill(invalid);
        const count = requests.length;
        await apply.click(); assert.equal(await cited.evaluate(el => el.validity.patternMismatch), true);
        assert.equal(requests.length, count);
      }
      await cited.fill(filter.commit); await apply.click(); await item("hit-31").waitFor();
      await results.getByRole("button",{name:"Next results"}).click(); await item("hit-0").waitFor();
      const next = requests.at(-1)!.searchParams;
      for (const [k,v] of Object.entries(filter)) assert.equal(next.get(k),v);
      assert(next.has("before_cursor"));
      await cited.fill(long); await apply.click(); await item("long-only").waitFor();
      assert(!requests.at(-1)!.searchParams.has("before_cursor"));
      assert.equal(await results.locator("[data-knowledge-key]").count(),1);
      await cited.fill(""); await apply.click(); await item("text-only").waitFor();
      assert(!requests.at(-1)!.searchParams.has("commit"));
      await cited.fill(short);
      await form.getByLabel("View").selectOption("changes");
      await page.waitForFunction(() => !!document.querySelector("#ctxResults .ctx-entry") || document.querySelector("#ctxResults")?.textContent?.includes("revision"));
      assert.equal(await cited.isVisible(),false);
      assert(!requests.at(-1)!.searchParams.has("commit"));
      await form.getByLabel("View").selectOption("knowledge");
      await item("text-only").waitFor(); assert.equal(await cited.inputValue(),"");

      // Hold an old, filtered page until the new project has rendered.
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const isOldRequest = (url: string) => {
        const u = new URL(url);
        return u.pathname==="/api/context/knowledge" && u.searchParams.get("project")===scope.project && u.searchParams.get("commit")===short;
      };
      await page.route("**/api/context/knowledge?**", async route => {
        if (!isOldRequest(route.request().url())) return route.fallback();
        const response = await route.fetch(); await held; await route.fulfill({response});
      });
      try {
        await cited.fill(short);
        await Promise.all([page.waitForRequest(r => isOldRequest(r.url())),apply.click()]);
        await form.getByLabel("Project",{exact:true}).fill("other"); await apply.click();
        await item("other-project").waitFor();
      } finally { release(); }
      await page.waitForLoadState("networkidle");
      assert.equal(await item("other-project").count(),1); assert.equal(await item("hit-31").count(),0);
      console.log("PASS Chrome: optional input, paging, reset, mode and stale scope response");
    } finally { await browser.close(); }
  }
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  closeDb(); rmSync(dir, {recursive:true,force:true});
}
