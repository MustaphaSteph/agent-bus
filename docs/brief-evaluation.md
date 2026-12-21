# Local brief retrieval evaluation (#497)

At a 1,024-character budget, both retrieval methods found at least one relevant
source for **16 of 18** answerable queries. The main difference was noise:
`compileBrief` returned 6 irrelevant citations, compared with 19 for lexical
search. Neither method reliably abstained on unrelated questions.

Run from the Local checkout with dependencies installed:

```sh
node --import tsx test/brief-benchmark.ts
```

Append `--details` to see mismatches by probe number, query, expected IDs and
observed IDs or status. The replay uses fixed logical timestamps, in-memory
records and a temporary `AGENT_BUS_DIR` removed on exit. No model, provider,
database, client configuration or network access is needed.

## Results

| Method | Cap | Precision | Recall | Found | Correct abstentions | Exhausted | p95 / max chars |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| No memory | all | undefined | 0/22 (0%) | 0/18 | 9/9 | 0 | 0 / 0 |
| Lexical | 512 | 14/22 (63.6%) | 14/22 (63.6%) | 14/18 | 4/9 | 1 | 488 / 488 |
| compileBrief | 512 | 14/17 (82.4%) | 14/22 (63.6%) | 14/18 | 7/9 | 1 | 488 / 488 |
| Lexical | 1,024 | 19/38 (50.0%) | 19/22 (86.4%) | 16/18 | 4/9 | 0 | 877 / 915 |
| compileBrief | 1,024 | 20/26 (76.9%) | 20/22 (90.9%) | 16/18 | 7/9 | 0 | 880 / 880 |
| Lexical | 2,000 | 19/38 (50.0%) | 19/22 (86.4%) | 16/18 | 4/9 | 0 | 877 / 915 |
| compileBrief | 2,000 | 20/26 (76.9%) | 20/22 (90.9%) | 16/18 | 7/9 | 0 | 880 / 880 |

Precision counts correct citations over all returned citations, including false
positives on negatives. Recall counts correct citations over all expected ones.
Both pool counts across queries, matching by kind and ID within each snapshot.
Found counts answerable queries with any correct citation. Correct abstentions
count negatives with no match, not packets emptied by budget pressure.
The p95 is the nearest rank (26th of 27 sorted sizes) of the whole serialized
packet, including scope, caution, lookups and empty responses. Units are
`JSON.stringify(packet).length` (UTF-16 code units), not tokens, bytes or time.
Every packet must fit its cap.

## Comparison

The [benchmark](../test/brief-benchmark.ts) interleaves writes with 27 hand-labelled
reads. It freezes the eligible records at each read, using exact project, team
and repository partitions. A new knowledge revision replaces the old one only
for later reads. The same key occurs in different scopes. Some probes precede
the first local match; others reuse a query after new evidence arrives.

- **No memory** sends nothing. Its precision has no denominator. This measures
  evidence availability, not whether an agent could answer from other context.
- **Lexical** ranks by distinct query word coverage across kind, ID, title and
  text, accepting at least 34% coverage and breaking ties newest first. It uses
  the Local content-word helper, not the SQLite search engine. It packs prefix
  excerpts with the same envelope, three-item limit and 480/220/96 text sizes.
- **compileBrief** calls the [Local compiler](../src/core/brief-compiler.ts)
  on the same snapshot, query, cap and item limit. It can use exact paths,
  task references, source diversity and match-centered excerpts.

## What changed the result

- Exact paths and task references avoided near misses such as `lib/cache.ts`
  and task 410 for missing task 41. Both methods still returned evidence for
  `worker compensation` and `retry ceiling approval date` without an answer.
- Both missed the paraphrase about discarding stale objects. Lexical alone
  recovered `explain local cache eviction behavior` (two of five words).
- After three noisy notes arrived, lexical returned only those notes for
  `retry ceiling` at 1,024 characters. The compiler kept the decision and open
  question alongside a proposal. At 512 it kept only the proposal. The long
  offline snapshot citation could not fit at all at 512. Increasing the cap
  from 1,024 to 2,000 changed no scores here.
- Each retrieval method clipped two previews per cap. Both found the long
  trace note, but only the compiler showed the buried `journal overflow`
  phrase. Citation recall alone misses this difference.

## Reversibility and limits

After a JSON round trip, every citation must resolve uniquely by kind, ID and
lookup in its scoped snapshot. The harness restores the full source text and
checks the remaining record unchanged, including timestamp, title, revision
lookup and reported-test flags. Shortened text must be a contiguous source
excerpt after removing boundary ellipses. Recovery requires the original
record; a preview alone is lossy.

These are synthetic, author-labelled examples, not a held-out workload.
The harness supplies scope and lifecycle filtering. It does not test the
collector, execute live lookups (a test listing can change), verify claims,
or measure downstream answers or instruction following. A quoted instruction,
proposal or reported test is evidence to inspect, not authorization.
