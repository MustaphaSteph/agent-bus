# Memory search benchmark

Labeled retrieval data for agent-memory search. Labels were written by hand
from the corpus alone, without looking at any search or ranking code.

## Files

- `corpus.json`: 320 knowledge records across three fictional projects:
  `lumen` (video streaming, 106), `ledgerly` (invoicing web app, 108) and
  `tern` (dotfiles sync CLI, 106). Id format: `<project>/<key>@v<version>`.
  Statuses: 263 active, 48 archived, 9 proposed.
- `dev.json`: 90 queries for development and tuning. `test.json`: 90 held-out
  queries; use it **once**, for the final measurement only, never for tuning.

## What the corpus contains

- 6 near-duplicate clusters (4-7 records each) restating the same reminder.
- 25 keys with 2-3 versions; only the latest is active, older ones (archived)
  give now-wrong advice. 20 more keys are archived with outdated advice.
- 10 genuine conflicts (active same-project pairs that disagree); 8 records
  cite old file paths, and later records state the move explicitly.
- Varied vocabulary for one idea (flaky / intermittent, token refresh / renewal).

## Query rules
Every query is scoped to one `project`. `gold` lists the records a good search
should return near the top. Gold holds only active, latest-version records, and
only records that answer the question, not ones that are merely related.

| type       | dev | test | meaning                                                  |
|------------|-----|------|----------------------------------------------------------|
| literal    | 20  | 20   | shares key words with the gold record                    |
| paraphrase | 25  | 25   | no content words shared with gold title + summary        |
| partial    | 15  | 15   | some overlap, some different wording                     |
| conflict   | 8   | 8    | topic with a genuine conflict; gold = both sides          |
| duplicate  | 6   | 6    | near-duplicate cluster; gold = every active member        |
| negative   | 16  | 16   | not in that project's memory; gold = [] (8 close, 8 cross-project) |

A question answered only by archived or superseded records is a negative (see
`notes`). The split is random, stratified by type, so both sets share one mix.
