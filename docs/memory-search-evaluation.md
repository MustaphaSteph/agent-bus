# Memory search evaluation (December 2026)

This measures how well `knowledge_search` finds the right project memory when an
agent asks a plain-language question, and compares candidate designs. It led to
two changes: an any-word fallback in `knowledge_search`, and a calibrated default
cutoff (0.35) for the optional semantic recall.

## Benchmark

`test/fixtures/memory-search/` holds a synthetic agent-memory corpus and labels,
written by a separate agent that never saw search code or results (see its
README). 320 records across three fictional projects, including near-duplicates,
superseded versions, archived advice, genuine conflicts and renamed files.

Questions come in two halves of 90, with the same mix: literal (20), partial
(15), paraphrase with no shared content words (25), conflict where both sides are
gold (8), duplicate cluster (6), and negative with no answer (16). **dev** was
used for every design choice. **test** was run once, after the choices were
written down with corpus, test and harness hashes.

Run it with `npm run test:memory-search` (dev) or
`tsx test/memory-search-eval.ts test` for the final half. Semantic designs need
the explicit local MiniLM fixture described in
[semantic-retrieval.md](semantic-retrieval.md); without it only keyword designs
run. Every run uses a temporary `AGENT_BUS_DIR`.

Metrics use the top 5 results: **found** is the share of answerable questions
with at least one correct record, and **answered a non-question** is the share
of negative questions that returned anything.

## Results

Each project is loaded as one team scope, because questions are project-wide and
knowledge scope is exact per team.

| Design | dev found | test found | test paraphrases | test non-questions answered |
| --- | ---: | ---: | ---: | ---: |
| Before: every word must match | 22% | 8% | 0 / 25 | 0 / 16 |
| **After: every word, then any-word fallback** | **62%** | **65%** | 0 / 25 | 4 / 16 |
| Any word, best match first, no coverage rule | 69% | 66% | 0 / 25 | 13 / 16 |
| Optional semantic, cosine ≥ 0.35 | 81% | 80% | 11 / 25 | 2 / 16 |
| Codex's blend (keyword + semantic, RRF) | 75–87% | – | – | 13–14 / 16 (dev) |

With the fallback, literal questions went from 5/20 to 20/20 on test, partial
from 0/15 to 14/15, and conflicts with both sides found from 0/8 to 7/8. The
fallback cannot handle paraphrases; only semantic recall does.

## Decisions

1. **Default, no model:** keep the all-words match. Only when the first page is
   empty, rank records holding any content word by BM25 (title weighted 4,
   summary 2, key and content 1) and keep those containing at least 34% of the
   question's content words. Such pages are marked `match: "any_words"` and
   have no cursor. Pages that already had results are unchanged.
   Queries made only of file paths or file names never fall back, so a path
   lookup is never answered by unrelated records sharing pieces like `src`.
2. **Semantic stays opt-in**, now defaulting to `min_cosine` 0.35 instead of an
   uncalibrated 0.2. Blending keyword and semantic legs is not recommended:
   the keyword leg answers almost every negative question.

## Limits

The corpus and labels are synthetic and agent-written, not human-annotated
production data. Results on one embedding model (all-MiniLM-L6-v2) and one
corpus do not establish a guarantee. The test half is now used; a future change
needs a fresh, independently labelled set.
