import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-decisions-"));
const previous = process.env.AGENT_BUS_DIR; process.env.AGENT_BUS_DIR = dir;
const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: dir }).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
const old = new Database(join(dir, "bus.db"));
old.pragma("foreign_keys = OFF");
old.exec(`CREATE TABLE decisions(id INTEGER PRIMARY KEY AUTOINCREMENT, by_agent TEXT NOT NULL REFERENCES agents(name),
  decision TEXT NOT NULL, rationale TEXT, implemented INTEGER NOT NULL DEFAULT 0, project TEXT, area TEXT, team TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  INSERT INTO decisions(by_agent,decision,project,area,team,created_at,updated_at) VALUES ('pm','Legacy decision','atlas','api','core',1,1);`);
old.close();
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const transport = new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env });
const client = new Client({ name: "sourced-decisions-test", version: "1" });
let server: ReturnType<typeof createUiServer> | undefined;
let browser: { close(): Promise<void> } | undefined;
const scope = { project: "atlas", area: "api", team: "core" };
try {
  for (const name of ["pm", "peer"]) bus.register({ name, ...scope });
  bus.register({ name: "outsider", project: "other", team: "other" });
  assert.equal(bus.listDecisions({ id: 1 })[0]!.source.verification, "legacy_unattributed");
  const wording = "Owner wording: <img src=x onerror=window.__decisionUnsafe=true> " + "Keep scope explicit. ".repeat(30);
  const source = { kind: "external_quote" as const, author: "Owner (reported)", text: wording, reference: "javascript:alert(1)", occurred_at: 1000 };
  const first = bus.recordDecision({ ...scope, by_agent: "pm", decision: "Use the review gate", rationale: "Keep release authority separate", source });
  assert.equal(first.source.text, wording); assert.equal(first.source.verification, "unverified_external_quote");
  assert.equal(bus.listDecisions({ id: first.id })[0]!.source.text!.length, 240);
  assert.equal(bus.listDecisions({ id: first.id })[0]!.source.text_truncated, true);
  assert.equal(bus.listDecisions({ id: first.id, source_preview_chars: 16000 })[0]!.source.text, wording);
  assert.equal(bus.listDecisions({ id: first.id, source_preview_chars: 0 })[0]!.source.text, "");
  assert.throws(() => bus.listDecisions({ source_preview_chars: 16001 }), /16000/);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Oversized source", source: { ...source, text: "x".repeat(16001) } }), /16000/);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Invalid date", source: { ...source, occurred_at: Number.MAX_SAFE_INTEGER } }), /8640000000000000/);
  const msg = bus.send({ from: "peer", to: "pm", content: "Keep production unchanged. Verify locally first." });
  const quoted = bus.recordDecision({ ...scope, by_agent: "pm", decision: "Verify before release", supersedes_id: first.id,
    source: { kind: "message", message_id: msg.id, quote: "Keep production unchanged." } });
  assert.equal(quoted.source.author, "peer"); assert.equal(quoted.source.occurred_at, msg.created_at);
  assert.equal(quoted.source.verification, "stored_message");
  assert.equal(bus.listDecisions({ id: first.id }).length, 0);
  const history = bus.listDecisions({ id: first.id, status: "all", source_preview_chars: 16000 })[0]!;
  assert.equal(history.superseded_by, quoted.id); assert.equal(history.source.text, wording);
  assert.equal(bus.listDecisions({ query: "production unchanged" })[0]!.id, quoted.id);
  assert.equal(bus.listDecisions({ query: "%' OR 1=1 --" }).length, 0);
  assert.equal(bus.listDecisions({ before_id: quoted.id, status: "superseded" })[0]!.id, first.id);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Competing stale replacement", supersedes_id: first.id }), /DECISION_SUPERSEDED/);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "peer", decision: "Wrong recorder", supersedes_id: quoted.id }), /same named recorder/);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Forged", source: { kind: "message", message_id: msg.id, quote: "Approved deployment" } }), /match stored/);
  const foreign = bus.send({ from: "outsider", to: "pm", content: "Foreign content" });
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Foreign", source: { kind: "message", message_id: foreign.id } }), /exact scope/);
  assert.throws(() => bus.recordDecision({ ...scope, team: "other", by_agent: "pm", decision: "Spoof scope", source }), /exact project/);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Spoof trust", source: { ...source, verification: "authenticated_user" } as never }), /verification/);
  assert.throws(() => bus.listDecisions({ exact_scope: true }), /concrete project/);
  assert.equal(bus.listDecisions({ ...scope, team: "other", exact_scope: true }).length, 0);
  const task = bus.createTask({ ...scope, requested_by: "pm", title: "Verify delivery" });
  bus.writeGoalStatus({ project: scope.project, team: scope.team, goal_id: "release", by_agent: "pm", title: "Release", expected_version: 0,
    data: { owner: "pm", objective: "Verify", summary: "Planning", state: "planned", next_action: "Review" } });
  const linked = bus.recordDecision({ ...scope, by_agent: "pm", decision: "Linked decision", task_id: task.id, goal_id: "release" });
  assert.equal(bus.listDecisions({ task_id: task.id })[0]!.id, linked.id);
  bus.writeGoalStatus({ project: scope.project, team: scope.team, repo_id: "frontend", goal_id: "release", by_agent: "pm", title: "Frontend release", expected_version: 0,
    data: { owner: "pm", objective: "Verify", summary: "Planning", state: "planned", next_action: "Review" } });
  const repositoryDecision = bus.recordDecision({ ...scope, by_agent: "pm", decision: "Frontend-only choice", goal_id: "release", repo_id: "frontend" });
  assert.deepEqual(bus.listDecisions({ goal_id: "release", repo_id: "frontend" }).map(row => row.id), [repositoryDecision.id]);
  assert.equal(bus.listDecisions({ repo_id: "backend" }).length, 0);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Bad link", task_id: task.id, goal_id: "absent" }), /goal must exist/);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Retarget", supersedes_id: linked.id }), /links/);
  assert(!bus.sessionBrief(scope).recent_decisions.some(row => row.id === first.id));
  assert(!bus.projectContext({ project: scope.project, team: scope.team }).decisions.some(row => row.id === first.id));
  assert(bus.activityTimeline({ ...scope, limit: 200 }).some(row => row.decision?.id === first.id));
  assert.throws(() => getDb().prepare("UPDATE decisions SET source_json = '{}' WHERE id = ?").run(first.id), /append-only/);
  assert.throws(() => getDb().prepare("DELETE FROM decisions WHERE id = ?").run(first.id), /append-only/);
  closeDb(); assert.equal(bus.listDecisions({ id: first.id, status: "all" })[0]!.source.verification, "unverified_external_quote");
  bus.register({ name: "retired", project: "old", team: "retired" });
  const retired = bus.recordDecision({ by_agent: "retired", decision: "Keep source attribution", source });
  bus.deleteTeam({ project: "old", team: "retired" });
  const unscoped = bus.listDecisions({ id: retired.id })[0]!;
  assert.equal(unscoped.team, null); assert.equal(unscoped.source.scope.team, "retired");
  console.log("PASS decisions: legacy/idempotent migration, exact wording/provenance, scope/links, immutable supersession, active briefs, historical activity, search and bounded expansion");

  const cli = (...args: string[]) => JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", ...args], { env, encoding: "utf8" }));
  const sourceFile = join(dir, "source.json"); writeFileSync(sourceFile, JSON.stringify(source));
  const cliScope = ["--project", "atlas", "--area", "api", "--team", "core"];
  const viaCli = cli("decision", "--by", "pm", "--decision", "CLI source decision", "--source-file", sourceFile, "--json", ...cliScope);
  assert.equal(viaCli.source.text, wording);
  assert.equal(cli("decision", "--list", "--id", String(viaCli.id), "--source-preview", "16000", "--json", ...cliScope)[0].source.text, wording);
  assert.deepEqual(cli("decision", "--list", "--repo", "frontend", "--json", ...cliScope).map((row: { id: number }) => row.id), [repositoryDecision.id]);
  const racing = bus.recordDecision({ ...scope, by_agent: "pm", decision: "Concurrent base" });
  const exec = promisify(execFile);
  const outcomes = await Promise.all(["One", "Two"].map(async decision => {
    try { await exec(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", "decision", "--by", "pm", "--decision", decision, "--supersedes", String(racing.id), ...cliScope], { env }); return "written"; }
    catch (error) { assert.match(String((error as { stderr: string }).stderr), /DECISION_SUPERSEDED/); return "rejected"; }
  }));
  assert.deepEqual(outcomes.sort(), ["rejected", "written"]);
  assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM decisions WHERE supersedes_id = ?").get(racing.id) as { n: number }).n, 1);
  getDb().pragma("wal_checkpoint(TRUNCATE)");
  const upgradeDir = join(dir, "upgrade"); mkdirSync(upgradeDir);
  copyFileSync(join(dir, "bus.db"), join(upgradeDir, "bus.db"));
  const upgradeDb = new Database(join(upgradeDir, "bus.db"));
  upgradeDb.pragma("foreign_keys = OFF");
  upgradeDb.exec(`DROP TABLE decisions;
    CREATE TABLE decisions(id INTEGER PRIMARY KEY AUTOINCREMENT, by_agent TEXT NOT NULL REFERENCES agents(name),
      decision TEXT NOT NULL, rationale TEXT, implemented INTEGER NOT NULL DEFAULT 0, project TEXT, area TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO decisions(by_agent,decision,project,area,created_at,updated_at) VALUES ('pm','Concurrent upgrade','atlas','api',1,1);`);
  upgradeDb.close();
  await Promise.all([1, 2, 3].map(async () => {
    const result = await exec(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", "decision", "--list", "--project", "all", "--area", "all", "--team", "all", "--json"], { env: { ...env, AGENT_BUS_DIR: upgradeDir } });
    const rows = JSON.parse(result.stdout); assert.equal(rows.length, 1); assert.equal(rows[0].source.verification, "legacy_unattributed");
  }));
  console.log("PASS decisions: three concurrent CLI openers migrate a pre-team decision table without losing its row");
  await client.connect(transport);
  const tools = (await client.listTools()).tools;
  assert(tools.find(t => t.name === "record_decision")!.inputSchema.properties!.source);
  const call = async (name: string, input: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: input }); const content = reply.content as { text: string }[];
    if (reply.isError) throw new Error(content[0]!.text); return JSON.parse(content[0]!.text);
  };
  const mcp = await call("record_decision", { ...scope, by_agent: "pm", decision: "MCP source", source });
  assert.equal((await call("list_decisions", { ...scope, id: mcp.id, source_preview_chars: 16000 }))[0].source.text, wording);
  await assert.rejects(call("record_decision", { ...scope, by_agent: "pm", decision: "False authority", provenance: "human" }), /provenance/);
  console.log("PASS decisions: real CLI/MCP adapters, no-skill discovery, source expansion and cross-process replacement serialization");

  server = createUiServer(); await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
  const query = new URLSearchParams({ ...scope, id: String(mcp.id) });
  const html = (await (await fetch(origin + "/api/context/decisions?" + query)).json() as { html: string }).html;
  assert(html.includes("External quote (unverified)")); assert(html.includes("&lt;img")); assert(!html.includes('<img')); assert(!html.includes('href="javascript:'));
  query.set("repo_id", "backend");
  const wrongRepo = (await (await fetch(origin + "/api/context/decisions?" + query)).json() as { html: string }).html;
  assert(!wrongRepo.includes("MCP source")); assert(wrongRepo.includes("No decisions"));
  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const instance = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL }); browser = instance;
    const page = await instance.newPage(); const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(origin); await page.locator('[data-view="knowledge"]').click();
    const form = page.locator("#ctxForm"); await form.getByLabel("Project", { exact: true }).fill("atlas"); await form.getByLabel("Team", { exact: true }).fill("core");
    await form.getByLabel("View", { exact: true }).selectOption("decisions"); await form.getByLabel("Area", { exact: true }).fill("api"); await form.getByRole("button", { name: "Apply", exact: true }).click();
    await page.locator(`[data-decision-id="${mcp.id}"]`).click();
    await page.getByRole("button", { name: "Back to results" }).waitFor();
    assert((await page.locator("#ctxResults").textContent()).includes(wording));
    assert.equal(await page.locator("#scopeText").textContent(), "atlas / #core");
    assert.equal(await page.locator("#ctxResults img").count(), 0);
    const screenshots = mkdtempSync(join(tmpdir(), "agent-bus-decision-shots-"));
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: join(screenshots, `decision-${width}.png`) });
    }
    await page.getByRole("button", { name: "Back to results" }).click();
    await form.getByLabel("Decision status", { exact: true }).selectOption("all"); await form.getByRole("button", { name: "Apply", exact: true }).click();
    await page.locator(`[data-decision-id="${first.id}"]`).first().click();
    await page.getByRole("button", { name: `Replaced by #${quoted.id}`, exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#ctxResults")?.textContent?.includes("Keep production unchanged."));
    assert((await page.locator("#ctxResults").textContent()).includes("Keep production unchanged."));
    await page.getByRole("button", { name: "Back to results" }).click();
    await form.waitFor({ state: "visible" });
    // Hold both successful and failed reads while the operator changes the scope.
    for (const failed of [false, true]) {
      let release!: () => void; let received!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const entered = new Promise<void>(resolve => { received = resolve; });
      const routePattern = "**/api/context/decisions?**";
      await page.route(routePattern, async (route: { fulfill(options: unknown): Promise<void> }) => {
        received(); await held;
        await route.fulfill({ status: failed ? 403 : 200, contentType: "application/json", body: JSON.stringify(failed ? { error: { message: "OLD_SCOPE_ERROR" } } : { html: "OLD_SCOPE_CONTENT" }) });
      }, { times: 1 });
      await form.getByRole("button", { name: "Apply", exact: true }).click(); await entered;
      await form.getByLabel("Area", { exact: true }).fill(failed ? "api" : "changed");
      const response = page.waitForResponse((r: { url(): string }) => r.url().includes("/api/context/decisions?"));
      release(); await response;
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.equal(await page.locator("#ctxResults").textContent(), "Apply the selected scope.");
    }
    assert.deepEqual(errors, []); console.log(`PASS decision browser: scoped log, exact source expansion, inert content, supersession navigation, mobile/desktop; screenshots: ${screenshots}`);
  }
  if (process.argv.includes("--preview")) {
    console.log(`Disposable Decisions preview: ${origin}/#p=atlas&t=core&v=knowledge (View: Decisions, area: api). Data: ${dir}`);
    await new Promise<void>(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  }
} finally {
  await browser?.close(); if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
  await client.close(); await transport.close(); closeDb(); rmSync(dir, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
}
