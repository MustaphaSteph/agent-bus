# Reported Git Delivery Milestones

`git_delivery_record` records evidence for **one** milestone: `implemented`,
`tested`, `reviewed`, `pushed`, `integrated`, or `deployed`. None implies another.
These are attributed reports, not independent verification or authorization to
push, merge, deploy, or bypass an existing task/review gate.

## Record Evidence

First explicitly collect or record a Git observation using `git_collect` or
`git_observe`. Cite its exact `observation_id`, not the latest report for a
worktree. The source must have a full commit SHA and consistent, error-free
metadata. Dirty observations remain usable, but the record preserves a warning:
a test of a dirty tree is not evidence of testing only that commit's contents.

Call `git_delivery_record` with exact `project`, optional `team`, logical
`repo_id`, registered `by_agent`, UUID `request_id`, and:

```json
{
  "observation_id": 42,
  "milestone": "tested",
  "outcome": "succeeded",
  "target_ref": "refs/heads/main",
  "observed_at": 1795680000000,
  "expected_version": 0,
  "summary": "Focused tests passed on the recorded checkout",
  "evidence": [{ "source": "test", "ref": "test-results/run-42.json" }]
}
```

Use the actual observation ID, evidence and Unix-millisecond timestamp. Future
timestamps are rejected. Evidence citations are literal references: the bus
does not fetch a URL, read a file, execute a command or validate the claim.
Never put credentials in summaries or citations.

Succeeded integration requires `result_revision` and `integration_method`
(`direct`, `merge`, `squash`, `rebase`, `cherry_pick`). Succeeded deployment
requires `result_revision` and an explicit `environment`. The environment is
required for all deployment outcomes and forbidden for other milestones.
Result and source revisions must use the same hash length. This lets a squash
or cherry-pick name its resulting commit without pretending the SHAs are equal.

## Corrections and Retries

Each source revision + target ref + environment + milestone has an independent
version stream within its project/team/repository. `expected_version:0` creates
it; corrections require its current version. All prior versions remain.
`outcome:failed` or `unknown` can replace a prior success report without hiding
it from history. Evidence timestamps cannot move backward within that stream.
Later reverts need explicit updated evidence; ancestry alone cannot detect them.

An identical retry uses the same request ID and original inputs, including
`expected_version`. It returns the original record even if later versions exist.
Changing retry input is rejected. Another agent may append an attributed report
with the current version; this does not grant that agent approval authority.

## Read Without Mixing Targets

`git_delivery` requires exact project/team/repo and a full source `revision`.
Optional `target_ref`, `environment`, and `milestone` narrow the read. Current
mode selects the latest report per stream; `history:true` expands prior reports.
Continue with `before_id=next_cursor` and unchanged filters. Missing milestones
are **unknown**. Never combine staging and production, different target branches,
or unrelated source revisions into a release claim.

CLI equivalents accept the MCP JSON shape:
`agent-bus git-delivery-record --file report.json` and
`agent-bus git-delivery --file query.json`. They do not modify Git or release code.
