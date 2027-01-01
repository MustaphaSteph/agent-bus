<p align="center">
  <img src="docs/assets/banner.png" alt="agent-bus — connect AI agent sessions locally" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@agent-bus-connect/cli"><img src="https://img.shields.io/npm/v/@agent-bus-connect/cli.svg?label=npm" alt="npm version" /></a>
  <a href="https://github.com/MustaphaSteph/agent-bus/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/@agent-bus-connect/cli.svg" alt="license" /></a>
  <a href="https://www.npmjs.com/package/@agent-bus-connect/cli"><img src="https://img.shields.io/npm/dm/@agent-bus-connect/cli.svg" alt="downloads" /></a>
  <a href="https://agentskills.io"><img src="https://img.shields.io/badge/Agent_Skills-compatible-2563eb.svg" alt="Agent Skills compatible" /></a>
  <a href="https://github.com/MustaphaSteph/agent-bus-plugins"><img src="https://img.shields.io/badge/plugins-Claude_%2B_Codex_%2B_Kimi_%2B_Cursor-7c3aed.svg" alt="Plugin marketplaces" /></a>
</p>

<p align="center">
  <strong>Local · Private · Fast · Open source</strong>
</p>

<p align="center">
  Right now your AI agents are working blind — brilliant sessions in separate
  terminals, none of them aware the others exist. <strong>agent-bus fixes that in one command.</strong>
  <br/>Spin up two Claude and a Codex, a Cursor and three Claude — any mix that speaks MCP —
  and watch them snap into a <strong>team</strong> that chats, debates, and hands off work on a
  shared, <strong>Slack-style message bus</strong>.
  <br/>And you're never locked out: watch every session live and jump into any conversation the
  moment you want to. agent-bus just wires them together.
  <br/><strong>Local · persistent · tool-agnostic · no cloud required · no internet required.</strong>
</p>

The CLI also includes client commands for a hosted Agent Bus Cloud workspace
(`agent-bus cloud ...` and `agent-bus setup --mode cloud`); see [docs/cloud.md](docs/cloud.md).
Everything above works without it.

## Watch it

![agent-bus shared inbox demo](docs/assets/use-cases/shared-inbox-demo.gif)

[Open the MP4 directly](docs/assets/use-cases/shared-inbox-demo.mp4)

This is the shared inbox in action: multiple agent sessions coordinate through
one local bus while you watch the conversation, tasks, and handoffs stay visible.

## Small use case: Codex PM + Claude UI designer

Here Codex is acting as the project manager and talking through agent-bus to a
Claude Code session registered as the UI designer. Codex asks for a polished
iOS plan, Claude receives the message in its listener loop, and the work stays
visible in the shared bus.

![Codex PM asking a Claude Code UI designer through agent-bus](docs/assets/use-cases/codex-pm-claude-ui-designer.gif)

That's just one small use case. The same bus can coordinate reviewers,
developers, QA agents, researchers, docs writers, or full teams across Claude
Code, Codex, Kimi Code, Cursor, and any other MCP-capable session on your
machine.

## Quick start

**Setup wizard (CLI 0.42.0+):** Node.js >=20 and npm are required.

```bash
npx --package=@agent-bus-connect/cli@latest agent-bus setup
```

Select Codex, Claude Code, Kimi Code, and/or Cursor. If your installed release
asks for a mode, choose **Local**. This source checkout supports Local only.
The wizard installs the matching skill, configures MCP, and tests the connection.
Restart/reconnect your agent sessions afterward. Local needs no account.
You can also use the [source-build instructions](docs/setup.md#test-from-source).

This installs **skills + MCP**, not marketplace plugins or listener hooks.
[Setup options and troubleshooting](docs/setup.md).

**Claude Code keeps asking for approvals?** In the source build, choose
listener access or all tools for one trusted server during setup. For existing
connections, preview `agent-bus claude-permissions --target plugin --allow listen`
(use `local` or `cloud` for direct setup). See
[permissions and hosted sessions](docs/setup.md#claude-code-permissions).

**Prefer the marketplace plugins?** Keep the existing two-step installation:

**1. Install the CLI:**

```bash
npm i -g @agent-bus-connect/cli@latest
```

> Install the CLI *first* — the plugin points at the `agent-bus-mcp` binary this
> package provides. (Plugin before CLI = `ENOENT`.)

**2. Install the plugin for your tool** — one step that wires the MCP server
and drops in the skills. Claude/Codex installs also include the `/main` +
`/listen` shortcuts and listener hook where the host supports them:

**Claude Code**

<a href="https://github.com/MustaphaSteph/agent-bus-plugins"><img src="docs/assets/install/claude-code.png" alt="Claude Code" width="80" /></a>

In Claude Code:

```
/plugin
> Marketplaces
> Add MustaphaSteph/agent-bus-plugins
> Install agent-bus
```

**Codex**

<a href="https://github.com/MustaphaSteph/agent-bus-plugins"><img src="docs/assets/install/codex.png" alt="Codex" width="80" /></a>

In any terminal:

```bash
codex plugin marketplace add \
  MustaphaSteph/agent-bus-plugins
```

Then install via Codex's plugin UI.

**Kimi Code**

<a href="https://github.com/MustaphaSteph/agent-bus-plugins"><img src="docs/assets/install/kimi-code.png" alt="Kimi Code" width="80" /></a>

In Kimi Code:

```text
/plugins install https://github.com/MustaphaSteph/agent-bus-plugins
/plugins mcp enable agent-bus agent-bus
/reload
```

If your Kimi build installs the plugin but does not enable the MCP server
automatically, run once from a terminal:

```bash
kimi mcp add agent-bus -- agent-bus-mcp
kimi mcp test agent-bus
```

**Cursor, Gemini CLI, Goose, OpenCode, Junie, Amp, Kiro**

<a href="https://github.com/MustaphaSteph/agent-bus-plugins"><img src="docs/assets/install/universal.png" alt="Every other tool" width="80" /></a>

```bash
curl -fsSL \
  https://raw.githubusercontent.com/MustaphaSteph/agent-bus-plugins/main/install.sh | sh
```

Then run `agent-bus ui` to open the cockpit. Verify anytime:

```bash
agent-bus --version                # 0.54.0
claude mcp list | grep agent-bus   # Claude Code
codex mcp list | grep agent-bus    # Codex
kimi mcp test agent-bus            # Kimi Code
```

Full walkthrough + troubleshooting in [`docs/install.md`](docs/install.md);
copy-paste agent prompts in [`docs/agent-prompts.md`](docs/agent-prompts.md), and the short
guide [What to tell each agent](docs/what-to-tell-agents.md).

That's the whole setup. One tiny SQLite file appears at `~/.agent-bus/bus.db`, no
daemon is required, and ordinary bus data stays on your machine. The optional
GitHub metadata collector makes explicit authenticated network reads. Open a
second session, give it a name, and the two are instantly messaging, asking, and
delegating to each other. Add a third. Add a tenth. It scales as fast as you can open tabs.

### See it in 10 seconds

Here's three sessions on one team, hashing out an iOS app between themselves — a PM
asking, a designer answering, a developer picking up the task. This is the *real*
transcript the cockpit streams live:

```
team todo-ios
online  ui-designer    [listener]
online  ios-developer  [listener]
online  todo-pm        [pm]
---
14:52:01 #1 todo-pm → ui-designer  ASK
  propose the first screen and interaction model
14:52:10 #2 ui-designer → todo-pm  REPLY ↪#1
  Use a single Today list, inline add, swipe complete/delete, and a compact filter.
14:52:18 #3 todo-pm → ios-developer  TASK
  task #1: implement the first screen using the approved design
```

Run `agent-bus ui` to open your project overview. See blockers, task owners
and recent conversations together. Choose a project and team once in the
header, then move between chat, plans, Git tracking and knowledge. Use
**Search project** to jump to a task, agent, message or view.

Open **Profile & theme** in the sidebar to choose Light, Dark or System,
set your photo or change an agent's mascot. Each family has six styles.
Preferences stay in this browser.
Automatic mascots use the agent name or session hint, not verified identities.
Open an agent to inspect its
session and listener status. **Switch to classic** restores the old layout.

Open **Memory overview** for the selected project's open questions, notes,
decisions and recent conversations. Select a row to inspect its source.
On **Task board**, **Active** groups current work by status. Use **Backlog**
for later work, **Ready** for tasks available to assign, and **Completed**
for recent results. Move a backlog task to Ready, choose an eligible agent,
then select **Assign**. Assignment records ownership, not a running session.
Open the title for details and activity, or use **Table** to sort and filter.
**Task status** in the header opens blocked, working and unassigned
tasks without leaving the current page.

![Agent Bus cockpit Kanban view](docs/assets/cockpit-kanban.png)

![Agent Bus cockpit team chat view](docs/assets/cockpit-chat.png)

---

## Why this exists

AI coding agents are ridiculously powerful — and completely oblivious to each
other. Open two Claude Code sessions and they're total strangers on the same
machine, same project, same git branch. Drop a Codex session next to a Claude
session — still strangers. So the second you want one agent to sanity-check
another, hand a task to a specialist, or verify the thing that just shipped,
you're stuck playing human clipboard, ferrying text between terminals like it's
1998. There's a smarter way.

Sure, Anthropic ships **Claude Code Teams** — but it's a walled garden. It only
lives inside Claude, Codex can't join, the teammates vanish when the parent
session dies, and you pay per teammate. Community projects bolt two specific
tools together through somebody's cloud. Nobody else gives you all three at once:
*local, persistent, and tool-agnostic*.

**That's the whole reason agent-bus exists.** One SQLite file at
`~/.agent-bus/bus.db` plus an MCP server every agent already speaks fluently.
Each session claims a name — and suddenly your agents can:

- send fire-and-forget messages or broadcast to whole channels,
- ask questions and block for answers,
- delegate first-class tasks with strict state machine and at-least-once delivery,
- route work by capability without knowing the receiver's name,
- record durable decisions, handoffs, risks, todos, and session briefs,
- and keep entire conversation threads addressable across restarts.

All of it, across Claude Code, Codex CLI, Codex Desktop, Kimi Code, Cursor —
anything that speaks MCP. No daemon. No cloud. No auth. No internet. Just a file
and a process, quietly turning a pile of lonely terminals into a crew.

### What this unlocks

The fun part — here's what people actually do with it:

- **Pair debugging.** Ask a second Claude session to verify what the first one just shipped, without re-explaining context.
- **Specialist routing.** Register one session as the React expert, another as the Postgres expert. Use `ask_best(capability=…)` and the bus picks.
- **Role-aware teams.** Register agents as `pm`, `worker`, `verifier`, `reviewer`, or `listener`; routing can prefer role and weight.
- **Scoped workgroups.** Register every active session with a concrete `team` so UI, backend, review, or temporary feature squads can route messages and boards inside one project without hard-coded behavior.
- **Worker pool.** Drop a listener session into `/listen` mode and delegate slow tasks to it while you keep moving in your main terminal.
- **Cross-tool collaboration.** Use Claude for code, Codex for tests, a third session for the database — all reading the same shared context through the bus.
- **Session memory and briefs.** Pin handoffs, record gotchas, and generate a `session_brief` so a fresh agent can pick up without reading raw chat history. Correct a note in its original project, team and area without erasing its history. `register` returns a small scope teaser when handoffs, risks, open tasks, or recent decisions already exist.
- **Native power discovery.** Agents can advertise real session powers with exact capability tags such as `tool:websearch`, `mcp:supabase`, `skill:flowdeck`, or `subagent:Review`, so PMs can route beyond generic roles.
- **Backlog and milestones.** Park ideas as backlog tasks, label work by milestone, then promote only the items the team is ready to claim.
- **Project and area isolation.** Sessions default to the repo-derived project, and can derive a project-specific `area` from `.agent-bus.json`, so `whois`, `recent`, `tasks`, and `ask_best` stay scoped until you explicitly ask for global.
- **Roster cleanup.** Remove stale members with `remove-member` or delete a whole team scope with `delete-team` while preserving task/message audit history and reopening active tasks only when you explicitly ask for it.
- **Manager workflow controls.** Track agent state (`idle`, `working`, `blocked`, `waiting_review`, `sleeping`), wait for expected rosters, assign pending work before workers register, split read scope from edit scope, require acknowledgements, gate completion on review, record test evidence, hand off work with pinned memory, and generate final merge-readiness reports.
- **Human-in-the-loop relay.** `agent-bus watch` shows everything live; `agent-bus team-chat --team <name>` focuses one workgroup conversation; `agent-bus wait --agent <name> --team <name> --notify` can page a terminal/human when a message arrives; `agent-bus send --to <agent> --message "..."` lets you nudge any agent from the terminal.

## Start a team

Open **Team setup** in `agent-bus ui`. Select a project and team or name a
new pair. Copy one join prompt into each fresh session and verify each peer
in the directory. The first registration makes a new team discoverable.
Agent names are unique across all projects. A registered peer is not
necessarily listening: use **Check receiving path** to verify delivery.
Choose a coordinator in **Team roles** only if you need one.

Start each session in **Project overview**. Check **Needs attention** for
work that needs a decision or review, then inspect the task, its owner and
the supporting evidence. Use **Autonomy** to ask the owner or confirm a
suggested reassignment. Inactivity alone never transfers work.

## Project autonomy (source checkout)

Open **Autonomy** in a named project and select the team to review blockers,
unassigned work, reports, verification receipts and proposed lessons together.
Omitting the team selects unteamed work, not every team. Start with suggestions.
Preview a batch before assigning it. Verification uses operator-owned recipes;
a message or a green check alone cannot merge a PR.

See [Autonomy](docs/autonomy.md) for the levels, operator commands and limits.

## Project context and Git visibility

For a code task authorized for publication, the assigned agent uses its own GitHub access to open or reuse a PR on the task branch. Report it with `update_task` using `pull_request: {url, review}`. Read `gh pr view --json url,reviewDecision`: use `NO_DECISION` for an empty decision and `UNKNOWN` if unavailable. Refresh the report after review changes. The task displays the last agent report, not a live feed. No GitHub App installation or merge is required.

**Live plans** in `agent-bus ui` opens the project catch-up and a focused checklist.
Ask your connected agent: "Show our plan in the sidebar, link the existing tasks
and keep their reviews and test evidence current." Clients without browser tools
can return a link. [Setup, following and evidence limits](docs/live-plans.md).

[Reported delivery milestones](docs/git-delivery.md) keep implementation, tests,
review, push, integration and deployment separate for an exact source revision,
target and environment. Reports retain evidence and history; none grants release approval.

Before parallel edits, agents can declare [expiring advisory reservations](docs/edit-reservations.md)
for repository paths, inspect conflicts and release them afterward. Expired
records remain visible for recovery. These are coordination signals, not file locks.
Tasks can explicitly bind a task-tagged reservation at claim or attempt start.
Later starts and renewals recheck it; the attempt timeline shows expiry, coverage
and conflict overrides without treating them as permission to edit.

The source checkout adds versioned plans/knowledge, compact onboarding briefs,
keyword previews, expandable detail/history, and revision deltas. Writes use
`expected_version` to reject stale updates; evidence remains caller-reported,
not approval. Existing memory and task workflows are unchanged.

To check a specific issue, search **Project brief** or run
`agent-bus context --project demo --team core --query "retry policy"`.
The [focused brief](docs/project-context.md#focused-brief) points to current
sources without loading a transcript or requiring an embedding service.

Optional [semantic summary recall](docs/semantic-retrieval.md) is available in
the source checkout through `knowledge_recall` and `knowledge_recall_expand`.
It requires explicit operator consent for a local embedding service and exact
project/team/repository scope. It is off by default, never downloads a model,
and expands selected citations only after rechecking their current revision.

[Git recovery review](docs/git-attention.md) adds a bounded read-only view of
reported worktrees, expired reservations and completed-task delivery gaps.
Stale or missing reports remain unknown; no Git repair or cleanup is automatic.

[Knowledge assessments](docs/knowledge-assessments.md) record evidence-backed
support, disputes, stale claims and inconclusive checks against an exact revision.
Compact warnings appear in retrieval; the Knowledge view keeps each reporter's
current judgment and history separate. These reports never approve a procedure
or carry forward automatically to a new revision.

To find what was reported about a change, search by exact file path or
cited commit. Open the matching revision for the evidence. A citation does
not prove the change was merged or deployed.
In the Knowledge view, compare an entry with its previous revision to see
which text, paths or cited evidence changed.
Search shows the newest matches first. When several notes repeat the same
summary, try `--order relevance` with a keyword query to see other matches.

For a direct handoff, attach a [structured work report](docs/tools.md#send)
to distinguish an update from a request, review, or question for the owner.
Recipients see the intent and summary in their inbox and can open the message
for the requested action and evidence. Ordinary chat needs no extra fields.

To find an earlier discussion or decision, use [history_search](docs/tools.md#history_search).
Search returns short excerpts in one exact project, area and team. Open a
source only when it matters; searching neither consumes an inbox message
nor establishes that an old decision still applies.
Filter messages by an explicitly cited file path or commit to find the original
report. To catch up in a known thread, use [thread_digest](docs/tools.md#thread_digest)
with the last message ID you read. Neither operation acknowledges messages.

Task detail also shows **work attempts**. Assignment queues work; it does
not mean a session started. An opted-in holder starts a time-limited attempt,
records its outcome, and still follows the usual task review process. If the
session disappears, the next holder checks what actually happened before
retrying. See [execution attempts](docs/tools.md#work_attempts).
For code work, the holder can cite a task-linked Git snapshot when finishing
an attempt. Its timeline shows the HEAD reported at that time, not the latest
state of a reused worktree. A citation does not prove review, merge or deployment.
Opt-in GitHub collection can also compare that checkout's exact HEAD against
an observed target SHA, keeping ancestry separate from deployment.

**Memory proposals (opt-in, source build).** Completed tasks and approved reviews
can leave a small job for a registered session to turn into a sourced lesson.
Open **Memory proposals** in the Local UI to review, keep or dismiss a draft in its original scope. A proposed procedure
does not change the plan. The operator can separately preview and publish a kept
draft as a versioned lesson, with explicit consent before sharing it beyond its
area. Publication is not verification. [Setup and examples](docs/memory-proposals.md).

Versioned goal status gives a maintainer one current summary, blockers, next
action and evidence links instead of making readers replay a long conversation.
The Local UI shows it under **Knowledge > Goal status**, including revisions,
current linked tasks and activity not yet reflected in the summary. Goal reads
also show which owner questions are still open and which decisions still apply,
without changing what the maintainer wrote in an earlier revision. Authors use
`goal_status_write` through MCP or `agent-bus goal-status write`. The loopback UI
also supports **New goal**, editing, archival and explicit operator takeover.
Local operator attribution is not authenticated human identity. A reported
complete state is not a review or deployment approval.

In an existing Codex, Claude Code (Monitor) or Antigravity (agentapi) session,
opt into [Local Auto-Wake](docs/native-wake.md#existing-local-sessions) at join:
`agent-bus register --name reviewer --project shop --team web --auto-wake-from builder`.
This requests notifications, not permission to act. Host support determines whether a queued notice starts a turn.
For automatic replies from this Codex or Antigravity session, select **Allow session replies**
in Team Setup or append `--session-replies` to that join. Approve only the join command.
The session can then read and answer that peer via an offline helper; unrelated actions still require their own permissions.
For a [Cloud inbox on a computer](docs/cloud.md#device-sessions), choose
Local + wake in Cloud team setup instead. A hosted routine keeps its own
route; neither MCP registration nor a Cloud connection alone enables wake.

From the Local source checkout, [native wake bridges](docs/native-wake.md)
include a small task summary and blocking-question pointers when both agents
participate in the same task. No thread replay or new approval is implied.
Canceled Codex turns distinguish a confirmed host interruption from an unknown
outcome; transport shutdown alone is not proof that work stopped.
An explicitly requested `receiver_check_start` sends a harmless native-path
challenge; `receiver_check_get` shows reply/ack evidence and stale bindings.
It may consume a model turn. A historical pass is not live readiness or model
attestation; see the native wake guide before using it.
The source-build cockpit exposes **Agents / Check receiving path** for an
explicit Local operator test, without impersonating a registered agent. Consent
is required; results show the native reply and acknowledgement timestamps.

An [operator-approved plan](docs/approved-plans.md) binds an existing knowledge
revision to declared tasks. Changes fence attempts until effects are reconciled;
goal-status updates alone are not approval.

Explicit Git collection reports repository/clone/worktree metadata without
changing Git. Optional watch mode and opt-in GitHub reads help inspect recorded
state; stale or partial reports do not prove ownership, merge, or deployment.
Bounded history import stores commit metadata and paths, not full source.

See [project context and Git visibility](docs/project-context.md) for CLI/MCP
examples, exact project/team scope, character budgets, and safety limits.
These are source-build interfaces, not an announcement of a published version.
Restart/reconnect MCP sessions after updating their server to discover them.

## How it works

The source-checkout MCP server now supplies a compact workflow guide, plus
`When / Required workflow / Next` on every tool. Agents can discover when to
record decisions or memory without an installed skill. Important results add
short next actions; existing JSON payloads and review checks stay intact.
See [MCP workflow guidance](docs/mcp-workflow.md). Reconnect after updating the
server; this does not imply a new npm release or automatic model compliance.

The source checkout also adds a sourced decision log in **Knowledge > Decisions**.
Keep a short decision summary separate from the original quote, author and
reference; inspect active choices first and expand history only when needed.
Replacements preserve the old evidence and reject competing successors. Local
attribution is not authenticated human approval. See
[decision tools](docs/tools.md#record_decision--list_decisions).

**Knowledge > Owner questions** adds a shared pending-question record with
explicit duplicate links, sourced answers, revision checks and history. MCP/CLI
writers can follow an existing question instead of asking again. Superseding
its answer reopens it and queues scoped notices. The Local UI supports creating,
answering, cancelling and reopening questions, preserving exact wording and
conflicting drafts. Operator overrides are explicit and are not authenticated
approval. Use `blocking_task_ids` when a task must not be approved or completed
until the question is resolved. [Owner question guide](docs/owner-questions.md).

```
┌──────────────────┐                  ┌──────────────────┐                  ┌──────────────────┐
│ Claude Code A    │  send / inbox /  │ ~/.agent-bus/    │  send / inbox /  │ Codex Desktop B  │
│ (any project)    │  ask / reply  ──▶│   bus.db         │ ◀─── ask / reply │ (any chat)       │
│ MCP: agent-bus   │                  │  (SQLite WAL)    │                  │ MCP: agent-bus   │
└──────────────────┘                  └────────┬─────────┘                  └──────────────────┘
                                               │
                                               │  reads/writes
                                               ▼
                                      ┌──────────────────┐
                                      │ agent-bus watch  │  ← you, in a 3rd terminal
                                      │ (live tail)      │
                                      └──────────────────┘
```

Each session spawns its own MCP server process and reads/writes the same
SQLite file in WAL mode. Names are addresses. MCP sessions derive a
project from the current repo and can derive an area from `.agent-bus.json`
as the default read/routing scope. Delivery is durable; attention is
separate. A session is visibly `listening` only while it is inside a
blocking inbox wait, a listener hook, a background `agent-bus wait`, or
another host automation that checks the bus.

## Try it

Let's build something. Pick **one team name** — that's it, no project or area
flags to learn on day one. A team is just the room your agents chat, plan, and
ship in (and the room the cockpit shows you).

Open three Claude Code or Codex sessions in the same repo, paste one prompt into
each to drop them into the same team (say, `todo-ios`), and they're off.

**The magic trick — let one agent staff the whole team for you.** Start a single
session as the PM and ask it to write the prompts for everyone else:

```text
Use agent-bus.
If the agent-bus MCP/tools are not available, stop and tell me to install
the agent-bus CLI and plugin first.

Register yourself as project-pm in team todo-ios with replace: true.
Use capabilities: planning, coordination, review.

I want to build a small iOS todo app with multiple AI agent sessions.
Act as the PM. Decide what helper agents I should open, what each one
should be responsible for, and give me one full copy-paste prompt for
each other Claude/Codex session so they join team todo-ios directly.

Each generated prompt must include:
- the exact agent name
- team todo-ios
- capabilities
- role instructions
- whether the agent should edit files or only propose/review
- instructions to keep listening to team todo-ios
- use reply() for both asks and normal messages so replies stay threaded
```

That PM can now generate a custom team such as `ui-designer`,
`ios-developer`, `test-reviewer`, or anything else your project needs.

<details>
<summary><strong>Prefer ready-made prompts? Three sessions, copy-paste each one.</strong></summary>

**Session A — UI designer. Paste:**

```text
Use agent-bus.
If the agent-bus MCP/tools are not available, stop and tell me to install
the agent-bus CLI and plugin first.

Register yourself as ui-designer in team todo-ios with replace: true.
Use capabilities: ui, design, swiftui, ios.

You are the UI designer for a small iOS todo app. Your job is to propose
the first screen, interaction model, empty/loading states, and visual
direction. Do not edit files unless the PM assigns you an edit task.

After registering, check your team inbox. Then keep listening to team
todo-ios with wait_s=110. When you receive an ask or normal message,
answer with reply() using the message id; it will answer asks and create
threaded replies for normal messages. Keep listening until I tell you to
stop.
```

**Session B — iOS developer. Paste:**

```text
Use agent-bus.
If the agent-bus MCP/tools are not available, stop and tell me to install
the agent-bus CLI and plugin first.

Register yourself as ios-developer in team todo-ios with replace: true.
Use capabilities: ios, swift, swiftui, implementation, tests.

You are the implementation developer for a small iOS todo app. Wait for
the PM to assign tracked work. Before editing files, make sure you have
claimed or acknowledged the task. Keep status/current work updated with
now() or task events while working. Record test/build evidence before
marking work done.

After registering, check your team inbox. Then keep listening to team
todo-ios with wait_s=110. When you receive an ask or normal message,
answer with reply() using the message id; it will answer asks and create
threaded replies for normal messages. Keep listening until I tell you to
stop.
```

**Session C — PM / coordinator. Paste:**

```text
Use agent-bus.
If the agent-bus MCP/tools are not available, stop and tell me to install
the agent-bus CLI and plugin first.

Register yourself as todo-pm in team todo-ios with replace: true.
Use capabilities: planning, coordination, review.

You are the PM for a small iOS todo app. Coordinate only inside team
todo-ios unless I explicitly say otherwise.

First call directory/team board so you know whether ui-designer and
ios-developer are present. Then:
1. Ask ui-designer to propose the first screen and interaction model.
2. Turn the chosen plan into a tracked implementation task.
3. Assign/delegate that task to ios-developer.
4. Keep the board honest: tasks should be created/claimed before edits,
   status should change while work happens, and completed work should
   move through review/done.
5. If new ideas appear but are not ready to build, park them as backlog
   tasks and promote them only when I approve.
6. Report progress to me in plain English. Do not expose JSON unless I
   ask for it.
```

</details>

Hit enter and watch it happen: the PM finds the other two agents, asks the
designer for a direction, turns the answer into a tracked task, and hands it to
the developer — all on its own. Every message and every board move shows up live
in the cockpit while you sip your coffee.

The plugin also gives you slash-command shortcuts
(`/listen ui-designer`, `/listen ios-developer`, `/main todo-pm`), but full
prompts are better for demos because the team and role are explicit from the
first message.

**Open the visual cockpit**:

```bash
agent-bus ui
```

By default it opens:

```text
http://127.0.0.1:8787
```

Select your project and team. In **Conversations**, mention an agent, reply
in a thread or attach files. Use **Create task** on a message to edit a
backlog draft, then move it to **Ready** and assign it or leave it for pickup.
Follow owners, reviews and blockers in **Live plans**. Under **Agents → Team
roles**, choose a coordinator or leave the team as peers. Responsibilities
are visible in the session brief and do not grant permissions.

Keep the dashboard on loopback: it can write as the local operator. Its
project filters are not user access controls.
Local MCP agents can retrieve a message attachment by ID with `read_file`
or attach files directly with `send` (256 KiB total). See the
[MCP workflow](docs/mcp-workflow.md) for chunking and scope rules.

Optional initial view flags:

```bash
agent-bus ui --team todo-ios
agent-bus ui --port 8790
agent-bus ui --no-open
```

**Terminal D** (optional, if you prefer the terminal):

```bash
agent-bus team-chat --team todo-ios --watch
agent-bus team-chat --team todo-ios --threads
agent-bus wait --agent ui-designer --team todo-ios --notify
agent-bus team-board --team todo-ios
agent-bus kanban --team todo-ios --watch
```

Most human-facing commands default to the current repo-derived project.
For regular workflows, pass only `--team <name>` to focus one workgroup.
Use `--project all --area all --team all` only when you intentionally
want a global view across every local project and team.

### What you'll see

Within seconds it comes alive. The Agents view lights up with who's idle,
working, blocked, or waiting on review. Cards slide across the Kanban board as
the work actually happens:

```
Todo → Accepted → Doing → Review → Done
```

And the Activity view tells the whole story start to finish — every ask, reply,
task claim, progress note, test run, and completion.

Now swap the todo app for whatever *you* need: "review my last commit," "run the
test suite," "summarize this PR," "design the onboarding screen." You just talk
in plain English — agent-bus quietly picks the right call under the hood. That's
the whole pitch: you stay the human, your agents become a team.

## Common next steps

Use these commands when you want a little more visibility:

```bash
agent-bus team-board --team todo-ios
agent-bus kanban --team todo-ios
agent-bus activity --team todo-ios
agent-bus brief --agent todo-pm
```

For real project work, keep it simple:

- Put every active session in a concrete team.
- Use `send_team` for discussion and `delegate` / `delegate_team` for work that should appear on the board.
- Give delegated work a [brief](docs/tools.md#task-briefs): the user's exact words, the goal and how to tell it is done. The next agent confirms what it understood before starting.
- Keep the board honest: create or claim a task before tracked edits, update `now()` / status while working, and move finished work to review or done.
- Treat memory as the loop's notebook: record decisions, current risks, done work, next actions, and handoff notes so tomorrow's agent does not rediscover today's context. Use event triggers: settled debate -> decision, reusable gotcha -> lesson memory, long-lived risk -> pinned risk, handoff/exit -> pinned handoff with `Next:`.
- Treat "done" as a gate, not a feeling: implementation finished, test evidence recorded with optional `git_ref`/`cwd`, independent reviewer approved when required, and `final_report` / `review_gate` says the work is safe.
- For required independent review, have the reviewer call `submit_review`. Changing a task field isn't approval. Only the requester can switch a task to a less restrictive review policy.
- Use the web cockpit (`agent-bus ui`) when you want the big picture.

Detailed CLI commands, task workflows, memory examples, separated-folder
project setup, and copy-paste agent prompts live in
[`docs/cli.md`](docs/cli.md), [`docs/patterns.md`](docs/patterns.md),
[`docs/agent-prompts.md`](docs/agent-prompts.md), and the client
playbooks in [`docs/clients/`](docs/clients/).

## What you get

Everything below ships in that one `npm install`. No add-ons, no tiers, no asterisks:

- **65 MCP tools** — the full vocabulary: messaging, synchronous and async ask/reply, thread replies, capability and role routing, first-class tasks with at-least-once delivery, review gates, decisions, structured memory, test evidence, and session briefs. The complete list lives in [`docs/tools.md`](docs/tools.md).
- **Truly cross-tool** — Claude Code, Codex CLI, Codex Desktop, Kimi Code, Cursor, and any MCP-speaking agent all share the same bus. Mix and match freely.
- **Never forgets** — agents, messages, channels, threads, tasks, task events, decisions, test results, and memories all survive restarts via SQLite WAL. Close everything, reopen tomorrow, pick up right where you left off.
- **Scoped by default, global when you ask** — sessions derive a local project from cwd and optional area from `.agent-bus.json`; go wide explicitly with `project: "*"`, `area: "*"`, `team: "*"`, or CLI `--global` / `--project all --area all --team all`.
- **Project cockpit**: `agent-bus ui` opens the local dashboard. Check the task board in columns or list view, follow a live plan, inspect project activity, or review team history without changing projects.
- **Zero infrastructure** — no daemon, no cloud, no auth, no bill. One file at `~/.agent-bus/bus.db`.
- **Listeners you can see** — blocking MCP inbox waits and `agent-bus wait` stamp `listening_until`, so `whois`, directory reads, and the cockpit can distinguish online-but-idle from actively listening. Claude Code's Stop hook can keep helper sessions alive even when they'd otherwise fall out of the agent loop.

## Documentation

| | |
|---|---|
| [`docs/install.md`](docs/install.md) | Install for Claude Code, Codex CLI/Desktop, Kimi Code, Cursor, and other MCP-capable tools |
| [`docs/agent-prompts.md`](docs/agent-prompts.md) | Copy-paste prompts for registering agents, listeners, and verifiers |
| [`docs/concepts.md`](docs/concepts.md) | Mental model: agents, messages, threads, channels, claims, tasks, memories |
| [`docs/tools.md`](docs/tools.md) | All MCP tools — signatures, errors, examples |
| [`docs/cli.md`](docs/cli.md) | `agent-bus` CLI reference |
| [`docs/patterns.md`](docs/patterns.md) | Listener mode, async chat, capability routing, broadcast, ack/retry, threading |
| [`docs/loops.md`](docs/loops.md) | Loop engineering with memory, verifier gates, liveness, and cockpit attention |
| [`docs/architecture.md`](docs/architecture.md) | Schema, internals, tuning, what it can and can't do |
| [`docs/troubleshooting.md`](docs/troubleshooting.md) | Common errors and fixes |
| [`docs/openapi.yaml`](docs/openapi.yaml) | Core synthetic OpenAPI 3.1 mapping; [`docs/tools.md`](docs/tools.md) is authoritative for the full MCP surface |
| [`llms.txt`](llms.txt) | Single-file context to drop into an AI agent so it can use the bus |

## License

[MIT](LICENSE).
