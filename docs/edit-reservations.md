# Advisory Edit Reservations

Use reservations to announce intended edits before multiple agents work in an
enrolled repository. They complement task edit scopes; they do not replace task
claims, review gates, permission to edit, or filesystem locks. Git is unchanged.

## Acquire Before Editing

Register the reporting agent first. Use one logical `repo_id` for all clones of
the same repository. Project and team must be exact; omitted team means
unteamed, not all teams. Paths are canonical repository-relative files, or
directory subtrees ending in `/`. `src/app.ts` does not match `src/app.tsx`;
`src/` matches files beneath it. Globs, absolute paths and traversal are rejected.

```json
{
  "project": "demo",
  "team": "core",
  "repo_id": "demo-repo",
  "by_agent": "editor",
  "request_id": "07902953-9421-49b4-9783-6acfa72873e5",
  "paths": ["src/editor/", "test/editor.ts"],
  "ttl_seconds": 900
}
```

Send this to `edit_reserve`, or use
`agent-bus edit-reserve --file reservation.json`. Generate a new UUID for each
new intention. Retry a lost response with the **same request ID and input**:
replay returns the existing reservation without extending or reviving it.
Reusing that ID with different input is rejected. Optional `task_id` must be
in the same project/team. Limits: 100 paths, 500 characters per path, 16,000
serialized path characters, and expiry between 60 and 3,600 seconds.

Acquisition checks live overlaps atomically. A conflict rejects by default;
coordinate with the holder before deliberately setting `allow_conflicts:true`.
An override is only advisory coordination, never permission to overwrite work.
Warnings from other teams reveal overlapping requested paths only, not their
agent identities, task IDs or unrelated paths. Warning previews may be bounded;
`conflicts_truncated` means more warnings exist, not that no conflict exists.

## Inspect, Renew, Release

`edit_reservations` requires `project` and `repo_id`, with optional `team`.
Its default `state` is `active`; use `expired`, `released`, or `all` for recovery.
Continue with `before_id=next_cursor` and unchanged filters while `has_more`.
`as_of` is the server's evaluation time, not a live filesystem observation.

`edit_reservation_update` requires the same scope, `by_agent`, `reservation_id`,
current `expected_version`, and `action`:

- `renew`: extend a live reservation with optional `ttl_seconds` (default900).
  Conflicts are checked again. Expired reservations require a fresh acquire.
- `release`: relinquish the reservation after edits; omit `ttl_seconds`.

Only the holder may update. Stale versions fail rather than overwriting newer
state. Task movement can invalidate renewal; release remains a cleanup path.
The corresponding CLI commands are `edit-reservations --file query.json` and
`edit-reservation-update --file update.json`. Both accept the MCP JSON shape.

Expired and released records remain visible; reading does not renew anything.
Expiry does **not** prove an agent stopped editing. Missing reservations do
not prove a file is free. Contact the holder before recovering work; never
delete or reset files or worktrees based on a reservation report.

## Enroll a Task Guard

For an `edit_files` or `propose_patch` task, include its `task_id` when acquiring
the reservation. Its canonical paths must cover every task `edit_scope` path.
Legacy glob scopes and empty scopes cannot enroll; do not guess their meaning.
Extra reserved paths do not expand permission to edit beyond the task scope.

Pass `edit_reservation` to `claim_task` or a `work_attempt_update` start:

```json
{"repo_id":"demo-repo","reservation_id":17,"expected_version":1}
```

Use the actual ID and current reservation version. Claim/start checks and
binding changes are atomic. The binding persists through release, handoff and
expiry. Later claims and attempt starts check it even when the argument is
omitted. Changed holder, scope or edit paths require an explicit fresh binding
to a live owned reservation. One enrolled task stays within one logical repo;
create a separate task for another repository. Unenrolled tasks are unchanged.
Moving away and back does not restore an old binding. Releasing and reclaiming
the task also requires an explicit refresh, even for the same holder.

A running attempt pins the accepted reservation. Renew the reservation before
renewing the attempt; an attempt lease cannot extend past its reservation's
current expiry. Renewal cannot silently switch to another reservation. Failed
checks leave task ownership, bindings and attempts unchanged. Existing task
`allow_conflicts` does not bypass this check: only the reservation's explicit
conflict override applies, with bounded warnings in `edit_guard`.
Guard conflicts cover the task's edit paths. Renewing a broader reservation
checks all its reserved paths, so that renewal can report additional conflicts
outside this task's scope. Resolve those before renewing the reservation.

`work_attempts` exposes the current advisory guard and each attempt's pinned
reservation. Missing, expired, released, stale and overridden states are not
evidence that files are safe to edit. Finish/reconcile retain their existing
lease and authority rules but do not require a live reservation. Neither task
completion nor attempt completion automatically releases a reservation.

CLI claim example:

```sh
agent-bus task-claim 42 --agent editor \
  --reservation-repo demo-repo --reservation-id 17 --reservation-version 1
```

The same three options apply to `work-attempt-update --action start`. Omit
them on renewal/finish; those operations use the attempt's pinned reference.
