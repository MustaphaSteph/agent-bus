# Knowledge Assessments

Source-checkout feature. An assessment records what a reporter checked about
one exact knowledge revision. It is not verified truth, human authorization,
procedure approval, or a replacement for task review.

## When to Record One

Read the relevant `knowledge_get` revision and its `knowledge_assessments`
before writing. Record an assessment when you have evidence that a claim is
supported, disputed, or stale, or when your check is inconclusive. Routine
reads and chat do not require an assessment.

- `supported`: cited evidence supports the stated claim within the reported scope.
- `disputed`: cited evidence conflicts with the claim; do not silently overwrite it.
- `stale`: the claim no longer applies to the reported situation.
- `inconclusive`: the available check cannot settle the claim.

Use `source_inspection`, `test_execution`, `review`, `provider_observation`, or
`other` to describe the method. These are reporter declarations. Agent Bus does
not fetch evidence URLs, execute tests, or independently verify their contents.

## Exact Revision and Writer

`knowledge_assess` takes the existing knowledge `project`, optional `team` and
`repo_id`, `key`, and required `knowledge_version`. Omitted team or repository
means that exact unteamed or project-level entry, not all entries. The registered
`by_agent` must belong to that concrete project and team.

Use `expected_version` from the reader's `writer_version`: it is your assessment
stream version, not the knowledge revision. Zero starts your stream. A correction
appends a version without changing another reporter's judgment or the knowledge.
Keep the same UUID `request_id` and input for a lost-response retry. Identical
retries return the original record even after subsequent corrections; changed
input with the same UUID is rejected.

```json
{
  "project": "demo",
  "team": "core",
  "repo_id": "demo-repo",
  "key": "delivery-retry-rule",
  "knowledge_version": 2,
  "by_agent": "reviewer",
  "request_id": "c8606166-d7a8-47bd-9f8e-5eba76ff5f0e",
  "expected_version": 0,
  "verdict": "supported",
  "method": "test_execution",
  "summary": "The scoped reconnect test passed; other failure modes were not tested.",
  "observed_at": 1795600000000,
  "evidence": [{"source": "test", "ref": "reports/reconnect-check.json"}]
}
```

Use the real observation timestamp and a fresh request UUID for new reports.
Evidence is required except for `inconclusive`. Do not put credentials in the
summary or references. Local identity remains a convention among processes
with access to the same bus, not an authenticated human or security boundary.

## Read Small, Then Expand

Knowledge search, detail, changes and project briefs attach an optional compact
`assessment_summary` when that revision has reports. It counts each writer's
latest verdict and reports when the latest assessment was recorded. A support
does not erase another writer's dispute or stale warning. The summary is
included in the response's character budget. Unassessed revisions keep their
existing response shape; a new revision does not inherit an older assessment.

`knowledge_assessments` reads full bounded reports for an exact revision.
Pass `by_agent` to get your `writer_version`, `history:true` for earlier
corrections, or `assessment_id` for one historical report. Keep scope unchanged
while paging with `before_id=next_cursor`. Current mode selects each writer's
latest report before applying the cursor. If the first report cannot fit, retry
the same page with at least `required_chars`; never advance past an omitted item.

`knowledge_assessment_changes` reads ascending preview headers after a handled
`after_cursor`. It has its own cursor: `knowledge_changes` alone cannot detect
assessment-only writes. Omitted repository includes all repositories in the
exact project/team, like the existing knowledge changes feed. Headers include
exact lookups for expansion, not full evidence. Historical-revision events do
not describe the current revision. Checkpoint only after handling the returned
items and preserve the filters.

## UI and CLI

The existing Knowledge view shows compact warnings and revision-specific
assessment history. The Local operator can explicitly record a judgment. This
means loopback operator attribution, not authenticated human identity. A
conflict preserves the draft for deliberate refresh and review; it never
silently overwrites or resubmits. Changing scope or revision clears the draft.

CLI commands accept the same JSON arguments:

```sh
agent-bus knowledge-assess --file report.json
agent-bus knowledge-assessments --file target.json
agent-bus knowledge-assessment-changes --file changes.json
```

Assessment records and cited source revisions are protected from mutation.
Nothing automatically archives knowledge, changes ranking, approves a plan,
merges conflicting claims, or creates a task. Explicit archival and corrected
knowledge revisions remain separate operations. Privacy deletion and removal
of derived copies require their own workflow; acknowledgement is not deletion.
