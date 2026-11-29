# Deterministic retrieval: semantic measurement gap

This is an optional, synthetic Local benchmark, not semantic retrieval support.
It adds no index, vector/provider dependency, model call, runtime behavior, or
package script. All writes use a fresh temporary `AGENT_BUS_DIR`; the database
is closed, the previous environment value restored, and the directory removed
in `finally`. It does not read a real bus, change client settings, inspect Git
renames, fetch evidence, or execute the tests named by synthetic evidence refs.

## Run

From the Local checkout with its existing dependencies installed:

```sh
./node_modules/.bin/tsx test/retrieval-semantic-gap.ts
```

Recommended optional package script, **not added to the manifest**:

```json
"test:retrieval:semantic-gap": "tsx test/retrieval-semantic-gap.ts"
```

The command emits one JSON record containing per-probe gold citations, relevant,
irrelevant and omitted counts, first relevant rank, page counts, empty
continuations, aggregate scores, and checked invariants. It exits nonzero on a
baseline or safety assertion failure. Expected omissions are deliberately
asserted observations of the current implementation, not requirements that
future retrieval must miss. Investigate changed results before updating labels
or this report; a successful run does not mean the retrieval gap is solved.

## What This Adds

The existing [history evaluation](history-retrieval-evaluation.md) and
[knowledge corpus](../test/knowledge-retrieval-corpus.ts) each include one
word-disjoint paraphrase. The knowledge corpus also checks a renamed file by its
known current path. This fixture expands those measurements without replacing
their structured commit, decision, scale, or adapter checks:

| Probe family | Expansion and manual relevance labels |
| --- | --- |
| Paired vocabulary | `decoder underrun` / `sound starvation`; `lease heartbeat` / `worker liveness pulse`; `journal replay` / `recover interrupted edits`. Each pair targets the same source. |
| Implicit rename | Current knowledge has only `src/media/timing.ts`; an old-name query for `src/player/clock.ts` labels that current revision relevant. An old-path history report is labelled useful background for the new path, but is not evidence that the new path was reported. |
| Recorded rename | A current knowledge summary explicitly records old and new parser names; a history message reports the new structured path. Literal retrieval has the mapping available. |
| Contradictory evidence | Two separate sources prescribe keeping versus discarding samples on reconnect. Both are relevant to investigating the conflict; neither is labelled verified truth. Narrow queries find both. Broad queries also match 68 newer knowledge reminders or five newer history reminders, labelled irrelevant. |
| Assessments | Three reporters respectively support, dispute and mark stale the discard revision. The phrase `transport resurrection` appears only in assessment summaries, with the assessed revision as gold. |
| Negative controls | Old structured path, superseded instruction and archived advice must not enter current active knowledge results. |

Gold labels never enter search requests. The rename relationship in the implicit
history probe is a fixture assumption, not a verified Git rename. A structured
path mismatch must remain excluded from exact-path search; semantic similarity
would not justify relabelling old evidence as a new-path citation.

The benchmark calls `searchKnowledge`, `getKnowledge`, `searchHistory`,
`getMessage`, `assessKnowledge` and `listKnowledgeAssessments` through the Local
domain functions, and exercises the existing exact-adjacent-revision compare
helper. It does not test CLI, MCP, browser or transport behavior.

## Measurement Contract

- Knowledge: 15 probes in each of `recent` and `relevance` order, 12 positive
  probes with 14 gold-citation occurrences, plus three negative probes. Repeated
  targets across queries count separately, not as distinct documents.
- History: ten positive message probes, 12 gold-citation occurrences. Its corpus
  includes 260 newer unrelated checkpoints to force an empty first scan page.
  There is no new decision-search benchmark here.
- Each request uses limit three. Knowledge requests use active status,
  90-character previews and a 4,000-character serialized-items budget.
- `first_page` measures one request. `top3` means the first three returned hits
  across continuation pages; empty history pages do not consume a rank.
  `all` follows returned cursors to exhaustion, with a termination guard.
- A positive hit means at least one gold citation retrieved, not every side of
  a conflict. Citation counts expose that difference. MRR@3 uses the first gold
  rank, assigns zero beyond rank three or on a miss, and excludes negatives.
- Knowledge relevance only reorders literal FTS matches within successive
  64-candidate windows. History uses literal case-insensitive substring matches
  and scans at most 256 scoped candidates per request. Neither is semantic
  matching. Different query/filter contracts mean their aggregate scores are
  not a head-to-head quality ranking.

## Observed Results

Measured in the dirty Local source checkout on Node **22.14.0**, SQLite
**3.49.2**. Checkout HEAD was
`55896bbc5f75d1826737d3376a99a36bf38589f2`; the evaluated working files include
uncommitted features, so HEAD alone does not reproduce this run. No timing or
production-performance claim is made.

| Retrieval mode | Positive hits @3 | Positive hits exhaustive | Gold citations @3 / exhaustive / total | MRR@3 |
| --- | ---: | ---: | ---: | ---: |
| Knowledge recent | 6/12 | 7/12 | 7 / 9 / 14 | 0.50 |
| Knowledge relevance | 6/12 | 7/12 | 7 / 9 / 14 | 0.50 |
| History messages | 5/10 | 6/10 | 6 / 8 / 12 | 0.50 |

All three literal controls retrieve their gold source in each mode. All three
paraphrases miss even after exhaustion. Current-path and explicitly recorded
rename controls succeed; implicit rename probes miss. Assessment-only vocabulary
does not retrieve the assessed knowledge. All three knowledge negative controls
return no hits in either order.

Both contradictory claims appear in the narrow query's top three. For the broad
query, knowledge's first relevant rank is **69 recent / 65 relevance**, and both
orders need **24 pages** to exhaust 70 matches. Relevance helps inside the later
window, but cannot promote an older candidate into the first window. History's
first relevant rank is **6**, with four pages to exhaust seven matches. All
ten history probes begin with an empty continuation page; most need two pages
total. Thus history's first-page gold count is zero even for literal controls.

Assessments preserve all three conflicting reporter verdicts as `reported_only`.
Adding them does not change either ordering for the narrow conflict query. The
discard claim remains retrievable, including its disputed/stale warnings; this
is not an endorsement. A subsequent corrected revision has no inherited reports,
while the original three reports remain readable on revision one. Literal
revision comparison exposes changed prose and paths; it does not infer which
claim is true or independently detect a contradiction.

## Safety And Source Checks

Every returned knowledge citation expands to the exact seeded revision, including
its content, paths and evidence, and is also checked against the current revision.
Every history hit expands through its emitted exact-scope lookup and is checked
against the seeded message content and work evidence. Previews must not expose
detail-only tails or foreign markers. Duplicate citations and repeated cursors
fail the run; knowledge item budgets and history scan/excerpt limits are checked.

Same-word decoys differ by project, team, repository (knowledge), area (history),
and omitted scopes. The measured queries leak zero foreign hits. Foreign message
IDs cannot expand in the target scope. Omitted team is checked as exact unteamed
knowledge; omitted repository in knowledge search is deliberately **not** treated
as a NULL-only filter, since that API includes all repositories. Project-level
knowledge is checked by exact detail lookup instead.

After measurements, revising a returned candidate invalidates its cached
relevance cursor. A fresh search must not return that old source; explicit
historical detail remains addressable. Superseded and archived knowledge are
excluded from the measured active searches. Adjacent-version comparison preserves
the exact old/new paths and rejects a crossed repository identity. These are
revision and scope invariants, not provider-index deletion or embedding-cache
tests; no such cache exists in this fixture.

## Decision Boundary

This closes a narrow missing measurement: multiple paraphrases, implicit versus
recorded names, conflict coverage, assessment vocabulary and bounded-ranking
effects are now independently visible and repeatable. It does **not** establish
that semantic indexing is necessary, sufficient, safe, or better.

Before selecting optional semantic retrieval, compare any candidate against
these unchanged gold labels and exact-scope/source checks. Report top-k and
exhaustive conflict coverage separately, along with irrelevant hits, stale-source
rejections, latency, storage and indexing cost. Add an independently labelled
holdout corpus from authorized use cases: this small English synthetic fixture
is not representative traffic or an answer-quality benchmark. Compare explicit
aliases and lexical query expansion as alternatives; any semantic candidate
must not silently weaken exact path, scope, revision or status filters, nor merge
opposing claims or turn reporter assessments into verified truth.

## Verification

Passed locally:

```sh
./node_modules/.bin/tsx test/retrieval-semantic-gap.ts
./node_modules/.bin/tsc --noEmit --strict --noUncheckedIndexedAccess --target ES2022 --module ESNext --moduleResolution Bundler --esModuleInterop --skipLibCheck test/retrieval-semantic-gap.ts
npm run typecheck
npm run test:knowledge:eval
./node_modules/.bin/tsx test/knowledge-assessment.ts
./node_modules/.bin/tsx test/knowledge-compare.ts
npm run test:history-search:scale
```

The explicit test-file typecheck is needed because the repository tsconfig only
includes `src`. Two consecutive isolated runs produced identical parsed JSON.
Both were given an inherited `AGENT_BUS_DIR` pointing to a nonexistent path
under a separate temporary parent; that path remained nonexistent after both
runs, confirming the fixture used its own temporary storage.

This is not a release gate: full smoke, cross-process, setup,
delivery, wake, build/publication and browser suites were not run for this
two-file measurement change. No commit, push, publication or deployment occurred.
