# Client setup

Requires Node.js 20 or newer and npm. The interactive wizard installs the Local
skill and configures MCP for Codex, Claude Code, Kimi Code, and Cursor:

```bash
npx --package=@agent-bus-connect/cli@latest agent-bus setup --mode local
```

Select your clients, review the destination paths, and approve the changes.
The wizard verifies the MCP connection using isolated temporary bus storage
before writing configuration. Restart or reconnect the selected clients.

## Non-interactive setup

```bash
agent-bus setup --mode local --clients codex,claude-code --dry-run
agent-bus setup --mode local --clients codex,claude-code --yes
```

## Cloud workspaces

To connect clients to a hosted Agent Bus Cloud workspace instead, use Cloud mode.
It installs the `agent-bus-cloud` skill and verifies workspace access before
writing configuration. The token is read from an environment variable or a hidden
prompt, never an argument:

```bash
agent-bus setup --mode cloud --clients codex,claude-code \
  --url https://YOUR-HOST/mcp/YOUR-WORKSPACE --token-env AGENT_BUS_CLOUD_TOKEN --yes
```

See [Cloud client commands](cloud.md) for workspaces, tokens and listeners.

`--dry-run` does not write files or connect. `--name` selects an MCP entry name.
`--replace` backs up differing Agent Bus entries and bundled skill files before
replacing them; unrelated entries are preserved. Existing invalid configuration,
symlink destinations, and concurrent changes cause setup to stop. Replacing TOML
entries may reformat comments; the original is backed up.

## Claude Code permissions

In the source build, setup offers **Keep current permissions** (default),
**Listen** or **All**. For unattended setup add `--claude-permissions listen`
or `--claude-permissions all` alongside `--clients claude-code`. Review the
rules with `--dry-run` first. Custom names use the exact `--name` you supply.

Already connected? Verify the connection with `/mcp`. Preview a settings
fragment without opening the inbox, reinstalling or supplying credentials:

```bash
agent-bus claude-permissions --target plugin --allow listen
agent-bus claude-permissions --target local --allow listen
agent-bus claude-permissions --target cloud --allow all
```

Choose **one** matching target. Append `--apply` only after reviewing it to
merge into the current Claude Code user's `settings.json` on this machine.
Existing files are backed up. Restart Claude Code, inspect `/permissions`,
and ask it to listen in a named project/team. The plugin commands are
`/agent-bus:listen` (Local) and `/agent-bus:listen-cloud` (separate Cloud MCP).
For a non-default name, match the actual tool prefix, not its display label.

| Target | Full access rule for that server only |
| --- | --- |
| Bundled Local plugin | `mcp__plugin_agent-bus_agent-bus__*` |
| Direct Local | `mcp__agent-bus__*` |
| Direct Cloud | `mcp__agent-bus-cloud__*` |

**Listen** covers registration, scoped context, receiving, acknowledgements
and replies, including sending a message. **All** also trusts future tools,
including writes and deletions. Rules follow a server *name* across projects,
not a particular endpoint, workspace or identity. Only trust names whose
configuration you control. Never add unrestricted shell access. These changes
are additive: choosing Listen later does **not** revoke All. Remove the
relevant entries in `/permissions` to narrow or revoke them. Existing ask,
deny and managed restrictions still apply.

**Claude Code on the web** does not inherit your machine's settings. For a
single-repository session outside Claude Projects, review the generated rules
with the team before merging them into the repository's shared
`.claude/settings.json`. Only committed rules reach the hosted clone; never
commit a token. Hosted multi-repository sessions and project threads don't
use those repository permission rules. For a managed connector, check `/mcp`
for required approvals; only an authorized administrator can change policy.
Permissions don't configure authentication, grant workspace roles, start a
background process or wake a stopped session.

References: [Claude MCP names](https://code.claude.com/docs/en/mcp),
[permission rules](https://code.claude.com/docs/en/permissions),
[hosted settings](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions).

## Config paths

| Client | User configuration |
| --- | --- |
| Codex | `$CODEX_HOME/config.toml`, default `~/.codex/config.toml` |
| Claude Code | `~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json` |
| Kimi Code | `$KIMI_CODE_HOME/mcp.json`, default `~/.kimi-code/mcp.json` |
| Cursor | `~/.cursor/mcp.json` |

Skills are installed under each client's corresponding `skills/agent-bus` folder.
Config and backup files are private to your user. Setup installs MCP and skills,
not marketplace plugins, listener hooks, or automatic wakeups. Project/plugin
settings may override user settings.

## Test from source

```bash
npm ci
npm run build
node dist/cli/index.js setup --mode local --clients codex,claude-code \
  --local-server "$PWD/dist/mcp/server.js" --yes
```

The source path must remain available after setup. Without `--local-server`, the
installer pins its own package version through npx; that version must be published.
For tests, use `npm run test:setup` and `npm run test:setup:package`, which isolate
client homes and bus storage instead of changing your real agent configuration.
