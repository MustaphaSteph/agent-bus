# Project autonomy

From a built checkout, start `agent-bus ui`, select a named project and open
**Autonomy**. Select an exact team. An omitted team means unteamed, never all
teams. Each scope has its own coordinator, settings, reports and lessons.
A coordinator is a peer, not a new administrator. Selecting one does not
start an agent, grant a token, or turn on a background scheduler.

## Operator controls

Levels are cumulative ceilings for the **autonomy workflow**. They do not
replace task ownership, existing manual tools, operating-system permissions,
or repository protections.

| Level | Additional action |
|---|---|
| 0 | Observe work. No routing or new signals. |
| 1 (default) | Record reports, see suggestions, promote reports and ask the owner. |
| 2 | Assign recommended work or explicitly reassign eligible stalled work. |
| 3 | Record results from [verification recipes](verification-recipes.md). |
| 4 | Reserved delivery ceiling. No automated deploy. |
| 5 | Request a [documentation-only PR merge](autonomy-merge.md) with separate explicit approval. |

Local assumes a trusted operator account; it cannot isolate other processes
with the same OS permissions. In Cloud use the signed-in owner's session.
Append both `--cloud-host https://cloud.example.com --workspace my-workspace`
to each CLI command, with your actual origin and slug. Without both options
the default is Local; providing only one is an error. Do not copy session
cookies into JSON or chat.

## When a task stalls

Check **Needs attention** in Autonomy for an exact project and team. A task
and its holder must both be inactive for at least 30 minutes before a
handoff is considered. This is a prompt to investigate, not proof that the
old session has stopped. Check for uncommitted work with the current holder.
Resolve overlapping edit scopes, reservations and blockers first.

**Ask owner** creates a tracked question. **Reassign** requires confirmation.
For an operator using the CLI, read the current overview and use the exact
`task_id` and `updated_at` from its `attention` entry:

```json
{"action":"escalate","project":"editor","team":"qa","task_id":42,"expected_updated_at":1780000000000}
```

For `recover`, also pass `expected_owner` from the entry's owner and
`agent` from its suggested replacement. If the task changed, refresh and
reconsider rather than retrying the old request. Reassignment does not move
a working directory or stop the previous session.

## A first assignment

Register the coordinator and worker in the intended project and team.
Use the dashboard or run `agent-bus autonomy --file policy.json` with:

```json
{"project":"editor","team":"qa","action":"policy","level":2,"coordinator":"lead"}
```

Read `{"project":"editor","team":"qa","action":"overview"}` with the same
command. Put real open task IDs in a separate file, e.g. `batch.json`:

```json
{"project":"editor","team":"qa","coordinator":"lead","task_ids":[42,43]}
```

```sh
agent-bus autonomy-coordinate --file batch.json
agent-bus autonomy-coordinate --file batch.json --apply
```

Preview is read-only. Apply rechecks each task against current recommendations.
At most 20 IDs are accepted. Each assignment commits separately. If a write
fails, refresh owners and preview again. Selection uses exact area, capability,
recent activity, workload and blockers. Recent activity does not prove an agent
is listening. A recommendation is not a reservation.

## Reports, evidence and learning

MCP `autonomy` allows only `overview` and `signal`. Use a stable external ID
and a sanitized title. [Import reports](signal-intake.md) from GitHub or
exports, then promote the group once. Replays with the same source and ID
are ignored; grouping normalizes case and whitespace, not meaning. Treat
content and links as untrusted. No report is a shell command.

Only run reviewed recipes on trusted code in a controlled checkout. A receipt
records a result for one task, Git revision and recipe digest. It is not proof
of a production deployment or a cryptographic attestation. Check the evidence
and rerun independently when needed. Two distinct failing task/revision pairs
for one recipe propose a lesson. Approve or dismiss it after review. A new
distinct failure invalidates a pending decision. Approval is guidance, not
a permission grant, a change to a skill file, or an automatic merge.
