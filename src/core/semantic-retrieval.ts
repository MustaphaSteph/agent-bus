import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

// Calibrated on the dev split of test/fixtures/memory-search with all-MiniLM-L6-v2 and confirmed once on
// its test split (docs/memory-search-evaluation.md). Callers may still pass min_cosine explicitly.
export const DEFAULT_MIN_COSINE = 0.35;
export const SEMANTIC_LIMITS = Object.freeze({
  documents: 512, dimensions: 4096, text_chars: 8192, total_text_chars: 1_048_576,
  query_chars: 2048, query_terms: 64, batch_size: 32, batch_chars: 65_536, paths: 32,
  source_chars: 1_048_576, packet_chars: 131_072, timeout_ms: 30_000,
});

/** Every nullable filter is exact; undefined and wildcard scopes are invalid. */
export interface SemanticScope {
  namespace: string;
  project: string;
  team: string | null;
  area: string | null;
  repo_id: string | null;
}

export interface SemanticSource {
  scope: SemanticScope;
  kind: "knowledge" | "message" | "decision";
  source_id: string;
  version: number;
  status: "active" | "archived" | "deleted";
  source_hash: string;
  /** Authorized, explicitly redacted projection; never a full-record fallback. */
  text: string;
  paths: readonly string[];
}

export interface SemanticCitation {
  scope: SemanticScope;
  kind: SemanticSource["kind"];
  source_id: string;
  version: number;
  source_hash: string;
  projection_hash: string;
}

export interface SemanticSnapshot {
  scope: SemanticScope;
  /** Monotonic storage/auth generation, including deletions and scope changes. */
  generation: number;
  /** Complete bounded candidate partition, not a partial page. */
  sources: readonly SemanticSource[];
}

export interface SemanticSourceStore {
  /** Synchronous, fresh authorized read. Must not return an old cached manifest. */
  snapshot(): SemanticSnapshot;
  /** Exact authorized source serialization, whose SHA-256 is source_hash. */
  load(citation: SemanticCitation): string | null;
}

export interface EmbeddingDescriptor {
  provider: string;
  model: string;
  revision: string;
  dimensions: number;
  /** Pins redaction, tokenizer, pooling, normalization and query/document prefixes. */
  representation: string;
}

export interface EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  embed(request: {
    purpose: "document" | "query";
    texts: readonly string[];
    signal: AbortSignal;
  }): Promise<readonly (readonly number[])[]>;
}

type ErrorCode = "invalid_input" | "invalid_snapshot" | "stale_snapshot" | "stale_source" |
  "disabled" | "provider_changed" | "provider_busy" | "provider_failed" | "invalid_embedding" |
  "timeout" | "aborted" | "budget_exceeded";

export class SemanticRetrievalError extends Error {
  constructor(readonly code: ErrorCode) {
    // Provider/store errors can contain credentials or source text; never forward them.
    super(`Semantic retrieval: ${code}.`);
    this.name = "SemanticRetrievalError";
  }
}
function fail(code: ErrorCode): never { throw new SemanticRetrievalError(code); }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const integer = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
const string = (s: unknown, max: number): s is string => typeof s === "string" &&
  s.length > 0 && s.length <= max && !!s.trim() && !/[\u0000-\u001f\u007f]/.test(s);
const hex = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function semanticSourceHash(serializedSource: string): string {
  if (typeof serializedSource !== "string" || serializedSource.length > SEMANTIC_LIMITS.source_chars)
    fail("invalid_input");
  return createHash("sha256").update(serializedSource, "utf8").digest("hex");
}

function scopeCopy(scope: SemanticScope): SemanticScope {
  if (!scope || !string(scope.namespace, 128) || !string(scope.project, 128) ||
      [scope.namespace, scope.project, scope.team, scope.area, scope.repo_id].some(v =>
        v !== null && (!string(v, 128) || v === "*"))) fail("invalid_input");
  return { namespace: scope.namespace, project: scope.project, team: scope.team, area: scope.area, repo_id: scope.repo_id };
}
const scopeKey = (scope: SemanticScope) => JSON.stringify(scopeCopy(scope));
const identity = (source: Pick<SemanticSource, "kind" | "source_id">) => JSON.stringify([source.kind, source.source_id]);

function descriptorCopy(d: EmbeddingDescriptor): EmbeddingDescriptor {
  if (!d || ![d.provider, d.model, d.revision, d.representation].every(v => string(v, 256)) ||
      !integer(d.dimensions, 1, SEMANTIC_LIMITS.dimensions)) fail("invalid_input");
  return { provider: d.provider, model: d.model, revision: d.revision, dimensions: d.dimensions, representation: d.representation };
}

function citation(source: SemanticSource): SemanticCitation {
  return { scope: { ...source.scope }, kind: source.kind, source_id: source.source_id,
    version: source.version, source_hash: source.source_hash,
    projection_hash: hash(["semantic-projection-v1", source.text, source.paths]) };
}
const proof = (source: SemanticSource) => hash([citation(source), source.status]);

function normalized(raw: readonly number[], dimensions: number): number[] {
  if (!Array.isArray(raw) || raw.length !== dimensions) fail("invalid_embedding");
  let scale = 0;
  // Index iteration rejects sparse arrays, unlike Array.every/map alone.
  for (let i = 0; i < dimensions; i++) {
    const n = raw[i];
    if (typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) > 1e6) fail("invalid_embedding");
    scale = Math.max(scale, Math.abs(n));
  }
  if (scale === 0) fail("invalid_embedding");
  const vector = Array.from(raw, n => n / scale);
  const norm = Math.sqrt(vector.reduce((sum, n) => sum + n * n, 0));
  return vector.map(n => n / norm);
}
const cosine = (a: readonly number[], b: readonly number[]) =>
  Math.max(-1, Math.min(1, a.reduce((sum, n, i) => sum + n * b[i]!, 0)));

function excerpt(text: string, chars: number): string {
  let end = Math.min(text.length, chars);
  if (end < text.length && end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  return text.slice(0, end);
}

function measure<T extends { used_chars: number }>(packet: T): T {
  // used_chars itself contributes digits to the serialized packet size.
  for (;;) {
    const size = JSON.stringify(packet).length;
    if (packet.used_chars === size) return packet;
    packet.used_chars = size;
  }
}

export interface SemanticHit {
  citation: SemanticCitation;
  excerpt: string;
  literal_rank: number | null;
  semantic_rank: number | null;
  cosine: number | null;
  rrf_score: number;
}

export interface SemanticSearchResult {
  items: SemanticHit[];
  semantic_status: "disabled" | "unavailable" | "partial" | "ready";
  reason: ErrorCode | null;
  candidates: number;
  indexed: number;
  invalidated: number;
  truncated: boolean;
  used_chars: number;
}

type Snapshot = { sources: SemanticSource[]; signature: string };
type Entry = { proof: string; vector: number[] };

/** Optional bounded exact-vector retrieval. No I/O, model, tokenizer or synonym table. */
export class SemanticRetrievalEngine {
  readonly #scope: SemanticScope;
  readonly #store: SemanticSourceStore;
  readonly #provider: EmbeddingProvider | undefined;
  readonly #descriptor: EmbeddingDescriptor | undefined;
  readonly #timeout: number;
  #enabled: boolean;
  #entries = new Map<string, Entry>();
  #epoch = 0;
  #generation = -1;
  #signature: string | undefined;
  #pending = false;
  #controller: AbortController | undefined;

  constructor(options: { scope: SemanticScope; store: SemanticSourceStore; enabled?: boolean;
    provider?: EmbeddingProvider; timeout_ms?: number }) {
    this.#scope = scopeCopy(options.scope);
    if (!options.store || typeof options.store.snapshot !== "function" || typeof options.store.load !== "function" ||
        (options.enabled !== undefined && typeof options.enabled !== "boolean")) fail("invalid_input");
    this.#store = options.store;
    this.#enabled = options.enabled === true;
    this.#timeout = options.timeout_ms ?? 5000;
    if (!integer(this.#timeout, 1, SEMANTIC_LIMITS.timeout_ms)) fail("invalid_input");
    if (this.#enabled) {
      if (!options.provider || typeof options.provider.embed !== "function") fail("invalid_input");
      this.#provider = options.provider;
      this.#descriptor = descriptorCopy(options.provider.descriptor);
    }
  }

  clear(): void {
    this.#entries.clear();
    this.#epoch++;
    this.#controller?.abort();
  }

  disable(): void { this.#enabled = false; this.clear(); }

  #snapshot(): Snapshot {
    let raw: SemanticSnapshot;
    try { raw = this.#store.snapshot(); } catch { this.clear(); return fail("invalid_snapshot"); }
    try {
      if (!raw || scopeKey(raw.scope) !== scopeKey(this.#scope) || !integer(raw.generation, 0, Number.MAX_SAFE_INTEGER) ||
          !Array.isArray(raw.sources) || raw.sources.length > SEMANTIC_LIMITS.documents) fail("invalid_snapshot");
      let chars = 0;
      const keys = new Set<string>();
      const sources: SemanticSource[] = [];
      for (const row of raw.sources) {
        if (!row || scopeKey(row.scope) !== scopeKey(this.#scope) || !["knowledge", "message", "decision"].includes(row.kind) ||
            !string(row.source_id, 128) || !integer(row.version, 1, Number.MAX_SAFE_INTEGER) ||
            !["active", "archived", "deleted"].includes(row.status) || !hex(row.source_hash) ||
            typeof row.text !== "string" || !row.text.trim() || row.text.includes("\0") ||
            row.text.length > SEMANTIC_LIMITS.text_chars || !Array.isArray(row.paths) ||
            row.paths.length > SEMANTIC_LIMITS.paths) fail("invalid_snapshot");
        const paths: string[] = [];
        for (const path of row.paths) {
          if (!string(path, 512)) fail("invalid_snapshot");
          paths.push(path);
        }
        if (new Set(paths).size !== paths.length) fail("invalid_snapshot");
        chars += row.text.length;
        const key = identity(row);
        if (chars > SEMANTIC_LIMITS.total_text_chars || keys.has(key)) fail("invalid_snapshot");
        keys.add(key);
        sources.push({ scope: { ...this.#scope }, kind: row.kind, source_id: row.source_id,
          version: row.version, status: row.status, source_hash: row.source_hash, text: row.text, paths: paths.sort(compare) });
      }
      sources.sort((a, b) => compare(identity(a), identity(b)));
      const signature = hash(sources.map(proof));
      if (raw.generation < this.#generation ||
          (raw.generation === this.#generation && this.#signature !== signature)) fail("stale_snapshot");
      this.#generation = raw.generation;
      this.#signature = signature;
      return { sources, signature: hash([raw.generation, signature]) };
    } catch (error) {
      this.clear();
      if (error instanceof SemanticRetrievalError && error.code === "stale_snapshot") throw error;
      return fail("invalid_snapshot");
    }
  }

  #prune(snapshot: Snapshot): number {
    const current = new Map(snapshot.sources.filter(s => s.status === "active").map(s => [identity(s), proof(s)]));
    let removed = 0;
    for (const [key, entry] of this.#entries) if (current.get(key) !== entry.proof) {
      this.#entries.delete(key); removed++;
    }
    return removed;
  }

  #checkProvider(): void {
    try {
      if (hash(descriptorCopy(this.#provider!.descriptor)) === hash(this.#descriptor)) return;
    } catch { /* Descriptor mutation is a cache incompatibility, not a raw provider error. */ }
    this.clear();
    fail("provider_changed");
  }

  async #embed(texts: readonly string[], purpose: "document" | "query", deadline: number,
    signal?: AbortSignal): Promise<number[][]> {
    if (!this.#enabled) fail("disabled");
    if (signal?.aborted) fail("aborted");
    this.#checkProvider();
    if (this.#pending) fail("provider_busy");
    const remaining = deadline - performance.now();
    if (remaining <= 0) fail("timeout");
    const controller = new AbortController();
    this.#controller = controller;
    this.#pending = true;
    const pending = Promise.resolve().then(async () => {
      if (controller.signal.aborted) fail("aborted");
      try {
        return await this.#provider!.embed({ texts: Object.freeze([...texts]), purpose, signal: controller.signal });
      } catch { return fail("provider_failed"); }
    });
    // Retain the busy slot until a non-cooperative provider settles, even after timeout.
    void pending.then(() => { this.#pending = false; }, () => { this.#pending = false; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    let externalAbort: (() => void) | undefined;
    try {
      const stopped = new Promise<never>((_, reject) => {
        abort = () => reject(new SemanticRetrievalError("aborted"));
        controller.signal.addEventListener("abort", abort, { once: true });
        externalAbort = () => controller.abort();
        signal?.addEventListener("abort", externalAbort, { once: true });
        timer = setTimeout(() => {
          reject(new SemanticRetrievalError("timeout"));
          controller.abort();
        }, remaining);
      });
      const raw = await Promise.race([pending, stopped]);
      if (controller.signal.aborted || signal?.aborted) fail("aborted");
      this.#checkProvider();
      if (!Array.isArray(raw) || raw.length !== texts.length) fail("invalid_embedding");
      return Array.from(raw, vector => normalized(vector, this.#descriptor!.dimensions));
    } catch (error) {
      if (error instanceof SemanticRetrievalError) throw error;
      return fail("provider_failed");
    } finally {
      clearTimeout(timer);
      if (abort) controller.signal.removeEventListener("abort", abort);
      if (externalAbort) signal?.removeEventListener("abort", externalAbort);
      if (this.#controller === controller) this.#controller = undefined;
    }
  }

  #recheck(before: Snapshot, epoch: number): Snapshot {
    const after = this.#snapshot();
    this.#prune(after);
    if (after.signature !== before.signature || epoch !== this.#epoch) fail("stale_snapshot");
    return after;
  }

  async index(signal?: AbortSignal): Promise<{ indexed: number; embedded: number; invalidated: number }> {
    if (!this.#enabled) fail("disabled");
    if (signal?.aborted) fail("aborted");
    this.#checkProvider();
    const before = this.#snapshot(), epoch = this.#epoch;
    const invalidated = this.#prune(before);
    const missing = before.sources.filter(s => s.status === "active" && !this.#entries.has(identity(s)));
    const staged = new Map<string, Entry>();
    const deadline = performance.now() + this.#timeout;
    for (let offset = 0; offset < missing.length;) {
      const batch: SemanticSource[] = [];
      let chars = 0;
      while (offset < missing.length && batch.length < SEMANTIC_LIMITS.batch_size) {
        const source = missing[offset]!;
        if (chars + source.text.length > SEMANTIC_LIMITS.batch_chars) break;
        batch.push(source); chars += source.text.length; offset++;
      }
      const vectors = await this.#embed(batch.map(s => s.text), "document", deadline, signal);
      this.#recheck(before, epoch);
      batch.forEach((source, i) => staged.set(identity(source), { proof: proof(source), vector: vectors[i]! }));
    }
    this.#recheck(before, epoch);
    for (const [key, entry] of staged) this.#entries.set(key, entry);
    return { indexed: this.#entries.size, embedded: missing.length, invalidated };
  }

  async search(input: { query: string; path?: string; kind?: SemanticSource["kind"]; limit?: number;
    rank_window?: number; min_cosine?: number; rrf_k?: number; preview_chars?: number;
    budget_chars?: number; signal?: AbortSignal }): Promise<SemanticSearchResult> {
    const { query, path, kind, signal } = input;
    const limit = input.limit ?? 10, window = input.rank_window ?? 64, threshold = input.min_cosine ?? DEFAULT_MIN_COSINE;
    const k = input.rrf_k ?? 60, preview = input.preview_chars ?? 160, budget = input.budget_chars ?? 8000;
    if (typeof query !== "string" || !query.trim() || query.includes("\0") || query.length > SEMANTIC_LIMITS.query_chars ||
        (path !== undefined && !string(path, 512)) || (kind !== undefined && !["knowledge", "message", "decision"].includes(kind)) ||
        !integer(limit, 1, 100) || !integer(window, limit, SEMANTIC_LIMITS.documents) ||
        !Number.isFinite(threshold) || threshold < -1 || threshold > 1 || !integer(k, 1, 1000) ||
        !integer(preview, 0, 1000) || !integer(budget, 512, SEMANTIC_LIMITS.packet_chars)) fail("invalid_input");
    const words = [...new Set(query.trim().toLowerCase().split(/\s+/))];
    if (words.length > SEMANTIC_LIMITS.query_terms) fail("invalid_input");
    if (signal?.aborted) fail("aborted");
    const before = this.#snapshot(), epoch = this.#epoch;
    const invalidated = this.#prune(before);
    const sources = before.sources.filter(s => s.status === "active" &&
      (path === undefined || s.paths.includes(path)) && (kind === undefined || s.kind === kind));
    const indexed = sources.filter(s => this.#entries.has(identity(s)));
    let semantic: Array<{ source: SemanticSource; score: number }> = [];
    let status: SemanticSearchResult["semantic_status"] = !this.#enabled ? "disabled" :
      indexed.length === sources.length && sources.length > 0 ? "ready" : indexed.length ? "partial" : "unavailable";
    let reason: ErrorCode | null = null;
    if (this.#enabled && indexed.length) {
      try {
        const [vector] = await this.#embed([query], "query", performance.now() + this.#timeout, signal);
        this.#recheck(before, epoch);
        semantic = indexed.map(source => ({ source, score: cosine(vector!, this.#entries.get(identity(source))!.vector) }))
          .filter(s => s.score >= threshold)
          .sort((a, b) => b.score - a.score || compare(identity(a.source), identity(b.source)));
      } catch (error) {
        if (!(error instanceof SemanticRetrievalError)) throw error;
        if (["aborted", "stale_snapshot", "invalid_snapshot"].includes(error.code)) throw error;
        // Availability fallback never hides a concurrent source/auth change.
        const current = this.#snapshot();
        this.#prune(current);
        if (current.signature !== before.signature || (!this.#enabled) || signal?.aborted) fail("stale_snapshot");
        status = "unavailable"; reason = error.code;
      }
    }
    const literal = sources.map(source => {
      const lower = source.text.toLowerCase();
      return { source, score: words.filter(word => lower.includes(word)).length };
    })
      .filter(s => s.score > 0).sort((a, b) => b.score - a.score || compare(identity(a.source), identity(b.source)));
    const hits = new Map<string, SemanticHit>();
    for (const [mode, rows] of [["literal", literal], ["semantic", semantic]] as const) {
      rows.slice(0, window).forEach(({ source, score }, i) => {
        const id = identity(source);
        let hit = hits.get(id);
        if (!hit) {
          hit = { citation: citation(source), excerpt: excerpt(source.text, preview), literal_rank: null,
            semantic_rank: null, cosine: null, rrf_score: 0 };
          hits.set(id, hit);
        }
        if (mode === "literal") hit.literal_rank = i + 1;
        else { hit.semantic_rank = i + 1; hit.cosine = score; }
        hit.rrf_score += 1 / (k + i + 1);
      });
    }
    const ranked = [...hits.values()].sort((a, b) => b.rrf_score - a.rrf_score || compare(identity(a.citation), identity(b.citation)));
    const packet: SemanticSearchResult = { items: [], semantic_status: status, reason, candidates: sources.length,
      indexed: sources.filter(s => this.#entries.has(identity(s))).length, invalidated,
      truncated: literal.length > window || semantic.length > window || ranked.length > limit, used_chars: 0 };
    for (const hit of ranked.slice(0, limit)) {
      packet.items.push(hit);
      if (measure(packet).used_chars > budget) { packet.items.pop(); packet.truncated = true; break; }
    }
    return measure(packet);
  }

  expand(ref: SemanticCitation, budget_chars = 16_000): { citation: SemanticCitation; content: string; used_chars: number } {
    if (!integer(budget_chars, 512, SEMANTIC_LIMITS.packet_chars)) fail("invalid_input");
    let key: string;
    try {
      if (!ref || scopeKey(ref.scope) !== scopeKey(this.#scope) || !hex(ref.projection_hash) || !hex(ref.source_hash) ||
          !string(ref.source_id, 128) || !integer(ref.version, 1, Number.MAX_SAFE_INTEGER) ||
          !["knowledge", "message", "decision"].includes(ref.kind)) fail("stale_source");
      key = identity(ref);
    } catch { return fail("stale_source"); }
    const before = this.#snapshot(), epoch = this.#epoch;
    this.#prune(before);
    const source = before.sources.find(s => identity(s) === key && s.status === "active");
    if (!source || source.version !== ref.version || source.source_hash !== ref.source_hash ||
        citation(source).projection_hash !== ref.projection_hash) fail("stale_source");
    const exact = citation(source);
    let content: string | null;
    try { content = this.#store.load(structuredClone(exact)); } catch { return fail("stale_source"); }
    this.#recheck(before, epoch);
    if (typeof content !== "string" || content.length > SEMANTIC_LIMITS.source_chars ||
        semanticSourceHash(content) !== exact.source_hash) fail("stale_source");
    const packet = measure({ citation: exact, content, used_chars: 0 });
    if (packet.used_chars > budget_chars) fail("budget_exceeded");
    return packet;
  }
}
