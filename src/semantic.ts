import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { knowledgeSemanticStore } from "./bus.js";
import { SemanticKnowledgeScope } from "./core/semantic-knowledge.js";
import { createLoopbackEmbeddingProvider } from "./core/embedding-provider.js";
import { SEMANTIC_LIMITS, SemanticRetrievalEngine } from "./core/semantic-retrieval.js";

const text = z.string().min(1).max(256).refine(s => !!s.trim() && !/[\x00-\x1f\x7f]/.test(s));
const Descriptor = z.object({ provider: text, model: text, revision: text,
  dimensions: z.number().int().min(1).max(4096), representation: text }).strict();
const Config = z.object({ version: z.literal(1), allow_summary_embeddings: z.literal(true),
  projection: z.literal("knowledge-title-summary-v1"), endpoint: z.string().max(100), descriptor: Descriptor,
  scopes: z.array(SemanticKnowledgeScope).min(1).max(32),
  timeout_ms: z.number().int().min(1).max(30000).default(5000),
}).strict();
export const SemanticSearchInput = SemanticKnowledgeScope.extend({
  query: z.string().trim().min(1).max(SEMANTIC_LIMITS.query_chars)
    .refine(s => !s.includes("\0") && new Set(s.toLowerCase().split(/\s+/)).size <= SEMANTIC_LIMITS.query_terms),
  path: z.string().min(1).max(512).refine(s => !!s.trim() && !/[\x00-\x1f\x7f]/.test(s)).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  preview_chars: z.number().int().min(0).max(1000).optional(), budget_chars: z.number().int().min(512).max(131072).optional(),
  refresh_index: z.boolean().default(false),
}).strict();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const SemanticExpandInput = SemanticKnowledgeScope.extend({
  citation: z.object({ scope: z.object({ namespace: text, project: text, team: text.nullable(), area: z.null(), repo_id: text.nullable() }).strict(),
    kind: z.literal("knowledge"), source_id: z.string().regex(/^[1-9][0-9]*$/), version: z.number().int().positive(),
    source_hash: hash, projection_hash: hash }).strict(),
  budget_chars: z.number().int().min(512).max(131072).optional(),
}).strict();
const caches = new Map<string, { engine: SemanticRetrievalEngine; touched: number; generation: symbol }>();
let activeFingerprint: string | undefined;
export function clearSemanticKnowledgeCache() { for (const v of caches.values()) v.engine.disable(); caches.clear(); }
const failure = () => new Error("Invalid or changed Local embedding consent. Inspect AGENT_BUS_EMBEDDING_CONFIG before further provider access.");
function acceptConfig(result: { fingerprint: string; config: z.infer<typeof Config> | null }) {
  if (activeFingerprint !== result.fingerprint) { clearSemanticKnowledgeCache(); activeFingerprint = result.fingerprint; }
  return result;
}

function readConfig(): { fingerprint: string; config: z.infer<typeof Config> | null } {
  const path = process.env.AGENT_BUS_EMBEDDING_CONFIG;
  if (!path) return acceptConfig({ fingerprint: "disabled", config: null });
  let fd: number | undefined;
  try {
    if (!isAbsolute(path)) throw failure();
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.size > 32768n || (before.mode & 0o077n) !== 0n ||
        typeof process.getuid !== "function" || before.uid !== BigInt(process.getuid())) throw failure();
    const buffer = Buffer.alloc(32769); let length = 0, count = 0;
    while (length < buffer.length && (count = readSync(fd, buffer, length, buffer.length - length, null)) > 0) length += count;
    const bytes = buffer.subarray(0, length), after = fstatSync(fd, { bigint: true });
    if (bytes.length > 32768 || ["dev", "ino", "size", "mode", "uid", "mtimeNs", "ctimeNs"].some(k =>
      before[k as keyof typeof before] !== after[k as keyof typeof after])) throw failure();
    const config = Config.parse(JSON.parse(bytes.toString("utf8")));
    // Validate the endpoint even for a scope that is not enrolled. Construction performs no I/O.
    createLoopbackEmbeddingProvider(config);
    return acceptConfig({ config, fingerprint: createHash("sha256").update(path).update(bytes).digest("hex") });
  } catch { clearSemanticKnowledgeCache(); throw failure(); }
  finally { if (fd !== undefined) closeSync(fd); }
}
function engineFor(raw: unknown) {
  const scope = SemanticKnowledgeScope.parse(raw), approved = readConfig();
  const keyOf = (s: z.infer<typeof SemanticKnowledgeScope>) => JSON.stringify([s.project, s.team, s.repo_id, s.key_prefix ?? null]);
  const permitted = approved.config?.scopes.some(s => keyOf(s) === keyOf(scope)) === true;
  const guard = () => { if (readConfig().fingerprint !== approved.fingerprint) { clearSemanticKnowledgeCache(); throw failure(); } };
  const binding = knowledgeSemanticStore(scope, guard);
  const key = JSON.stringify([binding.scope, approved.fingerprint]);
  for (const [id, value] of caches) if (Date.now() - value.touched > 300000) { value.engine.disable(); caches.delete(id); }
  let entry = caches.get(key);
  // Citation identity survives a reopen; a source-store closure must not.
  if (entry && entry.generation !== binding.cache_generation) {
    entry.engine.disable(); caches.delete(key); entry = undefined;
  }
  if (!entry) {
    while (caches.size >= 4) { const [id, value] = caches.entries().next().value!; value.engine.disable(); caches.delete(id); }
    entry = { engine: new SemanticRetrievalEngine({ ...binding, enabled: permitted,
      ...(permitted && approved.config ? { provider: createLoopbackEmbeddingProvider(approved.config), timeout_ms: approved.config.timeout_ms } : {}) }),
      touched: Date.now(), generation: binding.cache_generation };
  }
  entry.touched = Date.now(); caches.delete(key); caches.set(key, entry);
  return entry.engine;
}

export async function searchSemanticKnowledge(raw: unknown) {
  const { project, team, repo_id, key_prefix, refresh_index, ...query } = SemanticSearchInput.parse(raw);
  const rank_window = Math.max(64, query.limit ?? 10);
  const engine = engineFor({ project, team, repo_id, key_prefix });
  if (refresh_index) await engine.index();
  return engine.search({ ...query, rank_window });
}
export function expandSemanticKnowledge(raw: unknown) {
  const { project, team, repo_id, key_prefix, citation, budget_chars } = SemanticExpandInput.parse(raw);
  return engineFor({ project, team, repo_id, key_prefix }).expand(citation, budget_chars);
}
