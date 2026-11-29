# Git Recovery Review

The source-checkout `git_attention` tool brings reported worktree state, expired
edit reservations, and completed-task delivery gaps into one read-only workflow.
It does not run Git, inspect the filesystem, change tasks, or clear reservations.

```json
{
  "project": "demo",
  "team": "core",
  "repo_id": "application",
  "target_ref": "refs/heads/main",
  "section": "completed_tasks",
  "limit": 20,
  "budget_chars": 12000
}
```

Use the MCP tool or `agent-bus git-attention --file query.json`. In the Local
Git view, select **Recovery review**, the repository and target, then a section:

- `worktrees`: latest reported snapshot for each clone/worktree. A stale report
  does not mean the worktree disappeared or was abandoned. Dirty state describes
  the snapshot, not the current disk. The reporter is not a verified file owner.
- `expired_reservations`: unreleased reservations whose expiry has passed.
  Expiry does not prove the editor stopped. Contact the holder before proceeding;
  an expired reservation needs fresh acquisition, not renewal.
- `completed_tasks`: completed tasks explicitly linked to this repository. The
  latest exact-scope attempt's finishing observation is used, even if a newer
  report exists. Missing finish evidence stays unknown. Legacy tasks with no
  attempt use a separately labeled task report, never proof of a finished tree.

## Read The Evidence Literally

Ahead/behind refers to the **cached upstream**, not the selected integration
target. Ahead does not prove commits are unpublished. Target changes never
revive an older snapshot that happens to match the requested target.

Integration and push pointers use the exact reported HEAD and requested target.
A repeated observation of the same HEAD keeps the corresponding delivery
evidence. A later `failed` or `unknown` correction is not replaced by an older
success. Squash/rebase result revisions remain separate from source revisions.
Reported integration does not establish that changes survived a later revert,
or that any deployment occurred. Inspect [delivery history](git-delivery.md).

An empty report does **not** certify a repository is clear. Coverage is always
explicitly incomplete: unreported worktrees, tasks without repository links,
older attempts, and current remote state are not exhaustively evaluated.
Missing or malformed evidence produces unknowns, not invented certainty.

## Continue Safely

Each call examines a bounded candidate window and returns at most `limit` items.
An empty window can still have `has_more:true`. Continue with
`before_cursor:next_cursor`, retaining scope, section, target and freshness.
The cursor is a live scan, not a frozen snapshot; refresh for newly eligible work.
If the next complete item cannot fit, retry with `budget_chars:required_chars`.
No qualifying item is skipped merely because its serialized data was too large.
The budget counts JSON characters in `items`, not tokens or transport overhead.

## Recovery Is An Explicit Decision

1. Inspect the relevant task, attempt, current worktree, reservation or exact
   revision delivery history. A current worktree may differ from a pinned finish.
2. Explicitly collect fresh metadata when authorized. Collection does not fetch
   or repair Git; optional provider checks have separate access requirements.
3. Contact the reporter/holder, or create a scoped investigation task or owner
   question through the existing workflow. Do not infer edit authority from a
   displayed name, completed task, expired lease or missing report.
4. Record observed delivery evidence or reconcile an uncertain attempt only
   through its existing permission, lease, revision and review gates.

Never automatically release, reassign, replay unknown side effects, fetch,
checkout, merge, push or delete a worktree to make a warning disappear.

## Verification

Run `npm run test:git-attention` for isolated domain, MCP, CLI and HTTP checks.
`npm run test:git-attention:browser` also requires Playwright and a Chrome
installation. Set `AGENT_BUS_PLAYWRIGHT_PATH` to an existing Playwright ESM entry
point when it is supplied outside this checkout. `AGENT_BUS_BROWSER_CHANNEL`
selects another installed channel. Fixtures use temporary storage, never the
operator's real bus. Browser success is not real agent-host or deployment proof.
