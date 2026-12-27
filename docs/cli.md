# CLI reference

`agent-bus knowledge recall --file query.json` accepts exact `project`, nullable
`team` and `repo_id`, `query`, optional `key_prefix`, and optional
`refresh_index: true`. It uses only an operator-configured Local embedding
service; no provider setup/model download occurs. A separate CLI process has
no cached vectors, so semantic ranking needs an explicit refresh. Use
`agent-bus knowledge recall-expand --file citation.json` with the exact returned
citation and scope to expand relevant current source content. See
[semantic retrieval](semantic-retrieval.md) for configuration and safety limits.

## Cloud client commands

`agent-bus cloud ...` manages a hosted Agent Bus Cloud workspace: account login,
workspaces, tokens, members, MCP config, `cloud listen`, and the native wake
bridges `cloud claude-channel` and `cloud codex-listen`. `agent-bus setup --mode
cloud` connects MCP clients to a workspace. Tokens come from
`AGENT_BUS_CLOUD_TOKEN` or a hidden prompt, never arguments. See
[cloud.md](cloud.md).

## Approved Plans

Operator plan controls: `agent-bus plan get|approve|reconcile-task`. These bind
existing knowledge to explicit tasks without treating a goal update as approval.
See [approved plans](approved-plans.md) for version and reconciliation checks.

## Git Recovery Review

`agent-bus git-attention --file query.json` reads reported worktrees, expired
reservations or completed-task delivery gaps. Require exact project/team,
repository and target; retain them with the returned continuation cursor.
No Git commands or repairs are performed. See [coverage and recovery](git-attention.md).

## Knowledge Assessments

Source-checkout commands `knowledge-assess`, `knowledge-assessments`, and
`knowledge-assessment-changes` take `--file <path>` with their MCP JSON arguments.
Assess a specific `knowledge_version`; `expected_version` is your assessment
stream's version. Corrections never replace another writer's judgment or
approve knowledge. Use the changes command's separate handled cursor to learn
about assessment-only writes. See [examples and scope rules](knowledge-assessments.md).

The `agent-bus` binary. Run `agent-bus --help` for an auto-generated list.

## Daily commands

### Project context and Git visibility (source checkout)

`git-delivery-record --file report.json` appends an evidence-cited reported
milestone; `git-delivery --file query.json` reads exact-revision current reports
or history. See [target/environment separation and retry rules](git-delivery.md).

Advisory edit coordination uses `edit-reserve --file reservation.json`,
`edit-reservations --file query.json`, and
`edit-reservation-update --file update.json`. Inputs use the exact MCP JSON
shape; see [expiry, conflicts and recovery](edit-reservations.md). These do not
lock files, replace task claims or authorize Git changes.

`task-claim <task-id> --agent <name>` claims an open task. To enroll an edit
guard, supply all three: `--reservation-repo`, `--reservation-id`, and
`--reservation-version`. These same options apply to
`work-attempt-update --action start`; renewal/finish use the pinned reference.
An existing binding is checked even when these options are omitted.
`--allow-conflicts` on task-claim only overrides legacy task-scope conflicts,
not reservation conflicts. Inspect the returned `edit_guard` before editing.

`question list/get/follow/open/update` provides shared owner questions with exact
`--project`, optional `--area`, `--team`, `--repo`. `open` and `update` read JSON
using `--file` and require `--by`. [Question examples and limits](owner-questions.md).

`goal-status write --project demo --team core --by context-writer --file goal.json`
appends a complete status revision. Use `goal-status list --project demo --team core`
for previews and `goal-status get release --project demo --team core --revision 1`
for historical detail. `--revision` is the status version, not the CLI's global
`--version` flag. See the [goal JSON and ownership rules](project-context.md#current-goal-status).

Use a source-built binary; these additions do not imply a new published npm
version. [Full guide and example JSON](project-context.md). Restart/reconnect
MCP sessions after updating the server; CLI help reflects the running binary.

```bash
agent-bus context --project demo --team core --budget-chars 6000
agent-bus knowledge write --project demo --team core --repo demo-repo --by context-writer --file plan.json
agent-bus knowledge search --project demo --team core --query context --status proposed --limit 10
agent-bus knowledge search --project demo --team core --repo demo-repo --commit a1b2c3d
agent-bus knowledge search --project demo --team core --query context --order relevance
agent-bus knowledge get plan:context --project demo --team core --repo demo-repo --version 1
agent-bus knowledge changes --project demo --team core --after 0 --budget-chars 6000
agent-bus git-track --project demo --team core --repo demo-repo --by context-writer --cwd "$PWD" --all-worktrees --watch 30
agent-bus git-overview --project demo --team core --repo demo-repo --stale-after-ms 300000
agent-bus git-history --project demo --team core --repo demo-repo --by context-writer --cwd "$PWD" --limit 20
```

Register `context-writer` before writes/collection. All commands require exact
`--project`; omitted `--team` means unteamed. `--repo` is optional for knowledge
and context, required for `git-track`/`git-history`. Knowledge writes take full
JSON revisions with CAS `expected_version`, not patches. Archival keeps history.
`search` supports `--query`, exact `--path`, `--kind`, `--status`, and `--before`
for the returned next cursor. `changes` supports `--after`, `--path`, `--kind`.
`context`, `search`, and `changes` accept `--limit`, `--preview-chars`, and
`--budget-chars` (characters, not tokens).

`git-track --target <ref>` selects a cached target; `--task <id>` records an
association, not ownership. `--watch` accepts 5..86400 seconds until Ctrl-C and
installs no service. `--github OWNER/REPO --github-target main` opts into live
authenticated `gh` reads after matching `origin`; cached refs remain separate.
Add `--github-revision <full-HEAD-SHA>` for an exact comparison with that
observed target SHA. All selected worktrees must match. It records ancestry,
not a deployment or proof that a change was never reverted.
`git-overview` also accepts `--clone`, `--worktree`, `--limit` (default 50,
maximum 100), and `--before <cursor>`. While `has_more` is true, pass the returned
opaque string `next_cursor` unchanged to `--before`, retaining all filters.
The final cursor is null. Git cursors are strings, unlike knowledge cursors.
Pages are ordered by observation time then ID descending, not a frozen snapshot;
refresh from the first page for newer reports. The Git UI offers **Load more**.
`truncated` mirrors page `has_more`; `conflicts_truncated` and snapshot/provider
truncation independently describe bounded warnings and collection coverage.
Collection never fetches, checks out, merges, deletes, or cleans worktrees.
It records metadata/digests, not source; bounded/ignored-file coverage is partial.
Stale or inconsistent reports are unknown, not proof of merge or deployment.
History imports bounded commit metadata and paths; commit subjects are untrusted.

### `agent-bus setup`

Interactive Local connection wizard (0.42.0+). Installs bundled skills,
merges user MCP settings for Codex, Claude Code, current Kimi Code, and Cursor,
and verifies MCP before writing. No global CLI required when run with npx.

```bash
npx --package=@agent-bus-connect/cli@latest agent-bus setup
agent-bus setup --mode local --clients codex,claude-code --dry-run
```

Supports `--mode`, `--clients`, `--name`, `--replace`,
`--dry-run`, `--yes`, and the development-only `--local-server` option.
See [setup guide](setup.md) for paths, backup behavior, and security details.

### `agent-bus receiver-check-start` / `agent-bus receiver-check-get`

Source-build diagnostic commands accept `--file <path>` with exact-scope JSON.
Start requires explicit `allow_model_turn: true`, a stable UUID `request_id`,
registered sender/target and requested receiving mode. It sends a real queued
challenge, potentially consuming a model turn. Get takes scope and `check_id`;
it is read-only. Only native reply plus acknowledgement can pass, and binding
changes make old proof stale. Expiry does not cancel the ordinary message.
See [diagnostic examples and limits](native-wake.md#receiving-path-diagnostic-source-checkout).

### `agent-bus claude-channel` / `agent-bus codex-listen`

Local wake bridges (CLI 0.43.0+); no account needed. Both accept
`--agent <registered-name>`, optional `--project` and `--team` filters.
`claude-channel` is a stdio MCP server launched by interactive Claude Code with
development-channel consent. `codex-listen` additionally requires `--thread <id>`
and `--cwd <path>` and accepts `--sandbox read-only|workspace-write` (read-only
by default). It owns a dedicated saved thread, not an active desktop chat.

Use the same `AGENT_BUS_DIR` for sender and receivers. Neither notification nor
printing acknowledges: the host must handle and reply first. Stop other inbox
consumers for these agent names. Existing `listen` still acknowledges after
printing and is not a substitute. See [full Local setup](native-wake.md).
The source adapter reports cancellation evidence separately from delivery:
not_started, interrupted, terminal, or unknown. A missing confirmation leaves
work pending; inspect effects before restarting.
The source checkout adds a bounded task context packet to native deliveries.
The original message still arrives if a task cannot be matched safely.

### `agent-bus watch`

Live tail messages for the current project. Colors per agent,
time-stamped, shows kind (`msg`/`ask`/`reply`) and reply chains.

```bash
agent-bus watch
agent-bus watch --interval 100   # change poll interval in ms (default 250)
agent-bus watch --global         # every project and area
agent-bus watch --project all    # every project
agent-bus watch --area all       # all areas in current project
agent-bus watch --team ui-design # exact team in current project/area
agent-bus watch --agent reviewer # only messages to or from reviewer
agent-bus watch --json           # one JSON message object per line
```

By default, `watch` is scoped to the current repo-derived project and
the current configured area, and it hides legacy `{no-project}` traffic
so demos and project work stay clean. Use `--global` when you
intentionally want the whole local bus. It prints a scope banner when
scoped, then tails messages that arrive after it starts. `--json` writes
one compact message object per line and prints no banner or header.
Ctrl+C to exit.

### `agent-bus log`

Snapshot of the most recent messages.

```bash
agent-bus log                  # last 50
agent-bus log -n 200           # last 200
agent-bus log --project all    # global
agent-bus log --area area-a     # specific configured area
agent-bus log --team ui-design  # exact team
agent-bus log --agent reviewer  # sender or recipient is reviewer
agent-bus log --json            # JSON array, oldest first; [] when empty
```

### `agent-bus send`

Stable direct message command for humans and scripts. It sends one
fire-and-forget message to a specific agent. The sender defaults to
`human`; pass `--team` when you want the message stored in that team's
conversation scope.

```bash
agent-bus send --to claude-developer --message "Can you review task #12?"
agent-bus send --from codex-pm --to claude-developer "Please check the edge cases."
agent-bus send --from codex-pm --to claude-developer --team ios-ui --message "Sync on navigation."
agent-bus send --from codex-pm --to claude-developer --thread t_abc123 "Continuing that thread."
```

For a structured **direct** message, keep the normal body and add
`--work-file review.json`. For example:

```json
{
  "intent": "review_request",
  "action_required": true,
  "summary": "Parser checks passed locally",
  "requested_action": "Review the parser change",
  "test_scope": "Parser unit tests",
  "environment": "local",
  "outcome": "passed",
  "production_touched": "no",
  "evidence": [{"kind": "file", "label": "Parser tests", "ref": "test/parser.ts:14"}]
}
```

```bash
agent-bus send --to reviewer --work-file review.json "Please review the parser."
```

Use `info` with `action_required: false` and no requested action. Use
`request`, `review_request`, or `owner_decision_request` with
`action_required: true` and an explicit `requested_action`. Optional fields
include `waiting_on`, `task_id`, and `goal_id` (with optional `repo_id`).
Reported outcomes are `passed`, `failed`, `blocked`, `not_run`, or `unknown`;
`passed` requires a test scope and evidence. Production impact is `yes`,
`no`, or `unknown`. Neither an outcome nor an owner decision request is
verification or approval.

### `agent-bus ask-async`

Create an ask message and return immediately instead of blocking. Use it
when the recipient may not be listening right now, or when the answer can
arrive later through inbox/team chat.

```bash
agent-bus ask-async --from codex-pm --to claude-developer "Can you review task #12 when you are back?"
agent-bus ask-async --from codex-pm --to claude-developer --thread t_abc123 "One more question on that plan."
```

The output includes the ask id, recipient presence, and suggested next
actions such as checking `message-status`, `inbox-status`, or waiting for
the thread.

### `agent-bus team-chat`

Focused view for a team's conversation. It shows messages whose stored
team scope matches the team, including team broadcasts and direct
messages produced by team-scoped agents.

```bash
agent-bus team-chat --team ui-design
agent-bus team-chat --team ui-design -n 100
agent-bus team-chat --team ui-design --watch
agent-bus team-chat --team ui-design --thread t_abc123
agent-bus team-chat --team ui-design --since-id 973
agent-bus team-chat --team ui-design --threads
agent-bus team-chat --team ui-design --from coordinator "sync on navigation"
agent-bus team-chat --team ui-design --from coordinator --message "status?"
agent-bus team-chat --team ui-design --from coordinator --show-log "status?"
```

Use `team-chat` when a human wants to watch or post to the discussion
stream. Use `kanban`, `team-board`, or `done` when they want tracked
work status. Sending a team chat message is still normal messaging; it
does not create a task by itself. When `team-chat` sends a message, it
prints the delivery summary and exits by default; add `--show-log` or
`--watch` when you also want the conversation history. `--watch` captures
the tail cursor first, prints the snapshot up to that cursor, then tails
later messages. A message that arrives during the snapshot is shown in
the tail. `watch` itself does not filter by `--thread`.

Use `--thread` when you only want one conversation, `--since-id` when a
long chat is too noisy, and `--threads` when you need the latest active
threads instead of every message.

### `agent-bus ui`

Open the local Agent Bus cockpit. Choose a project and team in the header.
The overview shows who needs help, current tasks and recent conversations.
Switch projects without restarting the server or leaving the current view.

- **Conversations** lets you post as the local operator to a specific team,
  address peers with @mentions, reply and attach up to four files (5 MiB
  combined). Files stay in the local database. **Create task** starts an
  editable draft; sending a message by itself never assigns work.
- **Agents → Team roles** shows capabilities and lets you name an optional
  coordinator and responsibilities per project, team and area. The last
  20 changes are visible. Reload after a conflicting edit. These labels
  give no extra authority and are cleared when the peer leaves the scope.
- **Task board** switches between columns and a compact list. Open a task
  for its history, results, and discussion. Create work unassigned or
  choose an agent. **Ready** filters to unassigned work without unresolved
  dependencies, reservations or blocking questions. Assignment is not
  proof of acknowledgement, execution or completion.
- **Decisions** and **Owner questions** open the selected team's records.
- **Needs attention**, **Agents**, and **Activity** show blockers, session
  status, and trends for the selection.
- **Live plans**, **Approved plans**, **Git tracking** and **Knowledge**
  open with the project already selected.
- **Search project** finds recent messages, tasks, agents and destinations.
  Search history for older messages or decisions. Knowledge recall searches
  indexed entries. Thread digest can start from a recent conversation.

The overview and conversation views can span all teams. Tools that require
an exact team show a single team or **No team** (unteamed records only).
Check the team in the header when changing views.

```bash
agent-bus ui
agent-bus ui --project movie-app --team ios-ui   # just sets the initial view
agent-bus ui --port 8790
agent-bus ui --no-open
```

The launch `--project/--area/--team` flags only choose the **initial**
selection; switch projects and teams live in the browser afterward. The
selection is encoded in the URL hash (`#p=…&t=…&v=…`) so views are
shareable and survive reload.

Source-build **People / Check receiving path** opens an opt-in diagnostic for
an exact-scope registered session. It attributes the request to the Local
operator, requires approval for a possible model turn and shows native reply/ack
timestamps. Opening or refreshing is read-only. A past pass is not current
Listening; deadline expiry does not cancel the queued message. See
[receiving-path diagnostics](native-wake.md#receiving-path-diagnostic-source-checkout).

Default URL:

```text
http://127.0.0.1:8787
```

JSON endpoints (same origin; explicit writes listed below):

- `GET /api/scopes` — all projects → teams with live counts (the rails).
- `GET /api/state?project=&area=&team=` — agents, tasks, activity,
  cockpit, memories, and decisions for one scope (`*` or `all` =
  everything; omit `team` for all teams in a project).
- `GET /api/metrics?project=&area=&team=&buckets=&window_h=&days=` —
  real time-series: message + task-event volume bucketed over a window,
  daily tasks-created, and percentage deltas vs the previous window.
- `GET /api/messages?project=&area=&team=&before=&limit=` — cursor-paged
  chat history (ascending page + `next_cursor` + `has_more`); each row
  also carries `replies_count` / `has_replies` so root messages can show
  a thread affordance.
- `GET /api/thread?root=<id>` — a message thread: the root message plus
  every message whose `reply_to` is that root (oldest first).
- `GET /api/tasks/:id` — task detail bundle (events, test results,
  thread) for drill-down.
- `GET /api/messages/:id?full=1` — one message, optionally full body.
- `POST /api/remove-agent` — remove one live roster member. Preserves
  history and refuses active tasks unless `release_tasks` is true.
- `POST /api/delete-team` — remove one live team scope. Preserves
  history and refuses active tasks unless `release_tasks` is true.
- `GET /api/context/goal-form?project=&team=&repo_id=&goal_id=` returns the
  current goal form and a per-server request token. Omit goal_id for creation.
  Loopback only; requires `X-Agent-Bus-UI: read`.
- `POST /api/context/goal-write` creates/revises/archives a local-operator goal.
  Requires the form's request token in `X-Agent-Bus-UI`, JSON and matching Origin.
  Send the goal write fields without by_agent or data.owner; takeover must be
  explicit. Stale expected_version returns 409. This is not human authentication.
- `GET /api/context/question-form?project=&team=&area=&repo_id=&action=&id=`
  returns a current question form and per-server request token. Action defaults
  to `open`; answer/cancel/reopen require id. Same loopback/read-header protection.
- `POST /api/context/question-write` creates a question or atomically records its
  answer decision. Same JSON/Origin/token protection as goal writes. Existing
  questions require expected_version; answers also require expected_decision_id
  (null for no prior answer), summary and exact answer. Another recorder's answer
  or requester's cancellation requires explicit takeover. The UI preserves
  conflicts and labels these writes Local operator, not authenticated identity.

The UI is local-only and mostly read-only: it binds to `127.0.0.1`, uses
the current `AGENT_BUS_DIR`, and refreshes automatically. Mutating controls are
explicit goal/question editing and roster cleanup actions in People/team views. Member
and team cleanup preserve audit history and confirm before reopening active
tasks. Goal edits preserve revisions and never grant review/release approval.

**Message kinds and threads.** The cockpit chat distinguishes stored
message kinds, plus a task-notification visual treatment, and renders
Slack-style threads:

- `msg` — a normal message (`send` / `send_team`). `send_team` fans a
  message out to a whole team workgroup.
- `ask` — a question (`ask` / `ask_async` / `ask_team`); shows an
  awaiting-reply / answered pill.
- `reply` — an answer to an `ask` (`reply`), or a threaded follow-up to
  a conversation (`reply` or `reply_thread`).
- `task` — a cockpit-only visual treatment for task notifications such
  as assigned/claimed/working/completed messages. These rows are still
  stored as normal bus messages, but render with a purple `task` pill
  and a clickable task chip that opens the task drawer.

Threading is **`reply_to`-based only**: a message's `reply_to` points at
the single parent it answers, and the cockpit groups every message that
shares a parent into that parent's thread (the "N replies -> view
thread" affordance). `thread_id` is the *broad* conversation grouping
(the whole back-and-forth). Use `reply` when answering either an ask or
a normal message; it closes asks and infers conversational replies for
normal messages. `reply_thread` remains available when you already know
the thread id and want to continue that thread directly. Use
`send`/`send_team` for top-level channel messages.

### `agent-bus activity`

Chronological "what happened?" view across messages, task events, test
results, decisions, and memories.

```bash
agent-bus activity
agent-bus activity --team ui-design
agent-bus activity --project movie-app --since 30m
agent-bus activity --team ui-design -n 100
```

Use this when the user is waiting and needs to understand recent bus
movement without reading raw message logs.

### `agent-bus cockpit`

Coordinator dashboard for what needs attention next.

```bash
agent-bus cockpit
agent-bus cockpit --team ui-design
agent-bus cockpit --project movie-app --area all
```

It groups waiting acknowledgements/reviews, ready work, blockers, and
suggested next actions. Use `kanban` for workflow columns and `cockpit`
for manager decisions.

### `agent-bus now`

One-call current-status update for agents.

```bash
agent-bus now --agent worker-a --status working
agent-bus now --agent worker-a --task 12 --phase testing --note "running simulator smoke"
agent-bus now --agent worker-a --status blocked --task 12 --phase blocked --note "waiting on API key"
```

When a task is supplied, `now` updates agent status, moves claimed or
blocked tasks to `working` when appropriate, updates the task phase, and
records a durable task event.

### `agent-bus whois`

List every registered agent with capabilities, status, role, active task,
last-seen, and paused state.

```bash
agent-bus whois
agent-bus whois --project all
agent-bus whois --area all
agent-bus whois --team ios-ui
```

Scoped output includes agents in the current project plus null-project
legacy/global agents. Area-scoped output includes matching-area plus
null-area legacy agents. Null-project agents render with `{no-project}`.
Removed members are hidden from normal `whois`, boards, routing, and
inbox delivery.

### `agent-bus remove-member <agent>`

Remove one member from the live roster while preserving task/message
history. Active tasks are protected; release them explicitly if you want
the task board to reopen them.

```bash
agent-bus remove-member ui-designer
agent-bus remove-member ui-designer --release-tasks
agent-bus remove-agent ui-designer --release-tasks   # alias
```

This tombstones the agent row, deletes channel subscriptions, and keeps
historical task/message references valid.

### `agent-bus delete-team <team>`

Delete a team scope from live boards. By default it uses the current repo
project; pass `--project all` only when you intentionally want global
cleanup.

```bash
agent-bus delete-team ios-ui
agent-bus delete-team ios-ui --project movie-app --release-tasks
agent-bus delete-team ios-ui --project all --area all --release-tasks
```

This removes live members from the team and clears the team label from
preserved history rows. It does not erase messages, tasks, decisions,
memories, or test evidence.

The same cleanup actions are available in `agent-bus ui`: open the
Agents view to remove a member, or use the delete-team button when a team
is selected.

### `agent-bus wait-for-agents`

Wait for an expected roster before a project manager starts delegating.

```bash
agent-bus wait-for-agents --names agent-a,agent-b,reviewer
agent-bus wait-for-agents --names worker-a,worker-b --project my-app --area all --timeout 300
```

The output separates `Ready`, `Missing`, `Stale`, and `Wrong scope` so a
manager can tell whether workers are absent, registered in the wrong
project/area, or simply old/stale.

### `agent-bus send-team` / `agent-bus ask-team`

Message agents registered with the same neutral team scope. This is for
workgroup routing, not behavior control.

```bash
agent-bus send-team --from coordinator --team ios-ui "sync on navigation"
agent-bus send-team --from coordinator --team ios-ui --project movie-app --area all "status?"
agent-bus ask-team --from coordinator --team ios-ui --capability design "which detail layout should we implement first?"
```

`send-team` fans out to active, non-paused team members. `ask-team`
picks one best active team member, optionally narrowed by capability or
role.

### `agent-bus tasks`

Snapshot or watch first-class tasks.

```bash
agent-bus tasks                    # active tasks only
agent-bus tasks --state working    # filter by state
agent-bus tasks --all              # include completed/failed/canceled
agent-bus tasks --watch            # print new or changed tasks
agent-bus tasks --watch --interval 500
agent-bus tasks --project all      # global
agent-bus tasks --area area-a      # only one configured task lane
agent-bus tasks --team ui-design   # only one team
agent-bus tasks --required-capability tests
agent-bus tasks --mode investigate_only
agent-bus tasks --manager-reviewed
```

Rows show id, priority, state, title, requester, holder, and abbreviated
thread id. Stale active tasks are highlighted red.

### `agent-bus kanban`

Group tasks into workflow columns.

```bash
agent-bus kanban --project actionvoice-ai --team vorec-cli-plugin
agent-bus kanban --team ui-design --all       # include completed/failed/canceled
agent-bus kanban --team ui-design --done      # only terminal columns
agent-bus kanban --team ui-design --milestone mvp
agent-bus kanban --team ui-design --compact   # shorter rows
agent-bus kanban --team ui-design --watch     # refresh in place
agent-bus kanban --team ui-design --state-columns
```

Default workflow lanes are `Backlog`, `Todo`, `Accepted`, `Doing`,
`Testing`, `Review`, and `Blocked`. They are derived from task state,
`phase`, and review fields, so agents keep the stable state machine
while humans get a natural board. Pass `--state-columns` to show raw
task states: `Backlog`, `Open`, `Claimed`, `Working`, `Blocked`, and
`Waiting Review`.

### `agent-bus backlog`

Capture and manage work that is not ready to claim yet. Backlog tasks
show on boards, but `claim-best-task`, `review-gate`, and `final-report`
ignore them until they are promoted to `open`.

```bash
agent-bus idea "try offline movie cache" --by codex-pm --team ios-ui --milestone mvp
agent-bus backlog --team ios-ui              # parked + ready work
agent-bus backlog --team ios-ui --ideas      # only parked backlog
agent-bus backlog --team ios-ui --ready      # only open/ready work
agent-bus task-promote 12 --by codex-pm --priority 10
agent-bus task-park 12 --by codex-pm
agent-bus task-priority 12 4 --by codex-pm
```

Use `backlog` for ideas, deferred risks, and candidate work discovered
mid-session. Use `task-promote` when the team should start treating it
as claimable work.

### `agent-bus done`

Show finished task history without the active board noise.

```bash
agent-bus done --project actionvoice-ai --team vorec-cli-plugin
agent-bus done --team ui-design --state completed
agent-bus done --team ui-design --state failed
agent-bus done --team ui-design --milestone mvp
```

### `agent-bus task`

Readable task detail alias for `task-result`.

### Task Movement Shortcuts

These commands wrap `update_task` and `record_task_event` so agents can
move work and leave durable evidence with one CLI call.

```bash
agent-bus task-start 12 --by worker-a
agent-bus task-phase 12 editing --by worker-a --message "patching parser"
agent-bus task-testing 12 --by worker-a --message "running npm test"
agent-bus task-done 12 --by worker-a --result "implemented and verified"
```

Use phases like `planning`, `editing`, `testing`, `review`, and `done`.
`testing` appears in the Testing lane; `review` or pending required
review appears in the Review lane.

```bash
agent-bus task 6
agent-bus task 6 --json
```

## Area config

Put `.agent-bus.json` in a repo root when one project has multiple lanes.
For a monorepo, map areas by path:

```json
{
  "project": "my-app",
  "areas": {
    "area-a": ["area-a/**"],
    "area-b": ["area-b/**"],
    "docs": ["docs/**"]
  }
}
```

For separated folders or repos that belong to the same logical project,
give every folder the same `project` and a fixed `area`:

```json
{
  "project": "my-app",
  "area": "area-a"
}
```

Another folder can use the same project with a different area:

```json
{
  "project": "my-app",
  "area": "area-b"
}
```

MCP sessions and CLI read commands derive the area from cwd. Use
`--area all` when a project manager wants every lane in the current
project.

```bash
agent-bus init --project my-app --areas area-a,area-b,docs
agent-bus scope
agent-bus areas
agent-bus team init area-a area-b docs
agent-bus team init-folder --project app-one --area app
agent-bus doctor
```

`init` writes a monorepo-style `.agent-bus.json`; `scope` prints the
current derived project/area; `areas` lists configured path patterns;
`team init` writes neutral area scopes; `team init-folder` writes a
separated-folder project config without prescribing agent behavior;
`doctor` is read-only. It checks the CLI version, npm latest version,
database path, derived scope, local git ahead/behind state, known agent
bus versions, and installed Codex/Claude skill files. It prints warnings
for pre-0.30 agents or older local skills because long-lived MCP
sessions keep their old schema until restarted.

For an app factory under one parent folder, run `team init-folder`
inside each new app subfolder with a unique project name:

```bash
mkdir AppOne && cd AppOne
agent-bus team init-folder --project app-one --area app

cd ..
mkdir AppTwo && cd AppTwo
agent-bus team init-folder --project app-two --area app
```

Each folder gets its own `.agent-bus.json`, so agents in `AppOne` see
`app-one` by default while agents in `AppTwo` see `app-two`.

Optional local hook commands can be placed in `.agent-bus.json`:

```json
{
  "hooks": {
    "message.created": "node scripts/on-message.js",
    "task.blocked": "agent-bus inject --to coordinator 'task blocked'"
  }
}
```

Hook commands run locally with `AGENT_BUS_EVENT` and
`AGENT_BUS_EVENT_JSON` in the environment.

### `agent-bus listen`

Long-running local inbox listener. It blocks in `inbox(wait_s)`, claims
messages, prints them, and acks after printing.

```bash
agent-bus listen --agent worker-a
agent-bus listen --agent worker-a --claim-s 300 --wait-s 110
agent-bus listen --agent worker-a --team frontend
```

### `agent-bus wait`

Wait for the first pending message without consuming it. This is useful
for humans, terminal panes, and clients that can run a background shell
task but cannot be woken directly by MCP.

```bash
agent-bus wait --agent worker-a --team frontend
agent-bus wait --agent worker-a --team frontend --thread t_abc123
agent-bus wait --agent worker-a --team frontend --since-id 973 --notify
agent-bus wait --agent worker-a --team frontend --timeout-s 0
```

Exit code `0` means at least one pending message is visible. Exit code
`2` means the timeout expired. The command uses inbox previews, so it
does not mark messages delivered and is safe before an agent calls
`inbox`. `--notify` is best-effort desktop notification support on
macOS.

### `agent-bus inbox-status`

Inspect inbox state without consuming messages.

```bash
agent-bus inbox-status --agent worker-a
agent-bus inbox-status --agent worker-a --project movie-app --team frontend
agent-bus inbox-status --agent worker-a --team frontend
agent-bus inbox-status --agent worker-a --team frontend --thread t_abc123
agent-bus inbox-status --agent worker-a --team frontend --since-id 973
agent-bus inbox-status --agent worker-a --team frontend --preview-chars 120
agent-bus inbox-status --agent worker-a --json
```

The output separates unread, claimed/in-flight, and recent delivered
messages, so coordinators can see whether an agent has no work, has a
claimed message, or already consumed the last message. Human-readable
output uses short previews by default; use `agent-bus message <id>` when
you need the full body.

### `agent-bus inbox-previews`

Preview unread inbox messages without consuming them or printing full
bodies. This is the safe first command when an inbox may contain a huge
brief.

```bash
agent-bus inbox-previews --agent worker-a
agent-bus inbox-previews --agent worker-a --team frontend --preview-chars 200
agent-bus inbox-previews --agent worker-a --wait-s 110
```

### `agent-bus message`

Fetch one message by id. Use previews for large content.

```bash
agent-bus message 45
agent-bus message 45 --no-content
agent-bus message 45 --preview-chars 500
agent-bus message 45 --team ios-ui --no-content
agent-bus message 45 --project movie-app --team ios-ui --preview-chars 500
```

`--project`, `--area`, and `--team` are optional safety filters. If the
message id exists but belongs to a different scope, the command fails
instead of showing unrelated traffic.

By default, `message` prints the full content. `--preview-chars N`
limits the human-readable renderer to `N` characters, and `--json`
always includes the full stored content when content is enabled.

For structured messages, previews show only the sender's reported intent,
action requirement, summary, outcome, and production impact. Use `message <id>`
without preview flags, or **View reported work** in the Local UI, to inspect
the remaining fields and evidence. Credential-free HTTPS references are
clickable in the UI; commit hashes and repository-relative paths are text.
References are not fetched automatically.

### `agent-bus history-search`

Search one kind of Local history in an **exact** project, team and area.
An omitted team or area selects only rows with no team or area, not every
team or area. There is no implicit current-repository scope or wildcard.

```bash
agent-bus history-search --project atlas --team core --kind message --query "parser" --agent reviewer
agent-bus history-search --project atlas --team core --kind message --file-path src/parser.ts --commit a91f0b8
agent-bus history-search --project atlas --kind decision --goal-id parser --status all --json
agent-bus history-source --project atlas --team core --kind message --id 42
```

Supply at least one literal `--query`, entity filter (`--agent`, `--thread-id`,
`--goal-id`, `--task-id`), or creation-time bound (`--since-ms` inclusive,
`--until-ms` exclusive; Unix milliseconds). A thread filter is for messages
only. An agent is a sender or recipient for messages and the recorder for
decisions. Task and goal filters use explicit links, not IDs found in prose.
Decisions default to active; `--status superseded` or `--status all` includes
history. Status and cursor alone are not search criteria.

Text matching is a literal substring with SQLite's default ASCII case folding.
Message search includes body, reported summary and requested action; decision
search includes the decision, rationale and source wording. Results identify
the matching field and include a short excerpt, not the full source.

Each call returns descending IDs, up to `--limit` matches (1–20, default 8),
from at most 256 exact-scope candidates plus a continuation check. **An empty
page is not necessarily the end.** Pass the returned `next_before_id` as
`--before-id` with the same filters; stop when it is `null`. The text output
also prints an exact-scope `history-source` command for each hit.

In the Local cockpit, choose **History search**, enter the exact scope and
filters, then submit. **Search older records** uses the returned cursor.
Opening a result reads its full source; **Back to results** retains the search
and page. Search and source reads do not claim, acknowledge or deliver
messages, update agent presence, or invoke a model.

### Agent state and reports

`decision` accepts `--source-file <json>` with an `agent`, `external_quote`
or `message` source (see [decision tools](tools.md#record_decision--list_decisions)).
Use `--supersedes <id>` to append a replacement, retaining the same
`--task`, `--goal`, `--repo` links and recorder scope. Supply `--project`,
`--area`, `--team` matching the recorder for sourced/linked records.
An imported quote is not verified human approval.

To find an earlier choice, use `decision --list --query "release" --status all`.
Expand one record with `--id <id> --source-preview 16000 --json`; default source
previews are 240 characters. `--before <id>` retrieves older records and
`--status active|superseded|all` selects history (default active). JSON output
includes source provenance and replacement links. Local scope filters are not
access control. No task invalidation or release approval is implied.

```bash
agent-bus sleep worker-b
agent-bus wake worker-b
agent-bus status worker-a waiting_review

agent-bus decision --by coordinator --decision "Use task modes" --rationale "prevents accidental edits"
agent-bus decision --list

agent-bus remember --by coordinator --kind handoff --pinned "handoff summary for the next session"
agent-bus memories --kind handoff --pinned
agent-bus pin-memory 12
agent-bus brief --agent coordinator --team ios-ui --recent-days 7
agent-bus activity --team ios-ui
agent-bus board
agent-bus team-board --team ios-ui
agent-bus cockpit --team ios-ui
agent-bus kanban --team ios-ui --watch
agent-bus done --team ios-ui
agent-bus scope-conflicts --files "src/module/**"
agent-bus delegate --from coordinator --to worker-a --title "Implement bug fix" --mode edit_files --review --independent-review --expect "patch + tests"
agent-bus delegate-team --from coordinator --team ios-ui --title "Compare detail screen options" --mode investigate_only --expect "one plan per designer"
agent-bus ack-task 12 --agent worker-a --response claimed
agent-bus review-task 12 --reviewer reviewer --approve --notes "tests passed"
agent-bus handoff 12 --from worker-a --to worker-b --reason "session ending"
agent-bus task-event 12 --by worker-a --type progress --phase testing --message "Checks are running"
agent-bus now --agent worker-a --task 12 --phase testing --note "Checks are running"
agent-bus task-testing 12 --by worker-a --message "Checks are running"
agent-bus task-done 12 --by worker-a --result "implemented and tests passed"
agent-bus task-event 12 --list
agent-bus task-result 12
agent-bus wait-task 12 --wait-s 110
agent-bus inbox-previews --agent worker-a --team ios-ui
agent-bus message 45 --no-content
agent-bus message-status 45
agent-bus why-no-reply 45
agent-bus reply-thread t_abc123 --from coordinator --message "continue from here"
agent-bus cancel-task 12 --agent worker-a --reason "superseded by task 18"
agent-bus test-result --by reviewer --task 12 --command "npm test" --status passed --summary "60 smoke tests passed" --git-ref "$(git rev-parse --short HEAD)" --cwd "$PWD"
agent-bus test-result --list

agent-bus final-report
agent-bus review-gate
agent-bus review-gate --hook-decision
```

`sleep`/`wake` are semantic work states, separate from `pause`/`resume`
delivery. `remember` stores durable structured notes; `brief` generates
startup/handoff context from agents, tasks, decisions, memories, and
recent messages. `board` is the manager view for agents, tasks, review
queues, pending acknowledgements, scope conflicts, risks, and handoffs.
`team-board` is the same manager board scoped to one workgroup.
`kanban` groups tasks into workflow lanes and `done` shows terminal task
history. `task-start`, `task-phase`, `task-testing`, and `task-done`
move tasks while recording event evidence. `task-event` records lower
level progress/phase/log/result notes; `task` and `task-result` show
one task with its events, test evidence, memories, and thread messages.
To pass on what the user wants, add a [brief](tools.md#task-briefs):

```bash
agent-bus delegate --from lead --to worker-a --title "Shorter signup" \
  --request "make signup easier, people are leaving. don't touch the login page" \
  --goal "More visitors finish signup" \
  --done-when "Signup asks only for an email" --done-when "Login page is unchanged" \
  --limits "Do not edit the login page" --unsure "They may want Google sign-in"
```

The worker confirms with `ack-task --response claimed --understanding "..."` and
finishes with `task-done --proof "1: ..." --proof "2: ..."`. The reviewer adds
`--solves yes`, `partly` or `no` to `review-task`. Use `--small` for tiny clear jobs.

`delegate` creates a task, assigns it,
notifies the worker, and requires acknowledgement by default.
Use `--review --independent-review` for implementation work when a
separate reviewer is available; the holder/pending assignee cannot
approve their own work.
`delegate-team` creates board-visible tracked tasks for active matching
members of one team and reports skipped stale/paused/mismatched members.
`wait-task` waits for task activity and reports latest evidence without
repeated manual polling.
`message-status` and `why-no-reply` diagnose delivery, claims, replies,
recipient presence, and related task context. `reply-thread` continues a
thread without looking up the exact recipient. `cancel-task` marks
active work canceled and notifies the other side. `test-result` records
explicit build/lint/test evidence for the final report, with optional
`--git-ref` and `--cwd` anchors so reviewers know what code state was
tested. `final-report`
summarizes implemented work, gaps, risks, tests,
manual checks, and commit/push/deploy safety. `review-gate` turns the
board and final report into a deterministic ready/block decision.

### `agent-bus inject`

Human relay — send a message into the bus from a name of your choice.
Auto-registers the sender if needed.

```bash
agent-bus inject --to alpha "hey, check src/foo.ts"
agent-bus inject --from human --to alpha "<message>"
```

### `agent-bus pause <agent>` / `agent-bus resume <agent>`

Stop / restart delivery for a given agent. Messages keep queuing while
paused.

```bash
agent-bus pause alpha
agent-bus resume alpha
```

### `agent-bus register`

Manually create or update an agent row. Useful for scripting.

```bash
agent-bus register --name worker-1 --capabilities "tests,ci,tool:shell" --replace
agent-bus register --name reviewer --capabilities "tests,review,tool:websearch" --role reviewer --area all --replace
agent-bus register --name ui-1 --capabilities "swiftui,design,skill:flowdeck,subagent:Explore" --project movie-app --area app --team ios-ui --replace
```

Capabilities are exact-match tags. Namespaced tags such as
`tool:websearch`, `mcp:supabase`, `skill:flowdeck`, and
`subagent:Review` let agents advertise native session powers without new
schema. If `register` prints a scope summary, call `agent-bus brief`
before taking work.

## Listener support

### `agent-bus listen-prompt <name>`

Print the listener-mode prompt for any MCP-speaking agent (Codex, Claude
Desktop, etc.). Pipe into your clipboard, paste into the agent's chat.

```bash
agent-bus listen-prompt my-codex | pbcopy
```

The output is plain text — no slash command, no markdown formatting — so
it pastes cleanly into any chat input.

### `agent-bus install-hook --agent <name>`

Add a Claude Code Stop hook to `~/.claude/settings.json` that:

- auto-injects pending inbox messages at every turn end (near-instant
  delivery without a blocking listener)
- if the session was marked as a listener via `/listen`, auto-resumes the
  listener loop when Claude would otherwise return control to the user

```bash
agent-bus install-hook --agent alpha
```

### `agent-bus uninstall-hook`

Remove the Stop hook entry from `~/.claude/settings.json`.

```bash
agent-bus uninstall-hook
```

### `agent-bus mark-listening` / `agent-bus unmark-listening`

Used internally by the `/listen` slash command. You probably don't need
these unless you're scripting custom session control.

```bash
agent-bus mark-listening --session "$CLAUDE_SESSION_ID" --agent alpha
agent-bus unmark-listening --session "$CLAUDE_SESSION_ID"
```

Marker files live in `~/.agent-bus/listeners/`.

### `agent-bus poll-inbox`

The script the Stop hook actually runs. Emits `{decision:"block",reason:...}`
JSON when:

- the agent has unread messages, or
- the session is marked as a listener and the loop needs resuming

Otherwise exits 0 silently.

```bash
agent-bus poll-inbox --agent alpha --session "$CLAUDE_SESSION_ID"
agent-bus poll-inbox --agent alpha --team frontend --session "$CLAUDE_SESSION_ID"
```

## Environment variables

| Variable | Default | What it does |
|---|---|---|
| `AGENT_BUS_DIR` | `~/.agent-bus` | Where `bus.db` and listener markers live. Override for tests/sandboxes. |
| `AGENT_BUS_POLL_MS` | `50` | How often (ms) a waiting call checks whether the bus changed. Floor is 5 ms. An idle check is one small read, not a search or a write. Lower notices messages sooner; higher uses less CPU. |
| `AGENT_BUS_TASK_STALE_MS` | `300000` | Stale threshold for claimed/working/blocked task holders. |

Set them on the **MCP server process** (via `claude mcp add -e` or
Codex's `env = { ... }` block), not your shell. The CLI commands respect
them too if you set them at the shell level.

## Output format details

### `agent-bus watch` and `agent-bus log`

Format per message (two lines):

```
HH:MM:SS #<id> <from> → <to> <kind><thread chip>
  <content, truncated to 400 chars>
```

`kind` is colored: `msg` gray, `ASK` bold yellow, `REPLY` bold green.
`↪#<n>` appears after the kind for `reply` rows, pointing at the
original ask.

`--json` skips that text format. `log --json` prints one JSON array of
full message objects, oldest first, or `[]` when nothing matches.
`watch --json` prints one compact JSON object per line as messages
arrive. JSON output includes the stored content in full. Attachment
objects expose `id`, `name`, `size`, and a cockpit `url` of
`/api/human/attachments/<id>`. Review JSON before sharing it: message
bodies can contain secrets.

### `agent-bus tasks`

Format per task:

```
#<id> p<priority> [<state>] <title> - by <requested_by>, held=<claimed_by|->, thread=<last8>
```

If `milestone` is set, it appears in the metadata. If `stale` is true,
the line ends with `stale` and is colored red.

## Project and area scoping

Read commands derive a default project from the current working directory
by walking up to `.git` and using the repo folder name. If
`.agent-bus.json` exists, they also derive an area from the matching path
pattern:

```bash
agent-bus watch
agent-bus log
agent-bus whois
agent-bus tasks
```

Use `agent-bus watch --global` for every project, area, and team. Other
read commands use `--project all` for all projects, `--area all` for all
areas in the selected project, `--team all` for all teams in the
selected project/area, or concrete names for specific scopes.
CLI relay/admin commands (`inject`, `register`) default to null/global
project and area instead of deriving from cwd.

## Thread export

`thread-export` writes one exact-scope thread as Markdown. `--project` is
required. Omit `--team` or `--area` only to match SQL NULL. There is no
wildcard or current-directory scope inference.

```sh
agent-bus thread-export t_review --project atlas --team core --area local
agent-bus thread-export t_review --project atlas --team core --out thread.md
agent-bus thread-export t_review --project atlas --team core --out thread.md --force
```

The file lists the thread id, scope, and message count, then each message
in id order. Bodies are fenced so headings, HTML, and backticks stay
literal. Work summaries and attachment names are included; attachment
contents and filesystem paths are not. The export keeps the newest 1000
matching rows. If that cap is hit, the file and stderr say older messages
may be missing.

`--out` refuses to overwrite an existing file unless `--force` is set.
Review every export before sharing it. Message bodies can contain secrets.

## Thread digest

`thread-digest` is a read-only, derived view of one exact thread. Supply a
project and thread ID; omit team or area only to match SQL NULL. There is no
wildcard or current-directory scope inference.

```sh
agent-bus thread-digest --project atlas --team core --thread-id t_review --json
agent-bus thread-digest --project atlas --team core --thread-id t_review --after-message-id 42 --limit 4
```

IDs ascend. The default message limit is 8 (maximum 20). Pass the returned
`next_after_message_id` as the next cursor; a null cursor marks the end. An
empty page retains the supplied cursor in `through_message_id`. There is no
claim, acknowledgement, reply, evidence fetch or model call.

The excerpt prefers the sender's work summary. Reported evidence is a count
and at most two compact labels. `awaiting_answer` and `answered` describe
transport asks; `action_requested` reports sender intent and proves neither
completion nor approval. Evidence is page-local: earlier requests are not
covered. Up to two newest decisions per message are shown, including
superseded decisions, only when their stored source is that exact message.

Keep the original scope, thread, message cursor and limit for expansion:
add `--message-id 44` for the full message, or `--message-id 44 --decision-id 12`
for its source-linked decision. For omitted decisions use `--message-id 44
--before-decision-id 12` with the cursor shown; the response returns up to eight
compact decisions and `next_before_decision_id`. Expansion never follows a URL.
In the Local cockpit, open **Thread digest**, choose the scope, then use the
message, decision and pagination links. Returning to the digest preserves its page.

### Task work attempts

`work-attempts` reads a task's JSON timeline. Supply its exact project, team
and area; omitting team or area means NULL, not the current shell scope. The
Local cockpit's task drawer has the same read-only **Work attempts** timeline.
Opening it does not claim work, acknowledge a message, or change a task.

```sh
agent-bus work-attempts --project atlas --team core --task-id 42
```

Attempts and events are newest first. Pass `next_before_id` to `--before-id`
for older attempts (default 8, `--limit` 1–20). Pass `next_before_event_id` to
`--before-event-id` for older work events (20 per page). Each cursor is
exclusive and independent; null means no older page. A source message ID
identifies an explicitly linked actionable direct request; the read does not
fetch the message or its evidence.

`work-attempt-update` is explicit. The agent must be the current holder with
an active, exact-scope registration and matching session. Run these examples
in a private directory; the start command creates a new mode-0600 token file
and refuses to overwrite it. Neither command prints a credential.

```sh
agent-bus work-attempt-update --project atlas --team core --task-id 42 --agent builder --session-id s42 --action start --lease-token-out ./attempt.token
agent-bus work-attempt-update --project atlas --team core --task-id 42 --agent builder --session-id s42 --action renew --attempt-id 7 --lease-token-file ./attempt.token
agent-bus work-attempt-update --project atlas --team core --task-id 42 --agent builder --session-id s42 --action finish --attempt-id 7 --lease-token-file - --outcome succeeded --summary 'Focused tests passed' < ./attempt.token
```

Only start returns a new token, written to the specified file. Never place a
raw token in argv or shell history. Start and renew accept `--lease-s` (1–900
seconds); start also accepts a positive `--plan-revision`. Finish records
`succeeded`, `failed` or `blocked` with a summary. These are reports, not task
completion or independent approval.

On finish, add `--git-observation-id <id>` to cite an existing observation
tagged with that task in the same project and team. Supply an observation ID,
not a commit SHA. A later Git report will not replace the citation; the CLI
does not inspect or change the checkout as part of finishing an attempt.

After an uncertain attempt, inspect actual external effects first. Reconcile
with `--action reconcile --attempt-id 7 --outcome blocked --summary '…'`
and the same task and holder flags, without a token. Reconciliation may also
report `retry`; it never starts work automatically. A new holder in the same
scope cannot requeue the former holder's claimed batch. The retry limit is
three attempts per batch.

After a cross-scope move, a non-null `scope_gate_event_id` blocks start with
`ATTEMPT_UNCERTAIN`. It identifies a notice in the **current** scope, not a
prior attempt. After inspection, the current holder uses `--scope-event-id`
instead of `--attempt-id` with reconcile, outcome and summary. The response
is `{scope_gate: ...}`, not an execution attempt. Its report appears on the
work event; resolving the notice neither starts work nor completes the task.

## Memory proposal commands

`memory-jobs --review unreviewed|keep|dismiss` filters submitted drafts in the
exact scope. The CLI can read the human disposition; it cannot record one.
After an operator publishes a kept draft, `memory-job-get` includes the key
and version of the published lesson. Publication is a separate dashboard action.

`memory-jobs`, `memory-job-get`, and `memory-job-update` let a participating
session inspect, claim and submit sourced drafts. See [flags and examples](memory-proposals.md).
