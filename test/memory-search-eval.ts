// Memory search quality evaluation: production keyword search versus candidate
// lexical and semantic designs on an independently labelled agent-memory corpus.
//
//   tsx test/memory-search-eval.ts [dev|test] [--json]
//
// Semantic designs need the explicit local MiniLM fixture (see docs/semantic-retrieval.md):
// set AGENT_BUS_SEMANTIC_EVAL_ENDPOINT, AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR and
// AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY=1. Without them only lexical designs run.
// Isolated: a temporary AGENT_BUS_DIR, never the real bus. The test split is for one
// final measurement only; tune on dev.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Rec = { id: string; project: string; team: string | null; key: string; version: number; kind: string; status: string;
  title: string; summary: string; content: string; paths: string[] };
type Query = { id: string; project: string; query: string; type: string; gold: string[] };
type Hit = { id: string; score: number };

const split = process.argv[2] === "test" ? "test" : "dev";
const json = process.argv.includes("--json");
const K = 5;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/memory-search/${name}`, import.meta.url), "utf8"));
const corpus: Rec[] = fixture("corpus.json").records;
const queries: Query[] = fixture(`${split}.json`).queries;

const dir = mkdtempSync(join(tmpdir(), "agent-bus-memory-eval-"));
const previous = process.env.AGENT_BUS_DIR;
process.env.AGENT_BUS_DIR = dir;
const { register, writeKnowledge, searchKnowledge } = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");

// Stopwords for the candidate lexical design only; production search uses the raw query.
const STOP = new Set(("a an the and or but if of to in on at by for with from into onto about as is are was were be been being do does did done " +
  "how what when where which who whom why whose can could should would will shall may might must we our us you your i me my it its they them " +
  "their this that these those there here any some all each every no not than then so too very just also again ever still there's what's how's " +
  "have has had having get got make made use used using need needs want wants know one ones").split(/\s+/));
const terms = (text: string) => [...new Set(text.toLowerCase().match(/[a-z0-9_]+/g) ?? [])].filter(t => !STOP.has(t) && t.length > 1);

try {
  const projects = [...new Set(corpus.map(r => r.project))];
  for (const project of projects) register({ name: `eval-${project}`, project });
  const kind = (k: string) => ({ file_summary: "file", constraint: "risk", convention: "lesson" } as Record<string, string>)[k] ?? k;
  const rowOf = new Map<number, string>();
  // Questions are project-wide while knowledge scope is exact per team, so load each project as
  // one unteamed scope (no key repeats across teams); team is not a relevance signal here.
  // Write every revision in version order through the real write path.
  for (const rec of [...corpus].sort((a, b) => a.key.localeCompare(b.key) || a.version - b.version)) {
    const written = writeKnowledge({ project: rec.project, by_agent: `eval-${rec.project}`,
      key: rec.key, expected_version: rec.version - 1, kind: kind(rec.kind) as never, status: rec.status as never,
      title: rec.title, summary: rec.summary, content: rec.content,
      // Folder paths end in '/', which knowledge paths reject; paths are not searched, so normalise them.
      paths: [...new Set(rec.paths.map(p => p.replace(/\/+$/, "")))] } as never) as { id: number };
    rowOf.set(written.id, rec.id);
  }
  const db = getDb();
  const live = corpus.filter(r => r.status === "active" && !corpus.some(o => o.project === r.project && o.key === r.key && o.version > r.version));

  // A. Production knowledge_search, relevance order, raw question. "allWordsOnly" drops the
  // any-word fallback's answers, which reproduces the behaviour before the fallback existed.
  const production = (q: Query, allWordsOnly = false): Hit[] => {
    const result = searchKnowledge({ project: q.project, query: q.query.replace(/[^\p{L}\p{N}_\s-]/gu, " "),
      order: "relevance", status: "active", limit: K } as never) as { items: Array<{ id: number }>; match?: string };
    if (allWordsOnly && result.match === "any_words") return [];
    return result.items.map((item, i) => ({ id: rowOf.get(item.id)!, score: K - i }));
  };
  // B. Candidate lexical: content words OR'ed, BM25 (title/summary weighted), active current revisions only.
  const bm25 = (q: Query, limit = K): Hit[] => {
    const words = terms(q.query);
    if (!words.length) return [];
    const rows = db.prepare(`SELECT k.id, bm25(knowledge_fts, 1.0, 4.0, 2.0, 1.0) AS rank FROM knowledge_fts
      JOIN knowledge_revisions k ON k.id = knowledge_fts.rowid
      WHERE knowledge_fts MATCH ? AND k.project = ? AND k.status = 'active' AND NOT EXISTS (
        SELECT 1 FROM knowledge_revisions n WHERE n.project = k.project AND n.team = k.team AND n.repo_id = k.repo_id
          AND n.key = k.key AND n.version > k.version)
      ORDER BY rank LIMIT ?`).all(words.map(w => `"${w}"`).join(" OR "), q.project, limit) as Array<{ id: number; rank: number }>;
    return rows.map(r => ({ id: rowOf.get(r.id)!, score: -r.rank }));
  };

  // Semantic: cosine over title + summary (the approved projection), exact scan per project.
  const endpoint = process.env.AGENT_BUS_SEMANTIC_EVAL_ENDPOINT, descriptorText = process.env.AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR;
  let vectors: Map<string, number[]> | undefined; let queryVec: Map<string, number[]> | undefined;
  if (endpoint && descriptorText && process.env.AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY === "1") {
    const { createLoopbackEmbeddingProvider } = await import("../src/core/embedding-provider.js");
    const provider = createLoopbackEmbeddingProvider({ endpoint, descriptor: JSON.parse(descriptorText) });
    const embed = async (purpose: "document" | "query", texts: string[]) => {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += purpose === "query" ? 1 : 16)
        out.push(...(await provider.embed({ purpose, texts: texts.slice(i, i + (purpose === "query" ? 1 : 16)), signal: AbortSignal.timeout(30000) })).map(v => [...v]));
      return out;
    };
    const docs = await embed("document", live.map(r => `${r.title}\n${r.summary}`));
    vectors = new Map(live.map((r, i) => [r.id, docs[i]!]));
    queryVec = new Map();
    for (const q of queries) queryVec.set(q.id, (await embed("query", [q.query]))[0]!);
  }
  const cosine = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);
  const semantic = (q: Query, floor: number, limit = K): Hit[] => !vectors ? [] : live.filter(r => r.project === q.project)
    .map(r => ({ id: r.id, score: cosine(queryVec!.get(q.id)!, vectors!.get(r.id)!) }))
    .filter(h => h.score >= floor).sort((a, b) => b.score - a.score).slice(0, limit);
  // RRF over the two candidate legs (equal weight, k = 60), like the existing hybrid core.
  const rrf = (q: Query, floor: number): Hit[] => {
    const score = new Map<string, number>();
    for (const leg of [bm25(q, 50), semantic(q, floor, 50)]) leg.forEach((h, i) => score.set(h.id, (score.get(h.id) ?? 0) + 1 / (61 + i)));
    return [...score].map(([id, s]) => ({ id, score: s })).sort((a, b) => b.score - a.score).slice(0, K);
  };
  // Gated: keyword results keep their places; semantic only fills empty slots with confident matches.
  const gated = (q: Query, floor: number): Hit[] => {
    const lexical = bm25(q);
    const seen = new Set(lexical.map(h => h.id));
    return [...lexical, ...semantic(q, floor, K).filter(h => !seen.has(h.id))].slice(0, K);
  };

  // Coverage: share of the question's content words found in a record (title, summary, content).
  const recordTerms = new Map(live.map(r => [r.id, new Set(terms(`${r.key.replace(/-/g, " ")} ${r.title} ${r.summary} ${r.content}`))]));
  const coverage = (q: Query, id: string) => {
    const words = terms(q.query), have = recordTerms.get(id);
    return !words.length || !have ? 0 : words.filter(w => have.has(w)).length / words.length;
  };
  // Keyword search that only answers when a record covers enough of the question.
  const bm25cov = (q: Query, min: number, limit = K): Hit[] => bm25(q, 50).filter(h => coverage(q, h.id) >= min).slice(0, limit);
  // Semantic results lead; confident keyword matches fill the remaining slots.
  const semanticFirst = (q: Query, floor: number, min: number): Hit[] => {
    const lead = semantic(q, floor), seen = new Set(lead.map(h => h.id));
    return [...lead, ...bm25cov(q, min, K).filter(h => !seen.has(h.id))].slice(0, K);
  };
  // RRF where each leg must clear its own bar, so neither leg answers alone with weak matches.
  const rrfConfident = (q: Query, floor: number, min: number): Hit[] => {
    const total = new Map<string, number>();
    for (const leg of [bm25cov(q, min, 50), semantic(q, floor, 50)]) leg.forEach((h, i) => total.set(h.id, (total.get(h.id) ?? 0) + 1 / (61 + i)));
    return [...total].map(([id, v]) => ({ id, score: v })).sort((a, b) => b.score - a.score).slice(0, K);
  };

  const score = (name: string, run: (q: Query) => Hit[]) => {
    const byType = new Map<string, { n: number; hit: number; gold: number; found: number; rr: number; both: number; fired: number }>();
    for (const q of queries) {
      const ids = run(q).map(h => h.id);
      const t = byType.get(q.type) ?? { n: 0, hit: 0, gold: 0, found: 0, rr: 0, both: 0, fired: 0 };
      t.n++;
      if (q.gold.length === 0) t.fired += ids.length > 0 ? 1 : 0;
      else {
        const found = q.gold.filter(g => ids.includes(g)).length, first = ids.findIndex(id => q.gold.includes(id));
        t.gold += q.gold.length; t.found += found; t.hit += found > 0 ? 1 : 0; t.rr += first >= 0 ? 1 / (first + 1) : 0;
        t.both += found === q.gold.length ? 1 : 0;
      }
      byType.set(q.type, t);
    }
    const pos = [...byType].filter(([t]) => t !== "negative").map(([, v]) => v);
    const sum = (f: (v: typeof pos[number]) => number) => pos.reduce((s, v) => s + f(v), 0);
    const neg = byType.get("negative");
    return { engine: name, positives: sum(v => v.n), hit_at_5: sum(v => v.hit) / sum(v => v.n), recall_at_5: sum(v => v.found) / sum(v => v.gold),
      mrr_at_5: sum(v => v.rr) / sum(v => v.n), negatives: neg?.n ?? 0, negative_false_positive_rate: neg ? neg.fired / neg.n : 0,
      by_type: Object.fromEntries([...byType].map(([t, v]) => [t, t === "negative" ? { n: v.n, false_positives: v.fired }
        : { n: v.n, hit: v.hit, recall: +(v.found / v.gold).toFixed(3), complete: v.both, mrr: +(v.rr / v.n).toFixed(3) }])) };
  };

  const results = [score("before: all words", q => production(q, true)), score("after: all words, then any-word fallback", q => production(q)), score("bm25-or", bm25)];
  const coverages = (process.env.EVAL_COVERAGE ?? "0.34,0.5,0.67").split(",").map(Number);
  for (const c of coverages) results.push(score(`bm25-or coverage>=${c}`, q => bm25cov(q, c)));
  if (vectors) {
    const floors = (process.env.EVAL_FLOORS ?? "0.2,0.3,0.35,0.4,0.45,0.5").split(",").map(Number);
    for (const f of floors) results.push(score(`semantic>=${f}`, q => semantic(q, f)));
    for (const f of floors) results.push(score(`rrf(bm25,semantic>=${f})`, q => rrf(q, f)));
    for (const f of floors) results.push(score(`gated(bm25+semantic>=${f})`, q => gated(q, f)));
    for (const f of floors) for (const c of coverages) results.push(score(`semantic>=${f} then bm25 cov>=${c}`, q => semanticFirst(q, f, c)));
    for (const f of floors) for (const c of coverages) results.push(score(`rrf(semantic>=${f}, bm25 cov>=${c})`, q => rrfConfident(q, f, c)));
  }
  assert(results.every(r => r.positives + r.negatives === queries.length));
  if (json) console.log(JSON.stringify({ split, k: K, corpus_records: corpus.length, live_records: live.length, queries: queries.length,
    semantic: Boolean(vectors), results }, null, 1));
  else {
    console.log(`split=${split} k=${K} queries=${queries.length} live=${live.length}/${corpus.length} semantic=${Boolean(vectors)}`);
    for (const r of results) console.log(`${r.engine.padEnd(30)} hit@5 ${r.hit_at_5.toFixed(3)}  recall@5 ${r.recall_at_5.toFixed(3)}  mrr ${r.mrr_at_5.toFixed(3)}  negFP ${r.negative_false_positive_rate.toFixed(3)}`);
  }
} finally {
  closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
