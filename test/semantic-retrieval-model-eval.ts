import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createLoopbackEmbeddingProvider } from "../src/core/embedding-provider.js";
import { SemanticRetrievalEngine, SemanticRetrievalError, semanticSourceHash, type EmbeddingDescriptor,
  type EmbeddingProvider, type SemanticScope, type SemanticSource, type SemanticSearchResult } from "../src/core/semantic-retrieval.js";

const envKeys = ["AGENT_BUS_SEMANTIC_EVAL_ENDPOINT", "AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR", "AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY"] as const;
const scope: SemanticScope = { namespace: "model-eval-disposable", project: "semantic-fixture", team: "core", area: null, repo_id: "editor" };
type Probe = { name: string; group: string; query: string; gold: string[]; path?: string };
type Corpus = { rows: SemanticSource[]; full: Map<string, string>; probes: Probe[] };

function corpus(): Corpus {
  const rows: SemanticSource[] = [], full = new Map<string, string>(), probes: Probe[] = [];
  const put = (id: string, title: string, summary: string, options: { version?: number; status?: SemanticSource["status"]; paths?: string[] } = {}) => {
    const version = options.version ?? 1, status = options.status ?? "active", paths = options.paths ?? [];
    const content = JSON.stringify({ scope, key: id, version, status, title, summary, paths,
      content: `${summary} ${"x".repeat(220)} DETAIL_ONLY_FIXTURE`, evidence: [{ source: "test", ref: `fixtures/${id}` }] });
    rows.push({ scope, kind: "knowledge", source_id: id, version, status, text: `${title}\n${summary}`,
      paths, source_hash: semanticSourceHash(content) });
    full.set(`${id}@${version}`, content);
    return `${id}@${version}`;
  };
  for (const pair of [
    { key: "buffer", literal: "decoder underrun", paraphrase: "sound starvation", text: "Wait for queued samples before advancing playback." },
    { key: "lease", literal: "lease heartbeat", paraphrase: "worker liveness pulse", text: "Renew ownership while the executor is running." },
    { key: "journal", literal: "journal replay", paraphrase: "recover interrupted edits", text: "Reapply persisted operations after an unexpected shutdown." },
  ]) {
    const ref = put(pair.key, pair.literal, pair.text);
    probes.push({ name: `${pair.key}-literal`, group: "literal", query: pair.literal, gold: [ref] },
      { name: `${pair.key}-paraphrase`, group: "paraphrase", query: pair.paraphrase, gold: [ref] });
  }
  const oldPath = "src/player/clock.ts", newPath = "src/media/timing.ts";
  const oldAlias = "src/input/parse.ts", newAlias = "src/import/reader.ts";
  const owner = put("clock-owner", "Timing owner", "The playback team maintains the timing module.", { version: 2, paths: [newPath] });
  const alias = put("parser-owner", "Parser owner", `Moved from ${oldAlias} to ${newAlias}; the import team still maintains it.`, { version: 2, paths: [newAlias] });
  probes.push(
    { name: "current-path", group: "rename", query: "timing owner", path: newPath, gold: [owner] },
    { name: "implicit-old-name", group: "rename", query: oldPath, gold: [owner] },
    { name: "recorded-old-name", group: "rename", query: oldAlias, gold: [alias] },
    { name: "old-path-not-current", group: "negative", query: "timing owner", path: oldPath, gold: [] },
  );
  const keep = put("retry-keep", "Retry policy", "Keep the queued samples on reconnect.");
  const discard = put("retry-discard", "Retry policy", "Discard the queued samples on reconnect.");
  for (let i = 0; i < 68; i++) put(`reminder-${i}`, "Retry policy", "Schedule a discussion; no reconnect evidence.");
  probes.push(
    { name: "contradictory-claims", group: "contradiction", query: "retry policy", gold: [keep, discard] },
    { name: "contradictory-evidence-narrow", group: "contradiction", query: "queued samples reconnect", gold: [keep, discard] },
    { name: "assessment-only-vocabulary", group: "assessment", query: "transport resurrection", gold: [discard] },
  );
  put("retired", "Legacy reset", "Obsolete reset prescription.", { version: 2, status: "archived" });
  put("release", "Release rule", "Require a staging replay.", { version: 2 });
  probes.push({ name: "archived-advice", group: "negative", query: "obsolete reset", gold: [] },
    { name: "superseded-advice", group: "negative", query: "skip the smoke", gold: [] });
  return { rows, full, probes };
}

function metrics(ids: string[], gold: string[]) {
  const relevant = ids.filter(id => gold.includes(id)).length;
  const rank = ids.findIndex(id => gold.includes(id));
  return { relevant, irrelevant: ids.length - relevant, omitted: gold.length - relevant,
    precision_at_3: relevant / 3, recall_at_3: gold.length ? relevant / gold.length : null,
    reciprocal_rank_at_3: rank < 0 ? 0 : 1 / (rank + 1) };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== "--check-config") || args.length > 1) throw new Error("Use no arguments or --check-config.");
  const values = envKeys.map(key => process.env[key]);
  if (values.every(value => value === undefined)) {
    console.log(JSON.stringify({ suite: "semantic retrieval model evaluation", skipped: true, network_calls: 0,
      real_semantic_quality_measured: false, reason: "No explicit local endpoint/descriptor/consent configured.", required_env: envKeys }));
    return;
  }
  if (values.some(value => !value) || values[2] !== "1") throw new Error("All three evaluation environment variables and LOCAL_ONLY=1 are required.");
  if (values[1]!.length > 4096) throw new Error("Invalid embedding descriptor configuration.");
  let descriptor: EmbeddingDescriptor;
  try { descriptor = JSON.parse(values[1]!) as EmbeddingDescriptor; }
  catch { throw new Error("Invalid embedding descriptor configuration."); }
  const transport = createLoopbackEmbeddingProvider({ endpoint: values[0]!, descriptor, timeout_ms: 30_000 });
  if (args[0] === "--check-config") {
    console.log(JSON.stringify({ suite: "semantic retrieval model evaluation", config_valid: true,
      network_calls: 0, real_semantic_quality_measured: false, note: "Syntax only; no endpoint contacted or model checked." }));
    return;
  }
  const previous = process.env.AGENT_BUS_DIR, dir = mkdtempSync(join(tmpdir(), "agent-bus-semantic-model-eval-"));
  process.env.AGENT_BUS_DIR = dir;
  try {
    const { rows, full, probes } = corpus();
    let generation = 1, embeddingCalls = 0, embeddedTexts = 0, embeddingChars = 0;
    const provider: EmbeddingProvider = { descriptor: transport.descriptor, async embed(request) {
      embeddingCalls++; embeddedTexts += request.texts.length;
      embeddingChars += request.texts.reduce((n, text) => n + text.length, 0);
      return transport.embed(request);
    } };
    const store = { snapshot: () => ({ scope, generation, sources: rows }),
      load: (ref: { source_id: string; version: number }) => full.get(`${ref.source_id}@${ref.version}`) ?? null };
    const literal = new SemanticRetrievalEngine({ scope, store });
    const hybrid = new SemanticRetrievalEngine({ scope, store, enabled: true, provider, timeout_ms: 30_000 });
    const started = performance.now();
    const indexing = await hybrid.index();
    const indexMs = performance.now() - started;
    const measurements: Array<{ engine: string; probe: string; group: string; gold: string[]; ids: string[];
      scores: ReturnType<typeof metrics>; elapsed_ms: number; used_chars: number; status: SemanticSearchResult["semantic_status"] }> = [];
    for (const [name, engine] of [["core-literal", literal], ["core-hybrid", hybrid]] as const) {
      for (const probe of probes) {
        const start = performance.now();
        const result = await engine.search({ query: probe.query, path: probe.path, limit: 3,
          rank_window: 512, min_cosine: 0.2, rrf_k: 60, preview_chars: 90, budget_chars: 4000 });
        const elapsed_ms = performance.now() - start;
        if (name === "core-hybrid" && result.candidates && result.semantic_status !== "ready")
          throw new Error("Embedding provider unavailable or cache incomplete; not a valid model evaluation.");
        assert(result.used_chars <= 4000 && result.used_chars === JSON.stringify(result).length);
        const ids = result.items.map(hit => {
          const ref = hit.citation, id = `${ref.source_id}@${ref.version}`;
          assert.deepEqual(ref.scope, scope);
          const current = rows.find(row => row.source_id === ref.source_id);
          assert(current && current.status === "active" && current.version === ref.version);
          if (probe.path) assert(current.paths.includes(probe.path));
          assert.equal(engine.expand(ref).content, full.get(id));
          assert(!hit.excerpt.includes("DETAIL_ONLY_FIXTURE"));
          return id;
        });
        assert.equal(new Set(ids).size, ids.length);
        measurements.push({ engine: name, probe: probe.name, group: probe.group, gold: probe.gold, ids,
          scores: metrics(ids, probe.gold), elapsed_ms, used_chars: result.used_chars, status: result.semantic_status });
      }
    }
    const summarize = (engine: string) => {
      const items = measurements.filter(m => m.engine === engine), positives = items.filter(m => m.gold.length);
      const relevant = positives.reduce((n, m) => n + m.scores.relevant, 0);
      const totalGold = positives.reduce((n, m) => n + m.gold.length, 0);
      return { engine, positive_hits_at_3: positives.filter(m => m.scores.relevant).length,
        micro_recall_at_3: relevant / totalGold,
        macro_precision_at_3: items.reduce((n, m) => n + m.scores.precision_at_3, 0) / items.length,
        mrr_at_3: positives.reduce((n, m) => n + m.scores.reciprocal_rank_at_3, 0) / positives.length,
        negative_false_positives: items.filter(m => !m.gold.length).reduce((n, m) => n + m.ids.length, 0),
        paraphrase_hits_at_3: items.filter(m => m.group === "paraphrase" && m.scores.relevant).length,
        complete_conflict_probes: items.filter(m => m.group === "contradiction" && m.scores.omitted === 0).length };
    };
    const baseline = summarize("core-literal"), semantic = summarize("core-hybrid");
    const diagnosticPass = semantic.micro_recall_at_3 > baseline.micro_recall_at_3 && semantic.paraphrase_hits_at_3 === 3 &&
      semantic.negative_false_positives <= baseline.negative_false_positives && semantic.complete_conflict_probes === 2;
    const old = (await literal.search({ query: "decoder underrun" })).items[0]!.citation;
    assert.throws(() => hybrid.expand({ ...old, scope: { ...scope, team: "foreign" } }), (e: unknown) =>
      e instanceof SemanticRetrievalError && e.code === "stale_source");
    const changed = rows.find(row => row.source_id === old.source_id)!;
    const revised = JSON.parse(full.get(`${old.source_id}@${old.version}`)!) as Record<string, unknown>;
    changed.version++; revised.version = changed.version;
    const serialized = JSON.stringify(revised);
    changed.source_hash = semanticSourceHash(serialized);
    full.set(`${changed.source_id}@${changed.version}`, serialized);
    generation++;
    assert.throws(() => hybrid.expand(old), (e: unknown) => e instanceof SemanticRetrievalError && e.code === "stale_source");
    hybrid.disable();
    console.log(JSON.stringify({ suite: "semantic retrieval model evaluation", skipped: false,
      provider_run_completed: true, model_identity: "operator-configured and server-reported; not independently attested",
      descriptor: transport.descriptor, synthetic_corpus: true, independently_labelled_holdout: false,
      corpus_hash: semanticSourceHash(JSON.stringify(corpus().rows)),
      probes_hash: semanticSourceHash(JSON.stringify(probes)),
      engine_hash: semanticSourceHash(readFileSync(new URL("../src/core/semantic-retrieval.ts", import.meta.url), "utf8")),
      node: process.version, settings: { top_k: 3, rank_window: 512, min_cosine: 0.2, rrf_k: 60, preview_chars: 90, budget_chars: 4000 },
      indexing: { ...indexing, elapsed_ms: indexMs, vector_payload_bytes_estimate: indexing.indexed * descriptor.dimensions * 8 },
      embedding_calls: embeddingCalls, embedded_texts: embeddedTexts, embedding_input_chars: embeddingChars,
      aggregates: [baseline, semantic], measurements,
      invariants: { exact_source_expansion: true, foreign_scope_rejected: true, stale_citation_rejected: true, packet_budgets: true },
      activation: "not_activated", diagnostic_gate: diagnosticPass ? "pass_requires_product_baseline_and_holdout" : "hold_quality_gaps",
      limitations: "Small synthetic knowledge corpus and core literal comparator, not existing FTS/history APIs, representative traffic, or product activation acceptance." }));
  } finally {
    if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

await main().catch(() => {
  // Do not echo configured URLs, descriptor JSON, source text or provider responses on failure.
  console.error("Semantic model evaluation failed. Check explicit loopback configuration, local-only consent, pinned protocol/descriptor and provider availability. No activation performed.");
  process.exitCode = 1;
});
