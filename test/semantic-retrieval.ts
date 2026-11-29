import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SEMANTIC_LIMITS, SemanticRetrievalEngine, SemanticRetrievalError, semanticSourceHash,
  type EmbeddingDescriptor, type EmbeddingProvider, type SemanticCitation,
  type SemanticScope, type SemanticSource, type SemanticSourceStore,
} from "../src/core/semantic-retrieval.js";

const scope: SemanticScope = { namespace: "fixture-db", project: "playback", team: "core", area: null, repo_id: "editor" };
const descriptor: EmbeddingDescriptor = {
  provider: "deterministic-test-only", model: "geometry-fixture", revision: "1", dimensions: 3, representation: "redacted-v1",
};
const texts = [
  "Decoder underrun: wait for queued samples before advancing playback.",
  "Lease heartbeat: renew ownership while the executor is running.",
  "Journal replay: reapply persisted operations after an unexpected shutdown.",
  "Release rule: require a staging replay.",
] as const;
// Full input strings map to known vectors. These are geometry fixtures, NOT a semantic model.
const geometry = new Map<string, number[]>([
  [texts[0], [3, 4, 0]], [texts[1], [4, 3, 0]], [texts[2], [0, 0, 1]], [texts[3], [-1, 0, 0]],
  ["sound starvation", [1, 0, 0]], ["decoder underrun", [1, 0, 0]],
  ["nothing relevant", [0, 0, -1]], ["retry policy", [1, 0, 0]],
]);
type Request = Parameters<EmbeddingProvider["embed"]>[0];
const clone = <T>(v: T): T => structuredClone(v);
const near = (actual: number, expected: number) => assert(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);
const errorIs = (code: SemanticRetrievalError["code"]) => (error: unknown) => {
  assert(error instanceof SemanticRetrievalError);
  assert.equal(error.code, code);
  assert.equal(error.message, `Semantic retrieval: ${code}.`);
  return true;
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(options: { enabled?: boolean; timeout_ms?: number; count?: number } = {}) {
  let generation = 0;
  let rows: SemanticSource[] = [];
  const full = new Map<string, string>();
  const calls: Array<{ purpose: Request["purpose"]; texts: string[]; signal: AbortSignal }> = [];
  let behavior = async (request: Request): Promise<readonly (readonly number[])[]> => request.texts.map(text => {
    const vector = geometry.get(text);
    assert(vector, `Unexpected fixture embedding input: ${text}`);
    return [...vector];
  });
  const provider: EmbeddingProvider = { descriptor: clone(descriptor), async embed(request) {
    calls.push({ purpose: request.purpose, texts: [...request.texts], signal: request.signal });
    return behavior(request);
  } };
  const put = (id: string, text: string, extra: Partial<SemanticSource> = {}) => {
    const serialized = JSON.stringify({ id, text, detail: "DETAIL_ONLY_FIXTURE", evidence: [{ ref: "fixture/report" }],
      version: extra.version ?? 1 });
    const row: SemanticSource = { scope: clone(scope), kind: "knowledge", source_id: id, version: 1,
      status: "active", text, paths: ["src/media/timing.ts"], source_hash: semanticSourceHash(serialized), ...extra };
    rows = rows.filter(r => r.source_id !== id || r.kind !== row.kind);
    rows.push(row); full.set(id, serialized); generation++;
    return row;
  };
  for (let i = 0; i < (options.count ?? 4); i++) put(String(i + 1), texts[i % texts.length]!);
  const store: SemanticSourceStore = {
    snapshot: () => ({ scope: clone(scope), generation, sources: rows }),
    load: ref => full.get(ref.source_id) ?? null,
  };
  const engine = new SemanticRetrievalEngine({ scope, store, enabled: options.enabled ?? true, provider, timeout_ms: options.timeout_ms });
  return { engine, provider, store, full, calls, put,
    rows: () => rows,
    mutate: (fn: (current: SemanticSource[]) => SemanticSource[]) => { rows = fn(rows); generation++; },
    generation: (value: number) => { generation = value; },
    behavior: (fn: typeof behavior) => { behavior = fn; },
  };
}

const previous = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(), "agent-bus-semantic-engine-"));
process.env.AGENT_BUS_DIR = dir;
const passed: string[] = [];
const test = async (name: string, run: () => void | Promise<void>) => { await run(); passed.push(name); };
try {
  await test("explicit opt-in, no provider required for offline literal search", async () => {
    const f = fixture({ enabled: false });
    const offline = new SemanticRetrievalEngine({ scope, store: f.store });
    assert.throws(() => new SemanticRetrievalEngine({ scope, store: f.store, enabled: true }), errorIs("invalid_input"));
    const result = await offline.search({ query: "decoder underrun" });
    assert.equal(result.semantic_status, "disabled");
    assert.deepEqual(result.items.map(h => h.citation.source_id), ["1"]);
    assert.equal(result.items[0]!.cosine, null);
    await assert.rejects(f.engine.index(), errorIs("disabled"));
    assert.equal((await f.engine.search({ query: "sound starvation" })).items.length, 0);
    assert.equal(f.calls.length, 0);
  });

  await test("known cosine, exact document/query inputs, equal-weight RRF, reproducible ranks", async () => {
    const f = fixture();
    assert.deepEqual(await f.engine.index(), { indexed: 4, embedded: 4, invalidated: 0 });
    assert.deepEqual(f.calls[0]!.texts, texts);
    assert.equal(f.calls[0]!.purpose, "document");
    assert.deepEqual(await f.engine.index(), { indexed: 4, embedded: 0, invalidated: 0 });
    assert.equal(f.calls.length, 1);
    const result = await f.engine.search({ query: "sound starvation", min_cosine: 0.5 });
    assert.equal(result.semantic_status, "ready");
    assert.deepEqual(result.items.map(h => h.citation.source_id), ["2", "1"]);
    near(result.items[0]!.cosine!, 0.8); near(result.items[1]!.cosine!, 0.6);
    near(result.items[0]!.rrf_score, 1 / 61);
    assert(result.items.every(h => h.literal_rank === null));
    assert.equal(f.calls.at(-1)!.purpose, "query");
    assert.deepEqual(f.calls.at(-1)!.texts, ["sound starvation"]);
    assert.deepEqual(await f.engine.search({ query: "sound starvation", min_cosine: 0.5 }), result);
    const hybrid = await f.engine.search({ query: "decoder underrun", min_cosine: 0.5 });
    assert.deepEqual(hybrid.items.map(h => h.citation.source_id), ["1", "2"]);
    near(hybrid.items[0]!.rrf_score, 1 / 61 + 1 / 62);
    assert.equal(hybrid.items[0]!.literal_rank, 1); assert.equal(hybrid.items[0]!.semantic_rank, 2);
    assert.equal((await f.engine.search({ query: "sound starvation", min_cosine: 0.9 })).items.length, 0);
    assert.equal((await f.engine.search({ query: "nothing relevant" })).items.length, 0);
    const all = await f.engine.search({ query: "sound starvation", min_cosine: -1 });
    near(all.items[2]!.cosine!, 0); near(all.items[3]!.cosine!, -1);
  });

  await test("exact source expansion, canonical citation field order, source/preview separation", async () => {
    const f = fixture(); await f.engine.index();
    const result = await f.engine.search({ query: "decoder underrun" });
    assert(!JSON.stringify(result).includes("DETAIL_ONLY_FIXTURE"));
    for (const hit of result.items) {
      const detail = f.engine.expand(hit.citation);
      assert.equal(detail.content, f.full.get(hit.citation.source_id));
      assert.equal(detail.used_chars, JSON.stringify(detail).length);
      assert.equal(semanticSourceHash(detail.content), hit.citation.source_hash);
    }
    const ref = result.items[0]!.citation;
    const reordered = Object.fromEntries(Object.entries(ref).reverse()) as unknown as SemanticCitation;
    assert.equal(f.engine.expand(reordered).content, f.full.get(ref.source_id));
    for (const changed of [{ version: ref.version + 1 }, { source_hash: "a".repeat(64) },
      { projection_hash: "b".repeat(64) }, { source_id: "unknown" }, { kind: "message" as const }]) {
      assert.throws(() => f.engine.expand({ ...ref, ...changed }), errorIs("stale_source"));
    }
    f.full.set(ref.source_id, "changed source bytes");
    assert.throws(() => f.engine.expand(ref), errorIs("stale_source"));
    f.store.load = () => { throw new Error("SYNTHETIC_SECRET_MUST_NOT_ESCAPE"); };
    assert.throws(() => f.engine.expand(ref), errorIs("stale_source"));
  });

  await test("exact namespace/project/team/area/repo and null scopes; reject before provider", async () => {
    for (const field of ["namespace", "project", "team", "area", "repo_id"] as const) {
      const f = fixture();
      f.mutate(rows => rows.map((r, i) => i ? r : { ...r, scope: { ...r.scope, [field]: "foreign" } }));
      await assert.rejects(f.engine.index(), errorIs("invalid_snapshot"));
      await assert.rejects(f.engine.search({ query: "decoder" }), errorIs("invalid_snapshot"));
      assert.equal(f.calls.length, 0);
      const good = fixture(); await good.engine.index();
      const ref = (await good.engine.search({ query: "decoder underrun" })).items[0]!.citation;
      assert.throws(() => good.engine.expand({ ...ref, scope: { ...scope, [field]: "foreign" } }), errorIs("stale_source"));
    }
    for (const value of [undefined, "*", "", "\0", "x".repeat(129), 42]) {
      const f = fixture();
      assert.throws(() => new SemanticRetrievalEngine({ scope: { ...scope, team: value } as SemanticScope, store: f.store }), errorIs("invalid_input"));
    }
    const f = fixture();
    f.mutate(rows => rows.map(r => ({ ...r, scope: { ...scope, team: null } })));
    await assert.rejects(f.engine.index(), errorIs("invalid_snapshot"));
  });

  await test("path and kind filters cannot be softened by vector similarity", async () => {
    const f = fixture();
    f.mutate(rows => rows.map((r, i) => i === 1 ? { ...r, kind: "message", paths: ["src/worker.ts"] } : r));
    await f.engine.index();
    const before = f.calls.length;
    assert.equal((await f.engine.search({ query: "sound starvation", path: "src/player/clock.ts" })).items.length, 0);
    assert.equal(f.calls.length, before);
    const path = await f.engine.search({ query: "sound starvation", path: "src/media/timing.ts" });
    assert.deepEqual(path.items.map(h => h.citation.source_id), ["1"]);
    assert.deepEqual((await f.engine.search({ query: "sound starvation", kind: "message" })).items.map(h => h.citation.source_id), ["2"]);
  });

  await test("revision/hash/projection/path/status/deletion invalidate vectors and old citations", async () => {
    const changes: Array<(r: SemanticSource) => SemanticSource | null> = [
      r => ({ ...r, version: 2 }), r => ({ ...r, source_hash: "d".repeat(64) }),
      r => ({ ...r, text: "Changed redaction projection." }), r => ({ ...r, paths: ["new/path"] }),
      r => ({ ...r, status: "archived" }), r => ({ ...r, status: "deleted" }), () => null,
    ];
    for (const change of changes) {
      const f = fixture(); await f.engine.index();
      const ref = (await f.engine.search({ query: "decoder underrun" })).items[0]!.citation;
      f.mutate(rows => rows.flatMap(r => r.source_id === "1" ? (change(r) ? [change(r)!] : []) : [r]));
      const result = await f.engine.search({ query: "sound starvation" });
      assert.equal(result.invalidated, 1);
      assert(!result.items.some(h => h.citation.source_id === "1"));
      assert.throws(() => f.engine.expand(ref), errorIs("stale_source"));
    }
    const f = fixture(); await f.engine.index();
    f.put("1", texts[0], { version: 2 });
    assert.deepEqual(await f.engine.index(), { indexed: 4, embedded: 1, invalidated: 1 });
    assert.equal((await f.engine.search({ query: "decoder underrun" })).items[0]!.citation.version, 2);
    f.mutate(() => []);
    assert.deepEqual(await f.engine.index(), { indexed: 0, embedded: 0, invalidated: 4 });
  });

  await test("snapshot rollback, duplicate revisions, malformed and oversized manifests fail closed", async () => {
    const f = fixture(); await f.engine.index(); f.generation(0);
    await assert.rejects(f.engine.search({ query: "decoder" }), errorIs("stale_snapshot"));
    const g = fixture(); await g.engine.index(); g.rows()[0]!.version++;
    await assert.rejects(g.engine.search({ query: "decoder" }), errorIs("stale_snapshot"));
    const badRows: Array<(r: SemanticSource[]) => SemanticSource[]> = [
      rows => [...rows, { ...rows[0]!, version: 2 }],
      rows => [{ ...rows[0]!, text: "x".repeat(8193) }],
      rows => [{ ...rows[0]!, paths: ["a", "a"] }],
      rows => [{ ...rows[0]!, paths: Array(1) as string[] }],
      rows => [{ ...rows[0]!, source_hash: "bad" }],
      rows => [{ ...rows[0]!, version: NaN }],
      rows => [{ ...rows[0]!, status: "superseded" as SemanticSource["status"] }],
      rows => Array.from({ length: 513 }, (_, i) => ({ ...rows[0]!, source_id: String(i) })),
      rows => Array.from({ length: 129 }, (_, i) => ({ ...rows[0]!, source_id: String(i), text: "x".repeat(8192) })),
    ];
    for (const change of badRows) {
      const b = fixture(); b.mutate(change);
      await assert.rejects(b.engine.index(), errorIs("invalid_snapshot"));
      assert.equal(b.calls.length, 0);
    }
  });

  await test("strict bounded numbers and dimensions", async () => {
    const f = fixture();
    for (const dimensions of [0, -1, 4097, Infinity, NaN, 1.5]) {
      assert.throws(() => new SemanticRetrievalEngine({ scope, store: f.store, enabled: true,
        provider: { ...f.provider, descriptor: { ...descriptor, dimensions } } }), errorIs("invalid_input"));
    }
    for (const timeout_ms of [0, -1, 30_001, Infinity, NaN, 1.5]) {
      assert.throws(() => new SemanticRetrievalEngine({ scope, store: f.store, timeout_ms }), errorIs("invalid_input"));
    }
    for (const input of [{ query: "" }, { query: "x".repeat(2049) }, { query: "a\0b" },
      { query: Array.from({ length: 65 }, (_, i) => `term${i}`).join(" ") },
      { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { rank_window: 513 }, { limit: 5, rank_window: 4 },
      { min_cosine: NaN }, { min_cosine: Infinity }, { min_cosine: 1.1 }, { min_cosine: -1.1 },
      { rrf_k: 0 }, { rrf_k: Infinity }, { preview_chars: 1001 }, { budget_chars: 511 },
      { budget_chars: 131_073 }, { budget_chars: NaN }]) {
      await assert.rejects(f.engine.search({ query: "decoder", ...input }), errorIs("invalid_input"));
    }
    assert.equal(f.calls.length, 0);
  });

  await test("invalid, zero, sparse, nonfinite and oversized embeddings reject atomically", async () => {
    const invalid: unknown[] = [[], [[1, 0, 0]], Array(4), [[1, 0], [1, 0], [1, 0], [1, 0]],
      ...[[0, 0, 0], [NaN, 0, 0], [Infinity, 0, 0], [-Infinity, 0, 0], [1e7, 0, 0],
        ["1", 0, 0], Array(3)].map(v => [v, v, v, v])];
    for (const value of invalid) {
      const f = fixture(); f.behavior(async () => value as number[][]);
      await assert.rejects(f.engine.index(), errorIs("invalid_embedding"));
      const result = await f.engine.search({ query: "decoder" });
      assert.equal(result.indexed, 0); assert.equal(result.items.length, 1);
      assert.equal(f.calls.length, 1);
    }
    const f = fixture({ count: 1 }); f.behavior(async () => [[Number.MIN_VALUE, 0, 0]]);
    await f.engine.index();
    near((await f.engine.search({ query: "sound starvation" })).items[0]!.cosine!, 1);
  });

  await test("descriptor changes invalidate all vectors, including model revision and representation", async () => {
    for (const change of [{ provider: "other" }, { model: "other" }, { revision: "2" },
      { representation: "new-prefix-or-redaction" }, { dimensions: 2 }, { dimensions: NaN }]) {
      const f = fixture(); await f.engine.index(); Object.assign(f.provider.descriptor, change);
      const result = await f.engine.search({ query: "decoder underrun" });
      assert.equal(result.reason, "provider_changed"); assert.equal(result.indexed, 0);
      assert.deepEqual(result.items.map(h => h.citation.source_id), ["1"]);
      assert.equal(f.calls.length, 1);
      await assert.rejects(f.engine.index(), errorIs("provider_changed"));
    }
    const f = fixture();
    f.behavior(async request => { f.provider.descriptor.revision = "2"; return request.texts.map(() => [1, 0, 0]); });
    await assert.rejects(f.engine.index(), errorIs("provider_changed"));
  });

  await test("batch limits, partial failure rollback and stable tie ordering", async () => {
    const f = fixture({ count: 70 });
    f.behavior(async request => request.texts.map(() => [1, 0, 0]));
    await f.engine.index();
    assert.deepEqual(f.calls.map(c => c.texts.length), [32, 32, 6]);
    const first = await f.engine.search({ query: "decoder", limit: 3, rank_window: 3 });
    assert(first.truncated);
    f.mutate(rows => [...rows].reverse());
    assert.deepEqual(await f.engine.search({ query: "decoder", limit: 3, rank_window: 3 }), first);
    const g = fixture({ count: 70 }); let batch = 0;
    g.behavior(async request => { if (++batch === 2) throw new Error("SYNTHETIC_SECRET"); return request.texts.map(() => [1, 0, 0]); });
    await assert.rejects(g.engine.index(), errorIs("provider_failed"));
    assert.equal((await g.engine.search({ query: "decoder" })).indexed, 0);
    const large = fixture({ count: 10 });
    large.mutate(rows => rows.map(r => ({ ...r, text: "x".repeat(8192) })));
    large.behavior(async request => request.texts.map(() => [1, 0, 0]));
    await large.engine.index(); assert.deepEqual(large.calls.map(c => c.texts.length), [8, 2]);
    assert(large.calls.every(c => c.texts.join("").length <= SEMANTIC_LIMITS.batch_chars));
  });

  await test("serialized whole-packet budgets including escaped text; exact expansion never truncates", async () => {
    const f = fixture();
    f.mutate(rows => rows.map(r => ({ ...r, text: `decoder ${'"\\\n'.repeat(300)} end` })));
    const large = await f.engine.search({ query: "decoder", preview_chars: 1000 });
    assert.equal(large.used_chars, JSON.stringify(large).length);
    const one = await f.engine.search({ query: "decoder", limit: 1, preview_chars: 1000 });
    const exact = await f.engine.search({ query: "decoder", limit: 1, preview_chars: 1000, budget_chars: one.used_chars });
    assert.deepEqual(exact, one);
    for (const budget_chars of [512, 600, 1000, 2000, one.used_chars - 1]) {
      const result = await f.engine.search({ query: "decoder", preview_chars: 1000, budget_chars });
      assert(result.used_chars <= budget_chars); assert.equal(result.used_chars, JSON.stringify(result).length);
      assert(result.truncated);
    }
    const ref = large.items[0]!.citation;
    const expanded = f.engine.expand(ref);
    assert.deepEqual(f.engine.expand(ref, expanded.used_chars), expanded);
    assert.throws(() => f.engine.expand(ref, expanded.used_chars - 1), errorIs("budget_exceeded"));
    f.mutate(rows => rows.map(r => ({ ...r, text: "decoder \uD83D\uDE00 tail" })));
    const unicode = await f.engine.search({ query: "decoder", preview_chars: 9 });
    assert.equal(unicode.items[0]!.excerpt, "decoder ");
  });

  await test("opposing claims remain separate, no truth or assessment propagation", async () => {
    const f = fixture({ count: 0 });
    f.put("keep", "Retry policy: keep queued samples on reconnect.");
    f.put("discard", "Retry policy: discard queued samples on reconnect.");
    f.behavior(async request => request.texts.map(() => [1, 0, 0]));
    await f.engine.index();
    const result = await f.engine.search({ query: "retry policy" });
    assert.deepEqual(result.items.map(h => h.citation.source_id), ["discard", "keep"]);
    assert(!JSON.stringify(result).includes("verified"));
    assert(result.items.every(h => f.engine.expand(h.citation).content === f.full.get(h.citation.source_id)));
  });

  await test("source changes during indexing/query/expansion cannot publish stale results", async () => {
    for (const operation of ["index", "search"] as const) {
      const f = fixture(); if (operation === "search") await f.engine.index();
      const started = deferred<void>(), finish = deferred<readonly (readonly number[])[]>();
      f.behavior(async () => { started.resolve(); return finish.promise; });
      const work = operation === "index" ? f.engine.index() : f.engine.search({ query: "sound starvation" });
      await started.promise;
      f.put("1", texts[0], { version: 2 });
      finish.resolve(operation === "index" ? texts.map(() => [1, 0, 0]) : [[1, 0, 0]]);
      await assert.rejects(work, errorIs("stale_snapshot"));
      const result = await f.engine.search({ query: "decoder", path: "no/match" });
      assert.equal(result.items.length, 0);
    }
    const f = fixture(); const ref = (await f.engine.search({ query: "decoder" })).items[0]!.citation;
    f.store.load = () => { f.put("1", texts[0], { version: 2 }); return f.full.get("1")!; };
    assert.throws(() => f.engine.expand(ref), errorIs("stale_snapshot"));
    const denied = fixture(); await denied.engine.index();
    denied.store.snapshot = () => { throw new Error("SYNTHETIC_SECRET"); };
    await assert.rejects(denied.engine.search({ query: "decoder" }), errorIs("invalid_snapshot"));
  });

  await test("provider failure and invalid query vectors retain literal availability without error leakage", async () => {
    const f = fixture(); await f.engine.index();
    for (const behavior of [async () => { throw new Error("SYNTHETIC_SECRET"); }, async () => [[0, 0, 0]]]) {
      f.behavior(behavior);
      const result = await f.engine.search({ query: "decoder underrun" });
      assert.equal(result.semantic_status, "unavailable");
      assert.equal(result.items[0]!.citation.source_id, "1");
      assert.equal(result.items[0]!.semantic_rank, null);
      assert(!JSON.stringify(result).includes("SYNTHETIC_SECRET"));
    }
  });

  await test("partial indexing is explicit and caller/provider array mutation cannot corrupt cache", async () => {
    const f = fixture();
    const raw = texts.map(() => [3, 4, 0]);
    f.behavior(async request => request.purpose === "document" ? raw : [[1, 0, 0]]);
    await f.engine.index(); raw[0]![0] = -1000;
    const result = await f.engine.search({ query: "sound starvation" });
    near(result.items.find(h => h.citation.source_id === "1")!.cosine!, 0.6);
    result.items[0]!.citation.version = 100;
    assert((await f.engine.search({ query: "sound starvation" })).items.every(h => h.citation.version === 1));
    f.put("new", "Decoder follow-up: literal-only until explicitly indexed.");
    const partial = await f.engine.search({ query: "decoder underrun" });
    assert.equal(partial.semantic_status, "partial"); assert.equal(partial.indexed, 4); assert.equal(partial.candidates, 5);
    assert.equal(partial.items.find(h => h.citation.source_id === "new")!.semantic_rank, null);
    assert(!JSON.stringify(f.calls).includes("DETAIL_ONLY_FIXTURE"));
    assert.equal(JSON.stringify(f.engine), "{}");
  });

  await test("source changes and auth revocation during provider failure cannot use literal fallback", async () => {
    for (const revoke of [false, true]) {
      const f = fixture(); await f.engine.index();
      f.behavior(async () => {
        if (revoke) f.store.snapshot = () => { throw new Error("denied"); };
        else f.put("1", texts[0], { version: 2 });
        throw new Error("provider unavailable");
      });
      await assert.rejects(f.engine.search({ query: "decoder underrun" }), errorIs(revoke ? "invalid_snapshot" : "stale_snapshot"));
    }
    const f = fixture(); await f.engine.index();
    const providerError = new SemanticRetrievalError("aborted"); providerError.message = "SYNTHETIC_SECRET";
    f.provider.embed = () => { throw providerError; };
    assert.equal((await f.engine.search({ query: "decoder underrun" })).reason, "provider_failed");
  });

  await test("search cancellation never degrades into a successful literal response", async () => {
    const f = fixture(); await f.engine.index();
    const started = deferred<void>(), finish = deferred<readonly (readonly number[])[]>();
    f.behavior(async () => { started.resolve(); return finish.promise; });
    const controller = new AbortController();
    const work = f.engine.search({ query: "decoder underrun", signal: controller.signal });
    await started.promise; controller.abort();
    await assert.rejects(work, errorIs("aborted"));
    finish.resolve([[1, 0, 0]]); await finish.promise;
  });

  await test("timeouts abort requests, no overlapping non-cooperative calls, recovery after settle", async () => {
    const f = fixture({ timeout_ms: 15 });
    const pending = deferred<readonly (readonly number[])[]>();
    f.behavior(async () => pending.promise);
    await assert.rejects(f.engine.index(), errorIs("timeout"));
    assert.equal(f.calls[0]!.signal.aborted, true);
    await assert.rejects(f.engine.index(), errorIs("provider_busy"));
    assert.equal(f.calls.length, 1);
    pending.resolve(texts.map(() => [1, 0, 0])); await pending.promise; await Promise.resolve();
    f.behavior(async request => request.texts.map(() => [1, 0, 0]));
    // Let the original provider's async wrapper release its single in-flight slot.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal((await f.engine.index()).indexed, 4);
    const query = deferred<readonly (readonly number[])[]>(); f.behavior(async () => query.promise);
    const result = await f.engine.search({ query: "decoder underrun" });
    assert.equal(result.reason, "timeout"); assert.equal(result.items[0]!.literal_rank, 1);
    query.resolve([[1, 0, 0]]); await query.promise;
  });

  await test("caller cancellation, clear and disable fence in-flight work", async () => {
    for (const stop of ["abort", "clear", "disable"] as const) {
      const f = fixture();
      const started = deferred<void>(), finish = deferred<readonly (readonly number[])[]>();
      f.behavior(async () => { started.resolve(); return finish.promise; });
      const controller = new AbortController();
      const work = f.engine.index(controller.signal); await started.promise;
      if (stop === "abort") controller.abort(); else f.engine[stop]();
      await assert.rejects(work, errorIs("aborted"));
      finish.resolve(texts.map(() => [1, 0, 0])); await finish.promise;
      assert.equal((await f.engine.search({ query: "decoder" })).indexed, 0);
    }
    const f = fixture(), controller = new AbortController(); controller.abort();
    await assert.rejects(f.engine.index(controller.signal), errorIs("aborted"));
    await assert.rejects(f.engine.search({ query: "decoder", signal: controller.signal }), errorIs("aborted"));
    assert.equal(f.calls.length, 0);
  });

  console.log(JSON.stringify({ suite: "bounded semantic retrieval engine", passed: passed.length, groups: passed,
    geometry: { query: [1, 0, 0], document_a: [3, 4, 0], document_b: [4, 3, 0], cosine_a: 0.6, cosine_b: 0.8,
      hybrid_a: 1 / 61 + 1 / 62, hybrid_b: 1 / 61 },
    real_semantic_quality_measured: false, network_calls: 0,
    note: "Deterministic injected vectors prove engine behavior, not model relevance or integrated product acceptance." }));
} finally {
  if (previous === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
