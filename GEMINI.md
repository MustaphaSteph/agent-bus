# Agent Bus Local (`GEMINI.md`)

Read [`AGENTS.md`](AGENTS.md) and [`CLAUDE.md`](CLAUDE.md) before making changes. This repository is the open-source **Local** distribution, which also ships the Cloud client commands (`@agent-bus-connect/cli`, MIT license, Node.js `>=20`, ESM `"type": "module"`).

## Core Boundaries & Rules

- **Local repository with Cloud client commands**: Only the Cloud client (`src/cli/cloud*.ts`, `src/cli/wake/cloud.ts`, `docs/cloud.md`, `skills/agent-bus-cloud/`) may ship. Do not add hosted application source, assets, deployment configuration, or internal docs. Preserve this repository's identity, visibility, history, MIT notices, and contributor attribution. Never rewrite history or force-push for product separation.
- **Layering**: Keep domain behavior in `src/bus.ts` (and domain helpers in `src/core/`), SQLite schema and migrations in `src/db.ts`, and MCP/CLI adapters (`src/mcp/`, `src/cli/`) thin.
- **Identity vs. scope**: Agent identities (`agents.name`, 1–64 chars `[a-zA-Z0-9_.-]`) are **globally unique**. `project`, `area`, and `team` are filters rather than identities. Adapters derive session scope from `.agent-bus.json` or the `.git` root / `cwd` basename (`src/util/project.ts`); `project: "*"` opts into global scope.
- **Database safety**: Keep SQLite migrations in `src/db.ts` idempotent (checking tables/columns before altering) and all SQL queries parameterized via `better-sqlite3` (WAL mode, `foreign_keys = ON`).
- **Strict TypeScript**: `tsconfig.json` enforces `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `ES2022` target, and `Bundler` module resolution (`rootDir: "src"`, `outDir: "dist"`). Use `.js` extensions in relative TS imports per ESM convention.
- **Test isolation**: All tests **must** use a temporary `AGENT_BUS_DIR` (see `src/util/paths.ts`, which otherwise defaults to `~/.agent-bus/bus.db`). Never mutate the user's real bus database or client configs from tests.
- **Working tree & release**: Preserve unrelated working-tree changes. Do not publish to npm or deploy without explicit owner authorization.

## Repository Map

- `src/bus.ts` — Core Local bus domain API (agents, messaging, inbox/ack, tasks, decisions, memories, knowledge, context, review/delivery/attempt coordination).
- `src/db.ts` — `better-sqlite3` connection lifecycle (`getDb`, `closeDb`) and idempotent schema migrations.
- `src/core/` — Focused domain modules & Zod schemas (workflows, project context, decisions, goal status, owner questions, plan changes, edit reservations, task edit guards, git attention/delivery, history search, thread digest, work attempts, receiver checks, memory proposals/publications, knowledge ranking/assessment/comparison, semantic retrieval/embeddings).
- `src/mcp/` — Thin stdio MCP server (`server.ts`) plus modular tool registration and server-authored workflow guidance (`workflow-guidance.ts`, `project-context.ts`, `git-attention.ts`, `knowledge-assessments.ts`, `memory-jobs.ts`, `owner-questions.ts`, `receiver-check.ts`).
- `src/cli/` — Thin `agent-bus` Commander CLI (`index.ts`), local web cockpit (`ui.ts`), setup wizard (`setup.ts` for Codex, Claude Code, Kimi Code, Cursor), native wake bridges (`wake/`), and subcommand/UI modules.
- `src/ui/` — UI rendering helpers (`memory-jobs.ts`).
- `src/git/` — Read-only local Git (`collect.ts`) and GitHub (`github.ts`) observation collectors.
- `src/semantic.ts` — Local semantic knowledge search/expand wrapper gated by `AGENT_BUS_EMBEDDING_CONFIG` explicit consent.
- `src/util/` — Shared utilities (`paths.ts`, `project.ts`, `errors.ts`, `hooks.ts`, `package-info.ts`, `time.ts`).
- `test/` — `tsx`-executed domain, adapter, UI, cross-process, setup, delivery, and wake tests.
- `skills/agent-bus/` — Canonical Agent Skill distributed with the package.
- `docs/`, `README.md`, `llms.txt` — User, API (`docs/openapi.yaml`), MCP workflow, CLI, and LLM reference documentation.
- `scripts/` — `clean-dist.mjs`, `check-publication.mjs` (publication boundary gate), and `local-ci.yml` (inactive GitHub Actions template; do not claim CI is active unless enabled with workflow permission).

## Verification & Pre-Release Commands

Run these before release (and relevant subsets during development):

```bash
npm run typecheck
npm run build
npm test
npx tsx test/cross-process.ts
npm run test:setup
npm run test:delivery
npm run test:wake
npm run test:wake:local
npm run check:publication
```

Notes:
- `npm run check:publication` must be run **after** `npm run build`. It audits tracked Git index entries, working files, and the `npm pack --dry-run` archive against the publication allowlist in `scripts/check-publication.mjs`.
- Enable the tracked pre-push gate with `git config core.hooksPath .githooks` (runs `npm run build && npm run check:publication`).
- `npm run prepublishOnly` also runs `npm run build && npm run check:publication`.

## Documentation Sync

When public interfaces (MCP tools, CLI commands, OpenAPI schema, or skill behavior) change:
1. Update `README.md`, relevant files under `docs/`, `llms.txt`, and `skills/agent-bus/`.
2. Sync the companion plugin repository from this checkout when applicable.
