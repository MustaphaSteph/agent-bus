# Local history retrieval evaluation

Run `npm run test:history-search:scale` from the Local checkout. It creates
a fresh temporary directory and SQLite database per size and removes both on
exit. Output is one JSON record per size: per-probe relevance scores, pages,
empty continuations and serialized bytes, plus aggregate metrics and timings.
No real bus, model, external evidence, vector service or persistent index is used.

## Dataset and checks

The sizes are **total messages plus decisions**, not distractors added to the
labelled rows. Both databases use the same ordered seeds and fixed logical
clock. Fill rows are deterministic: every fourth index is a decision, the
rest messages, and every seventh is in a different team. Gold records predate
this fill. This tests a difficult case for newest-first search, not a sample
of actual traffic.

Thirteen probes have one hand-labelled relevant citation each. They cover a
prior fix, file responsibility, a rename, a rejected approach, active and
superseded policy, a revision, a paraphrase, combined file and commit
evidence, a stored decision quote, an ambiguous handoff and two NULL-scope
controls. Counts are **per probe**: relevant = retrieved gold; irrelevant =
retrieved non-gold; omitted = gold not retrieved at that page budget. This
measures source retrieval, not answer quality, Git state or approval.

Each call uses the public Local `searchHistory` adapter, limit 8, and its
returned exclusive cursor. Assertions check descending, nonduplicated IDs,
at most 256 examined candidates per page, continuation through empty pages,
and the complete set of returned IDs against known labels. The fixture
executes every hit's exact-scope detail lookup and compares its excerpt and
metadata with the stored source. It checks decision status and verification,
a message-backed quote against the original message, and the actual structured
file reference with line/column and reported commit. A body mention, lookalike
path, and longer hash do not satisfy the combined evidence filter.

Same-word decoys vary project, team, area and NULL scope. Their IDs must not
expand in the target scope; omitting team and area must return only the two
designated NULL controls on their respective probes. Compact responses may
not contain the foreign marker or detail-only tail. The fixture also checks
the 180-character excerpt limit and an 8 KiB fixture-specific page budget.

## Measured run

One sequential run on macOS arm64, Node 22.14.0, SQLite 3.49.2. SQLite was
already open after seeding and building the temporary lexical control; caches
were not flushed. Times measure in-process `searchHistory` calls with
`performance.now()`. Traversal time sums calls for one probe, excluding
fixture setup, JSON serialization and verification reads. Percentiles use
nearest rank. Bytes are UTF-8 JSON search pages, not model tokens; detail
responses and transport framing are excluded.

| Records | First page R / I / O | Three pages R / I / O | All pages R / I / O | Pages read | Max page / total bytes |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 6 / 0 / 7 | 11 / 9 / 2 | 12 / 10 / 1 | 28 | 2,533 / 8,821 |
| 10,000 | 2 / 0 / 11 | 2 / 0 / 11 | 12 / 10 / 1 | 221 | 2,532 / 18,041 |

| Records | Page p50 / p95 (ms) | Per-probe traversal p50 / p95 (ms) |
| ---: | ---: | ---: |
| 1,000 | 0.465 / 2.060 | 1.547 / 3.121 |
| 10,000 | 0.850 / 2.443 | 17.372 / 48.201 |

Both sizes yielded 22 checked expansions and zero scope leaks. Nine irrelevant
handoff reminders matched the literal query; the tenth irrelevant hit merely
mentioned the hash. The one omission after exhaustion was the word-disjoint
paraphrase. At 10,000 records, only the NULL-scope controls surfaced within
three pages. A short or empty page is not evidence that older matches do not
exist when it carries a cursor.

For the original eight phrase probes, a temporary exact-scope FTS5 control
returned the same citation IDs in its top eight as exhaustive canonical paging:
seven relevant, one irrelevant and one gold omission. That parity is asserted
only for these probes; it does not generalize to structured evidence filters.
The separate `npm run test:history-ranking` fixture checks ambiguous top-three
rankings and stale-index counterexamples. Neither fixture changes runtime
ranking. Timings have no pass/fail threshold and are not production benchmarks.
