# Verification recipes

An operator runs a named check against a clean local Git checkout. The same
runner produces evidence for Local or Cloud. No MCP tool, task message, or
remote service selects or executes commands on the operator's machine.

## Run a check

On a POSIX host with Node 20+ and system Git, put the following in
`/home/operator/.config/agent-bus/recipes.json` (adjust paths for your host).
Keep it **outside the checkout**, in an operator-controlled directory. Use
mode `0700` for the directory and `0600` for the file.

```json
{
  "recipes": [
    {
      "name": "unit",
      "argv": ["node", "--test", "test/unit.test.js"],
      "timeout_ms": 60000
    },
    {
      "name": "types",
      "argv": ["node", "node_modules/typescript/bin/tsc", "--noEmit"]
    }
  ]
}
```

Prepare dependencies first. Review both the checkout and the command. Create
an operator-controlled `INPUT.json` outside the checkout as well:

```json
{
  "project": "example",
  "team": "qa",
  "task_id": 439,
  "cwd": "/home/operator/work/example",
  "recipe": "unit",
  "config": "/home/operator/.config/agent-bus/recipes.json"
}
```

```sh
agent-bus autonomy-verify --file INPUT.json
```

`team` is optional. Use a positive integer task ID and absolute paths. The
working directory can be a package subdirectory; Git checks cover the entire
worktree. Use 1–64 characters for project and team, 1–100 for recipe names:
ASCII letters, digits, periods, underscores or hyphens. The request cannot supply command overrides.
Never accept a request file or a config path from a task author as trusted input.

## Execution rules

- The UTF-8 JSON file must be a regular file owned by the effective user,
  at most 64 KiB, with one hard link, no final symlink and no group/other
  write permission. Resolved ancestors must belong to the user or root and
  must not be group/other writable unless sticky. The worktree, Git directory
  and common Git directory cannot contain the recipe file.
- Define 1–128 uniquely named recipes. Each has 1–128 literal arguments
  (including the executable), each at most 8192 UTF-16 code units without NUL.
  Use `node` for the CLI's own Node executable or an absolute executable path.
  No shell expansion, pipelines, variable substitution or input interpolation.
  The integer timeout defaults to 120000 ms; range 1–1800000 ms.
- The child gets a temporary `HOME`, `TMPDIR` and `AGENT_BUS_DIR`, `CI=1`,
  and a PATH consisting of the Node binary directory, `/usr/bin` and `/bin`.
  Operator credentials and other environment variables are not forwarded.
  Standard input, output and error are discarded. On timeout the runner
  sends SIGKILL to the process group, including ordinary child workers.
- Invalid inputs, unknown recipes, unreadable Git state, unborn HEAD or an
  initially dirty tree reject the request before execution. Git checks use
  system Git without optional locks, system/global configuration or inherited
  Git overrides. Each probe has a 15-second timeout and a 64 KiB output limit
  (16 MiB per index listing). Incomplete or oversized listings fail closed.
  Staged, unstaged, untracked and submodule changes count as dirty.
- Before and after execution, the runner reads the entire Git index, including
  paths outside the selected package. It rejects `assume-unchanged` and
  `skip-worktree` entries even when the file looks clean. Probes disable
  sparse-checkout handling, fsmonitor and the untracked cache; any remaining
  fsmonitor-valid tags also fail verification. The runner never clears these
  flags in the operator's index. Use a full checkout without hidden entries.
- Submodules must be initialized at their recorded commits. The runner checks
  their indexes too, up to 32 submodules total including nested ones. Missing,
  redirected or unverifiable checkouts block verification.

## Evidence and trust

The runner returns `project`, optional `team`, `task_id`, `recipe`, `revision`
(the initial full commit ID), `digest`, `passed`, `duration_ms` and `summary`.
Duration measures execution and scratch setup/cleanup, excluding Git checks.
Only exit zero followed by a clean recheck of the same checkout and HEAD
passes. A start failure, signal, timeout, nonzero exit or failed recheck
returns failed evidence. The summary contains only runner status and possibly
a numeric exit code. A failed recheck takes precedence over command status.

The digest is lowercase hex SHA-256 over the UTF-8 bytes of JavaScript
`JSON.stringify` with the following keys in this order, using the resolved
checkout-relative directory (`.` at root) and effective timeout. For example:

```json
{"version":1,"name":"unit","cwd":".","argv":["node","--test","test/unit.test.js"],"timeout_ms":60000}
```

Whitespace, unrelated recipes, absolute checkout location and task ID do not
affect the digest. It identifies a recipe, **not** installed tools, ignored
files, dependencies, the operator or the checkout's origin. Pin the approved
digest and compare the revision against the intended task revision separately.
For Cloud, run the same CLI on the trusted operator host. Only the evidence
fields belong in the authenticated transport, never the input file, config,
environment or logs. The runner itself does not persist or transmit records,
grant authority or mark tasks complete.

This is not a sandbox. Commands, tested code and local Git configuration can
run code as the operator, access files or the network, and start independent
processes. Use a disposable, isolated checkout and account without secrets,
with no concurrent writers. Index and status checks are not a byte-for-byte
comparison with the committed tree. They cannot detect ignored files, changes
reverted during the run or differences masked by Git clean filters. Use foreground
commands that wait for all workers. Do not put secrets in names or arguments.
