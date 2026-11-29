import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SemanticRetrievalEngine, type EmbeddingProvider } from "../src/core/semantic-retrieval.js";
import { SemanticKnowledgeScope } from "../src/core/semantic-knowledge.js";

const previous = process.env.AGENT_BUS_DIR;
const root = mkdtempSync(join(tmpdir(), "agent-bus-semantic-store-"));
process.env.AGENT_BUS_DIR = root;
const bus = await import("../src/bus.js"), db = await import("../src/db.js");
const scope = { project: "p", team: "t", repo_id: "r" };
let n = 0;
const check = async (name: string, run: () => unknown) => { await run(); console.log(`PASS ${++n}: ${name}`); };
const put = (key: string, extra: Record<string, unknown> = {}) => bus.writeKnowledge({
  ...scope, by_agent: "writer", key, kind: "lesson", status: "active", expected_version: 0,
  title: "Playback", summary: "Recover the decoder queue", content: "FULL_BODY_NOT_FOR_EMBEDDING",
  paths: ["src/audio.ts"], ...extra,
});
try {
  bus.register({ name: "writer", project: "p", team: "t" });
  const first = put("fix"), other = put("other", { repo_id: "other" });
  put("proposal", { status: "proposed" }); put("old", { status: "archived" });
  const seen: string[] = [];
  const provider: EmbeddingProvider = {
    descriptor: { provider: "fixture", model: "fixture", revision: "1", dimensions: 2, representation: "summary-v1" },
    embed: async r => { seen.push(...r.texts); return r.texts.map(() => [1, 1]); },
  };
  const binding = bus.knowledgeSemanticStore(scope);
  const engine = new SemanticRetrievalEngine({ ...binding, enabled: true, provider });
  await check("exact scope, active current summaries only", async () => {
    const snap = binding.store.snapshot(); assert.deepEqual(snap.sources.map(s => s.source_id), [String(first.id)]);
    await engine.index(); assert.equal(seen.length, 1); assert(!seen.join().includes("FULL_BODY"));
    const result = await engine.search({ query: "playback" }); assert.equal(result.items.length, 1);
    const expanded = engine.expand(result.items[0]!.citation);
    assert(JSON.parse(expanded.content).content.includes("FULL_BODY"));
    assert.equal(binding.store.load({ ...result.items[0]!.citation, source_id: String(other.id) }), null);
    assert.equal(binding.store.load({ ...result.items[0]!.citation, scope: { ...binding.scope, team: null } }), null);
  });
  await check("superseded and archived citations cannot expand", async () => {
    const old = (await engine.search({ query: "playback" })).items[0]!.citation;
    put("fix", { expected_version: 1, summary: "Changed advice" });
    assert.throws(() => engine.expand(old));
    await engine.index(); assert.equal(seen.filter(s => s.includes("Changed advice")).length, 1);
    put("fix", { expected_version: 2, status: "archived" });
    assert.equal((await engine.search({ query: "playback" })).items.length, 0);
  });
  await check("required nullable repo and team cannot become wildcards", () => {
    assert.throws(() => bus.knowledgeSemanticStore({ project: "p", team: "t" }));
    assert.throws(() => bus.knowledgeSemanticStore({ ...scope, repo_id: "*" }));
    assert.equal(bus.knowledgeSemanticStore({ project: "p", team: null, repo_id: null }).store.snapshot().sources.length, 0);
  });
  await check("partition prefixes are literal and fully scoped", () => {
    put("a%_one"); put("a_foo");
    const s = bus.knowledgeSemanticStore({ ...scope, key_prefix: "a%_" });
    assert.equal(s.store.snapshot().sources.length, 1);
    assert.notEqual(s.scope.namespace, binding.scope.namespace);
  });
  await check("authorization is checked after asynchronous embedding", async () => {
    let allowed = true;
    const b = bus.knowledgeSemanticStore(scope, () => { if (!allowed) throw new Error("revoked"); });
    const e = new SemanticRetrievalEngine({ ...b, enabled: true,
      provider: { ...provider, embed: async r => { allowed = false; return r.texts.map(() => [1, 1]); } } });
    await assert.rejects(e.index());
  });
  await check("scope parsing preserves exact identifiers without normalization collisions", () => {
    for (const field of ["project", "team", "repo_id"] as const) {
      const exact = { ...scope, [field]: " value " };
      assert.deepEqual(SemanticKnowledgeScope.parse(exact), exact);
      for (const value of ["", "   ", "*", "value\0", "value\n"])
        assert.throws(() => SemanticKnowledgeScope.parse({ ...scope, [field]: value }));
    }
    const canonical = put("boundary", { summary: "CANONICAL_REPO" });
    const spaced = put("boundary", { repo_id: " r ", summary: "SPACED_REPO" });
    const canonicalSources = bus.knowledgeSemanticStore(scope).store.snapshot().sources;
    assert(canonicalSources.some(s => s.source_id === String(canonical.id)));
    assert(!canonicalSources.some(s => s.source_id === String(spaced.id)));
    const spacedBinding = bus.knowledgeSemanticStore({ ...scope, repo_id: " r " });
    assert.equal(spacedBinding.scope.repo_id, " r ");
    assert.deepEqual(spacedBinding.store.snapshot().sources.map(s => s.source_id), [String(spaced.id)]);
  });
  await check("overflow refuses partial corpus and offers narrowing", () => {
    for (let i = 0; i < 513; i++) put("many-" + i);
    assert.throws(() => binding.store.snapshot(), /narrow key_prefix/);
    assert.equal(bus.knowledgeSemanticStore({ ...scope, key_prefix: "a%_" }).store.snapshot().sources.length, 1);
  });
  await check("database reopen invalidates old stores and changes only the cache generation", () => {
    assert.equal(bus.knowledgeSemanticStore(scope).cache_generation, binding.cache_generation);
    assert.equal(bus.knowledgeSemanticStore({ ...scope, key_prefix: "a%_" }).cache_generation, binding.cache_generation);
    db.closeDb(); assert.throws(() => binding.store.snapshot(), /store changed/);
    const reopened = bus.knowledgeSemanticStore(scope);
    assert.notEqual(reopened.cache_generation, binding.cache_generation);
    assert.deepEqual(reopened.scope, binding.scope);
    db.closeDb();
    const again = bus.knowledgeSemanticStore(scope);
    assert.notEqual(again.cache_generation, reopened.cache_generation);
    assert.deepEqual(again.scope, reopened.scope);
  });
  console.log(`${n} semantic knowledge integration checks passed; injected fixture vectors, no model/provider network.`);
} finally {
  db.closeDb(); rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
}
