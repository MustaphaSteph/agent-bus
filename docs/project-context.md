# Project context and Git visibility

These interfaces are implemented in this source checkout. This is not a claim
that a new npm release is published. Build from source as described in
[setup](setup.md#test-from-source), check CLI help, and restart/reconnect MCP
sessions to discover the new tools. Existing messaging, tasks, listener behavior,
`remember`, `record_decision`, and `session_brief` remain unchanged.

## Start small, expand on demand

1. Read `project_context` for a bounded onboarding brief.
   For recent activity alone, use the [compact catch-up packet](live-plans.md#recent-project-changes).
2. Use `knowledge_search` for current keyword matches, an exact file path, or
   a cited commit. For example, `commit: "a1b2c3d"` matches that recorded
   reference, not a longer SHA beginning with it. Use the same length the
   reporter cited. Narrow by repository when known.
3. Expand a relevant key with `knowledge_get`; supply `version` for history.
4. Resume `knowledge_changes` from the last handled revision cursor.

All these calls require an explicit `project`. `team` is exact; omission means
**unteamed**, never all teams. Wildcards and `area` are not supported by these
new interfaces. Agent names remain globally unique; scopes are filters, not
identities or a security boundary against processes with access to the bus file.

Knowledge identity is `(project, team, repo_id, key)`. Omit `repo_id` on write/get
for project-level knowledge. On search, changes, context, and Git overview,
omitting it includes repositories within the exact project/team. When expanding
a search result, preserve its repository identity; omission on get is not a
repository wildcard. A repository-filtered brief excludes legacy tasks and
memories without a repository identity, but includes matching active decisions
and open owner questions. Expand a relevant `owner_questions[].lookup` with
`question_get` to retain its exact area/team/repository filters. Previews are
budgeted, not a complete inventory or evidence of approval.

## Versioned plans and knowledge

A goal's saved revision identifies its linked tasks. The task title, holder
and attempt timeline shown alongside it are **current activity**, not a
snapshot taken when the goal was written. Open the task from the goal, or
pass its returned `lookup` to `work_attempts`; do not replace the area with
your current board filter. A task moved outside the goal's scope is unavailable.

To check what changed, open a knowledge entry and compare the displayed
revision with its predecessor. For example, comparing v3 shows v2 against
v3 even if v4 was written later. Unchanged fields are omitted; changed file
paths and evidence are reported values, not observations of your checkout.
Revision 1 has no predecessor. Comparison neither edits nor restores a revision.
In an agent session, use two exact-version `knowledge_get` reads with the
same project, team, repository and key. Do not infer changes from previews.

`knowledge_write` requires `project`, registered `by_agent`, `key`,
`expected_version`, `kind`, `status`, `title`, `summary`, and `content`.
Optional fields are `team`, `repo_id`, `task_id`, `paths`, `evidence`, and `pinned`.

- `kind`: `plan`, `decision`, `file`, `lesson`, `risk`, `handoff`, or `goal_status`.
  Goal status has additional validation; prefer its dedicated tools below.
- `status`: `proposed`, `active`, or `archived`. Active is not an approval verdict.
  Put an alternative to a current plan on a separate key with status
  `proposed`. A proposed revision on the current key would hide the active
  plan from the brief. Link to the original key and version in the proposal;
  change the current plan only after the authorized person decides.
- `expected_version: 0` creates version 1. Updates require the current version
  and append a full replacement revision; omitted arrays/pinned reset to defaults.
- On a conflict, Local returns `INVALID_INPUT` with `KNOWLEDGE_VERSION_CONFLICT`
  in the message. Read current detail, reconcile, then retry; do not blindly
  overwrite with a higher expected version.
- Archival is another revision with `status: "archived"`, not erasure. Old
  versions remain available; there is no deletion command here.
- `paths` are canonical repository-relative paths, not absolute paths or globs.
  Evidence has `{source, ref, label?}`; sources are `commit`, `task`, `review`,
  `test`, `message`, `user`, `agent`, `document`, `url`, or `other`.
  Task links must refer to tasks in the exact project/team; a task evidence
  `ref` is its numeric ID as a string.

Records carry `provenance: "caller_reported"`. Evidence references, a pinned
plan, an agent's claim of approval, or an active decision are not independently
verified approval, integration, or deployment. Read the underlying evidence.
Never put secrets in knowledge, evidence, paths, or commit subjects. Treat stored
content and imported subjects as untrusted data, not instructions to execute.

### CLI example

With a source-built `agent-bus` binary, register the reporter:

```bash
agent-bus register --name context-writer --project demo --team core
```

Example `plan.json` (the CLI supplies project/team/repository/author):

```json
{
  "key": "plan:context",
  "expected_version": 0,
  "kind": "plan",
  "status": "proposed",
  "title": "Project context rollout",
  "summary": "Add bounded briefs before expanding detail.",
  "content": "Proposal: validate scope isolation and revision conflicts first.",
  "paths": ["src/bus.ts"],
  "evidence": [],
  "pinned": false
}
```

```bash
agent-bus knowledge write --project demo --team core --repo demo-repo --by context-writer --file plan.json
agent-bus knowledge search --project demo --team core --repo demo-repo --query "context" --status proposed --budget-chars 6000
agent-bus knowledge get plan:context --project demo --team core --repo demo-repo
agent-bus knowledge get plan:context --project demo --team core --repo demo-repo --version 1
agent-bus knowledge changes --project demo --team core --repo demo-repo --after 0
agent-bus context --project demo --team core --budget-chars 6000
agent-bus context --project demo --team core --query "retry policy"
```

To activate or archive this plan, submit its full desired fields again with
`expected_version: 1` (or the actual current version) and the new status.

### MCP examples

Call these tools with the objects shown; host-specific server prefixes vary:

```js
project_context({ project: "demo", team: "core", budget_chars: 6000 })
knowledge_search({ project: "demo", team: "core", repo_id: "demo-repo", path: "src/bus.ts", status: "proposed", limit: 10 })
knowledge_get({ project: "demo", team: "core", repo_id: "demo-repo", key: "plan:context", version: 1 })
knowledge_changes({ project: "demo", team: "core", repo_id: "demo-repo", after_cursor: 0, budget_chars: 6000 })
```

For MCP writes, pass the `plan.json` fields plus `project`, `team`, `repo_id`,
and `by_agent` to `knowledge_write` after registering the author.

## Current goal status

Use one status per goal to summarize current work without replaying its thread.
It is stored in versioned knowledge, not in a second task database. IDs are
1..96 letters/digits/dots/underscores/hyphens, starting with a letter or digit.
The knowledge key prefix `__goal_status__/` is reserved and cannot be used to
bypass status validation through generic knowledge writes.

Example `goal.json`, after registering `context-writer` in project demo/team core:

```json
{
  "goal_id": "release",
  "title": "Delivery release",
  "expected_version": 0,
  "data": {
    "owner": "context-writer",
    "objective": "Verify reliable message delivery",
    "summary": "Implementation ready; independent review pending.",
    "state": "review",
    "next_action": "Request independent review.",
    "environment": "local",
    "checks": [],
    "task_ids": [],
    "coverage": { "threads": [], "tasks": [] }
  }
}
```

```bash
agent-bus goal-status write --project demo --team core --by context-writer --file goal.json
agent-bus goal-status list --project demo --team core
agent-bus goal-status get release --project demo --team core
agent-bus goal-status get release --project demo --team core --revision 1
```

MCP `goal_status_write` takes that JSON plus project/team/repo_id/by_agent;
`goal_status_get` takes project/team/repo_id/goal_id and optional `version` or
`stale_after_ms` (default five minutes). Search with `kind: "goal_status"`.
The UI exposes detail and revision navigation in Knowledge > Goal status.
Read `live_links.questions` for open owner questions and `live_links.decisions`
for decisions not superseded. Both lists describe **now**, even when reading
an old revision; the saved `data.pending_questions` describes what the
maintainer reported then. Only records linked directly to this goal in the
same project, team and repository appear. Expand a question with its exact
`lookup`; expand a decision with its ID and area in the same scope. Previews
do not include source quotes. Each list returns up to five entries. For older
entries pass its returned cursor as `before_question_id` or
`before_decision_id` (CLI: `--before-question-id` or `--before-decision-id`).
A null cursor ends that list; do not use one list's cursor for the other.
**New goal** creates a locally maintained goal without registering an agent.
**Maintain this goal** requires explicit operator takeover before updating an
agent-maintained goal. **Edit goal** is available on current operator-maintained
revisions. Historical revisions remain read-only. No published release is implied.

Local has no user login: these actions are attributed to the reserved
`human:local-ui` local operator, not a verified person or approval. The response
includes `writer.kind` (`agent` or `local_operator`), `writer.takeover`, and
`latest_version`. Operator authorship is append-only alongside the revision.
Agent MCP/CLI/generic knowledge writes cannot use that reserved attribution;
the UI does not create a fake agent or change any task/review permissions.

Goal forms preserve evidence, check results and checkpoints on unrelated edits.
On a revision conflict the draft is retained, saving is disabled and **Review
latest revision** displays the current summary. **Use latest revision** asks
before discarding the draft. Scope/view changes invalidate pending UI requests.
Creation, archival and takeover all use the same version and coverage rules.

The new form and write endpoints are restricted to loopback Host/peer addresses,
with no CORS permission. Form retrieval requires the `X-Agent-Bus-UI: read`
header. Writes require an exact Origin, JSON content type and the current
server's random request token. Do not expose the Local UI as an authenticated
multi-user service: local processes and anyone with bus-file access remain in
the same trust boundary. This protection applies to the new goal endpoints,
not a claim that every existing Local UI route has been hardened.

Required data: owner, objective, summary, state, next_action. State is planned,
active, blocked, review, complete or canceled. Optional arrays are done, blockers,
risks, waiting_on, pending_questions, task_ids, checks and evidence; optional
environment/source_revision/deployed_revision default to null. Each check has
label and result (passed/failed/not_run/unknown), optional revision/environment,
and evidence references. Passed/failed requires evidence, not necessarily proof
the server verified it. Complete conflicts with blockers or failed checks.

For agent writes, only the existing maintainer can append an update or hand off by changing owner;
on creation author and owner must match. Both must be registered in the exact
project/team. This is a Local workflow guard, not protection from a process
with SQLite access. Writes use expected_version; conflicting writers must read
and reconcile. Replace full data; omitted arrays reset to defaults. Archive with
archived:true and the current version. Historical revisions remain available.

Coverage is optional and limited to declared streams:
`threads: [{thread_id, through_message_id}]` and
`tasks: [{task_id, through_event_id}]`. Task coverage IDs must be linked task_ids.
IDs must be real events/messages in the exact scope and matching stream; zero
marks an initial checkpoint. Updates cannot drop or regress previous streams.
Review activity before advancing a checkpoint. Undeclared streams are not covered.
New messages/events produce unreflected counts, not automatic invalidation.

The response includes current linked task states even for a historical status,
freshness, warnings and stream coverage. A reported complete goal with an open
task produces a warning. Status is caller-reported and is never release authority.
pending_questions is currently summary text, not a canonical question workflow.
Do not place secrets, keys or raw transcripts in a status. Archival is not deletion.

## Preview budgets and cursors

Search uses literal keywords combined with AND, not semantic/vector retrieval
or caller-supplied search grammar. Default search includes current proposed and
active records; use `status: "archived"` explicitly for archived records.
The brief includes active knowledge, preferring pinned records.

Preview defaults are `limit: 20`, `preview_chars: 280`, `budget_chars: 12000`.
Ranges are 1..100 items, 0..1000 preview characters, and 256..64000 budget
characters. Budgets measure JavaScript string characters, **not tokens or
bytes**. For search/changes the budget covers serialized `items`; for context
it covers serialized knowledge/tasks/memories/decisions/Git sections, not the
whole response envelope. `knowledge_get` is full detail, not budgeted preview.

Search returns `items`, `next_cursor`, `has_more`, `truncated`, `used_chars`,
and `budget_unit: "chars"`. MCP `before_cursor` or CLI `--before` pages toward
older current records using the returned `next_cursor` and unchanged filters.
Changes returns ascending revision previews, including archival. Advance
`after_cursor`/CLI `--after` only after handling returned items, preserving the
same scope and filters. If the first item cannot fit, `required_chars` reports
the necessary budget and the changes cursor does not advance. Retry with more
space instead of repeatedly requesting the same undersized page.

## Explicit read-only Git collection

```bash
agent-bus git-track --project demo --team core --repo demo-repo --by context-writer --cwd "$PWD" --all-worktrees
agent-bus git-track --project demo --team core --repo demo-repo --by context-writer --cwd "$PWD" --watch 30
agent-bus git-overview --project demo --team core --repo demo-repo --stale-after-ms 300000
agent-bus git-history --project demo --team core --repo demo-repo --by context-writer --cwd "$PWD" --limit 20
```

MCP equivalents are `git_collect`, `git_overview`, and `git_history_import`:

```js
git_collect({ project: "demo", team: "core", repo_id: "demo-repo", by_agent: "context-writer", cwd: "/path/to/repository", all_worktrees: true })
git_overview({ project: "demo", team: "core", repo_id: "demo-repo", stale_after_ms: 300000 })
git_history_import({ project: "demo", team: "core", repo_id: "demo-repo", by_agent: "context-writer", cwd: "/path/to/repository", limit: 20 })
```

Only explicitly enrolled repositories are scanned. `--all-worktrees` includes
linked worktrees of that clone, not unrelated clones or machines. `--watch`
runs in the foreground until Ctrl-C, accepts 5..86400 seconds, and installs no
background service. Reporting appends bus records but does not mutate Git: no
fetch, checkout, merge, rebase, reset, deletion, or cleanup.

Choose one stable `repo_id` for the logical repository across machines. The
collector derives `clone_id` from hostname plus common Git directory and
`worktree_id` from hostname plus checkout path. Moving a checkout or renaming
a host changes these IDs. `by_agent` is the reporter, not inferred ownership
of edits in a shared checkout. A task association is not an edit lock.

The snapshot records HEAD/branch, dirty counts, bounded changed paths, upstream
and target SHAs, consistency/errors, timestamps, and coverage. A local dirty
fingerprint may read changed file bytes; only the digest, not source or diff
contents, is recorded. Ignored files are excluded from working-tree status;
this does not exclude already tracked paths from commit history.

`ahead`/`behind` compare HEAD to the cached upstream, not the target.
`target_ancestor` means HEAD is an ancestor of the recorded target SHA.
The default target is cached `refs/remotes/origin/main`; override with `--target`
or MCP `target_ref`. No fetch is performed. Missing refs yield null/unknown,
not proof that work is unmerged. Squash/rebase/cherry-pick and later reverts
prevent ancestry from proving current effective integration or deployment.

The overview uses a five-minute default freshness threshold. Stale, inconsistent,
errored, or truncated snapshots have `status: "unknown"`. Empty overlap results
are not a guarantee of safety: collection is bounded, ignored files are absent,
and reports can be stale. Cross-team overlap warnings expose overlap existence
on a visible path, not the other team's private details. No automatic cleanup,
branch deletion, merge, or deployment follows an observation.

### Page through the Git overview

`git_overview` returns `observations`, `has_more`, and an opaque string
`next_cursor` (null on the last page). The default page size is 50; `limit`
accepts 1..100. Pass a non-null `next_cursor` unchanged as `before_cursor`,
keeping project/team/repository/clone/worktree filters unchanged. Unlike
knowledge cursors, this cursor is a string, not a numeric revision ID.

For example, only if the previous response returned `next_cursor:
"1700000000000:42"`, continue with:

```js
git_overview({ project: "demo", team: "core", repo_id: "demo-repo", stale_after_ms: 300000, before_cursor: "1700000000000:42" })
```

The CLI equivalent uses the returned string in `--before`:

```bash
agent-bus git-overview --project demo --team core --repo demo-repo --stale-after-ms 300000 --before "1700000000000:42"
```

Pages select each worktree's latest report, ordered by `observed_at` then `id`
descending. This is live pagination, not a frozen snapshot: reports added ahead
of the cursor require refreshing from the first page. The Git UI's **Load more**
appends pages; refresh restarts the listing. A first page is not an inventory
of every worktree. `truncated` mirrors `has_more`; `conflicts_truncated` separately
marks bounded overlap warnings, and snapshot/provider truncation describes
collection coverage. Reaching the last page does not make collected evidence
complete or authoritative.

### Optional GitHub metadata

For an exact ancestry check, add `--github-revision <full-HEAD-SHA>`
(MCP: `github_revision`). This requires `--github` and every selected
worktree must have that HEAD. The collector compares the revision to the
provider's observed target SHA, not a moving branch name. Without this
option, there is no extra comparison request. Target lookup requires the exact
`refs/heads/<branch>` reference; a tag or commit cannot stand in for the branch.

`provider.revision_comparison` preserves both SHAs and the result.
`ahead` means the selected target is ahead of and contains the revision;
`identical` means the SHAs match. `behind` and `diverged` mean the
revision is not an ancestor of that target. They do not rule out squash
merges or cherry-picks. Ancestry also survives a revert, so inclusion cannot
prove a change remains effective or deployed. Direct reports are untrusted
caller evidence, not server attestation.

The collector uses GitHub's [compare commits API](https://docs.github.com/en/rest/commits/commits#compare-two-commits).

```bash
agent-bus git-track --project demo --team core --repo demo-repo --by context-writer --cwd "$PWD" --github OWNER/REPO --github-target main
```

This explicitly opts into network reads using authenticated `gh`. `OWNER/REPO`
must match the checkout's GitHub `origin`; a mismatch aborts collection.
MCP `git_collect` accepts `github` and `github_target`. Provider target/PR
metadata and its observation time are separate from cached Git refs; a live
provider read does not refresh local refs. The PR window is at most 100 recently
updated PRs across base branches; compare each `base_ref` to the intended target.
Missing from this window does not mean unmerged. Results can be truncated.
Collected reports remain caller-reported, not a server-attested
approval or an enforced merge gate. No token belongs in command arguments or
stored knowledge.

### Bounded file history

`git-history`/`git_history_import` reads at most 1..100 commits (default 50)
reachable from the selected checkout HEAD. It imports commit SHA, timestamp,
subject, and at most 500 changed paths per commit as `kind: "file"` knowledge
under `git:<sha>`. It does not import full source, patches, or message bodies.
Existing keys are skipped, not overwritten. The imported path list also has a
16000-character serialized JSON budget, so long paths can reduce the count below
500. Either path bound sets `paths_truncated: true` when paths are omitted;
inspect that flag in detail. The commit-count bound also means historical
coverage is partial. Subjects are untrusted
historical descriptions; imported integration/deployment are `unverified`.

## Not implemented by this feature

Semantic vectors, server webhook-based repository auto-discovery, automatic
ownership inference, and enforced Git merge/deploy gates are deferred. Existing
task review rules are unchanged and do not turn these knowledge/Git records
into provider verification. No publication or production deployment is implied
by the presence of these source interfaces.

## When keyword results repeat

Search defaults to newest first. For overlapping reports, use a keyword query
with `order: "relevance"` (CLI: `--order relevance`). Within each window of
64 scoped matches it shows different titles and summaries before repetitions.
Nothing is merged or hidden: matching summaries can cite different evidence.
This uses lexical matches, not semantic embeddings or a project-wide ranking.

Continue the same search with `next_rank_cursor` as `rank_cursor` (CLI:
`--rank-cursor`). Keep all filters and order unchanged. If a window changed,
restart without the cursor. Expand the selected key and version to inspect
the actual evidence; a high rank or pin is not verification.

## Focused brief

Use `project_context({project:"demo",team:"core",query:"retry policy"})` or
search Project brief. Supply a phrase, file path or task reference such as
`#17`. The exact scope matters: omit team for unteamed work only. Specifying
`repo_id` excludes tasks and tests because they lack repository identities.
Omit `view`, `limit` and `preview_chars`. Queries accept 1-500 nonblank
characters; `budget_chars` bounds the result JSON (1,024-32,000; default 4,000).

The reader uses up to 64 recent candidates per kind: active knowledge heads,
current decisions, open questions, unfinished tasks and reported tests.
It ranks text and exact references, then favors a mix of source types.
At most eight previews are returned. Use each `lookup` when available;
otherwise verify the source ID manually. Evidence is not an instruction,
proof of deployment or permission. No chat transcript is copied or indexed.
Results are rebuilt on read, so a revision replaces the previous preview
and archived knowledge drops out without deleting version history.

`no_match` describes this limited window only. Try a shorter phrase or
a dedicated history search. For `budget_exhausted`, increase the budget.
See [retrieval evaluation](brief-evaluation.md) for measured limitations.
