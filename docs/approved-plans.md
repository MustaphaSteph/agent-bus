# Operator-approved plans

An active knowledge entry or goal card is not human approval. The Local
operator can approve an exact existing `kind: plan` knowledge revision and
declare up to 25 affected tasks. Approval is separate immutable history;
it never rewrites the source plan, task instructions, Git or files.

```bash
agent-bus plan get --project demo --team core --repo app
agent-bus plan approve plan:release --project demo --team core --repo app \
  --expected-version 2 --expected-approval-id 0 --task-ids 12,13 \
  --reason "Reviewed the proposed rollout and affected tasks"
```

Use the current approval ID after the first approval, not `0`. The knowledge
version and approval ID are different counters. Read full knowledge before
approval. A successor must include every previously enrolled task. A task can
belong to only one approved plan scope. Coverage is declared tasks, not an
inferred dependency graph. `--task-ids none` means an empty declaration.

Approval gates each declared task and interrupts its running attempt. It does
not stop a model process or prove effects were rolled back. Inspect effects and
reconcile uncertain attempts before clearing the gate:

```bash
agent-bus plan reconcile-task 12 --project demo --team core --repo app \
  --expected-approval-id 1 --confirmed-effects-reviewed \
  --reason "Inspected prior edits and resolved the old attempt"
```

Use the actual returned approval ID. False confirmation, stale IDs, wrong scope
and unresolved attempts reject. Starting, renewing, finishing or completing a
gated task rejects. After reconciliation, start a new attempt with
`--plan-revision` equal to the approved knowledge version and `--plan-approval-id`
equal to the exact current approval ID. A version integer alone is ambiguous
across different plan keys. The service separately
binds it to the exact approval. Old reported integers are not approval proof.

Each replacement queues fresh revalidation work and clears prior review
verdicts. Completion and positive review require a successful attempt bound to
the current approval; success under an older plan cannot satisfy the new plan.

Agents use read-only `approved_plan_get` over MCP. There are no MCP approval or
reconciliation write tools. Local operator attribution is not authenticated
identity: a process with Local CLI/database access has the same authority.
Approval never authorizes model charges, commits, pushes, deployments or npm.

Tasks with no approved-plan association keep their prior behavior.

## Local UI

Open **Approved plans** in the Local cockpit (`/approved-plans`). Enter the exact
project, team and repository; empty team/repository means none, never all scopes.
Read the current approval, its full pinned source and declared task gates.

Enter the plan knowledge key, expected knowledge version and current approval
head ID (`0` only for the first approval). **Inspect full revision** displays the
full exact current knowledge revision, including provenance. Explicitly declare
up to 25 distinct task IDs, or `none`, and a reason. Confirm source inspection,
then **Preview approval**. Review the exact scope, old/new plan references,
complete task declaration and effects before separately confirming approval.
Successors must retain every previously enrolled task. Messages, goal cards and
active knowledge never imply approval.

The page also helps you choose and compare, without changing anything:

- **Plans in this scope** lists the newest proposed and active plan revisions in
  the exact scope. A plan is marked **Approved**, or **Changed since approval
  (vA to vB)** when a newer version exists. Choosing one fills the key and
  version and inspects it.
- **Changes since approval #N** compares the inspected revision with the
  approved one: changed title, summary, status or linked task, and a line diff
  of the plan text. Very large plans fall back to reading both in full.
- **Tasks in this scope** lists tasks in the exact project and team (no team
  means tasks with no team). Declared tasks stay checked and locked. Checking a
  task fills the task-ID field; IDs you type that aren't listed are kept.

These lists come from read-only `GET /api/approved-plans/plans` and
`GET /api/approved-plans/tasks`, with the same loopback, same-origin and UI
header checks as the other reads. Approval still needs the full preview and
confirmation above.

**Inspect prior effects** is a separate task-specific read. It shows task state,
prior attempt reports, Git citations and work events in
the current task scope. Inspect actual files and external effects too. Unresolved
attempts must be reconciled separately by their owner through the
existing attempt workflow; the UI does not impersonate that owner, stop
processes, reconcile attempts or roll back effects. Inspect again afterward,
enter an effects-review reason, explicitly confirm that review, preview the
reconciliation and then confirm it. This clears only the plan-change gate; it
does not complete the task or approve old effects. Missing prior-scope records
are not evidence that no effects occurred; the Bus still rejects unresolved work.

Inspection and preview receipts expire after 15 minutes and are bound to the
server instance and inspected data. Changed source revisions, approval heads,
task scopes or preview snapshots reject; inspect again instead of resubmitting
an old decision. Navigation and edited scope fields invalidate pending UI reads,
previews and consent. A lost write response is not proof of failure: read the
current approval before deciding again. No writes are automatically retried.
Bounded effects histories fail closed when too large for this UI.

All writes use the existing loopback, same-origin, JSON and per-server UI token
protections, with an additional signed preview receipt. Local operator
attribution remains reported rather than authenticated human identity. The UI
does not register an agent or authorize charges, commits, pushes or deployment.
