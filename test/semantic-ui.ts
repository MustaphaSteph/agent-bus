import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMBEDDING_PROTOCOL } from "../src/core/embedding-provider.js";

const oldDir = process.env.AGENT_BUS_DIR, oldConfig = process.env.AGENT_BUS_EMBEDDING_CONFIG, oldCwd = process.cwd();
const dir = mkdtempSync(join(tmpdir(), "agent-bus-semantic-ui-"));
process.env.AGENT_BUS_DIR = join(dir, "bus"); delete process.env.AGENT_BUS_EMBEDDING_CONFIG; process.chdir(dir);
const bus = await import("../src/bus.js"), db = await import("../src/db.js");
const semantic = await import("../src/semantic.js"), { createUiServer } = await import("../src/cli/ui.js");
const ui = createUiServer(), requests: { purpose: string; texts: string[] }[] = [];
const descriptor = { provider: "fixture", model: "synthetic-vectors", revision: "1", dimensions: 2, representation: "raw-v1" };
let failProvider = false, browser: { close(): Promise<void> } | undefined;
const provider = createServer(async (req, res) => {
  const chunks: Buffer[] = []; for await (const value of req) chunks.push(value);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8")); requests.push(input);
  if (failProvider) { res.writeHead(503); res.end("PRIVATE_PROVIDER_ERROR"); return; }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ protocol: EMBEDDING_PROTOCOL, descriptor, embeddings: input.texts.map(() => [1, 0]) }));
});
const listen = (server: ReturnType<typeof createServer>) => new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const originOf = (server: ReturnType<typeof createServer>) => "http://127.0.0.1:" + (server.address() as { port: number }).port;
const scope = { project: "fixture", team: null, repo_id: null, key_prefix: null };
const configPath = join(dir, "operator-consent.json");
let groups = 0;
const pass = (name: string) => { console.log(`PASS ${++groups}: ${name}`); };
try {
  bus.register({ name: "writer", project: "fixture" }); bus.register({ name: "other-writer", project: "fixture", team: "other" });
  const hostile = '<img src=x onerror="window.injected=true"><script>window.injected=true</script>';
  const full = "EXACT_FULL_BODY " + hostile + " long-source-".repeat(70);
  const put = (key: string, extra = {}) => bus.writeKnowledge({ project: "fixture",
    by_agent: "writer", key, kind: "lesson", status: "active", expected_version: 0, title: "Needle recovery",
    summary: "Needle summary " + hostile, content: full, paths: ["src/exact.ts"], ...extra });
  put("deploy/one"); put("other/two", { title: "Needle concurrency", summary: "Needle transaction retry", content: "SECOND_FULL_BODY" });
  put("foreign", { team: "other", by_agent: "other-writer", summary: "FOREIGN_TEAM_SUMMARY", content: "FOREIGN_BODY" });
  await listen(provider); await listen(ui); const origin = originOf(ui);
  const config = { version: 1, allow_summary_embeddings: true, projection: "knowledge-title-summary-v1", endpoint: originOf(provider), descriptor,
    scopes: [{ project: "fixture", team: null, repo_id: null }] };
  const saveConfig = () => { writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 }); chmodSync(configPath, 0o600); process.env.AGENT_BUS_EMBEDDING_CONFIG = configPath; };
  const pageResponse = await fetch(origin + "/semantic"), html = await pageResponse.text();
  assert.equal(pageResponse.status, 200); assert.match(pageResponse.headers.get("cache-control")!, /no-store/);
  assert.match(pageResponse.headers.get("content-security-policy")!, /script-src 'self'/);
  const token = html.match(/name="semantic-token" content="([a-f0-9]{64})"/)?.[1]; assert(token);
  assert((await (await fetch(origin)).text()).includes('href="/semantic"'));
  for (const path of ["/semantic.css", "/semantic.js"]) assert.equal((await fetch(origin + path)).status, 200);
  assert.equal(requests.length, 0); pass("navigation/assets never invoke provider; nav and CSP are present");
  const headers = { origin, "content-type": "application/json", "x-agent-bus-ui": token };
  const post = (action: string, input: unknown, override = {}) => fetch(origin + "/api/semantic/" + action, { method: "POST", headers: { ...headers, ...override }, body: JSON.stringify(input) });
  const query = { ...scope, query: "needle", preview_chars: 160, budget_chars: 4000, refresh_index: false };
  assert.equal((await fetch(origin + "/api/semantic/search")).status, 405);
  assert.equal((await fetch(origin + "/semantic", { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  for (const override of [{ origin: "https://foreign.invalid" }, { "x-agent-bus-ui": "bad" }, { "sec-fetch-site": "cross-site" }])
    assert.equal((await post("search", query, override)).status, 403, JSON.stringify(override));
  const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
    const req = httpRequest(origin + "/api/semantic/search", { method: "POST", headers: { ...headers, host: "foreign.invalid" } },
      response => { response.resume(); response.on("end", () => resolve(response.statusCode)); });
    req.on("error", reject); req.end(JSON.stringify(query));
  });
  assert.equal(foreignHost, 403);
  assert.equal((await post("search?query=needle", query)).status, 400);
  assert.equal((await post("search", query, { "content-encoding": "gzip" })).status, 400);
  assert.equal((await post("search", { padding: "x".repeat(17000) })).status, 400);
  assert.equal(requests.length, 0); pass("POST-only same-origin loopback/token protection and bounded request bodies");
  let packet = await (await post("search", query)).json() as any;
  assert.deepEqual(packet.scope, scope); assert.equal(packet.result.semantic_status, "disabled"); assert.equal(packet.result.items.length, 2);
  assert(packet.result.used_chars <= 4000); assert(packet.result.items.every((hit: any) => hit.excerpt.length <= 160));
  const citation = packet.result.items[0].citation;
  const expanded = await (await post("expand", { ...scope, citation, budget_chars: 16000 })).json() as any;
  assert.deepEqual(expanded.result.citation, citation); assert.equal(JSON.parse(expanded.result.content).content, full);
  assert.equal(requests.length, 0);
  for (const input of [{ ...scope, team: "other", citation }, { ...scope, key_prefix: "deploy/", citation }, { ...scope, citation: { ...citation, version: 2 } }])
    assert.equal((await post("expand", input)).status, 400);
  const prefixed = await (await post("search", { ...query, key_prefix: "deploy/" })).json() as any;
  assert.equal(prefixed.result.items.length, 1); pass("disabled literal results, exact null/prefix scope, bounded previews and explicit exact expansion");
  saveConfig(); const consentBefore = readFileSync(configPath, "utf8");
  for (const input of [{ ...query, limit: 101 }, { ...query, endpoint: originOf(provider) }, { ...query, query: "\0" },
    { ...query, query: Array.from({ length: 65 }, (_, i) => `q${i}`).join(" ") }, { ...query, key_prefix: undefined },
    { ...query, team: undefined }, { ...query, repo_id: undefined }])
    assert.equal((await post("search", { ...input, refresh_index: true })).status, 400);
  assert.equal(requests.length, 0);
  packet = await (await post("search", query)).json() as any; assert.equal(packet.result.semantic_status, "unavailable"); assert.equal(requests.length, 0);
  packet = await (await post("search", { ...query, refresh_index: true })).json() as any;
  assert.equal(packet.result.semantic_status, "ready"); assert.equal(requests.length, 2);
  assert(!JSON.stringify(requests).includes("FULL_BODY")); assert(!JSON.stringify(requests).includes("FOREIGN_TEAM_SUMMARY"));
  failProvider = true; packet = await (await post("search", query)).json() as any;
  assert.equal(packet.result.semantic_status, "unavailable"); assert.equal(packet.result.items.length, 2);
  assert(!JSON.stringify(packet).includes("PRIVATE_PROVIDER_ERROR")); failProvider = false;
  assert.equal(readFileSync(configPath, "utf8"), consentBefore); pass("explicit refresh only, ready/unavailable statuses, no provider configuration writes or raw errors");

  if (process.argv.includes("--browser")) {
    const playwright = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const { chromium } = playwright.chromium ? playwright : playwright.default;
    const instance = await chromium.launch({ channel: "chrome", headless: true }); browser = instance;
    const page = await instance.newPage(); page.setDefaultTimeout(8000);
    const errors: string[] = [], urls: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("request", (req: { url(): string }) => urls.push(new URL(req.url()).pathname));
    await page.addInitScript(String.raw`(() => {
      const w = window, original = window.fetch.bind(window); w.held = []; w.holdNext = null;
      window.fetch = (input, init) => {
        if (String(input) === "/api/semantic/" + w.holdNext) {
          w.holdNext = null;
          // Deliberately ignore AbortSignal to test generation guards on both outcomes.
          return new Promise((resolve, reject) => w.held.push({
            resolve: value => resolve(new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } })),
            reject: () => reject(new Error("STALE_ERROR_SENTINEL")),
          }));
        }
        return original(input, init);
      };
    })();`);
    const callsBefore = requests.length;
    await page.goto(origin + "/semantic");
    assert.equal(requests.length, callsBefore); assert(!urls.some(path => path.startsWith("/api/semantic/")));
    await page.getByLabel("Exact project", { exact: true }).fill("fixture");
    await page.getByLabel("Search query", { exact: true }).fill("needle");
    await page.getByLabel("Refresh semantic index", { exact: true }).check();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("status").filter({ hasText: /^Ready$/ }).waitFor();
    assert.equal(await page.locator("#results article").count(), 2);
    assert.equal(await page.locator("#results img,#results script").count(), 0);
    assert.equal(await page.locator(".full-source:not([hidden])").count(), 0);
    const screenshots = mkdtempSync(join(tmpdir(), "agent-bus-semantic-ui-chrome-"));
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole("button", { name: /Expand source|Reload source/ }).first().click();
      await page.getByRole("heading", { name: "Needle recovery", exact: true }).first().waitFor();
      assert.equal(await page.locator(".full-source .excerpt").first().textContent(), full);
      assert.equal(await page.locator(".full-source details").first().evaluate(el => (el as HTMLDetailsElement).open), false);
      assert.equal(JSON.parse(await page.locator(".full-source pre").first().textContent()).content, full);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert(await page.evaluate(() => [...document.querySelectorAll("input,select,button")].filter(el => (el as HTMLElement).offsetParent !== null)
        .every(el => { const box = el.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.width > 0; })));
      await page.screenshot({ path: join(screenshots, `semantic-${width}.png`), fullPage: true });
    }
    assert.equal(await page.evaluate(() => (window as any).injected), undefined);
    pass("Chrome 375/768/1440: explicit search/refresh/expansion, escaped source text, controls and page stay in viewport");
    console.log("SCREENSHOTS " + screenshots);
    await page.getByLabel("Refresh semantic index", { exact: true }).uncheck();
    assert.equal(await page.locator("#results article").count(), 0);
    failProvider = true;
    await page.getByRole("button", { name: "Search", exact: true }).click(); await page.getByRole("status").filter({ hasText: /Unavailable/ }).waitFor();
    assert.equal(await page.locator("#results article").count(), 2); failProvider = false;
    delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
    await page.getByRole("button", { name: "Search", exact: true }).click(); await page.getByRole("status").filter({ hasText: /Disabled/ }).waitFor();
    const stable = await (await post("search", query)).json();
    for (const reject of [false, true]) {
      await page.evaluate(() => { (window as any).holdNext = "search"; });
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.waitForFunction(() => (window as any).held.length === 1);
      await page.getByLabel("Exact project", { exact: true }).fill("other-project");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.getByText("No matches in this scope.", { exact: true }).waitFor();
      await page.evaluate(({ reject, value }: { reject: boolean; value: unknown }) => {
        const held = (window as any).held.shift(); if (reject) held.reject(); else held.resolve(value);
      }, { reject, value: stable });
      await page.waitForTimeout(30);
      assert.equal(await page.locator("#results article").count(), 0); assert.equal(await page.locator("#error").isVisible(), false);
      assert(!(await page.locator("body").innerText()).includes("STALE_ERROR_SENTINEL"));
      await page.getByLabel("Exact project", { exact: true }).fill("fixture");
    }
    for (const reject of [false, true]) {
      await page.getByRole("button", { name: "Search", exact: true }).click(); await page.locator("#results article").first().waitFor();
      await page.evaluate(() => { (window as any).holdNext = "expand"; });
      await page.getByRole("button", { name: "Expand source", exact: true }).first().click(); await page.waitForFunction(() => (window as any).held.length === 1);
      await page.getByLabel("Search query", { exact: true }).fill("different");
      await page.evaluate(({ reject, value }: { reject: boolean; value: unknown }) => {
        const held = (window as any).held.shift(); if (reject) held.reject(); else held.resolve(value);
      }, { reject, value: expanded });
      await page.waitForTimeout(30); assert.equal(await page.locator("#results article").count(), 0);
      assert(!(await page.locator("body").innerText()).includes("STALE_ERROR_SENTINEL"));
      await page.getByLabel("Search query", { exact: true }).fill("needle");
    }
    await page.getByRole("button", { name: "Search", exact: true }).click(); await page.locator("#results article").first().waitFor();
    await page.getByLabel("Team scope", { exact: true }).selectOption("named");
    assert.equal(await page.locator("#results article").count(), 0); assert.equal(await page.getByLabel("Exact team", { exact: true }).isEnabled(), true);
    await page.getByLabel("Exact team", { exact: true }).fill("other");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByText(/FOREIGN_TEAM_SUMMARY/).waitFor(); assert.equal(await page.locator("#results article").count(), 1);
    await page.getByLabel("Team scope", { exact: true }).selectOption("null");
    await page.getByLabel("Key scope", { exact: true }).selectOption("named");
    await page.getByLabel("Exact key prefix", { exact: true }).fill("deploy/");
    await page.getByRole("button", { name: "Search", exact: true }).click(); await page.locator("#results article").first().waitFor();
    assert.equal(await page.locator("#results article").count(), 1);
    await page.getByLabel("Repository scope", { exact: true }).selectOption("named");
    await page.getByLabel("Exact repository", { exact: true }).fill("other-repo");
    await page.getByRole("button", { name: "Search", exact: true }).click(); await page.getByText("No matches in this scope.", { exact: true }).waitFor();
    assert.deepEqual(errors, []); assert.equal(readFileSync(configPath, "utf8"), consentBefore);
    pass("Chrome stale search/expansion successes AND errors are discarded; edits clear results, nullable controls remain exact");
  }
  console.log(`PASS ${groups} Local semantic UI groups; fixture vectors are not semantic quality proof`);
} finally {
  await browser?.close(); semantic.clearSemanticKnowledgeCache();
  for (const server of [ui, provider]) if (server.listening) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  db.closeDb(); process.chdir(oldCwd); rmSync(dir, { recursive: true, force: true });
  if (oldDir === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = oldDir;
  if (oldConfig === undefined) delete process.env.AGENT_BUS_EMBEDDING_CONFIG; else process.env.AGENT_BUS_EMBEDDING_CONFIG = oldConfig;
}
