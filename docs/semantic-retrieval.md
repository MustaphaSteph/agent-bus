# Optional semantic retrieval core

Status: implemented in the source checkout with Local database, MCP and CLI
adapters; **disabled by default**. No default model, automatic download, provider
installation, persistent vector storage or release is included. Simulated
vectors prove engine behavior only, not real semantic quality.

## Local opt-in

The operator may set `AGENT_BUS_EMBEDDING_CONFIG` to an absolute, non-symlink JSON
file owned by the current OS user with mode `0600`. It is read on each operation;
malformed/shared files and changed consent fail closed. The endpoint must be a
literal loopback HTTP origin with an explicit port, such as
`http://127.0.0.1:9109`. There is no DNS, proxy, redirect or external URL support.
The operator must start a compatible service separately and trust the local
process serving that port. Descriptor matching is not model attestation.

The file requires `version: 1`, `allow_summary_embeddings: true`,
`projection: "knowledge-title-summary-v1"`, `endpoint`, an exact `descriptor`
(provider/model/revision/dimensions/representation), and `scopes`. Each scope is
`{project, team, repo_id, key_prefix?}`; team/repo must explicitly be a string or
null. Prefix consent is exact, not inherited by broader or narrower partitions.
Optional `timeout_ms` is bounded to 1..30000. Do not put credentials in this file.
No tool accepts a provider URL or changes this operator consent.

Call `knowledge_recall` with that exact scope and a query. Set
`refresh_index: true` to explicitly embed current **titles and summaries only**;
full bodies, evidence and assessments are not sent to the service. Subsequent
queries use cached vectors, invalidating changed/archived source revisions.
Without consent, recall uses its literal summary leg and reports `disabled`.
This is not the existing FTS search: use `knowledge_search` for full text and
pagination. More than 512 current entries or an oversized source partition
requires a narrower `key_prefix`; results never pretend a partial partition is
the full corpus. Scores do not verify facts or approve plans.

Use `knowledge_recall_expand` with the returned citation and same scope/prefix
to read an exact current source. Obsolete or foreign citations reject. The CLI
equivalents accept JSON arguments:

```sh
agent-bus knowledge recall --file recall.json
agent-bus knowledge recall-expand --file citation.json
```

CLI processes do not share a vector cache; use `refresh_index: true` for a new
process that needs semantic ranking. MCP caches are bounded to four partitions,
evicted after five minutes of idle time on the next operation, never persisted,
and cleared on the next consent-change check. Memory reclamation is not secure
erasure. In-flight operations recheck consent and source identity before returning.
Tests use temporary bus and consent files and a loopback fixture, never user settings.

### Local UI

Run `agent-bus ui` and open **Knowledge recall** in the navigation, or
[the default Local recall address](http://127.0.0.1:8787/semantic). Use the UI's
actual host/port if changed. Navigation and editing fields do not contact an
embedding provider. Search is an explicit same-origin POST. Team and repository
selectors distinguish exact named values from unteamed/unbound; the key selector
distinguishes a literal prefix from all keys in that exact scope.

The unchecked **Refresh semantic index** option sends `refresh_index: true` only
with an explicit Search submission; it requires existing operator consent and a
separately running compatible service. The UI never creates or changes the
consent file, provider, model or scope grants. Without consent, ordinary Search
reports **Disabled** and returns literal results. An unindexed or failed provider
reports **Unavailable**; an indexed successful query reports **Ready**.

Previews and response/source character budgets are bounded. **Expand source**
POSTs the unchanged full citation and original exact scope. Changed/foreign
citations fail instead of substituting another source. Source text is untrusted,
escaped data, not instructions or proof of a claim. Editing scope, query or bounds
clears results and discards late successes and errors from earlier requests.

## Design and research

### Measured diagnostic (27 November 2026)

An isolated CPU run used `sentence-transformers/all-MiniLM-L6-v2` revision
`c9745ed1d9f207416be6d2e6f8de32d1f16199bf`, ONNX SHA-256
`6fd5d72fe4589f189f8ebc006442dbb529bb7ce38f8082112682524616046452`,
ONNX Runtime 1.23.2 and tokenizers 0.22.1. The fixture checked artifact hashes,
loaded verified bytes, rejected tokenizer truncation and served only loopback.
No user project, credentials or paid model was used.

On the small synthetic corpus, positive top-three hits increased from 6 to 10,
paraphrase hits from 0 to 2, and MRR from 0.5 to 0.833. Negative-query false
positives also increased from 3 to 6; the broad contradictory-claims query still
missed both relevant claims among many duplicates. The comparator was this
core's literal summary leg, **not existing SQLite FTS**. This is not an
independently labeled holdout or a production quality result. The diagnostic
gate is `hold_quality_gaps`: keep the feature opt-in and require representative
negative-query calibration and duplicate/conflict retrieval evaluation before
recommending it broadly. Do not interpret similar old-path results as rename
evidence; only an explicit current path filter enforces that boundary.

A later reserved synthetic holdout (200 sources, 120 probes) ran once at the
unchanged 0.2 threshold. Paraphrase hits improved from 5 to 16, but positive
top-three hits fell from 60 to 58, micro recall from 0.63 to 0.58, and complete
conflict retrieval from 3 to 0. Both comparators returned citations for all
20 foreign-entity probes. These agent-authored labels have not had independent
annotation review; the comparator remains the literal leg, not SQLite FTS.
No threshold was selected and no configuration was activated. The holdout is
now consumed; improvements need a new independently reviewed acceptance set.

The [existing gap benchmark](retrieval-semantic-gap.md) records word-disjoint
paraphrase misses, current/old path distinctions, contradictory claims and
assessment-only vocabulary. This core consumes genuine numerical embeddings;
there is no synonym table or keyword-to-vector algorithm in production code.
Its literal leg counts distinct case-insensitive whitespace terms present as
substrings of the approved projection. This is deliberately not the existing
SQLite FTS ranking, BM25, or a replacement for current default search.

Each leg ranks independently; cosine scores are not added to lexical scores.
Equal-weight RRF adds `1 / (k + rank)` for every participating leg, using
one-based ranks, default `k=60`, and a bounded per-leg rank window. This follows
the [official Elastic RRF formula](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion).
Ties use source kind/ID code-unit ordering, not locale or insertion order.
Cosine is an exact scan over the bounded cached vectors, not approximate nearest
neighbors. A configurable cosine floor defaults to 0.35, calibrated on a labelled
agent-memory benchmark ([memory-search-evaluation.md](memory-search-evaluation.md)).
It is a relevance cutoff for that model, **not a truth threshold**.

## Integration contract

`src/core/semantic-retrieval.ts` exports:

- `SemanticRetrievalEngine({scope, store, enabled?, provider?, timeout_ms?})`.
  Omitted/false `enabled` gives offline literal search with zero provider calls.
  True requires an injected provider; there is no automatic discovery/fallback.
- `index(signal?)`: explicitly embeds missing active projections, reuses exact
  matches, prunes stale entries, and atomically commits all new batches only
  after successful validation. Returns indexed/embedded/invalidated counts.
- `search({query, path?, kind?, limit?, rank_window?, min_cosine?, rrf_k?,
  preview_chars?, budget_chars?, signal?})`: literal plus optional vector RRF.
  Never indexes documents implicitly. Returns exact citations, bounded previews,
  component ranks/cosine/RRF, counts, truncation and semantic availability.
- `expand(citation, budget_chars?)`: returns the complete exact serialized
  source only after current-scope/version/hash validation; never truncates it.
- `clear()`: discards vectors and fences pending operations. `disable()` also
  permanently disables embedding calls for that instance; re-enable requires
  a new explicitly configured instance.
- `semanticSourceHash(serializedSource)`: SHA-256 of exact UTF-8 source bytes;
  use a deterministic canonical serialization in the integration adapter.

### Source adapter

Each instance is bound to exactly one `{namespace, project, team, area, repo_id}`.
Namespace must identify the database/workspace and authorized view. Nullable
filters must be explicit `null`; omitted values, `*`, or foreign records are
rejected. This is stricter than existing knowledge APIs where omitted repo can
mean all repositories. Do not pass that broader interpretation through here.

`store.snapshot()` is synchronous and returns a **fresh authorized** complete
candidate partition: `{scope, generation, sources}`. Generation is a monotonic
safe integer for content, authorization, status and membership changes; repeated
generations must have identical canonical manifests. Lower generations or changed
content without a generation change fail closed. Snapshot callbacks must not
return old caches, perform unbounded scans, or silently truncate at 512 records.
For bigger corpora, design explicit bounded partitions and coverage reporting;
this module does not claim global ranking, exhaustive search, or pagination.

Each source supplies:

```ts
{
  scope, kind: "knowledge" | "message" | "decision",
  source_id, version, status: "active" | "archived" | "deleted",
  source_hash, text, paths
}
```

There must be at most one current revision for each kind/ID. The caller resolves
knowledge key/version and immutable message/decision IDs into this identity.
Full-source hash must cover canonical content **and retrieval-affecting metadata**,
including evidence, scope, status, revision and paths. `text` is an explicit
approved/redacted embedding and preview projection. No full-body fallback exists.
The engine separately hashes exact projection text and canonical sorted paths.
Changing version, full-source hash, text, paths or active status invalidates the
vector. Omitted/deleted/moved sources are removed on the next fresh snapshot;
call `clear()` immediately on consent or authorization revocation. No background
watcher exists. Do not supply both superseded and current revisions as candidates.

`store.load(citation)` synchronously reauthorizes and returns the exact serialized
full record, or null. `expand` compares the current manifest before and after
the load and verifies the returned bytes against `source_hash`. A stale citation
does not silently expand to a newer record; historical retrieval remains a
separate existing domain operation. Load failure or changed content fails closed.
The parent must also enforce existing authorization on every detail/API call;
hashes and a caller-provided namespace are not an access-control boundary.

The store controls freshness. No in-memory engine can independently detect a
store that replays a previously authorized snapshot or lies about a source hash.
Construct snapshots transactionally and advance generation on auth changes.

### Embedding adapter

Inject `EmbeddingProvider` with descriptor
`{provider, model, revision, dimensions, representation}` and asynchronous
`embed({purpose: "document" | "query", texts, signal})`. Return exactly one dense
numeric vector per input, in input order. Inputs are the exact approved strings;
the core does not tokenize, prefix, truncate or silently repair vectors.

Pin actual model artifact/revision, dimensionality, tokenizer/pooling, query and
document prefixes, redaction policy and representation version. Descriptor
changes invalidate the entire cache and require a new instance. The descriptor
is a provider assertion, not remote model attestation. The provider must reject
truncation and verify its own model binding. The core validates count, dimensions,
finite bounded components and nonzero norm, then copies and normalizes vectors
using a scaled norm to avoid underflow. Sparse arrays are invalid.

New vectors commit atomically; source/auth changes after an awaited batch or
query reject the operation. A shared operation deadline applies across index
batches. Timeout aborts the supplied signal. At most one provider call can be
outstanding per engine; a provider ignoring abort keeps its busy slot until it
settles, preventing runaway retries. Synchronous blocking or a malicious injected
provider cannot be sandboxed here; adapters must implement transport cancellation
and limits. Concurrent query work can fall back to literal with `provider_busy`.

Timeout/provider/malformed-query-vector failures preserve literal results with
`semantic_status="unavailable"` and a static error code, after rechecking the
current snapshot. Cancellation and source/auth failures do **not** fall back.
`partial` means only some candidates have valid vectors; `ready` describes cache
coverage, not relevance or factual verification. No source is marked true, merged,
or discarded because another source contradicts it. Assessments are not copied
to new versions or injected into embedding text automatically.

## Bounds and privacy

| Resource | Hard bound / default |
| --- | --- |
| Current sources per engine/partition | 512 |
| Dimensions | 1..4096 |
| Absolute vector component | <= 1,000,000, finite; nonzero vector |
| Projection text | 8,192 UTF-16 code units per source; 1,048,576 total |
| Query | 2,048 code units; 64 distinct whitespace terms |
| Embedding batch | 32 strings and 65,536 code units |
| Paths | 32 per source; 512 code units each; exact comparisons |
| Timeout | 1..30,000 ms; default 5,000 ms |
| Rank window / result limit | <=512 per leg / <=100; defaults 64 / 10 |
| Preview | 0..1,000 code units; default 160 |
| Entire serialized result/expansion | 512..131,072 code units; default 8,000 / 16,000 |
| Full source input to expansion/hash | <=1,048,576 code units |

Packet budgets include JSON escaping, citation metadata, envelope fields and
`used_chars` itself. UTF-16 units are not bytes or model tokens. Add transport byte
and tokenizer limits in adapters. Search returns a ranked prefix, with `truncated`
when either rank windows, result count or packet budget omit hits. If the first
hit does not fit, the result is empty/truncated; retry with a larger budget.
Expansion refuses oversize output rather than inventing a truncated source.

Cache entries retain only normalized vectors, source identities and hashes,
not source text, queries, canonical records, endpoint configuration, credentials
or raw provider errors. Source callbacks/provider calls necessarily see approved
plaintext in process memory. Inputs and metadata must be sanitized by the caller;
this module is not a secret detector. Embeddings and hashes can still leak
information and are not encryption. Do not persist/log them without a separate
privacy/retention design. `clear()` removes references, not cryptographic memory
erasure. There is no persistence/export API in this change.

## Verification and activation gate

Run without changing package scripts:

```sh
./node_modules/.bin/tsx test/semantic-retrieval.ts
./node_modules/.bin/tsx test/embedding-provider.ts
./node_modules/.bin/tsx test/semantic-retrieval-model-eval.ts
./node_modules/.bin/tsc --noEmit --strict --noUncheckedIndexedAccess --target ES2022 --module ESNext --moduleResolution Bundler --esModuleInterop --skipLibCheck test/semantic-retrieval.ts test/embedding-provider.ts test/semantic-retrieval-model-eval.ts
npm run typecheck
```

The fixture uses temporary `AGENT_BUS_DIR`, restores it in `finally`, and never
opens a real bus or changes clients. Twenty test groups cover strict bounds,
disabled operation, partial indexing, exact scoping, current/historical revision
exclusion, hashes, paths, atomic batches, provider identity, cancellation, timeout,
secret-safe errors, contradiction preservation and serialized budgets.

Its explicit geometry is query `[1,0,0]`, documents `[3,4,0]` and `[4,3,0]`:
cosines are 0.6 and 0.8. A document at literal rank one and semantic rank two
scores `1/61 + 1/62`; a semantic-only rank-one document scores `1/61`.
These vectors deliberately do not assert linguistic correctness. Do not report
their successful paraphrase-shaped query as real semantic quality evidence.

Before index activation, run an explicitly configured local model evaluation
against the unchanged gap labels and an independently labelled holdout. Compare
literal versus hybrid top-k recall, precision, MRR, negative false positives,
both sides of conflicts, and version/source-expansion correctness. Record exact
model digest, representation, dimensions, corpus/engine hashes, context budget,
latency, vector storage estimate and embedding/request counts. Do not tune the
cosine threshold on holdout labels. A tiny synthetic corpus is a diagnostic, not
a sufficient launch gate; integrated domain authorization and 1k/10k scale
partition/coverage tests remain required. Never silently turn the index on.

## Explicit loopback HTTP adapter

`src/core/embedding-provider.ts` implements
`createLoopbackEmbeddingProvider({endpoint, descriptor, timeout_ms?,
max_request_bytes?, max_response_bytes?})`, returning an `EmbeddingProvider`.
Construction only validates and freezes configuration. There are no environment
reads, endpoint probes, model launches, downloads, retries or sockets on import
or construction. Only an explicit `embed` call sends data. Public bus, operator
configuration and authorization remain the parent integration's responsibility.

Endpoint must be an origin with explicit nonzero port, exactly
`http://127.0.0.1:PORT` or `http://[::1]:PORT`, optionally a single trailing slash.
DNS names (including localhost), alternate numeric forms, other IPs, credentials,
paths, fragments and queries are rejected. Native HTTP uses a new direct
connection, no proxy configuration, and validates the connected peer. Redirects
and non-200 statuses fail without following or echoing response bodies.

### Wire protocol

This is a **custom versioned protocol**, not a claim of native Ollama/OpenAI API
compatibility. A local embedding service or trusted local wrapper must implement
the fixed `POST /v1/agent-bus/embeddings` path with JSON:

```json
{
  "protocol": "agent-bus-embeddings-v1",
  "descriptor": {
    "provider": "operator-approved-local-service",
    "model": "installed-model-id",
    "revision": "exact-weight-artifact-digest",
    "dimensions": 384,
    "representation": "redaction-tokenizer-pooling-query-document-prefix-version"
  },
  "purpose": "query",
  "texts": ["sound starvation"]
}
```

Successful response has exactly `protocol`, `descriptor`, and `embeddings`:

```ts
{
  protocol: "agent-bus-embeddings-v1",
  descriptor: actualPinnedServerDescriptor,
  embeddings: [/* one numeric vector per input, in order */]
}
```

The service must check its **actual loaded** model/representation against the
request and return its own actual descriptor; blindly echoing a client descriptor
is not identity validation. Every response must exactly match all five descriptor
fields, not just model name/dimensions. Descriptor fields are fixed at construction
and must match even after a prior successful request. Vector count, dimensions,
finite components and norms are validated by the core, not duplicated in HTTP.
The service must never truncate silently, pull models, accept arbitrary paths as
models, or proxy to remote inference. Operator consent must include both document
projections and query text. Endpoint binding does not prove server-side locality
or constitute cryptographic model attestation.

Defaults: 5-second wall timeout (max 30 seconds), 1 MiB request cap (hard max),
4 MiB response cap (configurable 128 bytes..8 MiB), 8 KiB HTTP header cap and
one outstanding request per provider instance. Request text count/size is bounded
before serialization; UTF-8 body byte limits are separate from core character
budgets. Only JSON with absent/identity content encoding is accepted. Responses
are bounded while streaming, including when Content-Length is absent; a declared
oversize response is rejected before buffering. Abort and timeout destroy the
request, including slow/dripping responses. Static `EmbeddingProviderError.code`
values expose no raw network errors or response content. The engine maps adapter
failures to its static availability result, retaining literal search where safe.

Thirteen adapter test groups use **explicitly configured disposable loopback
HTTP fixtures**, not a model. They cover IPv4/IPv6, SSRF input rejection, descriptor
changes, redirect refusal, size/time bounds, cancellation/concurrency, proxy
environment isolation, engine validation/expansion, and model-evaluator no-network
configuration checks. These are transport and engine tests, not quality proof.

## Explicit model evaluation

### Retrieval relevance versus answer support

Retrieval is not evidence for a particular claim by itself. Expand the exact
versioned source, then check that it explicitly supports the requested claim.
A topically relevant policy may omit the specific timeout, identity, date or
numeric value asked for. Returning that policy is not necessarily a retrieval
false positive; presenting the missing fact as established would be unsupported.
Missing details and opposing claims must remain explicit in the resulting answer.

The separate `test/semantic-retrieval-holdout.ts` harness reports absent-detail
cases as **unanswerable-probe retrieval / unsupported-answer risk**. Their
retrieval relevance is unjudged and they are excluded from retrieval precision;
these counts do not establish actual unsupported answers or false positives.
Foreign-entity applicability probes and exact structured path checks remain
separate. The a priori synthetic labels still require independent annotator
review. No gate requires zero topically related results solely because a specific
fact is absent, and no threshold or configuration is changed automatically.

`test/semantic-retrieval-model-eval.ts` exits successfully with `skipped:true` and
zero network calls when all three variables below are absent. Partial/invalid
configuration fails before contacting an endpoint:

- `AGENT_BUS_SEMANTIC_EVAL_ENDPOINT`: explicitly approved loopback origin.
- `AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR`: JSON object with all five exact pinned
  descriptor fields above; no implicit/default model or representation.
- `AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY=1`: owner affirmation that the configured
  service performs local inference with installed weights and denied remote
  egress. This is not automatic proof of the service's behavior.

Run `tsx test/semantic-retrieval-model-eval.ts --check-config` to validate syntax
only, with zero network calls, before the same command without `--check-config`.
The evaluator does not create a server, locate weights, start a model, install
packages or download anything. A tokenizer-only cache is not usable model weights.
Do not point it directly at native Ollama; the custom protocol requires an
explicitly reviewed local service/wrapper. No actual model run is recorded in
this change; model quality and activation remain pending.

With explicit configuration the evaluator runs the 15 knowledge probe labels
from the gap benchmark (including three paraphrases, rename/path distinctions,
two conflict probes, assessment vocabulary, archived and superseded negatives).
It uses 68 repeated reminder distractors and exact-source expansion. Assessment
text is deliberately not added to projections; implicit renames are not invented.
It uses the **core's literal-only comparator**, not existing FTS/history APIs.
The corpus/projections and ranking differ from that baseline; aggregate scores
must not be presented as a head-to-head improvement over production search.

Output includes per-probe IDs, precision/recall/MRR@3, false positives, both-side
conflict coverage, model descriptor, corpus/probe/engine hashes, Node version,
latency, embedding call/input counts, vector payload size estimate and whole
packet budget checks. Partial/failed semantic calls fail the evaluation instead
of counting literal fallback as model success. Model identity is explicitly
operator-configured/server-reported, not independently attested.

The preregistered diagnostic gate requires increased micro recall@3 over the
core literal comparator, all three paraphrase hits, both conflicts fully present,
and no increase in negative false positives. `min_cosine=0.2`, RRF k=60 and
rank window=512 are fixed for this diagnostic. Even a pass reports
`pass_requires_product_baseline_and_holdout`, **never activation approval**.
Activation always remains `not_activated`; independent holdout, existing-domain
baseline comparison, scale, privacy and authorized operator enablement are still
required. This script measures top-k only, not exhaustive recall or answer truth.

## Separate local service proposal

A usable candidate is an **operator-configured, installed local-only Ollama
embedding model** with `POST /api/embed`, text arrays, and `truncate:false`.
The [official API](https://docs.ollama.com/api/embed) documents these fields;
the [installed-model listing](https://docs.ollama.com/api/tags) exposes model
digests. Neither a model name nor a loopback address proves the server itself
will not use a remote service. Require owner-confirmed local inference and
server-side egress denial, pinned artifact digest and representation, plus
explicit consent for the selected data. Do not call pull/create or download.

Remaining service/product integration requirements:

1. Owner-only configuration; no URL/model/credential supplied by retrieved
   content, agents, tools or arbitrary request parameters. Disabled by default.
2. Initially permit only canonical `http://127.0.0.1:PORT` or
   `http://[::1]:PORT`, explicit port, fixed API paths. Reject hostnames,
   alternate numeric spellings, userinfo, paths, query strings and fragments.
   Use a direct literal-IP connection with no proxy or DNS lookup. A broader
   LAN/HTTPS policy needs separate review, not automatic fallback.
3. No redirects, retries, proxy environment, DNS rebinding, metadata/link-local,
   arbitrary private-network destinations or user-controlled HTTP headers.
   Bound request/response bytes, wall time, connection concurrency and errors;
   reject compressed/unexpected payloads. Confirm the connected peer address.
4. Check installed model digest before and after embedding and match response
   model/count/dimensions. A mutable server remains a trusted component; checks
   are not cryptographic execution attestation. Never auto-pull a missing model.
5. No raw query/body/response/credential logs; no secret-bearing URLs. Reject
   truncation, honor AbortSignal, preserve literal availability, and test local
   fake-server redirects, slow/dripping/oversize replies and model swaps before
   adopting an adapter in product code.

The allowlist, redirect and connection-time destination requirements are based
on the [OWASP SSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).
The HTTP adapter above implements the restricted transport, not the local model
service or operator configuration. The model-evaluation harness is experimental
test infrastructure only. No hosted code, external default or publication is added.
