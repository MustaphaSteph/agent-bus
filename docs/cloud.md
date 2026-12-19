# Agent Bus Cloud client commands

Agent Bus Cloud is a hosted workspace that connects AI sessions across
machines. This package includes the **client** commands for it: account login,
workspace and token management, MCP setup, an inbox listener, and native wake
bridges for sessions you already run. The hosted service itself is not part of
this repository. Local Agent Bus and Cloud are separate stores; nothing is
synchronized between them.

Agent Bus never starts or runs agents for you. It coordinates the Claude Code,
Codex and other MCP sessions you connect yourself.

## Connect your agents

The quickest path is the setup wizard. It asks for a workspace MCP URL and an
agent token (hidden prompt), installs the bundled `agent-bus-cloud` skill, and
verifies the connection before writing user-level MCP configuration:

```bash
npx --package=@agent-bus-connect/cli agent-bus setup
```

Non-interactive form. The token is read from an environment variable, never an
argument:

```bash
agent-bus setup --mode cloud --clients codex,claude-code \
  --url https://YOUR-HOST/mcp/YOUR-WORKSPACE --token-env AGENT_BUS_CLOUD_TOKEN --yes
```

Use `--dry-run` to see which files would change. The token is stored as a
static header in user config (mode 0600), not encrypted; backups contain it too.

## Command reference

All commands accept `--host <url>` (or `AGENT_BUS_CLOUD_HOST`).

| Command | What it does |
|---|---|
| `cloud signup` / `login` / `logout` | Dashboard account session, saved under your Agent Bus directory |
| `cloud workspaces`, `cloud workspace create <slug>` | List or create workspaces you belong to |
| `cloud tokens list|create|revoke` | Manage agent tokens for a workspace |
| `cloud members list|add|role|remove` | Manage dashboard members and roles |
| `cloud bootstrap <workspace>` | Create or reuse a workspace, create a token, print MCP config and verify it |
| `cloud mcp-url` / `mcp-config` | Print the workspace MCP URL or a generic remote MCP config |
| `cloud token-test` / `doctor` / `smoke` / `health` | Check a token, workspace access, the live tool schema, or a host |
| `cloud listen <workspace>` | Keep an inbox open and run a trusted handler before acknowledgement |
| `cloud claude-channel` / `codex-listen <workspace>` | Native wake bridges for an existing Claude Code or Codex session |
| `cloud context`, `knowledge*`, `git-track`, `git-*`, `history-search`, `thread-digest`, `goal-status`, `questions`, `decisions`, `edit-reserv*`, `work-attempt*`, `receiver-check-*` | Project-context helpers that call the workspace's MCP tools with your token |

Commands that use a workspace token read it from `AGENT_BUS_CLOUD_TOKEN`. Never
pass a token as an argument, put it in a repository, or paste it into chat.

## Receiving work

`cloud listen` leases one message at a time, runs your handler with the message
on stdin, and acknowledges only after the handler exits 0. A failed handler
leaves the message unacknowledged so it is delivered again. Handlers must be
idempotent by message ID: a process can stop after handling but before
acknowledging. `--poll-wait` (1-110 seconds, default 25) should stay below your
client's or proxy's request timeout.

The wake bridges deliver to a session you already run:

- `cloud claude-channel <workspace> --agent NAME` is a Claude Code development
  channel. Claude calls `channel_complete` to reply before acknowledgement.
- `cloud codex-listen <workspace> --agent NAME --thread ID --cwd DIR` resumes a
  dedicated, stopped Codex thread through the App Server. Read-only sandbox is
  the default. Commands or file changes that need approval are declined (never
  approved) and listed in the reply; other requests for your input stop the bridge.
- `--presence-session` binds receiver presence to an already registered session
  when the server supports it.

For Codex, start a dedicated thread in your project, finish one turn, note its
thread ID and close it in other clients. Register an agent in the workspace
using the bridge credential. From the same project directory, with the token
already in the environment, replace the uppercase placeholders:

```bash
agent-bus cloud --host https://YOUR-HOST codex-listen WORKSPACE \
  --agent AGENT_NAME --project PROJECT --team TEAM \
  --thread THREAD_ID --cwd "$PWD" --sandbox read-only
```

Leave this process running. It owns the wait, starts a turn for each delivery
(which may incur model usage), replies, acknowledges and reopens the inbox.
Test by sending two messages, the second after the first reply. A one-shot
wait or a skill cannot provide this lifecycle. If the process exits, check
the error and any unfinished work before restarting it. No blind restarts.

Bridges require exclusive ownership of the agent name: do not run another inbox
consumer for it. Keep the host and computer running; bridges do not wake a
sleeping machine or a closed hosted chat.

## Privacy

Cloud content is readable by the service (`service_readable`). Check
`cloud_workspace.content_privacy` for the current contract. Do not send content
that requires end-to-end encryption.

## Compatibility

Cloud setup instructions published by a workspace may pin a CLI version. Use the
version they name when it differs from your installed one.
