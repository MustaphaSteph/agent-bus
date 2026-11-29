import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createLoopbackEmbeddingProvider } from "../src/core/embedding-provider.js";
import { SemanticRetrievalEngine, semanticSourceHash, type EmbeddingDescriptor, type EmbeddingProvider,
  type SemanticScope, type SemanticSource, type SemanticSearchResult } from "../src/core/semantic-retrieval.js";

// A priori labels: authored without model scores. No independent annotator review is claimed.
// New incident families are disjoint between calibration and holdout; no production/user sources.
const VERSION = "semantic-holdout-v1";
type Split = "calibration" | "holdout";
type Domain = "deployment" | "api" | "migration" | "concurrency" | "security";
type Scenario = readonly [Split, Domain, string, string, string, string, string, string];
// split, domain, incident, topic, claim A, conflicting claim B, paraphrase of A, absent-detail query
const SCENARIOS: readonly Scenario[] = [
  ["calibration", "deployment", "dep-c01", "Canary exposure", "Keep the trial release limited to a small traffic cohort until its error rate settles.", "Route every request to the trial release before observing its error rate.", "How should a tentative rollout limit the people affected while reliability is still uncertain?", "What exact percentage of traffic is assigned to the canary exposure trial?"],
  ["calibration", "deployment", "dep-c02", "Artifact promotion", "Promote the same immutable build artifact from validation into the live environment.", "Recompile a fresh artifact when promoting a validated release into the live environment.", "How can the released binary remain identical to the one that passed validation?", "Which registry hostname stores the artifact promotion candidate?"],
  ["calibration", "api", "api-c01", "Retry identifiers", "Reuse a request identifier for repeated submissions so only one operation is created.", "Generate a different request identifier on every submission retry.", "How can repeated client submissions avoid creating additional operations?", "How many hours are retry identifiers retained?"],
  ["calibration", "api", "api-c02", "Pagination position", "Resume enumeration using the last returned stable key instead of a row offset.", "Resume enumeration using a row offset even while preceding records are inserted.", "How should the next listing position survive additions ahead of the previous page?", "What is the maximum allowed pagination page size?"],
  ["calibration", "migration", "mig-c01", "Column expansion", "Add the replacement column before changing readers and remove the old column later.", "Remove the old column before adding its replacement or changing readers.", "How can a field replacement stay compatible with readers running the earlier schema?", "Which calendar date is reserved for the column expansion rollout?"],
  ["calibration", "migration", "mig-c02", "Backfill checkpoints", "Persist a completed range boundary so an interrupted backfill resumes after finished work.", "Restart the backfill from the first range after every interruption.", "How can a stopped data repair continue without repeating completed ranges?", "How many records belong in each backfill range?"],
  ["calibration", "concurrency", "con-c01", "Fenced ownership", "Reject a mutation from a holder whose ownership generation is older than the current generation.", "Accept a mutation from an old owner after a newer ownership generation has been issued.", "How can a replacement owner prevent its predecessor from changing shared state?", "What duration is configured for the fenced ownership lease?"],
  ["calibration", "concurrency", "con-c02", "Conditional replacement", "Replace shared state only when its stored revision still equals the revision originally read.", "Replace shared state unconditionally even if another writer has changed its revision.", "How should a writer detect that someone else changed the value it previously inspected?", "Which database isolation level implements conditional replacement?"],
  ["calibration", "security", "sec-c01", "Session rotation", "Issue a fresh session identifier after authentication and invalidate the preceding identifier.", "Keep the same session identifier before and after authentication.", "How can signing in prevent an earlier session handle from remaining usable?", "What is the session rotation idle timeout in minutes?"],
  ["calibration", "security", "sec-c02", "Log redaction", "Remove credential values before writing diagnostic events to persistent logs.", "Write credential values into diagnostic logs and redact them only during export.", "When should sensitive authentication material be removed from troubleshooting records?", "Which logging vendor receives the redacted diagnostic events?"],
  ["holdout", "deployment", "dep-h01", "Connection draining", "Stop admitting new connections and let existing connections finish before terminating an instance.", "Terminate the instance immediately while established connections are still active.", "How can replacing a server avoid interrupting clients already connected to it?", "What is the configured connection draining grace period?"],
  ["holdout", "deployment", "dep-h02", "Rollback compatibility", "Keep the previous executable able to read data written by the candidate release.", "Let the candidate write data that the previous executable cannot read before rollback is ruled out.", "What must remain readable if operators need to restore the earlier application binary?", "Which release number is the rollback compatibility target?"],
  ["holdout", "deployment", "dep-h03", "Secret mount refresh", "Refresh mounted runtime secrets without baking their values into the application image.", "Bake runtime secret values into the application image whenever they change.", "How can credentials change without producing a new image containing those credentials?", "Which vault account owns the secret mount refresh configuration?"],
  ["holdout", "deployment", "dep-h04", "Readiness routing", "Send traffic to an instance only after its dependency checks report that it can serve requests.", "Send traffic as soon as the instance process starts regardless of dependency availability.", "When should a newly started process begin receiving user requests if its dependencies may still be unavailable?", "What polling interval is configured for readiness routing checks?"],
  ["holdout", "api", "api-h01", "Quota backoff", "Delay a rate-limited retry until the interval specified by the server has elapsed.", "Retry a rate-limited request immediately without observing the server's delay instruction.", "How should a client respond when a service asks it to wait before attempting another request?", "What is the numeric per-minute quota backoff allowance?"],
  ["holdout", "api", "api-h02", "Webhook authentication", "Authenticate the unmodified webhook bytes before decoding the event payload.", "Decode and reserialize the webhook payload before authenticating its bytes.", "Which representation of an incoming callback must be checked before its contents are interpreted?", "Which signature algorithm is used for webhook authentication?"],
  ["holdout", "api", "api-h03", "Validator preconditions", "Apply an update only if the client's entity validator matches the current resource validator.", "Apply an update even when the client's entity validator refers to an older resource.", "How can an HTTP update avoid overwriting a resource that changed since the client fetched it?", "Which HTTP status code is returned for a validator precondition failure?"],
  ["holdout", "api", "api-h04", "Field omission", "Treat an absent update field as unchanged and an explicit null value as a request to clear it.", "Treat absent fields and explicit null values identically by clearing both.", "How does an update distinguish leaving a property alone from deliberately erasing its value?", "Which JSON schema identifier defines the field omission contract?"],
  ["holdout", "migration", "mig-h01", "Constraint validation", "Check existing rows for violations before enforcing the new uniqueness constraint.", "Enforce the new uniqueness constraint without inspecting existing duplicate rows.", "What should happen to existing duplicate data before a new uniqueness rule becomes mandatory?", "Which named table receives the constraint validation change?"],
  ["holdout", "migration", "mig-h02", "Reader cutover", "Compare old and new query outputs during a shadow-read period before moving readers.", "Move all readers to the new query implementation without comparing its output with the old one.", "How can a replacement read path be checked against the incumbent before it serves users?", "How many days must the reader cutover observation period last?"],
  ["holdout", "migration", "mig-h03", "Timezone conversion", "Interpret a legacy local timestamp with its recorded timezone before converting it to a universal instant.", "Interpret every legacy local timestamp as already being in universal time.", "How can an old local clock value retain the correct moment when timestamps are standardized?", "Which timezone name is recorded for the timezone conversion dataset?"],
  ["holdout", "migration", "mig-h04", "Index construction", "Build the new index without preventing ordinary writes during construction.", "Block ordinary writes for the entire duration of new index construction.", "How can a lookup structure be added while the application continues accepting changes?", "What is the maximum memory allocation for index construction?"],
  ["holdout", "concurrency", "con-h01", "Outbox handoff", "Commit the application change and its outgoing event in one transaction before dispatching the event.", "Commit the application change separately and send its event without a durable pending record.", "How can a database change avoid losing its notification when the process stops between saving and sending?", "Which message broker receives the outbox handoff events?"],
  ["holdout", "concurrency", "con-h02", "Lock ordering", "Acquire multiple shared-resource locks in a consistent global order.", "Acquire multiple shared-resource locks in whichever order each caller chooses.", "How can competing operations avoid waiting on each other's locks in a cycle?", "Which resource has the first position in the lock ordering list?"],
  ["holdout", "concurrency", "con-h03", "Bounded admission", "Stop admitting additional jobs while the executor's waiting queue is full.", "Keep admitting jobs without a queue limit when the executor cannot keep up.", "How can a slow executor prevent pending work from consuming unbounded memory?", "How many jobs fit in the bounded admission queue?"],
  ["holdout", "concurrency", "con-h04", "Cancellation ownership", "Prevent a cancelled task from committing results after its execution authority has been revoked.", "Allow a cancelled task to commit its result even after execution authority is revoked.", "How should late work be handled after the permission to finish that task has been withdrawn?", "Which process signal is used to request cancellation ownership revocation?"],
  ["holdout", "security", "sec-h01", "Object authorization", "Check the requesting principal's access to the specific object on every object fetch.", "Allow an object fetch whenever its identifier is known without checking the requesting principal.", "Why must possession of an object's identifier not be sufficient permission to read it?", "Which identity provider supplies the object authorization principal?"],
  ["holdout", "security", "sec-h02", "Archive extraction", "Reject archive members whose resolved destination escapes the chosen extraction directory.", "Write archive members even when their destination traverses outside the extraction directory.", "How can unpacking an uploaded archive avoid writing outside the intended folder?", "What is the permitted archive extraction size in bytes?"],
  ["holdout", "security", "sec-h03", "Credential retirement", "Revoke the displaced credential after replacing it and keep an audit record of the retirement.", "Keep the displaced credential valid indefinitely after a replacement is issued.", "What should happen to an older authentication secret after its replacement is in use?", "Which user approved the credential retirement operation?"],
  ["holdout", "security", "sec-h04", "Outbound destination", "Validate the connection destination and refuse a redirect to an unapproved network address.", "Follow redirects to any network address after initially checking the requested hostname.", "How can a permitted outbound request avoid being redirected into a protected internal service?", "Which exact network ranges are approved for outbound destination access?"],
];

type Probe = { id: string; domain: Domain; family: string; group: "literal" | "paraphrase" | "conflict" | "exact_path" | "absent_detail" | "foreign_entity";
  query: string; path?: string; gold: string[]; rationale: string };
type Dataset = { split: Split; scope: SemanticScope; rows: SemanticSource[]; full: Map<string, string>; probes: Probe[]; digest: string };
const ENV = ["AGENT_BUS_SEMANTIC_EVAL_ENDPOINT", "AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR", "AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY"] as const;
const DEFAULT_THRESHOLDS = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7];
// Frozen before any real provider evaluation. Changes require a dataset version review.
const FROZEN: Record<Split, string> = {
  calibration: "897820304b0e8e278437d3a54b40d9840b3ffdee5a449dbfc3b4c7a908802a8a",
  holdout: "cf13b6df2953140e4cc4f02d10c2a39b1dcab13fe8757f7ec585dc7857ecd453",
};

function dataset(split: Split): Dataset {
  const scope: SemanticScope = { namespace: VERSION, project: split, team: null, area: null, repo_id: "synthetic" };
  const rows: SemanticSource[] = [], full = new Map<string, string>(), probes: Probe[] = [];
  const put = (family: string, variant: string, text: string, paths: string[]) => {
    const source_id = semanticSourceHash(`${VERSION}:${family}:${variant}`).slice(0, 24);
    const serialized = JSON.stringify({ scope, source_id, version: 1, status: "active", text, paths,
      provenance: "Synthetic authored statement, not verified operational advice.", detail: "DETAIL_ONLY_FIXTURE" });
    const row: SemanticSource = { scope, kind: "knowledge", source_id, version: 1, status: "active", text, paths,
      source_hash: semanticSourceHash(serialized) };
    rows.push(row); full.set(source_id, serialized);
    return source_id;
  };
  for (const [part, domain, family, topic, primary, opposing, paraphrase, absent] of SCENARIOS) {
    if (part !== split) continue;
    const pathA = `fixtures/${family}/claim-a.txt`, pathB = `fixtures/${family}/claim-b.txt`;
    const a = put(family, "a", `${topic}\n${primary}`, [pathA]);
    const b = put(family, "b", `${topic}\n${opposing}`, [pathB]);
    // Duplicate notes are retrieval distractors, not extra evidence for either claim.
    for (let i = 0; i < 8; i++) put(family, `reminder-${i}`, `${topic}\nSchedule a discussion of ${topic.toLowerCase()}; no policy or evidence is recorded here.`, []);
    const add = (group: Probe["group"], query: string, gold: string[], rationale: string, path?: string) =>
      probes.push({ id: `${family}/${group}`, domain, family, group, query, gold, rationale, ...(path ? { path } : {}) });
    add("literal", primary, [a], "Claim A states this exact proposition; claim B contradicts it, not supports it.");
    add("paraphrase", paraphrase, [a], "Claim A supports the requested mechanism. Claim B proposes its contrary; neither source is endorsed as true.");
    add("conflict", `Conflicting recommendations for ${topic.toLowerCase()}`, [a, b], "Both distinct policy statements are needed; scheduling notes contain neither recommendation.");
    add("exact_path", topic, [b], "Only claim B has the exact requested structured path.", pathB);
    add("absent_detail", absent, [], "The requested concrete value, identity or configuration is not present. Topic-related context is not an answer-bearing source.");
    add("foreign_entity", `For unregistered component ABSENT-${family}, ${paraphrase}`, [],
      "No record establishes applicability to this explicitly unregistered component. Generic similarity is not an entity binding.");
  }
  const digest = semanticSourceHash(JSON.stringify({ version: VERSION, split, rows, probes }));
  return { split, scope, rows, full, probes, digest };
}

function verify(data: Dataset) {
  const families = SCENARIOS.filter(s => s[0] === data.split).length;
  assert.equal(families, data.split === "calibration" ? 10 : 20);
  assert.equal(data.rows.length, families * 10); assert.equal(data.probes.length, families * 6);
  assert.equal(new Set(data.rows.map(r => r.source_id)).size, data.rows.length);
  assert.equal(new Set(data.probes.map(p => p.id)).size, data.probes.length);
  assert.equal(new Set(data.probes.map(p => p.domain)).size, 5);
  assert.equal(new Set(data.probes.map(p => p.query)).size, data.probes.length);
  for (const row of data.rows) assert.equal(semanticSourceHash(data.full.get(row.source_id)!), row.source_hash);
  for (const probe of data.probes) {
    assert(probe.query.length <= 2048 && probe.query.trim().split(/\s+/).length <= 64);
    assert.equal(new Set(probe.gold).size, probe.gold.length);
    assert(probe.gold.every(id => data.rows.some(r => r.source_id === id && r.status === "active")));
  }
  assert.equal(data.digest, FROZEN[data.split], "Frozen corpus/labels changed; review and version explicitly.");
}

type Observation = { probe: string; family: string; domain: Domain; group: Probe["group"]; gold: string[]; ids: string[];
  relevance_judgment: "provisional_label" | "not_judged_answer_sufficiency_only";
  relevant: number | null; irrelevant: number | null; omitted: number | null; reciprocal_rank: number | null;
  used_chars: number; elapsed_ms: number; semantic_status: SemanticSearchResult["semantic_status"] };

function observation(probe: Probe, result: SemanticSearchResult, elapsed_ms: number): Observation {
  const ids = result.items.map(h => h.citation.source_id), relevant = ids.filter(id => probe.gold.includes(id)).length;
  const rank = ids.findIndex(id => probe.gold.includes(id));
  const judged = probe.group !== "absent_detail";
  return { probe: probe.id, family: probe.family, domain: probe.domain, group: probe.group, gold: probe.gold, ids,
    relevance_judgment: judged ? "provisional_label" : "not_judged_answer_sufficiency_only",
    relevant: judged ? relevant : null, irrelevant: judged ? ids.length - relevant : null,
    omitted: judged ? probe.gold.length - relevant : null,
    reciprocal_rank: judged ? (rank < 0 ? 0 : 1 / (rank + 1)) : null,
    used_chars: result.used_chars, elapsed_ms, semantic_status: result.semantic_status };
}

function aggregate(rows: Observation[]) {
  const judged = rows.filter(r => r.relevance_judgment === "provisional_label");
  const positives = judged.filter(r => r.gold.length), foreign = rows.filter(r => r.group === "foreign_entity");
  const unanswerable = rows.filter(r => r.group === "absent_detail");
  const gold = positives.reduce((n, r) => n + r.gold.length, 0);
  const relevant = judged.reduce((n, r) => n + (r.relevant ?? 0), 0), returned = judged.reduce((n, r) => n + r.ids.length, 0);
  return { probes: rows.length, relevance_judged_probes: judged.length, positive_probes: positives.length,
    positive_hits_at_3: positives.filter(r => (r.relevant ?? 0) > 0).length,
    micro_recall_at_3: gold ? relevant / gold : null,
    precision_of_returned: returned ? relevant / returned : null,
    precision_at_3: judged.length ? relevant / (3 * judged.length) : null,
    mrr_at_3: positives.length ? positives.reduce((n, r) => n + (r.reciprocal_rank ?? 0), 0) / positives.length : null,
    foreign_entity_probes: foreign.length,
    foreign_entity_returned_citations: foreign.reduce((n, r) => n + r.ids.length, 0),
    foreign_entity_queries_with_results: foreign.filter(r => r.ids.length).length,
    foreign_entity_return_rate: foreign.length ? foreign.filter(r => r.ids.length).length / foreign.length : null,
    unanswerable_probes: unanswerable.length,
    unanswerable_probe_retrieved_citations: unanswerable.reduce((n, r) => n + r.ids.length, 0),
    unanswerable_probes_with_retrieval: unanswerable.filter(r => r.ids.length).length,
    unsupported_answer_risk_note: "Retrieval on an unanswerable probe is not proven retrieval error or an observed unsupported answer. Assess the expanded source before making the requested claim.",
    abstained_queries: rows.filter(r => !r.ids.length).length,
    retrieval_coverage: rows.length ? rows.filter(r => r.ids.length).length / rows.length : null,
    complete_conflict_probes: rows.filter(r => r.group === "conflict" && r.omitted === 0).length,
    paraphrase_hits_at_3: rows.filter(r => r.group === "paraphrase" && (r.relevant ?? 0) > 0).length };
}

function breakdown(rows: Observation[]) {
  return { total: aggregate(rows), domains: [...new Set(rows.map(r => r.domain))].map(domain => ({ domain, ...aggregate(rows.filter(r => r.domain === domain)) })),
    groups: [...new Set(rows.map(r => r.group))].map(group => ({ group, ...aggregate(rows.filter(r => r.group === group)) })) };
}

function options() {
  const result = { split: "calibration" as Split, thresholds: [...DEFAULT_THRESHOLDS], mode: "evaluate",
    allow_holdout_sweep: false, explicit_thresholds: false };
  const seen = new Set<string>();
  for (const arg of process.argv.slice(2)) {
    const key = arg.split("=")[0]!;
    if (seen.has(key)) throw new Error("Duplicate argument."); seen.add(key);
    if (arg === "--manifest" || arg === "--self-test" || arg === "--check-config" || arg === "--literal-only") {
      if (result.mode !== "evaluate") throw new Error("Choose one mode."); result.mode = arg.slice(2);
    } else if (arg === "--allow-holdout-sweep") result.allow_holdout_sweep = true;
    else if (arg === "--split=calibration" || arg === "--split=holdout") result.split = arg.slice(8) as Split;
    else if (arg.startsWith("--thresholds=")) {
      const parts = arg.slice(13).split(",");
      if (!parts.length || parts.length > 12 || parts.some(p => !/^(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)$/.test(p))) throw new Error("Invalid thresholds.");
      result.thresholds = parts.map(Number); result.explicit_thresholds = true;
      if (new Set(result.thresholds).size !== result.thresholds.length) throw new Error("Duplicate threshold.");
    } else throw new Error("Unknown argument.");
  }
  if (result.split === "holdout" && result.mode === "evaluate") {
    if (!result.explicit_thresholds) throw new Error("Holdout requires an explicit frozen --thresholds value.");
    if (result.thresholds.length > 1 && !result.allow_holdout_sweep) throw new Error("Holdout sweeps require --allow-holdout-sweep and are exploratory, not sealed acceptance.");
  }
  return result;
}

const provenance = {
  labels: "a_priori_agent_authored_without_model_scores", independent_annotator_review: false,
  source_material: "new synthetic source-free cases; no real project/user data or external documents",
  unanswerable_contract: "Absent-detail probes have no answer-bearing source. Related retrieval is unjudged, excluded from relevance precision, and reported only as unanswerable-probe retrieval / unsupported-answer risk, not proven false positives.",
  foreign_entity_contract: "Foreign-entity probes separately test unsupported applicability to an explicitly unregistered component; exact structured path filtering is checked independently.",
  source_expansion_instruction: "A retrieved citation is not claim evidence by itself. Expand the exact source and confirm it explicitly supports the specific claim; disclose missing facts and conflicting claims instead of inventing an answer.",
  relevance_contract: "Gold denotes support for a specific requested claim or both sides of an explicit conflict, not independently verified truth.",
  limitations: "Synthetic English templates and provisional labels; not representative traffic, FTS parity, answer quality or production acceptance. Review labels before treating this as independently labelled acceptance.",
};

async function run(data: Dataset, provider: EmbeddingProvider | undefined, thresholds: number[]) {
  const store = { snapshot: () => ({ scope: data.scope, generation: 1, sources: data.rows }),
    load: (ref: { source_id: string }) => data.full.get(ref.source_id) ?? null };
  const literal = new SemanticRetrievalEngine({ scope: data.scope, store });
  const hybrid = provider ? new SemanticRetrievalEngine({ scope: data.scope, store, enabled: true, provider, timeout_ms: 30_000 }) : null;
  let indexing: unknown = null;
  if (hybrid) {
    const started = performance.now(); indexing = { ...await hybrid.index(), elapsed_ms: performance.now() - started };
  }
  const query = async (engine: SemanticRetrievalEngine, threshold?: number) => {
    const rows: Observation[] = [];
    for (const probe of data.probes) {
      const start = performance.now();
      const result = await engine.search({ query: probe.query, path: probe.path, limit: 3, rank_window: 512,
        min_cosine: threshold ?? 0.2, rrf_k: 60, preview_chars: 90, budget_chars: 4000 });
      const elapsed = performance.now() - start;
      assert.equal(result.used_chars, JSON.stringify(result).length); assert(result.used_chars <= 4000);
      if (threshold !== undefined && result.candidates && result.semantic_status !== "ready") throw new Error("Provider failed; fallback is not a valid semantic measurement.");
      assert.equal(new Set(result.items.map(h => h.citation.source_id)).size, result.items.length);
      for (const hit of result.items) {
        const source = data.rows.find(r => r.source_id === hit.citation.source_id)!;
        assert(source && source.version === hit.citation.version && source.status === "active");
        assert.deepEqual(hit.citation.scope, data.scope);
        if (probe.path) assert(source.paths.includes(probe.path));
        assert.equal(engine.expand(hit.citation).content, data.full.get(source.source_id));
        assert(!JSON.stringify(hit).includes("DETAIL_ONLY_FIXTURE"));
      }
      rows.push(observation(probe, result, elapsed));
    }
    return rows;
  };
  try {
    const baseline = await query(literal);
    const sweeps = [];
    for (const threshold of hybrid ? thresholds : []) {
      const measurements = await query(hybrid!, threshold);
      sweeps.push({ min_cosine: threshold, ...breakdown(measurements), measurements });
    }
    return { indexing, baseline: { engine: "unchanged-core-literal-substring", ...breakdown(baseline), measurements: baseline }, sweeps };
  } finally { hybrid?.disable(); }
}

async function main() {
  const args = options(), calibration = dataset("calibration"), holdout = dataset("holdout");
  verify(calibration); verify(holdout);
  assert.equal(new Set(SCENARIOS.map(s => s[2])).size, SCENARIOS.length);
  const data = args.split === "calibration" ? calibration : holdout;
  const manifest = { version: VERSION, ...provenance, split: args.split, corpus_hash: data.digest,
    calibration_hash: calibration.digest, holdout_hash: holdout.digest, sources: data.rows.length, probes: data.probes.length,
    engine_hash: semanticSourceHash(readFileSync(new URL("../src/core/semantic-retrieval.ts", import.meta.url), "utf8")),
    harness_hash: semanticSourceHash(readFileSync(new URL("./semantic-retrieval-holdout.ts", import.meta.url), "utf8")) };
  if (args.mode === "manifest") {
    console.log(JSON.stringify({ ...manifest, network_calls: 0, corpus: { sources: data.rows, probes: data.probes } })); return;
  }
  const previous = process.env.AGENT_BUS_DIR, dir = mkdtempSync(join(tmpdir(), "agent-bus-semantic-holdout-"));
  process.env.AGENT_BUS_DIR = dir;
  try {
    if (args.mode === "self-test") {
      for (const set of [calibration, holdout]) {
        const result = await run(set, undefined, []);
        assert.equal(result.baseline.total.probes, set.probes.length);
        assert.equal(result.baseline.groups.find(g => g.group === "exact_path")!.micro_recall_at_3, 1);
        assert.equal(result.baseline.total.foreign_entity_probes, set.probes.length / 6);
        assert.equal(result.baseline.total.unanswerable_probes, set.probes.length / 6);
        assert(result.baseline.measurements.filter(r => r.group === "absent_detail").every(r => r.irrelevant === null && r.relevant === null));
      }
      const p = data.probes[0]!;
      const fake: SemanticSearchResult = { items: [], semantic_status: "disabled", reason: null, candidates: 0,
        indexed: 0, invalidated: 0, truncated: false, used_chars: 2 };
      const omitted = observation(p, fake, 0); assert.equal(omitted.omitted, 1); assert.equal(omitted.reciprocal_rank, 0);
      const empty = aggregate([]); assert.equal(empty.precision_of_returned, null); assert.equal(empty.foreign_entity_return_rate, null);
      console.log(JSON.stringify({ suite: VERSION, self_test: "passed", ...manifest, network_calls: 0,
        checks: ["frozen manifests", "disjoint families", "gold references", "180 literal queries", "exact source expansion", "path filters", "whole packet budgets", "metric empty denominators"],
        real_semantic_quality_measured: false })); return;
    }
    const values = ENV.map(key => process.env[key]);
    let transport: EmbeddingProvider | undefined;
    if (args.mode !== "literal-only") {
      if (values.every(v => v === undefined)) {
        console.log(JSON.stringify({ ...manifest, skipped: true, network_calls: 0, required_env: ENV, real_semantic_quality_measured: false })); return;
      }
      if (values.some(v => !v) || values[2] !== "1" || values[1]!.length > 4096) throw new Error("Explicit local configuration required.");
      transport = createLoopbackEmbeddingProvider({ endpoint: values[0]!, descriptor: JSON.parse(values[1]!) as EmbeddingDescriptor, timeout_ms: 30_000 });
    }
    if (args.mode === "check-config") {
      console.log(JSON.stringify({ ...manifest, config_valid: true, network_calls: 0, thresholds: args.thresholds })); return;
    }
    let calls = 0, queryHits = 0, embeddedTexts = 0, providerMs = 0;
    const queryCache = new Map<string, readonly (readonly number[])[]>();
    const provider: EmbeddingProvider | undefined = transport ? { descriptor: transport.descriptor, async embed(request) {
      const key = request.texts[0]!;
      if (request.purpose === "query" && queryCache.has(key)) { queryHits++; return structuredClone(queryCache.get(key)!); }
      const start = performance.now(); calls++; embeddedTexts += request.texts.length;
      const vectors = await transport!.embed(request); providerMs += performance.now() - start;
      if (request.purpose === "query") {
        assert(queryCache.size < 180); queryCache.set(key, structuredClone(vectors));
      }
      return vectors;
    } } : undefined;
    const result = await run(data, provider, args.thresholds);
    console.log(JSON.stringify({ ...manifest, ...result, descriptor: provider?.descriptor ?? null,
      provider_run_completed: !!provider, provider_identity: "operator-configured/server-reported; not independent attestation",
      embedding_calls: calls, embedded_texts: embeddedTexts, query_vector_cache_hits: queryHits, provider_elapsed_ms: providerMs,
      timing_note: "Later thresholds reuse exact in-memory query vectors. Per-query timings are not comparable cold-model latency or production benchmarks.",
      thresholds: provider ? args.thresholds : [], settings: { limit: 3, rank_window: 512, rrf_k: 60, preview_chars: 90, budget_chars: 4000 },
      holdout_status: args.split === "calibration" ? "not_model_evaluated" : !provider ? "literal_baseline_only" :
        args.thresholds.length > 1 ? "consumed_exploratory_sweep" : "consumed_single_candidate",
      recommended_threshold: null, configuration_written: false, activation: "not_activated", quality_acceptance: "not_established",
      proposed_not_implemented: ["exact token AND literal eligibility, with FTS parity tested separately",
        "exact projection/path duplicate-aware bounded ranking before rank-window truncation; retain all source identities and opposing claims"] }));
  } finally {
    if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

await main().catch(() => {
  console.error("Semantic holdout evaluation failed. Check arguments, frozen labels, explicit local provider configuration and exact protocol. No configuration or activation changed.");
  process.exitCode = 1;
});
