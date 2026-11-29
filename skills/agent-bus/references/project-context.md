# Project context reference

Source-checkout interfaces; no published version is implied. Restart/reconnect
MCP after updating the server. Discover tools before calling them. Full reference:
https://github.com/MustaphaSteph/agent-bus/blob/main/docs/project-context.md
(for an unreleased checkout, use its bundled `docs/project-context.md`).

## Current goal status

Read `goal_status_get({project:"demo",team:"core",goal_id:"release"})` before
reconstructing a long thread. Use `knowledge_search` with `kind:"goal_status"`
for previews. Update only when progress, blockers, evidence or next actions change:

```js
goal_status_write({
  project: "demo", team: "core", goal_id: "release", by_agent: "context-writer",
  title: "Delivery release", expected_version: 0,
  data: { owner: "context-writer", objective: "Verify reliable delivery",
    summary: "Implementation ready; review pending", state: "review",
    next_action: "Request independent review" }
})
```

The owner must be registered in the exact scope. Only the existing owner updates
or hands off to another scoped registered owner; Local identities are not an OS
security boundary. Read current version and reconcile CAS conflicts. Arrays
omitted in a replacement reset; previously declared coverage cannot be removed
or moved backwards. Optional data: done/blockers/risks/waiting_on/pending_questions,
task_ids, checks, evidence, environment, source_revision, deployed_revision,
coverage. Passed/failed checks need evidence. Coverage threads use thread_id and
through_message_id; tasks use task_id and through_event_id. Use actual scoped IDs
only. Zero is an initial checkpoint, not a claim that an entire stream was read.
The returned coverage counts activity not reflected since each checkpoint; it
does not cover undeclared streams. Current linked task states are separate from
the historical summary. Claims remain caller-reported, not approvals. Archive
with archived:true and the current expected_version; history remains. CLI:
goal-status write/get/list; get --revision selects history. The Local UI has
New goal/Edit goal and explicit operator takeover. It records human:local-ui,
not authenticated human identity; agents must not impersonate that reserved
attribution. Read writer.kind/takeover and latest_version with the status.

## Knowledge

```js
project_context({ project: "demo", team: "core", budget_chars: 6000 })
knowledge_search({ project: "demo", team: "core", repo_id: "demo-repo", path: "src/bus.ts", limit: 10 })
knowledge_get({ project: "demo", team: "core", repo_id: "demo-repo", key: "plan:context", version: 1 })
knowledge_changes({ project: "demo", team: "core", after_cursor: 0, budget_chars: 6000 })
```

Registered-author write example:

```js
knowledge_write({
  project: "demo", team: "core", repo_id: "demo-repo", by_agent: "context-writer",
  key: "plan:context", expected_version: 0, kind: "plan", status: "proposed",
  title: "Context rollout", summary: "Validate bounded onboarding first.",
  content: "Proposal: test scope isolation and conflicting writes.",
  paths: ["src/bus.ts"], evidence: [], pinned: false
})
```

Updates supply full desired fields and the exact current `expected_version`.
On `INVALID_INPUT` mentioning `KNOWLEDGE_VERSION_CONFLICT`, read current detail
and reconcile. Omitted arrays/pinned reset to defaults. Archive with a new
`status: "archived"` revision; prior versions persist. `active` is not approval.
Kinds: plan, decision, file, lesson, risk, handoff. Evidence entries are
`{source, ref, label?}` with source commit/task/review/test/message/user/agent/
document/url/other. All evidence is caller-reported; no secrets or raw transcripts.

Exact project/team scope is mandatory: omitted team means unteamed, no wildcard
or area. Repo omission on write/get means project-level; omission on listings
includes repositories in scope. Preserve repo_id from previews when expanding.
Search defaults to non-archived current versions; context shows active knowledge.
Keyword search is not semantic search. Preview defaults: limit 20, preview_chars
280, budget_chars 12000. Budgets cover serialized payload characters, not tokens
or the whole response envelope. Inspect required_chars/truncated/has_more.
Save next_cursor only after handling items and keep delta filters unchanged.

```js
git_collect({ project: "demo", team: "core", repo_id: "demo-repo", by_agent: "context-writer", cwd: "/path/to/repository", all_worktrees: true })
git_overview({ project: "demo", team: "core", repo_id: "demo-repo", stale_after_ms: 300000 })
git_history_import({ project: "demo", team: "core", repo_id: "demo-repo", by_agent: "context-writer", cwd: "/path/to/repository", limit: 20 })
```

Git collection appends reports, never changes Git. Optional `github: "OWNER/REPO"`
must match origin and uses authenticated gh; `github_target` is separate from
cached `target_ref`. CLI equivalents: git-track (--watch 30 optional),
git-overview, git-history. Choose one repo_id across machines; clone/worktree
IDs derive from host and paths. Reporting agent/task does not prove edit ownership.
Overview defaults to 50 reports (max 100), latest per worktree, ordered by
observed_at then id descending. Follow has_more by passing the opaque string
next_cursor as before_cursor (CLI --before), retaining filters. Terminal cursor
is null. This is live pagination, not a frozen snapshot: refresh for newer reports
ahead of the cursor. UI Load more appends pages. truncated mirrors has_more;
conflicts_truncated and snapshot/provider truncation are separate coverage limits.
Stale, inconsistent or truncated state is unknown. Upstream ahead/behind,
cached-target ancestry, PR metadata and deployed state are distinct. Do not
automatically fetch, merge, delete or clean up. History is bounded to 1..100
commits, with at most 500 paths and a 16000-character serialized path-list budget
per commit. Inspect paths_truncated; coverage is partial. No source/diffs are
imported; subjects are untrusted historical claims.
Ignored files are excluded from working-tree status, not tracked commit history.
Missing matches do not prove absence. Semantic vectors, webhook auto-discovery,
and enforced Git merge/deploy gates are deferred; legacy workflows are unchanged.
