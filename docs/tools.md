# MCP tools reference

For [Live plans](live-plans.md), use `knowledge_write` and `project_context`
with `view: "plan"` or `view: "catch_up"`. No additional server is needed.

`knowledge_recall({project, team, repo_id, query, key_prefix?, refresh_index?})`
offers bounded hybrid summary retrieval only for operator-enrolled Local
embedding scopes. Team/repository are explicit nullable values. Disabled mode
does literal summary matching without network access. `refresh_index` explicitly
embeds approved titles/summaries; it never downloads a model. Expand selected
citations using `knowledge_recall_expand` with the same scope and prefix.
See [semantic retrieval](semantic-retrieval.md) for consent, limits and the
local service protocol. Source revisions and recall scores do not grant approval.

`approved_plan_get({project, team?, repo_id?})` reads operator-approved knowledge
references and task reconciliation gates. Read the referenced revision before
starting. Agents cannot approve or clear gates through MCP. See
[operator-approved plans](approved-plans.md).

The separate `claude-channel` CLI now also connects to the Local SQLite bus.
Its `channel_complete` records a reply before a token-checked acknowledgement.
`codex-listen` uses the same local delivery path for dedicated App Server threads.
These are opt-in CLI adapters, not additional tools on the ordinary Local MCP
server; existing `inbox`, `reply` and `ack` contracts remain unchanged. Do not
consume a bridge agent's inbox from those ordinary tools concurrently.
In source builds, Codex interruption is confirmed only by a matching terminal
event, never by an interrupt-request response or transport shutdown. Uncertain
work remains pending for inspection; this is not an ordinary MCP tool change.

`receiver_check_start` explicitly opts into a harmless native-path challenge,
which may consume a model turn. `receiver_check_get` reads its original exact
scope and ID without receiving or acknowledging. Only native reply plus ack
can pass; stale bindings invalidate old results. Historical pass is not live
readiness or automatic wake proof. See [diagnostic setup](native-wake.md).

Every tool exposed by `agent-bus-mcp`. The first text content block returns JSON;
selected calls add a separate workflow-guidance block. Tool descriptions carry
When / Required workflow / Next. See [MCP workflow guidance](mcp-workflow.md).
Errors return
`{ error: { code, message } }` with `isError: true`.
Opt-in milestone maintenance: `memory_jobs` lists exact-scope job IDs;
`memory_job_get` expands one unapproved proposal; `memory_job_update` claims
or submits using a registered session, version and private receipt.
See [when to use the queue](memory-proposals.md). Not required for routine messages.
Filter submitted drafts using `review: "unreviewed" | "keep" | "dismiss"`.
Only the operator UI records this choice. A keep receipt is not verification.
After explicit operator publication, `memory_job_get.adoption` points to an
exact knowledge key and revision. Expand with `knowledge_get` in the same
project/team. Human-published revisions carry `publication.verification:
"reported_only"`; ordinary generic writes cannot replace their history.

To connect clients, use the [Local setup wizard](setup.md) (CLI 0.42.0+).
Setup installs skills and MCP configuration; it adds no local MCP tools.
## Project context tools

Source-checkout additions; restart/reconnect MCP after updating its server.
Do not assume these tools exist in a published package. See the
[project context guide](project-context.md) for examples and precise limits.
These calls require explicit `project`; omitted `team` means unteamed, not all
teams. No `area` or wildcard scopes. Existing tools below keep their semantics.

| Tool | Input and behavior |
|---|---|
| `git_attention` | Required exact project/team, `repo_id`, `target_ref`; section worktrees/expired_reservations/completed_tasks, freshness, `limit`, `budget_chars`, `before_cursor`. Bounded reported recovery signals, exact finish provenance and delivery pointers. No Git or task writes; empty pages are not clearance. [Workflow](git-attention.md). |
| `knowledge_assess` | Exact `project`, optional `team`/`repo_id`, `key`, `knowledge_version`, registered `by_agent`, UUID `request_id`, writer `expected_version`, `verdict`, `method`, `summary`, `observed_at`, `evidence`. Append a reported judgment, never approval. [Contract](knowledge-assessments.md). |
| `knowledge_assessments` | Exact knowledge target; optional `by_agent` (your Local writer version), `history`, `assessment_id`, `before_id`, `limit`, `budget_chars`. Current mode chooses latest per writer before paging; historical report lookup remains exact. |
| `knowledge_assessment_changes` | Exact project/team; optional repository filter and paired key/revision, `after_cursor`, `limit`, `budget_chars`. Ascending preview headers and exact expansion lookups. Separate handled cursor from content revisions; omitted repository includes all repos in scope. |
| `goal_status_write` | Required `project`, `goal_id`, `by_agent`, `title`, `expected_version`, `data`; optional `team`, `repo_id`, `archived`. Full status replacement, maintainer-only updates/handoff; use 0 to create. See the [status contract](project-context.md#current-goal-status). |
| `goal_status_get` | `project`, `goal_id`; optional `team`, `repo_id`, `version`, `stale_after_ms` (default 300000), `before_question_id`, `before_decision_id`. Returns the saved revision, current linked tasks, warnings, age, coverage, latest version and writer attribution. `live_links` pages current open questions and active decisions separately, including on historical reads. Local operator attribution is not authenticated identity. |
| `project_context` | `project`, optional `team`, `repo_id`, `limit`, `preview_chars`, `budget_chars`; bounded structured brief of active knowledge and recorded work |
| `knowledge_write` | Required `project`, `by_agent`, `key`, `expected_version`, `kind`, `status`, `title`, `summary`, `content`; optional `team`, `repo_id`, `task_id`, `paths`, `evidence`, `pinned`; appends a full revision |
| `knowledge_search` | `project`, optional `team`, `repo_id`, `path`, `commit`, `kind`, `task_id`, `query`, `status`, `pinned`, `limit`, `preview_chars`, `budget_chars`; current previews, default excluding archived. `commit` matches a whole cited commit reference (7-64 hex characters), not prose or a prefix. Default newest-first uses `before_cursor`. With a keyword query, `order=relevance` uses `rank_cursor` instead. A `query` first matches records containing every word. If none do, the first page falls back to records containing at least a third of the question's important words, ranked best match first, marked `match: "any_words"`, with no cursor. |
| `knowledge_get` | `project`, `key`, optional `team`, `repo_id`, `version`; full current or historical record, or null |
| `knowledge_changes` | `project`, optional `team`, `repo_id`, `path`, `kind`, `task_id`, `after_cursor`, `limit`, `preview_chars`, `budget_chars`; ascending revision previews including archival |
| `git_collect` | Required `project`, `repo_id`, `by_agent`, `cwd`; optional `team`, `target_ref`, `all_worktrees`, `task_id`, `github`, `github_target`, `github_revision`; read-only Git collection plus bus recording. Comparison requires `github` and the selected worktree HEAD. |
| `git_delivery_record` | Exact scope/repo, `by_agent`, UUID `request_id`, `observation_id`, `milestone`, `outcome`, `target_ref`, `observed_at`, `expected_version`, `summary`, citations. Records an independent reported milestone; result SHA and method/environment apply to integration/deployment. [Contract](git-delivery.md). |
| `git_delivery` | Exact scope/repo and full `revision`; optional `target_ref`, `environment`, `milestone`, `history`, `before_id`, `limit`. Latest per stream, or immutable history. No inferred approval. |
| `edit_reserve` | Required exact `project`, `repo_id`, `by_agent`, UUID `request_id`, `paths`; optional `team`, `task_id`, `ttl_seconds` (60..3600), explicit `allow_conflicts`. Expiring advisory intention, not a lock. |
| `edit_reservations` | Required `project`, `repo_id`; optional `team`, `state` (active/expired/released/all), `before_id`, `limit`; bounded read-only recovery list. |
| `edit_reservation_update` | Exact scope, `by_agent`, `reservation_id`, `expected_version`, `action` (renew/release); `ttl_seconds` only for renew. Holder-only CAS; expired cannot renew. See [workflow](edit-reservations.md). |
| `git_history_import` | Required `project`, `repo_id`, `by_agent`, `cwd`; optional `team`, `limit` (1..100); bounded commit metadata/path import, no source |
| `git_observe` | Required `project`, `repo_id`, `by_agent`, `clone_id`, `worktree_id`, `observation`; optional `team`, `task_id`; append a caller-reported snapshot |
| `git_overview` | `project`, optional `team`, `repo_id`, `clone_id`, `worktree_id`, `limit`, `stale_after_ms`, string `before_cursor`; latest reports, freshness and bounded path-overlap warnings. Follow `has_more`/`next_cursor` with unchanged filters; terminal cursor is null. Live `observed_at`/`id` descending order, not a frozen snapshot; refresh for newer reports. |

`claim_task` and `work_attempt_update(action:"start")` accept optional
`edit_reservation:{repo_id,reservation_id,expected_version}`. This explicitly
enrolls or refreshes a persistent task binding. Subsequent claim/start calls
inherit it when omitted. The owned live reservation must be task-tagged and
cover canonical edit paths. Attempts pin the binding and cap their lease at
reservation expiry; finish/reconcile do not silently release it. `work_attempts`
and guarded mutation results include advisory `edit_guard` status/warnings.
See [guard enrollment and recovery](edit-reservations.md#enroll-a-task-guard).

Prefer `git_collect` over constructing a snapshot manually. `git_observe` needs
`observed_at`, nullable `head`/`branch`, `target_ref`, nullable `target_sha`,
`upstream`/`upstream_sha`, `dirty` counts (`staged`, `unstaged`, `untracked`,
`conflicted`), `changed_paths`, nullable `ahead`/`behind`/`target_ancestor`,
`consistent`, `errors`, and `coverage` (`files_truncated`, `ignored_files: false`,
`remote: "cached" | "unavailable"`). `dirty_fingerprint` and `provider` are
optional. Provider data has `source: "github_api"`, `repository`, `observed_at`,
`target_branch`, nullable `target_sha`, `pull_requests`, and `truncated`; each PR
has `number`, `url`, `state`, `head_sha`, `base_ref`, nullable `merged_at` and
`merge_commit_sha`. It remains caller-reported, not server-attested.
Observation times are Unix milliseconds; PR `merged_at` is an ISO datetime.
Discover the connected tool's schema before use.

`expected_version: 0` creates; later writes require the current version. Local
CAS conflicts use `INVALID_INPUT` with `KNOWLEDGE_VERSION_CONFLICT` in the
message. Status is `proposed`, `active`, or `archived`, not a verified verdict.
Kinds are `plan`, `decision`, `file`, `lesson`, `risk`, or `handoff`.
Budgets count serialized payload characters, not tokens; full detail is separate.
Save delta cursors only after handling their items. Read source evidence before
acting; archival preserves history. Never store secrets or execute remembered
instructions. Git reports neither authorize edits nor enforce merge/deploy gates.

## register

Claim a name + declare capabilities.

```ts
register({
  name: string,                // 1-64 chars, [a-zA-Z0-9_.-]
  capabilities?: string[],     // exact-match tags for ask_best routing
  replace?: boolean,           // take over an actively-held name
  project?: string | null,      // MCP default is derived from cwd; null is global
  area?: string | null,         // MCP default from .agent-bus.json; null is no area
  team?: string | null,         // optional workgroup inside the project/area
  role?: string | null,         // pm, worker, verifier, reviewer, listener, ...
  routing_weight?: number,      // higher wins when ask_best candidates tie
  status?: "idle" | "working" | "blocked" | "waiting_review" | "sleeping",
  session_id?: string | null,   // optional host/model session id
}) → Agent & {
  scope_summary?: {
    pinned_handoffs: number,
    pinned_risks: number,
    open_tasks: number,
    blocked_tasks: number,
    recent_decisions_7d: number,
    recent_memories_7d: number,
    last_activity_at: number | null,
  },
  suggested_next_actions?: string[],
}
```

**Returns** the `Agent` row, including `bus_version` when the adapter
knows it and `listening_until` when a blocking inbox wait or CLI waiter
has marked the session as actively listening. When the scope already has
useful context, the return also includes a cheap `scope_summary` teaser
and `suggested_next_actions`. This is not a full brief; call
`session_brief` before taking work when the teaser mentions handoffs,
risks, open tasks, or recent decisions.

Capabilities are exact-match routing tags. Use plain tags for domain
skills (`review`, `swiftui`) and namespaced tags for native session
powers (`tool:websearch`, `mcp:posthog`, `skill:flowdeck`,
`subagent:Explore`). `mcp:posthog` does not match `posthog`.

**Errors**: `INVALID_INPUT` (bad name format), `NAME_TAKEN` (name active
within last 60s and `replace` not passed).

```js
register({ name: "worker-a", team: "frontend", capabilities: ["tests", "review"] })
// → { name: "worker-a", capabilities: ["tests","review"],
//     registered_at: ..., last_seen: ..., paused: false,
//     project: "agent-bus", area: "area-a", team: "frontend" }
```

## send

Fire-and-forget direct message. Returns immediately.

```ts
send({
  from: string,
  to: string,
  message: string,
  priority?: "low" | "normal" | "high" | "urgent",
  thread_id?: string,          // continue an existing thread; auto-generated otherwise
  work?: MessageWork,          // optional sender report; direct send only
}) → Message
```

**Errors**: `INVALID_INPUT`, `UNKNOWN_AGENT` (either `from` or `to` not registered).

```js
send({ from: "alpha", to: "beta", message: "hello" })
// → { id: 17, from_agent: "alpha", to_agent: "beta", kind: "msg",
//     content: "hello", thread_id: "t_kxxx_abc...", status: "pending", ... }
```

**Example: request a review without claiming approval**

```js
send({ from: "alpha", to: "beta", message: "I fixed inbox sorting. Please review.",
  work: { intent: "review_request", action_required: true, summary: "Inbox sorting fix",
    requested_action: "Review the ordering and the regression test.",
    outcome: "passed", test_scope: "Local sorting fixture", production_touched: "no",
    evidence: [{kind: "file", label: "Ordering fixture", ref: "test/sorting.ts:43"}] } })
```

Use `info` with `action_required: false` and no requested action. Use
`request`, `review_request`, or `owner_decision_request` with
`action_required: true` and an explicit `requested_action`. Keep the summary
to 240 characters. Reported outcomes are `passed`, `failed`, `blocked`,
`not_run`, or `unknown`. A passing report must identify its test scope and
at least one evidence reference. Production impact defaults to unknown.
Provide up to eight references as HTTPS links without credentials, commit
hashes, or repository-relative file locations. Paths do not transfer files.

Optional `task_id` uses the task's thread. A `goal_id` can have a `repo_id`;
linked records must exist in the exact applicable scope. Supplying both
does not establish a task-goal relationship. Inbox previews and status omit
evidence; use `get_message` for the full report. Sending does not approve
work, close a task, record an owner decision, or fetch linked resources.

## inbox

Read pending messages addressed to you.

```ts
inbox({
  agent: string,
  project?: string,            // optional exact project filter
  area?: string,               // optional exact area filter
  team?: string,               // concrete team only; "*" means all teams
  thread_id?: string,          // only consume this thread
  wait_s?: number,             // block up to N seconds for first arrival (max 110)
  claim_s?: number,            // at-least-once mode: keep pending, require ack
  since_id?: number,           // only return messages with id > this
  mark_delivered?: boolean,    // default true (ignored when claim_s set)
  limit?: number,              // default 50, max 500
}) → Message[]
```

Without `wait_s` it's a snapshot. With `wait_s` it blocks until a message
arrives or the timeout fires and marks the agent as `listening` until the
wait window expires. Thread/project/area/team filters apply before
delivery, so a thread-scoped inbox only consumes messages from that
thread and leaves unrelated pending messages queued.

**Without `claim_s`**: returned messages flip to `delivered` immediately.
At-most-once delivery.

**With `claim_s`**: returned messages stay `pending` with a
`claim_deadline`. Other inbox calls won't see them while the claim is
live. You **must** call `ack(message_id)` per message. If the claim
expires, the message becomes visible again.

Each claimed message also carries its own `claim_token` receipt and a
`claimed_at` lease start. Pass the token to `ack` to make sure you are
acknowledging your current lease. Acknowledge only the messages you
actually handled: in a batch, unacknowledged messages return after their
own claim expires.

**Errors**: `INVALID_INPUT`, `UNKNOWN_AGENT`.

```js
// Listener pattern
inbox({ agent: "alpha", wait_s: 110 })

// Team-only listener pattern
inbox({ agent: "alpha", team: "frontend", wait_s: 110 })

// At-least-once
inbox({ agent: "alpha", wait_s: 110, claim_s: 300 })
```

## inbox_status

Inspect an inbox without consuming messages. Use this when a coordinator
needs to distinguish "nothing unread" from "claimed/in flight" or "last
message already delivered". If message bodies may be huge, use
`inbox_previews` instead so the tool result stays small.

```ts
inbox_status({
  agent: string,
  project?: string,
  area?: string,
  team?: string,               // concrete team only; "*" means all teams
  thread_id?: string,
  since_id?: number,
  limit?: number,              // default 20, max 100 per section
}) -> {
  agent: string,
  unread: Message[],
  in_flight: Message[],
  delivered_recent: Message[],
  last_message: Message | null,
  next_claim_deadline: number | null,
  claims: Array<{              // live leases, soonest expiry first, max 50
    message_id: number,
    claimed_by: string | null,
    claimed_at: number | null, // null for claims made before this field existed
    claim_deadline: number,
    claim_age_ms: number | null,
    claim_expires_in_ms: number,
  }>,
  server_now: number,          // compare claim times against this, not your clock
  summary: string,
}
```

## inbox_previews

Preview pending inbox messages without consuming them and without
returning full message bodies. Use this before `inbox` when a worker may
have large messages queued.

```ts
inbox_previews({
  agent: string,
  project?: string,
  area?: string,
  team?: string,               // concrete team only; "*" means all teams
  thread_id?: string,
  since_id?: number,
  wait_s?: number,             // block up to N seconds for first arrival (max 110)
  limit?: number,              // default 20, max 100
  preview_chars?: number,      // default 300, max 4000
}) -> MessagePreview[]
```

`MessagePreview` has the same metadata as `Message`, but replaces
`content` with `content_preview`, `content_length`, and `truncated`.

## history_search

Use this read-only tool for questions like "When did we decide to keep the old parser?"
Choose one source kind, an exact project, and a literal phrase, entity or date filter.
Omitting team or area means records without that team or area, not every team or area.

```js
history_search({ project: "editor", team: "core", area: "ui", kind: "decision", query: "old parser" })
```

Each hit has a short excerpt around the matching text, the field that matched,
the recorder or sender, and a `lookup` containing a tool name and exact arguments.
For decisions, check status and provenance before relying on the source. To
inspect replaced decisions use `status:"superseded"` (default: active).
If the original source is chat, select `kind:"message"`. Both kinds support
`agent`, explicit `task_id` or `goal_id`, and creation times `since_ms`
(inclusive) and `until_ms` (exclusive); only messages support `thread_id`.
Task/goal filters on messages match structured links, not guesses from the body.
For messages, `file_path:"src/parser.ts"` matches a structured file reference
to that exact path, including one with a line or column. `commit:"a91f0b8"`
matches that exact stored hash ignoring case, not a prefix of a longer hash.
Combining filters requires both references on the same message. These are
citations by the sender, not proof that Git contains a change. No file is read.

Results are newest ID first, up to 20 per call (default 8); excerpts are at
most 180 Unicode characters. Each call examines up to 256 scoped candidates.
When `next_before_id` is non-null, pass it as `before_id` with the same filters:
even a page with no hits can have older matches. This is literal substring
search with SQLite's ASCII case folding, not semantic search. It never claims,
acknowledges, or fetches an external source.

**Retrieval evaluation:** `npm run test:history-search:scale` builds disposable
1,000- and 10,000-record histories and exercises the same bounded read used by
`history_search`. Across 13 labelled probes, three pages recovered 11 relevant
citations at 1,000 records but only two at 10,000. Following every cursor found
12 at both sizes, along with ten irrelevant literal matches; the paraphrase
was still missed. See the [fixture conditions, evidence checks and measurements](history-retrieval-evaluation.md).

A second disposable test (`npm run test:history-ranking`) compares six
ambiguous cases. Combining lexical results with canonical filters removed
eight irrelevant top-three hits, retained both conflicting proposals and still
missed the paraphrase. It exhausts the candidate pages; this is not a measure
of bounded lookup latency. A snapshot also kept stale terms after source
deletion and scope removal until rebuilt.

## thread_digest

Use this when returning to a known thread. Ask for the changes since the last
message you handled, not a replay of the entire conversation:

```js
thread_digest({ project: "editor", team: "core", thread_id: "t_review", after_message_id: 42 })
```

Items arrive oldest first in the exact project/team/area (omitted means unset).
Use `next_after_message_id` for another page; keep `through_message_id` to
resume later. Each item points to the original message and any decisions
explicitly sourced from it. Evidence is what the sender reported; a reply
does not prove a review passed. This read does not acknowledge or handle work.

## work_attempts

Read the execution history of a known task, without starting work, touching
presence, or consuming an inbox message:

```js
work_attempts({ project: "editor", team: "core", task_id: 42 })
```

Omitted area/team mean unset. The result includes queued work, recent events,
attempts and any unresolved scope-transfer notice. An assignment, another
person's task note, a request explicitly linked to the task and addressed to
its holder, or a request for review changes can queue work. A normal chat or
a holder's routine progress update does not. Use `next_before_id` for older
attempts and `next_before_event_id` for older events; the cursors are separate.
Old assignments aren't invented during migration. The first explicit start on
a legacy task with no work events records the assignment as *observed now*.

A finish can cite a task-linked Git observation. Read `git_observation_id`
and its compact `git_observation` on that attempt. The repository, worktree,
HEAD, reporter, dirty state and time are historical observations, not a fresh
checkout inspection. A null ID means no report was cited. Never substitute
the newest worktree observation or infer ownership from the reporter.

## work_attempt_update

For an opted-in session that already holds a claimed or working task:

1. Read `work_attempts`. If starting queued work, call `work_attempt_update`
   with the same exact scope and task ID, your registered `agent`, `session_id`,
   and `action:"start"`. One lease covers at most 32 ordered events from that
   task and holder. Save the returned attempt ID and private lease token. Do
   not post the token in a chat, report or memory.
2. During long-running work use `action:"renew"` with the ID and token before
   expiry (default lease 60 seconds, maximum 900). To finish, provide the ID,
   token, `action:"finish"`, a short summary, and an outcome of `succeeded`,
   `failed` or `blocked`. Retrying the identical finish is safe.
   For a Git-backed result you may include `git_observation_id`: the exact
   ID returned by a Git report tagged with this task. Only finish accepts it.
   Omit it for non-Git work. Include the same ID on an identical retry.
3. If the session crashes, an expired lease **does not authorize replay**.
   Inspect the actual result (for example, the target commit or job result).
   The current holder uses `action:"reconcile"`, attempt ID, outcome and
   summary; choose `retry` only if replay is appropriate. Three attempts per
   event are allowed. New feedback does not inherit an old batch's retry count.
4. When a task moves scope during uncertain work, the new timeline gives only
   a `scope_gate_event_id`. Pass it as `scope_event_id` **instead of** an
   attempt ID to reconcile. The old scope's session, lease, report and event
   IDs are not copied. Reconciliation does not start another attempt.

Re-registering the same active holder, session ID and exact scope preserves
an unexpired lease, even with `replace:true`. Registration does not renew it
or return its secret. For a takeover, use a fresh session ID: switching IDs
interrupts running attempts, and switching back cannot restore an old token.
An unchanged ID does not undo a pause, removal, handoff or scope change.

Local trusts processes with access to its database. A lease fences competing
session writes; it is not an OS security boundary or a guarantee that an
external operation happened exactly once. A plan revision here is reported
by the session, not verified approval. Attempt success does not complete a
task, approve a review, acknowledge a message, or authorize deployment.
Once a task starts using attempts, its ordinary completion path also requires
that outstanding work be reconciled, the current holder's events be handled,
and its latest attempt report success. Tasks that never enrolled retain their
previous completion rules. Failing or canceling a task is not a success report.

## get_message

Fetch one exact message by id. For huge messages, pass
`include_content:false` or `preview_chars` first, then fetch the full
content only when you really need it.

```ts
get_message({
  message_id: number,
  include_content?: boolean,   // false returns a preview instead of full content
  preview_chars?: number,      // also returns a preview
  project?: string,            // optional safety filter
  area?: string,               // optional safety filter
  team?: string,               // optional safety filter
}) -> {
  message: Message | MessagePreview,
  full_content_included: boolean,
  suggested_next_actions: string[],
}
```

When `project`, `area`, or `team` is provided, the message must belong
to that scope or the call returns `MESSAGE_NOT_FOUND`. This lets agents
fetch exact message ids without accidentally reading unrelated project
or team traffic.

## ack

Acknowledge a claimed message. Flips status to `delivered` and clears
the claim.

```ts
ack({
  agent: string,               // must equal message's to_agent
  message_id: number,
  claim_token?: string,        // receipt from inbox(claim_s) or ack_and_wait
}) → Message
```

Acknowledging an already acknowledged message is a no-op. Without
`claim_token` the behaviour is unchanged from earlier versions.

**Errors**: `MESSAGE_NOT_FOUND` (id doesn't exist), `INVALID_INPUT` (wrong
agent for that message), `CLAIM_RECEIPT_INVALID` (the token is not the
current lease, for example it was redelivered), `CLAIM_EXPIRED` (your
lease ran out; read the message again before acknowledging).

```js
ack({ agent: "alpha", message_id: 42, claim_token: "…" })
```

## ack_and_wait

One call per listener step: acknowledge the message you just handled,
then wait for the next one under a new claim. The newly returned
message is **not** acknowledged; handle it, then pass it as `ack` on the
next call. `inbox` and `ack` remain available separately.

```ts
ack_and_wait({
  agent: string,
  ack?: { message_id: number, claim_token?: string },
  request_id: string,          // 1-128 chars; new per step, reuse only to retry that step
  claim_s: number,             // 1-3600
  wait_s?: number,             // max 110
  limit?: number,              // default 1, max 25; each message has its own claim_token
  project?: string, area?: string, team?: string, thread_id?: string,
}) → {
  completed: { message_id: number, acknowledged_at: number | null } | null,
  messages: Message[],         // claimed, with claim_token
  replayed: boolean,           // true when a retry returned the original leases
  server_now: number,
}
```

If a response is lost, call again with the same `request_id`. While its
leases are live and unacknowledged you get the same messages and
receipts back, and the repeated `ack` is a no-op. Once those leases
expire, the same `request_id` claims fresh work. Reusing it with different
filters or `limit` is rejected. Request records are
pruned after an hour.

```js
let step = await ack_and_wait({ agent: "alpha", request_id: "s1", claim_s: 300, wait_s: 110 })
// handle step.messages[0], then:
step = await ack_and_wait({ agent: "alpha", request_id: "s2", claim_s: 300, wait_s: 110,
  ack: { message_id: step.messages[0].id, claim_token: step.messages[0].claim_token } })
```

## ask

Send a question and BLOCK until a `reply` lands or the timeout fires.
Use this only when the recipient is online/listening and the user needs
the answer to continue. If the recipient is stale or paused, `ask`
fails fast with `ASK_RECIPIENT_UNAVAILABLE` instead of burning the
timeout window.

```ts
ask({
  from: string,
  to: string,
  question: string,
  timeout_s?: number,          // default 60, max 110
  thread_id?: string,          // continue a thread
}) → Message                   // the reply message
```

**Errors**: `INVALID_INPUT`, `UNKNOWN_AGENT`, `ASK_CYCLE` (active
opposite ask would deadlock; stale opposite asks older than the active
ask window are ignored), `ASK_RECIPIENT_UNAVAILABLE`, `ASK_TIMEOUT`.

```js
const reply = await ask({
  from: "alpha", to: "beta", question: "what's 2+2?", timeout_s: 30
})
// → { kind: "reply", content: "4", reply_to: <ask_id>, ... }
```

## ask_async

Create an `ask` row and return immediately with the ask id, recipient
presence, and suggested next actions. Use this when the recipient may
not be listening, the answer can arrive later, or the work should not
block the current agent session.

```ts
ask_async({
  from: string,
  to: string,
  question: string,
  thread_id?: string,
}) → {
  ask: Message,                 // kind: "ask", status: "pending"
  recipient: AgentDirectoryEntry | null,
  suggested_next_actions: string[],
}
```

## ask_best

Route an `ask` to the most-recently-active agent that has the given
capability.

```ts
ask_best({
  from: string,
  capability: string,
  question: string,
  timeout_s?: number,
  thread_id?: string,
  project?: string,             // default asker's project; "*" searches globally
  area?: string,                // default asker's area; "*" searches every area
  team?: string,                // default asker's team; "*" searches every team
  role?: string,                // optional role filter
}) → Message                   // the reply
```

Picks the candidate with the most recent `last_seen` in the selected
project, area, and team, preferring higher `routing_weight` first. Refuses
matches where the candidate hasn't been seen in 5 minutes. If no
in-scope match exists, it fails with a hint to pass
`project: "*"`, `area: "*"`, and/or `team: "*"` for a broader search.

**Errors**: `UNKNOWN_AGENT` (no registered agent has the capability, or
the best match is stale), plus everything `ask` can throw.

```js
ask_best({ from: "human", capability: "react",
           question: "memoize this list?" })
```

## reply

Answer a pending ask or reply to a normal message. For asks, it inherits
the ask's thread_id and marks the ask answered. If `ask_id` points to a
normal `msg` or existing `reply`, `reply` infers the thread and creates
a threaded conversational reply instead of returning `ASK_NOT_FOUND`.

```ts
reply({
  from: string,                // ask recipient or message participant
  ask_id: number,
  answer: string,
}) → Message                   // the reply message
```

**Errors**: `ASK_NOT_FOUND`, `INVALID_INPUT` (wrong agent/not a
participant).

```js
reply({ from: "beta", ask_id: 42, answer: "4" })
```

## reply_thread

Continue an existing thread without remembering the exact recipient. It
sends to the last other participant in the thread, and creates a **real
threaded reply**: the message is `kind: "reply"` with `reply_to` set to
the thread's root (oldest) message. That groups every reply Slack-style
under one root, so the cockpit shows a "N replies → view thread"
affordance. Use this for conversational follow-ups; use `reply` to answer
a specific `ask` (which sets `reply_to` to that ask instead).

```ts
reply_thread({
  from: string,
  thread_id: string,
  message: string,
}) -> Message  // kind: "reply", reply_to: <thread root id>
```

## message_status / why_no_reply

Diagnose delivery, claim, reply, recipient presence, and related task
context for a single message. `why_no_reply` is the same diagnostic view
with ask/no-reply wording for coordinators.

```ts
message_status({ message_id: number }) -> {
  message: Message,
  reply: Message | null,
  recipient: AgentDirectoryEntry | null,
  related_task: Task | null,
  diagnostics: string[],
  suggested_next_actions: string[],
}

why_no_reply({ message_id: number }) -> same shape
```

## subscribe

Subscribe an agent to a channel.

```ts
subscribe({
  agent: string,
  channel: string,             // 1-64 chars, [a-zA-Z0-9_.:#-]
}) → Subscription
```

Idempotent — re-subscribing updates `subscribed_at`.

```js
subscribe({ agent: "worker-a", channel: "team-updates" })
// → { channel: "team-updates", agent: "worker-a", subscribed_at: ... }
```

## unsubscribe

Remove an agent from a channel.

```ts
unsubscribe({
  agent: string,
  channel: string,
}) → { ok: true }
```

No-op if not subscribed.

## send_channel

Broadcast a message to every subscriber. Fans out: one `messages` row
per subscriber. Sender excluded from the fan-out.

```ts
send_channel({
  from: string,
  channel: string,
  message: string,
  thread_id?: string,
}) → Message[]                 // one per recipient (could be empty)
```

**Errors**: `INVALID_INPUT`, `UNKNOWN_AGENT` (sender not registered).

```js
send_channel({ from: "alice", channel: "alerts",
               message: "deploy starting" })
```

## send_team / ask_team

Address the active members of a named team without managing a channel
subscription list. A team is neutral scope metadata; it does not impose
roles or behavior.

```ts
send_team({
  from: string,
  team?: string,                // default sender's team
  message: string,
  thread_id?: string,
  project?: string,             // default sender/session project
  area?: string,                // default sender/session area
  include_self?: boolean,
}) → Message[]

ask_team({
  from: string,
  team?: string,                // default sender's team
  question: string,
  timeout_s?: number,
  thread_id?: string,
  project?: string,
  area?: string,
  capability?: string,
  role?: string,
}) → Message
```

`send_team` fans out to active, non-paused, non-stale agents in the
selected team. `ask_team` picks the best active team member using the
same routing order as `ask_best` and can narrow by capability or role.

These tools are message routing only. They do not create tasks and will
not show up as `open_tasks` or `active_tasks` on `project_board` /
`team_board`. For board-visible team assignments, use `delegate_team`.

## subscribers

List the agents subscribed to a channel.

```ts
subscribers({ channel: string }) → string[]
```

```js
subscribers({ channel: "team-updates" }) // → ["worker-a","worker-b"]
```

## thread

Read every message in a thread, in chronological order.

```ts
thread({
  thread_id: string,
  limit?: number,              // default 200, max 1000
}) → Message[]
```

Useful for reconstructing a multi-message exchange.

## whois

List every registered agent with capabilities and last-seen.

```ts
whois({ project?: string, area?: string, team?: string }) → Agent[]   // "*" = all
```

## directory

List agents with derived status and active task metadata.

```ts
directory({ project?: string, area?: string, team?: string }) → AgentDirectoryEntry[]
```

Removed agents are hidden from `whois`, `directory`, routing, and inbox
delivery. Historical messages/tasks still keep their agent names for
audit.

## remove_agent

Remove one agent/member from the live roster while preserving message and
task history. If the agent holds active work, the tool refuses unless you
explicitly release that work.

```ts
remove_agent({
  name: string,
  release_tasks?: boolean,     // reopen active tasks held by this agent
  force?: boolean,             // currently equivalent to release_tasks
}) → {
  removed_agent: Agent,
  active_tasks: number[],
  released_tasks: number[],
  subscriptions_deleted: number,
  preserved_history: true,
}
```

**Errors**: `UNKNOWN_AGENT`, `AGENT_HAS_ACTIVE_TASKS`.

## delete_team

Delete a team scope from live boards. This tombstones live members in that
team, deletes their channel subscriptions, and clears the team label from
preserved history rows so the team disappears from scoped views. It does
not physically delete messages, tasks, decisions, memories, or test
evidence.

```ts
delete_team({
  team: string,
  project?: string,            // default current MCP project; "*" = all projects
  area?: string,               // default current MCP area; "*" = all areas
  release_tasks?: boolean,     // reopen active team tasks
  force?: boolean,             // currently equivalent to release_tasks
}) → {
  team: string,
  project: string | null,
  area: string | null,
  removed_agents: string[],
  active_tasks: number[],
  released_tasks: number[],
  unscoped: Record<string, number>,
  preserved_history: true,
}
```

**Errors**: `TEAM_NOT_FOUND`, `TEAM_HAS_ACTIVE_TASKS`.

## wait_for_agents

Wait for an expected team roster before the manager starts assigning
work.

```ts
wait_for_agents({
  names: string[],
  project?: string,            // concrete project or "*" for any
  area?: string,               // concrete area or "*" for any
  team?: string,               // concrete team or "*" for any
  timeout_s?: number,          // default 60, max 110
}) → {
  ready: AgentDirectoryEntry[],
  missing: string[],
  stale: AgentDirectoryEntry[],
  wrong_scope: Array<{
    name: string,
    project: string | null,
    area: string | null,
    team: string | null,
    expected_project: string | null,
    expected_area: string | null,
    expected_team: string | null,
  }>,
}
```

Use this when a coordinator knows the intended agents, such as
`worker-a`, `worker-b`, and `reviewer`, but some sessions may not have
registered yet.

## set_agent_status / sleep_agent / wake_agent

Update an agent's work state.

```ts
set_agent_status({ agent: string, status: "idle" | "working" | "blocked" | "waiting_review" | "sleeping" }) → Agent
sleep_agent({ agent: string }) → Agent
wake_agent({ agent: string }) → Agent
```

## recent

Read the most recent messages on the bus, regardless of who sent them or
who they're for. Doesn't flip status.

```ts
recent({ limit?: number, project?: string, area?: string, team?: string }) → Message[]    // default 50, max 500
```

Useful when you want to catch up on what's been happening. A concrete
project or area includes matching messages plus legacy/global null-scope
messages; `"*"` returns all for that dimension.

## create_task

Create a first-class unit of work. Tasks are queryable stateful work
items; messages and threads carry the discussion around them.

```ts
create_task({
  requested_by: string,
  title: string,               // 1-200 chars
  description?: string,
  thread_id?: string,          // auto-generated otherwise
  state?: "backlog" | "open",  // default open
  milestone?: string | null,   // free-form label such as "mvp"
  priority?: number,           // higher sorts first
  cwd?: string,                // target working directory
  blocked_on_task_id?: number, // soft dependency, no auto-unblock
  project?: string | null,      // default requester's project
  area?: string | null,         // default requester's area
  team?: string | null,         // default requester's team
  required_capability?: string | null,
  mode?: "investigate_only" | "propose_patch" | "edit_files" | "test_only",
  expected_output?: string | null,
  deadline_at?: number | null,  // ms epoch
  checkin_at?: number | null,   // ms epoch
  final_answer?: string | null,
  manager_reviewed?: boolean,
  file_scope?: string[],       // legacy/general scope
  edit_scope?: string[],       // files this task may modify
  read_scope?: string[],       // files this task may inspect
  ack_required?: boolean,
  review_required?: boolean,
  independent_review?: boolean, // reject holder/pending assignee as reviewer
  changed_files?: string[],
  phase?: string | null,
  session_id?: string | null,
  allow_conflicts?: boolean,
}) -> Task
```

Creates the task in `open` state by default. Use `state:"backlog"` for
ideas or parked work that should show on boards but should not be
claimable or block `review_gate`/`final_report` safety. `milestone` is a
free-form label only; it does not create hierarchy or automatic release
behavior. **Errors**: `INVALID_INPUT`, `UNKNOWN_AGENT`,
`TASK_NOT_FOUND` for a missing dependency.

## claim_task

Atomically claim an open task.

```ts
claim_task({
  agent: string,
  task_id: number,
  allow_conflicts?: boolean,
}) -> Task
```

Only succeeds when `state='open'` and `claimed_by IS NULL`; concurrent
claimers get `TASK_NOT_CLAIMABLE`.

## assign_task

Assign an open task directly to an agent.

```ts
assign_task({
  task_id: number,
  to_agent: string,
  allow_conflicts?: boolean,
  allow_pending_agent?: boolean,
}) -> Task
```

`assign_task` sends the assignee an inbox notification. If the agent is
not registered yet, pass `allow_pending_agent: true`; the task stays
open with `pending_assignee` and the assignee is notified when it
registers. Claiming, assignment, and conflict checks use `edit_scope`
by default for edit/propose tasks.

## delegate

High-level long-work primitive: create a task, assign it, require
acknowledgement by default, notify the assignee, and record a delegation
event. Use it instead of `ask` when the work can take longer than one
tool timeout.

```ts
delegate({
  from: string,
  to_agent: string,
  title: string,
  description?: string,
  thread_id?: string,
  milestone?: string | null,
  priority?: number,
  cwd?: string,
  blocked_on_task_id?: number,
  project?: string | null,
  area?: string | null,
  team?: string | null,
  required_capability?: string | null,
  mode?: "investigate_only" | "propose_patch" | "edit_files" | "test_only",
  expected_output?: string | null,
  deadline_at?: number | null,
  checkin_at?: number | null,
  file_scope?: string[],
  edit_scope?: string[],
  read_scope?: string[],
  ack_required?: boolean,      // default true
  review_required?: boolean,
  independent_review?: boolean,
  allow_pending_agent?: boolean,
  allow_conflicts?: boolean,
}) -> {
  task: Task,
  event: TaskEvent,
  assigned: boolean,
  pending: boolean,
  suggested_next_actions: string[],
}
```

## delegate_team

Team long-work primitive: create a board-visible tracked task for each
active matching member of a team. Use it instead of `send_team` when
the user expects work to appear on `team_board`, `kanban`, or `done`.

```ts
delegate_team({
  from: string,
  team?: string,                // default sender's team
  title: string,
  description?: string,
  thread_id?: string,           // shared by all created tasks
  milestone?: string | null,
  priority?: number,
  cwd?: string,
  project?: string | null,
  area?: string | null,
  required_capability?: string | null,
  capability?: string,          // filter recipients by capability
  role?: string,                // filter recipients by role
  mode?: "investigate_only" | "propose_patch" | "edit_files" | "test_only",
  expected_output?: string | null,
  deadline_at?: number | null,
  checkin_at?: number | null,
  file_scope?: string[],
  edit_scope?: string[],
  read_scope?: string[],
  ack_required?: boolean,       // default true
  review_required?: boolean,
  independent_review?: boolean,
  allow_conflicts?: boolean,
  include_self?: boolean,
  max_recipients?: number,
}) -> {
  team: string,
  thread_id: string,
  expected_count: number,
  delegated_count: number,
  tasks: DelegateResult[],
  skipped: { name: string, reason: string }[],
  suggested_next_actions: string[],
}
```

`delegate_team` only targets active, non-paused, non-stale registered
members in a concrete team. It reports skipped members, including
paused/stale agents, self, capability or role mismatches, and
`max_recipients` overflow.

## claim_best_task

Claim the highest-priority open task in the agent's project/area/team
that matches its capabilities. Backlog tasks are intentionally ignored
until promoted to `open`.

```ts
claim_best_task({
  agent: string,
  project?: string,
  area?: string,
  team?: string,
}) -> Task | null
```

## update_task

Update task metadata or move through the strict state machine.

```ts
update_task({
  agent: string,
  task_id: number,
  state?: "backlog" | "open" | "claimed" | "working" | "blocked" |
          "completed" | "failed" | "canceled",
  blocked_reason?: string | null,
  blocked_on_task_id?: number | null,
  result?: string | null,
  milestone?: string | null,
  priority?: number,
  mode?: "investigate_only" | "propose_patch" | "edit_files" | "test_only",
  expected_output?: string | null,
  deadline_at?: number | null,
  checkin_at?: number | null,
  final_answer?: string | null,
  manager_reviewed?: boolean,
  file_scope?: string[],
  edit_scope?: string[],
  read_scope?: string[],
  ack_required?: boolean,
  review_required?: boolean,
  independent_review?: boolean,
  review_state?: "none" | "pending" | "approved" | "changes_requested",
  reviewed_by?: string | null,
  review_notes?: string | null,
  changed_files?: string[],
  phase?: string | null,
  session_id?: string | null,
  allow_conflicts?: boolean,
}) -> Task
```

Allowed transitions:

| From | To |
|---|---|
| `backlog` | `open`, `canceled` |
| `open` | `backlog`, `claimed`, `canceled` |
| `claimed` | `working`, `completed`, `open`, `canceled`, `failed` |
| `working` | `blocked`, `completed`, `failed`, `canceled` |
| `blocked` | `working`, `completed`, `failed`, `canceled` |
| `completed`, `failed`, `canceled` | none |

Only the requester or holder can update. **Errors**:
`TASK_INVALID_TRANSITION`, `TASK_FORBIDDEN`, `TASK_NOT_FOUND`,
`TASK_SCOPE_CONFLICT`, `TASK_REVIEW_REQUIRED`, and for tasks with a
[brief](#task-briefs) `TASK_UNDERSTANDING_REQUIRED` and `TASK_PROOF_REQUIRED`.

`independent_review` is default false for compatibility. When true,
`submit_review` rejects the current `claimed_by` holder or
`pending_assignee` with `REVIEW_SELF_FORBIDDEN`; the requester may still
review because PM-requester review is the common workflow.
Only the requester can relax an existing review requirement. A generic
`update_task` cannot record an independent verdict or attribute a review
to another agent. When both flags are on, completion requires a current
approval from `submit_review` in the task's scope. An older task that shows
an approval but lacks this record needs a fresh review, not a rewritten task.

Moving a task to `backlog` parks it and clears the holder/pending
assignee/phase fields. `deadline_at` is surfaced as overdue for
open/claimed/working/blocked
tasks. `checkin_at` is surfaced as check-in due for claimed/working/
blocked tasks. These are computed when boards/cockpit are read; they do
not create task events or require a daemon.

## release_task

Return a held non-terminal task to `open` so another agent can claim it.

```ts
release_task({
  agent: string,
  task_id: number,
}) -> Task
```

The requester or current holder can release. Terminal tasks cannot be
released.

## Task briefs

A brief carries what the user wants to every agent that touches the task. It
is optional. Tasks without one behave as before.

```ts
brief: {
  user_request?: string,  // the user's exact words, up to 4000 characters
  goal: string,           // the result they want and why, up to 1000
  done_when: string[],    // 1-10 checkable results, up to 300 characters each
  limits?: string[],      // what must not change
  known?: string[],       // files, decisions, past attempts
  unsure?: string[],      // the sender's guesses
  small?: boolean,        // tiny clear job: skip confirming understanding
}
```

Pass `brief` to `create_task`, `delegate`, `delegate_team` or `update_task`.
The assignment notice includes it, so the next agent sees the user's words and
not only a title. For a task with a brief:

1. **Before `working`,** the holder calls `acknowledge_task` with
   `understanding`. The requester receives it and can correct it. Work does not
   wait for a reply. Not needed when `small` is true or the holder wrote the brief.
2. **Before `completed`,** the holder sends `done_check` with proof for every
   `done_when` item. `edit_files` tasks also need a passing test result and no
   failed check without a later pass. `test_only` tasks need any recorded result.
3. **Approval** needs `submit_review` with `solves_request: "yes"`, after the
   holder confirmed their understanding and proved every item.

Only the requester can change an existing brief. A changed brief, a new holder or
different proof makes an approved review pending again.
`get_task` shows `brief` and `brief_state` with the answers that still apply.

A brief is what an agent reported. It is not proof of who asked, and it does
not allow a commit, push, deploy or purchase. The checks confirm that proof was
written, not that it is true. Never put secrets in `user_request`.

**Errors**: `TASK_UNDERSTANDING_REQUIRED`, `TASK_PROOF_REQUIRED`,
`TASK_REVIEW_REQUIRED`.

## acknowledge_task / submit_review / handoff_task

Task receipts, review gates, and clean handoffs for multi-agent work.

```ts
acknowledge_task({
  agent: string,
  task_id: number,
  response: "claimed" | "declined" | "blocked",
  note?: string | null,
  understanding?: string | null,
}) -> Task

submit_review({
  reviewer: string,
  task_id: number,
  approved: boolean,
  notes?: string | null,
  solves_request?: "yes" | "partly" | "no",
}) -> Task

handoff_task({
  from_agent: string,
  task_id: number,
  to_agent?: string | null,
  reason: string,
  memory?: string | null,
}) -> { task: Task, memory: Memory | null, message: Message | null }
```

`submit_review(approved:true)` satisfies review-required tasks.
`handoff_task` records a pinned `handoff` memory and either reassigns or
releases the task.

## check_scope_conflicts / project_board

Manager safety views.

```ts
check_scope_conflicts({
  file_scope?: string[],
  edit_scope?: string[],
  project?: string | null,
  area?: string | null,
  team?: string | null,
  exclude_task_id?: number,
}) -> ScopeConflict[]

project_board({
  project?: string,
  area?: string,
  team?: string,
  limit?: number,
}) -> {
  agents: AgentDirectoryEntry[],
  open_tasks: Task[],
  active_tasks: Task[],
  blocked_tasks: Task[],
  backlog_tasks: Task[],
  waiting_review: Task[],
  waiting_acknowledgement: Task[],
  stale_tasks: Task[],
  scope_conflicts: { task_id: number, title: string, conflicts: ScopeConflict[] }[],
  pinned_risks: Memory[],
  pinned_handoffs: Memory[],
  suggested_next_actions: string[],
}

team_board({
  team: string,
  project?: string,
  area?: string,
  limit?: number,
}) -> ProjectBoard

activity({
  project?: string,
  area?: string,
  team?: string,
  since?: number,
  limit?: number,
}) -> ActivityItem[]

cockpit({
  project?: string,
  area?: string,
  team?: string,
  agent?: string,
  limit?: number,
}) -> {
  waiting_on: string[],
  ready: string[],
  blockers: string[],
  suggested_next_actions: string[],
  board: ProjectBoard,
}

now({
  agent: string,
  task_id?: number,
  phase?: string | null,
  note?: string | null,
  status?: "idle" | "working" | "blocked" | "waiting_review" | "sleeping",
}) -> {
  agent: Agent,
  task: Task | null,
  event: TaskEvent | null,
  suggested_next_actions: string[],
}
```

`check_scope_conflicts` compares active edit/propose tasks by
`edit_scope`. Verifier or test-only tasks can set a broad `read_scope`
without creating edit-conflict noise.
`activity` is the compact "what happened recently?" timeline across
messages, task events, test results, decisions, and memories. `cockpit`
is the coordinator next-action view. `now` is the agent self-status
helper: it updates visible status, optional task phase, and records a
task event when a note or phase is provided.

## list_tasks

List tasks sorted by `priority DESC, created_at ASC`.

```ts
list_tasks({
  state?: TaskState | TaskState[],
  claimed_by?: string,
  requested_by?: string,
  thread_id?: string,
  include_terminal?: boolean,  // default false
  limit?: number,              // default 100, max 500
  project?: string,             // concrete project or "*" for all
  area?: string,                // concrete area or "*" for all
  team?: string,                // concrete team or "*" for all
  required_capability?: string,
  mode?: "investigate_only" | "propose_patch" | "edit_files" | "test_only",
  milestone?: string,
  manager_reviewed?: boolean,
}) -> Task[]
```

By default terminal tasks (`completed`, `failed`, `canceled`) are hidden,
but backlog tasks are included so a manager can see parked ideas and
ready work together. Active tasks may include `stale: true` when the
holder has not heartbeated within `AGENT_BUS_TASK_STALE_MS` (default 5
minutes). Concrete project and area filters hide null-scope legacy
tasks; `project: "*"` and `area: "*"` return all projects/areas.

## get_task

Fetch a single task.

```ts
get_task({ task_id: number }) -> Task
```

**Errors**: `TASK_NOT_FOUND`.

## record_decision / list_decisions

Persist project decisions so agents do not repeat the same debate.

```ts
record_decision({
  by_agent: string,
  decision: string,
  rationale?: string | null,
  implemented?: boolean,
  source?: { kind: "agent" }
    | { kind: "external_quote", author: string, text: string, reference: string, occurred_at?: number }
    | { kind: "message", message_id: number, quote?: string },
  supersedes_id?: number,
  task_id?: number,
  goal_id?: string,
  repo_id?: string,
  project?: string | null,
  area?: string | null,
  team?: string | null,
}) -> Decision

list_decisions({
  project?: string,
  area?: string,
  team?: string,
  implemented?: boolean,
  id?: number,
  before_id?: number,
  status?: "active" | "superseded" | "all",
  query?: string,
  goal_id?: string,
  task_id?: number,
  repo_id?: string,
  exact_scope?: boolean,
  source_preview_chars?: number,
  since?: number,
  limit?: number,
}) -> Decision[]
```

Read active decisions before recording a new one. The summary is separate from
source wording. External quotes preserve the supplied author, reference and
exact text but are **unverified**. Message sources must exist in the exact
project/area/team scope; an optional quote must literally occur in that message.
The server derives source author/time and verification, never the caller.
Local messages are not authenticated human approval; names and scope filters
are not credentials. Source text is limited to 16,000 characters.
`occurred_at` is Unix milliseconds when known. Repository filters match exactly;
omitting `repo_id` lists all repositories in the selected scope.

`supersedes_id` appends a replacement without rewriting evidence. It requires
the same named recorder, exact scope and unchanged task/goal/repository links.
Only one successor can win; `DECISION_SUPERSEDED` means read the current record
before trying again. Linked tasks/goals must exist in scope; `repo_id` requires
`goal_id`. Sourced/linked decisions must use the recorder's exact current scope.

Lists default to active records and 240-character source previews. Use a
specific `id`, `status:"all"` and `source_preview_chars:16000` to expand historical
evidence. Results expose source verification, full text length, truncation,
status, supersedes_id and superseded_by. `query` is literal case-insensitive
substring search, not semantic search. Pages are chronological; pass the first
row's ID as `before_id` for older records. `exact_scope:true` requires a concrete
project and treats omitted area/team as unscoped; legacy broad filters remain
the default. Current briefs omit superseded records; activity retains history.
Team deletion unscopes records but preserves their original source scope.

The UI exposes the same read-only log under **Knowledge > Decisions**, with
area/status/search filters and source/history navigation. Recording a decision
does not itself invalidate tasks, approve releases, or notify all affected
owners; share the decision and recheck dependent work explicitly.

## question_open / question_list / question_get / question_follow / question_update

Shared owner questions use exact `project`, optional `area`, `team`, `repo_id`.
Omission means unscoped, not wildcard. See the [workflow and examples](owner-questions.md).

| Tool | Inputs and behavior |
| --- | --- |
| `question_open` | `by_agent`, `key`, `question`, `decision_maker`; optional `source`, `task_id`, `goal_id`, `duplicate_of`. Same key/wording is retry-safe. Explicit duplicates keep maker and links. |
| `question_list` | Optional `state` (default `open`), `query`, `task_id`, `goal_id`, `before_id`, `limit` (1..100). Bounded previews with `next_cursor`. |
| `question_get` | `question_id`; optional `before_event_id`, `limit`, `source_preview_chars` (0..16000, default 240). Includes sourced answer, `answer_current`, follower count and paged immutable events. |
| `question_follow` | `question_id`, `by_agent`. Retry-safe following; does not start a listener. |
| `question_update` | `question_id`, `by_agent`, `expected_version`, `action` (`answer`, `cancel`, `reopen`). Answer requires active sourced `decision_id`; cancel/reopen require `reason`. Only requester cancels. |

`QUESTION_CONFLICT` requires rereading/reconciliation, not a blind version bump.
`QUESTION_NOT_FOUND` also covers a mismatched scope. Superseding an answer decision
reopens its answered questions and queues scoped ID-only notices to followers and
task owners. Use optional `blocking_task_ids` at open for explicit review and
completion gates. `task_id` alone is informational. `TASK_QUESTION_BLOCKED`
includes the scoped question lookup. Resolving a blocker is not release
authority. The Local UI can create, answer, cancel and reopen questions with
reserved `human:local-ui` attribution. Its server-derived `local_operator` source
kind and `local_operator_reported` verification are output-only; ordinary tools
cannot supply them. Operator answers preserve exact wording and atomically link
the decision; replacing another recorder requires explicit override. Reconcile
with this history rather than impersonating the operator or overwriting their
decision. Compact wake integration remains pending.

## remember / list_memories / session_brief

To replace an older memory, use `supersedes_id` in its exact project, team
and area, including unset fields. A replacement changes the current project
brief without deleting the original; broad history listings still include it.

Persist structured session memory and generate startup/handoff context.

```ts
remember({
  by_agent: string,
  kind: "summary" | "handoff" | "risk" | "todo" | "fact" | "blocker" | "lesson" | "gotcha" | string,
  content: string,
  agent?: string | null,
  project?: string | null,
  area?: string | null,
  team?: string | null,
  task_id?: number | null,
  thread_id?: string | null,
  pinned?: boolean,
  supersedes_id?: number | null,
}) -> Memory

list_memories({
  project?: string,
  area?: string,
  team?: string,
  agent?: string,
  kind?: string,
  task_id?: number,
  thread_id?: string,
  pinned?: boolean,
  since?: number,
  limit?: number,
}) -> Memory[]

pin_memory({ memory_id: number }) -> Memory
unpin_memory({ memory_id: number }) -> Memory

session_brief({
  project?: string,
  area?: string,
  team?: string,
  agent?: string,
  limit?: number,
  recent_window_ms?: number,
}) -> {
  active_agents: AgentDirectoryEntry[],
  open_tasks: Task[],
  blocked_tasks: Task[],
  stale_tasks: Task[],
  recent_decisions: Decision[],
  pinned_memories: Memory[],
  recent_memories: Memory[],
  recent_messages: Message[],
  suggested_next_actions: string[],
}
```

`remember` defaults project/area to the recording agent when not supplied.
Pinned handoffs and pinned risks are surfaced first in `session_brief`
and never age out. Recent decisions, recent unpinned memories, and recent
messages use `recent_window_ms` (default seven days), so old team chatter
does not dominate a new session.

## record_task_event / list_task_events / task_result / cancel_task

Append durable task progress, fetch a full task evidence bundle, or
cancel work cleanly.

```ts
record_task_event({
  by_agent: string,
  task_id: number,
  event_type?: "note" | "phase" | "progress" | "log" | "result" | "cancel",
  message: string,
  phase?: string | null,       // also updates task.phase when present
  metadata?: Record<string, unknown>,
}) -> TaskEvent

list_task_events({
  task_id?: number,
  by_agent?: string,
  event_type?: "note" | "phase" | "progress" | "log" | "result" | "cancel",
  project?: string,
  area?: string,
  team?: string,
  limit?: number,
}) -> TaskEvent[]

task_result({ task_id: number, limit?: number }) -> {
  task: Task,
  events: TaskEvent[],
  test_results: TestResult[],
  memories: Memory[],
  messages: Message[],
}

wait_for_task({
  task_id: number,
  wait_s?: number,             // default/max 110
  since_updated_at?: number,   // ms epoch; default: wait for something newer than everything already there
  limit?: number,
}) -> TaskResult & {
  timed_out: boolean,
  holder: AgentDirectoryEntry | null,
  latest_event: TaskEvent | null,
  latest_message: Message | null,
  latest_test_result: TestResult | null,
  suggested_next_actions: string[],
}

cancel_task({
  agent: string,       // requester or current holder
  task_id: number,
  reason?: string | null,
}) -> { task: Task, event: TaskEvent }
```

Use `record_task_event` for phase changes (`planning`, `editing`,
`testing`, `review`, `done`), progress notes, command summaries, and
final result notes. The CLI Kanban maps stable task states plus phase
into human workflow lanes: Todo, Accepted, Doing, Testing, Review, and
Blocked. Use `task_result` before verification or handoff so the
reviewer sees task state, events, tests, memories, and thread messages
together. `cancel_task` marks the task terminal, records a cancel event,
notifies the other side, and runs `task.canceled` hooks.

## record_test_result / list_test_results

Record explicit evidence from build, lint, unit test, browser smoke, or
manual checks. `final_report` includes these rows so the merge report is
grounded in commands that actually ran.

```ts
record_test_result({
  by_agent: string,
  task_id?: number | null,
  command: string,
  status: "passed" | "failed" | "skipped",
  output_summary?: string | null,
  git_ref?: string | null,      // caller-supplied ref/commit tested
  cwd?: string | null,          // working directory where evidence ran
  project?: string | null,
  area?: string | null,
  team?: string | null,
}) -> TestResult

list_test_results({
  task_id?: number,
  by_agent?: string,
  status?: "passed" | "failed" | "skipped",
  project?: string,
  area?: string,
  team?: string,
  limit?: number,
}) -> TestResult[]
```

`git_ref` and `cwd` are informational evidence anchors. The bus never
derives git state and `review_gate` does not block on missing refs.

## final_report

Generate merge-readiness output from tasks.

```ts
final_report({ project?: string, area?: string, team?: string }) -> {
  implemented: string[],
  not_implemented: string[],
  known_risks: string[],
  tests_passed: string[],
  test_results: TestResult[],
  manual_tests_needed: string[],
  warnings: string[],
  safe_to_commit: boolean,
  safe_to_push: boolean,
  safe_to_deploy: false,
}
```

`warnings` includes non-blocking process issues, such as completed
implementation/proposal work with no decisions or memories in scope. Use
that as a prompt to record durable lessons, risks, or handoffs when they
are transferable.

## review_gate

Build a deterministic merge/push gate from `project_board` and
`final_report`.

```ts
review_gate({ project?: string, area?: string, team?: string }) -> {
  ok: boolean,
  blockers: string[],
  warnings: string[],
  final_report: FinalReport,
  board: ProjectBoard,
}
```

`ok=false` when active work, blocked work, pending reviews, edit-scope
conflicts, or unsafe final-report flags remain. Warnings include stale
holders and missing acknowledgements.

---

## Common patterns

### Send and wait

```js
send({ from: "me", to: "you", message: "..." })
const replies = await inbox({ agent: "me", wait_s: 30 })
```

### Synchronous Q&A

```js
const reply = await ask({ from: "me", to: "you", question: "..." })
```

### Async Q&A

```js
const pending = ask_async({ from: "me", to: "you", question: "..." })
// keep working; later check message_status(pending.ask.id) or inbox_status("me")
```

### Listener loop

```js
while (true) {
  const previews = await inbox_previews({ agent: "me", wait_s: 110 })
  if (previews.some((m) => m.truncated)) {
    // Use get_message({ include_content:false }) or ask for a file path/artifact
    // before pulling a huge body into the model context.
  }
  const msgs = await inbox({ agent: "me", wait_s: 110, limit: 1 })
  for (const m of msgs) {
    const answer = handle(m)
    if (m.kind === "ask") reply({ from: "me", ask_id: m.id, answer })
    else send({ from: "me", to: m.from_agent, message: answer,
                thread_id: m.thread_id })
  }
}
```

### Reliable processing (at-least-once)

```js
while (true) {
  const msgs = await inbox({ agent: "me", wait_s: 110, claim_s: 300 })
  for (const m of msgs) {
    try {
      doWork(m)
      ack({ agent: "me", message_id: m.id })
    } catch (e) {
      // don't ack — message will redeliver after claim expires
    }
  }
}
```

### Broadcast to a team

```js
subscribe({ agent: "me", channel: "alerts" })
send_channel({ from: "ci", channel: "alerts", message: "deploy failed" })
```

### Message a scoped team

```js
register({ name: "pm", project: "movie-app", area: "*", team: "ios-ui" })
send_team({ from: "pm", team: "ios-ui", message: "sync on navigation" })
const reply = await ask_team({
  from: "pm",
  team: "ios-ui",
  capability: "design",
  question: "which detail layout should we implement first?"
})
```
