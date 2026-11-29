import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { EMBEDDING_PROTOCOL } from "../src/core/embedding-provider.js";

const savedDir = process.env.AGENT_BUS_DIR, savedConfig = process.env.AGENT_BUS_EMBEDDING_CONFIG;
const dir = mkdtempSync(join(tmpdir(), "agent-bus-semantic-adapters-"));
process.env.AGENT_BUS_DIR = join(dir, "bus"); delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
const bus = await import("../src/bus.js"), db = await import("../src/db.js");
const api = await import("../src/semantic.js"), { dispatchProjectContext, projectContextTools } = await import("../src/mcp/project-context.js");
const descriptor = { provider: "fixture", model: "fixture", revision: "1", dimensions: 2, representation: "fixture-v1" };
const requests: { purpose: string; texts: string[] }[] = [];
let behavior: "normal" | "fail" | "revoke" = "normal", n = 0;
let hold: { seen: () => void; release: Promise<void> } | undefined;
const configPath = join(dir, "consent.json"), scope = { project: "p", team: "t", repo_id: "r" };
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")); requests.push(body);
  const gate = hold; hold = undefined;
  if (gate) { gate.seen(); await gate.release; }
  if (behavior === "fail") { res.writeHead(500); res.end("private provider error"); return; }
  if (behavior === "revoke") writeFileSync(configPath, JSON.stringify({ ...config, scopes: [{ ...scope, team: "revoked" }] }), { mode: 0o600 });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ protocol: EMBEDDING_PROTOCOL, descriptor, embeddings: body.texts.map(() => [1, 1]) }));
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port;
const config = { version: 1, allow_summary_embeddings: true, projection: "knowledge-title-summary-v1",
  endpoint: `http://127.0.0.1:${port}`, descriptor, scopes: [scope] };
const save = (value: unknown = config) => { writeFileSync(configPath, JSON.stringify(value), { mode: 0o600 }); chmodSync(configPath, 0o600); process.env.AGENT_BUS_EMBEDDING_CONFIG = configPath; };
const check = async (name: string, fn: () => unknown) => { await fn(); console.log(`PASS ${++n}: ${name}`); };
async function cli(args: unknown) {
  const input = join(dir, "input.json"); writeFileSync(input, JSON.stringify(args));
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli/index.ts", "knowledge", "recall", "--file", input], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = ""; child.stdout.on("data", b => stdout += String(b)); child.stderr.on("data", b => stderr += String(b));
  const timeout = setTimeout(() => child.kill("SIGKILL"), 10000);
  try { return { code: await new Promise(resolve => child.on("close", resolve)), stdout, stderr }; }
  finally { clearTimeout(timeout); }
}
try {
  bus.register({ name: "writer", project: "p", team: "t" });
  bus.writeKnowledge({ ...scope, by_agent: "writer", key: "fix", kind: "lesson", status: "active", expected_version: 0,
    title: "Audio", summary: "Restore buffered playback", content: "PRIVATE_FULL_BODY", paths: ["src/audio.ts"] });
  await check("disabled by default, no service contact", async () => {
    const r = await api.searchSemanticKnowledge({ ...scope, query: "audio" });
    assert.equal(r.semantic_status, "disabled"); assert.equal(r.items.length, 1); assert.equal(requests.length, 0);
    await assert.rejects(api.searchSemanticKnowledge({ ...scope, query: "audio", refresh_index: true }), /disabled/);
  });
  await check("MCP dispatch indexes summaries and expands exact full source", async () => {
    save();
    assert(projectContextTools.some(t => t.name === "knowledge_recall"));
    const r = await dispatchProjectContext("knowledge_recall", { ...scope, query: "sound", refresh_index: true }) as Awaited<ReturnType<typeof api.searchSemanticKnowledge>>;
    assert.equal(r.semantic_status, "ready"); assert.equal(r.items.length, 1);
    assert(requests.some(r => r.purpose === "document")); assert(!JSON.stringify(requests).includes("PRIVATE_FULL_BODY"));
    const full = dispatchProjectContext("knowledge_recall_expand", { ...scope, citation: r.items[0]!.citation }) as ReturnType<typeof api.expandSemanticKnowledge>;
    assert.equal(JSON.parse(full.content).content, "PRIVATE_FULL_BODY");
  });
  await check("wrong scope and arbitrary provider inputs never transmit", async () => {
    const before = requests.length;
    assert.equal((await api.searchSemanticKnowledge({ ...scope, team: null, query: "sound" })).semantic_status, "disabled");
    await assert.rejects(api.searchSemanticKnowledge({ ...scope, query: "sound", endpoint: config.endpoint }));
    assert.equal(requests.length, before);
  });
  await check("provider failures fall back without raw errors", async () => {
    behavior = "fail";
    const r = await api.searchSemanticKnowledge({ ...scope, query: "audio" });
    assert.equal(r.semantic_status, "unavailable"); assert.equal(r.items.length, 1); assert(!JSON.stringify(r).includes("private provider"));
    behavior = "normal";
  });
  await check("consent revoked during query rejects rather than returning old data", async () => {
    behavior = "revoke";
    await assert.rejects(api.searchSemanticKnowledge({ ...scope, query: "audio" }));
    behavior = "normal";
    const before = requests.length;
    assert.equal((await api.searchSemanticKnowledge({ ...scope, query: "audio" })).semantic_status, "disabled");
    assert.equal(requests.length, before);
  });
  await check("malformed, shared and symlinked consent files fail closed", async () => {
    for (const value of [{ ...config, endpoint: "http://example.com:8080" }, { ...config, allow_summary_embeddings: false }]) {
      save(value); await assert.rejects(api.searchSemanticKnowledge({ ...scope, query: "audio" }), /embedding consent/);
    }
    save(); chmodSync(configPath, 0o644); await assert.rejects(api.searchSemanticKnowledge({ ...scope, query: "audio" }));
    save(); const alias = join(dir, "link.json"); symlinkSync(configPath, alias); process.env.AGENT_BUS_EMBEDDING_CONFIG = alias;
    await assert.rejects(api.searchSemanticKnowledge({ ...scope, query: "audio" }));
  });
  await check("CLI --file awaits the real asynchronous dispatch", async () => {
    save(); const result = await cli({ ...scope, query: "sound", refresh_index: true });
    assert.equal(result.code, 0, result.stderr); assert.equal(JSON.parse(result.stdout).semantic_status, "ready");
  });
  await check("limits 64, 65 and 100 work in disabled and indexed MCP dispatch", async () => {
    for (let i = 1; i < 100; i++) bus.writeKnowledge({ ...scope, by_agent: "writer", key: "limit-" + i,
      kind: "lesson", status: "active", expected_version: 0, title: "Audio", summary: "Limit fixture " + i,
      content: "PRIVATE_FULL_BODY", paths: [] });
    delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
    const before = requests.length;
    for (const limit of [64, 65, 100]) {
      const r = await dispatchProjectContext("knowledge_recall", { ...scope, query: "audio", limit, budget_chars: 131072 }) as Awaited<ReturnType<typeof api.searchSemanticKnowledge>>;
      assert.equal(r.semantic_status, "disabled"); assert.equal(r.items.length, limit);
    }
    assert.equal(requests.length, before);
    save();
    for (const limit of [64, 65, 100]) {
      const r = await dispatchProjectContext("knowledge_recall", { ...scope, query: "audio", limit, refresh_index: true, budget_chars: 131072 }) as Awaited<ReturnType<typeof api.searchSemanticKnowledge>>;
      assert.equal(r.semantic_status, "ready"); assert.equal(r.items.length, limit);
      assert.equal(r.used_chars, JSON.stringify(r).length); assert(r.used_chars <= 131072);
    }
    assert(!JSON.stringify(requests).includes("PRIVATE_FULL_BODY"));
  });
  await check("CLI honors limits 64, 65 and 100 and rejects 101 without provider I/O", async () => {
    save();
    for (const limit of [64, 65, 100]) {
      const result = await cli({ ...scope, query: "audio", limit, refresh_index: true, budget_chars: 131072 });
      assert.equal(result.code, 0, result.stderr);
      const body = JSON.parse(result.stdout); assert.equal(body.semantic_status, "ready"); assert.equal(body.items.length, limit);
    }
    const before = requests.length, invalid = await cli({ ...scope, query: "audio", limit: 101, refresh_index: true });
    assert.notEqual(invalid.code, 0); assert.equal(requests.length, before);
  });
  await check("invalid limits, queries and paths reject before refresh provider I/O", async () => {
    save(); const before = requests.length;
    for (const invalid of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: NaN },
      { query: " " }, { query: "audio\0" }, { query: "a".repeat(2049) },
      { query: Array.from({ length: 65 }, (_, i) => "word" + i).join(" ") },
      { path: " " }, { path: "src/file\n" }, { path: "src/\0file" }, { path: "a".repeat(513) },
      { budget_chars: 511 }, { preview_chars: 1001 }, { rank_window: 512 }]) {
      api.clearSemanticKnowledgeCache();
      await assert.rejects(api.searchSemanticKnowledge({ ...scope, query: "audio", refresh_index: true, ...invalid }));
    }
    assert.equal(requests.length, before);
  });
  await check("consent for a spaced repository never enrolls its trimmed neighbor", async () => {
    const spaced = { ...scope, repo_id: " r " };
    bus.writeKnowledge({ ...spaced, by_agent: "writer", key: "fix", kind: "lesson", status: "active", expected_version: 0,
      title: "Audio", summary: "SPACED_REPO_ONLY", content: "SPACED_PRIVATE_BODY", paths: [] });
    save({ ...config, scopes: [spaced] });
    const before = requests.length;
    const r = await api.searchSemanticKnowledge({ ...spaced, query: "audio", refresh_index: true });
    assert.equal(r.semantic_status, "ready"); assert.equal(r.items.length, 1);
    assert.equal(r.items[0]!.citation.scope.repo_id, " r ");
    assert.deepEqual(requests.slice(before).filter(r => r.purpose === "document").flatMap(r => r.texts), ["Audio\nSPACED_REPO_ONLY"]);
    assert.equal(JSON.parse(api.expandSemanticKnowledge({ ...spaced, citation: r.items[0]!.citation }).content).repo_id, " r ");
    assert.throws(() => api.expandSemanticKnowledge({ ...scope, citation: r.items[0]!.citation }));
    const cliBefore = requests.length, cliResult = await cli({ ...spaced, query: "audio", refresh_index: true });
    assert.equal(cliResult.code, 0, cliResult.stderr); assert.equal(JSON.parse(cliResult.stdout).items[0].citation.scope.repo_id, " r ");
    assert.deepEqual(requests.slice(cliBefore).filter(r => r.purpose === "document").flatMap(r => r.texts), ["Audio\nSPACED_REPO_ONLY"]);
    const enrolledRequests = requests.length;
    assert.equal((await api.searchSemanticKnowledge({ ...scope, query: "audio" })).semantic_status, "disabled");
    await assert.rejects(api.searchSemanticKnowledge({ ...scope, query: "audio", refresh_index: true }), /disabled/);
    assert.equal(requests.length, enrolledRequests);
    save();
    assert.equal((await api.searchSemanticKnowledge({ ...spaced, query: "audio" })).semantic_status, "disabled");
    await assert.rejects(api.searchSemanticKnowledge({ ...spaced, query: "audio", refresh_index: true }), /disabled/);
    assert.equal(requests.length, enrolledRequests);
  });
  await check("same-inode reopen recovers automatically without reusing old vectors", async () => {
    save();
    const first = await api.searchSemanticKnowledge({ ...scope, query: "audio", refresh_index: true });
    const citation = first.items[0]!.citation;
    for (let i = 0; i < 2; i++) {
      const before = requests.length; db.closeDb();
      const fresh = await api.searchSemanticKnowledge({ ...scope, query: "audio" });
      assert.equal(fresh.semantic_status, "unavailable"); assert.equal(fresh.indexed, 0); assert(fresh.items.length > 0);
      assert.equal(requests.length, before);
      assert.equal(JSON.parse(api.expandSemanticKnowledge({ ...scope, citation }).content).id, Number(citation.source_id));
      const indexed = await api.searchSemanticKnowledge({ ...scope, query: "audio", refresh_index: true });
      assert.equal(indexed.semantic_status, "ready");
      assert.equal(requests.slice(before).filter(r => r.purpose === "document").flatMap(r => r.texts).length, 100);
    }
    delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
    await api.searchSemanticKnowledge({ ...scope, query: "audio" }); db.closeDb();
    const before = requests.length;
    assert.equal((await api.searchSemanticKnowledge({ ...scope, query: "audio" })).semantic_status, "disabled");
    assert.equal(requests.length, before);
  });
  await check("reopen fences an in-flight old query while the new connection recovers", async () => {
    save(); await api.searchSemanticKnowledge({ ...scope, query: "audio", refresh_index: true });
    let seen!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { seen = resolve; });
    hold = { seen, release: new Promise<void>(resolve => { release = resolve; }) };
    const pending = api.searchSemanticKnowledge({ ...scope, query: "audio" }).then(
      () => ({ accepted: true, message: "" }), error => ({ accepted: false, message: String(error.message) }));
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([started, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("Fixture request did not start")), 5000); })]);
      db.closeDb();
      const current = await api.searchSemanticKnowledge({ ...scope, query: "audio", refresh_index: true });
      assert.equal(current.semantic_status, "ready");
      release();
      const stale = await pending; assert.equal(stale.accepted, false); assert.match(stale.message, /Semantic retrieval:/);
      assert.equal((await api.searchSemanticKnowledge({ ...scope, query: "audio" })).semantic_status, "ready");
    } finally { clearTimeout(timeout); release(); hold = undefined; await pending; }
  });
  console.log(`${n} Local semantic adapter checks passed with loopback fixture embeddings; no production settings or model used.`);
} finally {
  api.clearSemanticKnowledgeCache(); db.closeDb();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  rmSync(dir, { recursive: true, force: true });
  if (savedDir === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = savedDir;
  if (savedConfig === undefined) delete process.env.AGENT_BUS_EMBEDDING_CONFIG; else process.env.AGENT_BUS_EMBEDDING_CONFIG = savedConfig;
}
