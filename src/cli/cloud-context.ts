import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { Command } from "commander";
import { z } from "zod";
import { WorkAttemptRead, WorkAttemptUpdate } from "../core/work-attempt.js";
import { threadDigestSchema } from "../core/thread-digest.js";
import { historySearchSchema } from "../core/history-search.js";
import { messageWorkSchema } from "../core/message-work.js";
import { collectGit, collectGitHistory, assertGitHubRepository, assertCurrentGitHeads } from "../git/collect.js";
import { collectGitHub } from "../git/github.js";
const fullRevision = /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/;

type Call = (host: string, workspace: string, token: string, tool: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;
const memoryClaimProof = /^[a-zA-Z0-9._~-]{32,128}$/;
const semanticName = z.string().min(1).max(128).refine(v => v.trim() === v && v !== "*" && !/[\u0000-\u001f\u007f]/.test(v));
const semanticScope = { project: semanticName, team: semanticName.nullable(), repo_id: semanticName.nullable(), key_prefix: semanticName.nullable() };
const semanticBudget = z.number().int().min(512).max(131072).optional();
const semanticRecallInput = z.object({ ...semanticScope,
  query: z.string().min(1).max(2048).refine(v => !!v.trim() && !v.includes("\0") &&
    new Set(v.trim().toLowerCase().split(/\s+/)).size <= 64),
  limit: z.number().int().min(1).max(100).optional(), budget_chars: semanticBudget,
  preview_chars: z.number().int().min(0).max(1000).optional(),
}).strict();
const semanticExpandInput = z.object({ ...semanticScope, budget_chars: semanticBudget,
  citation: z.object({
    scope: z.object({ namespace: semanticName, project: semanticName, team: semanticName.nullable(),
      area: z.null(), repo_id: semanticName.nullable() }).strict(),
    kind: z.literal("knowledge"), source_id: z.string().regex(/^[1-9][0-9]{0,31}$/),
    version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    source_hash: z.string().regex(/^[a-f0-9]{64}$/), projection_hash: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
}).strict().refine(v => v.project === v.citation.scope.project && v.team === v.citation.scope.team && v.repo_id === v.citation.scope.repo_id);
function readMemoryJobFile(path: string, proof = false): string {
  const stdin = !proof && path === "-", max = proof ? 1024 : 131072;
  if (proof && path === "-") throw new Error("Claim proof requires a private file, not stdin.");
  const fd = stdin ? 0 : openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!stdin) {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > max) throw new Error("Expected a bounded regular input file.");
      if (proof && (st.mode & 0o077)) throw new Error("Claim token file must be private (mode 0600 or stricter).");
    }
    // Limit the actual read too: stdin has no predetermined size, and a file may grow.
    const buf = Buffer.alloc(max + 1);
    let size = 0;
    while (size <= max) {
      const n = readSync(fd, buf, size, buf.length - size, null);
      if (!n) break;
      size += n;
    }
    if (size > max) throw new Error("Memory job input exceeds the size limit.");
    return buf.toString("utf8", 0, size);
  } finally { if (!stdin) closeSync(fd); }
}
function printableSearchJson(result: unknown): string {
  // JSON already escapes C0 in strings. Escape remaining terminal controls,
  // including supplementary format characters as a JSON surrogate pair.
  return JSON.stringify(result, null, 2).replace(/[\u007f-\u009f\p{Cf}\u2028\u2029]/gu, char =>
    char.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
}
export function registerCloudContextCommands(cloud: Command, host: () => string, call: Call): void {
  async function connect(workspace: string, requireStructuredSend = false, requireEditGuard = false, requireAssessments = false, requireGitAttention = false, requireReceiverChecks = false): Promise<string> {
    const token = process.env.AGENT_BUS_CLOUD_TOKEN;
    if (!token) throw new Error("Set AGENT_BUS_CLOUD_TOKEN securely in the environment; never pass it on the command line.");
    const handshake = await call(host(), workspace, token, "cloud_workspace", { expected_workspace: workspace }) as { workspace?: string; capabilities?: { receiver_checks?: boolean; structured_direct_send?: boolean; task_edit_guard?: boolean; knowledge_assessments?: boolean; git_attention?: boolean } } | null;
    if (requireReceiverChecks && (handshake?.workspace !== workspace || handshake.capabilities?.receiver_checks !== true)) throw new Error("Server must confirm the requested workspace and receiver_checks capability; no challenge sent.");
    if (requireStructuredSend && handshake?.capabilities?.structured_direct_send !== true) throw new Error("Server does not advertise structured direct send; nothing sent.");
    if (requireEditGuard && handshake?.capabilities?.task_edit_guard !== true) throw new Error("Server does not advertise task edit guards; no claim or attempt started.");
    if (requireAssessments && handshake?.capabilities?.knowledge_assessments !== true) throw new Error("Server does not advertise knowledge assessments; no report recorded.");
    if (requireGitAttention && handshake?.capabilities?.git_attention !== true) throw new Error("Server does not advertise Git attention; recovery coverage is unknown.");
    return token;
  }
  for (const [command, tool, schema] of [
    ["knowledge-recall", "knowledge_recall", semanticRecallInput],
    ["knowledge-expand", "knowledge_expand", semanticExpandInput],
  ] as const) {
    cloud.command(command + " <workspace>")
      .description(tool === "knowledge_recall" ? "Recall exact-scope knowledge; semantic ranking requires owner consent" : "Expand an exact current knowledge citation; retrieval is not verification")
      .requiredOption("--file <path>", "Nonsecret JSON with explicit project/team/repo_id/key_prefix; - reads stdin")
      .action(async (workspace: string, opts: { file: string }) => {
        let raw: unknown;
        try { raw = JSON.parse(readMemoryJobFile(opts.file)); } catch { throw new Error("Expected bounded nonsecret semantic input JSON."); }
        const parsed = schema.safeParse(raw);
        if (!parsed.success) throw new Error("Invalid semantic input; supply exact scope (explicit nulls), bounded query/citation and budget. Provider and consent options are not accepted.");
        const token = process.env.AGENT_BUS_CLOUD_TOKEN;
        if (!token) throw new Error("Set AGENT_BUS_CLOUD_TOKEN securely in the environment; never pass it on the command line.");
        const target = host();
        const handshake = await call(target, workspace, token, "cloud_workspace", { expected_workspace: workspace }) as { workspace?: string } | null;
        if (handshake?.workspace !== workspace) throw new Error("Server did not confirm the requested workspace; no knowledge query sent.");
        console.log(printableSearchJson(await call(target, workspace, token, tool, parsed.data)));
      });
  }
  for (const [name, tool, description] of [
    ["receiver-check-start", "receiver_check_start", "Opt-in native receiving-path challenge; may consume a model turn"],
    ["receiver-check-get", "receiver_check_get", "Read historical receiving-path evidence, not live readiness"],
    ["git-attention", "git_attention", "Review bounded reported Git recovery signals; no Git operations"],
    ["knowledge-assess", "knowledge_assess", "Append a reported judgment for an exact knowledge revision; never approval"],
    ["knowledge-assessments", "knowledge_assessments", "Inspect current reported judgments or immutable assessment history"],
    ["knowledge-assessment-changes", "knowledge_assessment_changes", "Read bounded assessment headers after a handled cursor"],
    ["task-claim", "claim_task", "Claim an open task with optional explicit edit reservation enrollment"],
    ["git-delivery-record", "git_delivery_record", "Append an evidence-cited reported milestone for an exact Git observation"],
    ["git-delivery", "git_delivery", "Inspect exact-revision reported delivery milestones or their history"],
    ["edit-reserve", "edit_reserve", "Acquire an expiring advisory edit reservation; not a filesystem lock"],
    ["edit-reservations", "edit_reservations", "List exact-scope active, expired or released edit reservations"],
    ["edit-reservation-update", "edit_reservation_update", "Holder-only renewal or release with expected_version"],
  ] as const) {
    cloud.command(name + " <workspace>").description(description)
      .requiredOption("--file <path>", "Nonsecret exact-scope JSON arguments, or - for stdin")
      .action(async (workspace, opts) => {
        const input: unknown = JSON.parse(readMemoryJobFile(opts.file));
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a JSON object.");
        if (tool === "receiver_check_start" && (!Object.hasOwn(input, "allow_model_turn") || (input as Record<string, unknown>).allow_model_turn !== true)) throw new Error("Explicit allow_model_turn=true is required; no challenge sent.");
        const token = await connect(workspace, false, tool === "claim_task" && Object.hasOwn(input, "edit_reservation"), tool === "knowledge_assess", tool === "git_attention", tool.startsWith("receiver_check_"));
        console.log(printableSearchJson(await call(host(), workspace, token, tool, input)));
      });
  }
  cloud.command("send <workspace>").description("Send one direct message with optional sender-reported work")
    .requiredOption("--from <agent>").requiredOption("--to <agent>").requiredOption("--message <text>")
    .option("--work-file <path>", "JSON work object, not a credential or message envelope")
    .option("--thread <id>").option("--idempotency-key <key>")
    .action(async (workspace, opts) => {
      if (opts.workFile === "") throw new Error("--work-file requires a nonempty path.");
      const work = opts.workFile === undefined ? undefined : messageWorkSchema.parse(JSON.parse(readFileSync(opts.workFile, "utf8")));
      const token = await connect(workspace, work !== undefined || opts.idempotencyKey !== undefined);
      console.log(JSON.stringify(await call(host(), workspace, token, "send", { from: opts.from, to: opts.to,
        message: opts.message, work, thread_id: opts.thread, idempotency_key: opts.idempotencyKey }), null, 2));
    });
  cloud.command("history-search <workspace>")
    .description("Search one page of exact-scope message or decision history without receiving messages")
    .requiredOption("--file <path>", "Search filters as JSON; never credentials")
    .action(async (workspace, opts) => {
      const input = historySearchSchema.parse(JSON.parse(readFileSync(opts.file, "utf8")));
      const token = await connect(workspace);
      console.log(printableSearchJson(await call(host(), workspace, token, "history_search", input)));
    });
  for (const [tool, description] of [
    ["memory_jobs", "List compact maintenance jobs in one exact project/area/team; optionally filter submitted drafts by review (unreviewed, keep, dismiss)"],
    ["memory_job_get", "Read one exact-scope job and its untrusted, unapproved proposal"],
    ["memory_job_update", "Explicitly claim or submit an unapproved maintenance proposal; never promotes memory"],
  ] as const) {
    const update = tool === "memory_job_update";
    const cmd = cloud.command(tool.replaceAll("_", "-") + " <workspace>").description(description)
      .requiredOption("--file <path>", "Nonsecret JSON arguments, or - for stdin; never include claim_token");
    if (update) cmd.option("--claim-token-out <path>", "Claim only: create a new private file for the returned proof")
      .option("--claim-token-file <path>", "Required for submit: private regular proof file, not a symlink");
    cmd.action(async (workspace, opts) => {
      const raw = readMemoryJobFile(opts.file);
      let input;
      try { input = JSON.parse(raw); } catch { throw new Error("Invalid memory job JSON."); }
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a JSON object.");
      const claim = update && input.action === "claim", submit = update && input.action === "submit";
      if ("claim_token" in input) throw new Error("Never include claim_token in JSON. Use --claim-token-file for submit.");
      if (claim !== (opts.claimTokenOut !== undefined) || opts.claimTokenOut === "-") throw new Error("--claim-token-out <new private file> is required only for claim.");
      if (submit !== (opts.claimTokenFile !== undefined)) throw new Error("--claim-token-file <private file> is required only for submit.");
      if (submit) {
        const proof = readMemoryJobFile(opts.claimTokenFile, true).replace(/\r?\n$/, "");
        if (!memoryClaimProof.test(proof)) throw new Error("Invalid claim token file.");
        input.claim_token = proof;
      }
      const token = await connect(workspace);
      const fd = claim ? openSync(opts.claimTokenOut, "wx", 0o600) : null;
      try {
        const result = await call(host(), workspace, token, tool, input);
        if (!result || typeof result !== "object") throw new Error("Invalid memory job response.");
        const { claim_token, ...visible } = result as Record<string, unknown>;
        if (fd !== null) {
          if (typeof claim_token !== "string" || !memoryClaimProof.test(claim_token))
            throw new Error("Claim returned no usable proof; inspect the job before retrying.");
          writeFileSync(fd, claim_token + "\n");
          fsyncSync(fd);
        }
        console.log(printableSearchJson(visible));
      } finally { if (fd !== null) closeSync(fd); }
    });
  }
  for (const [command, tool, schema] of [
    ["work-attempts", "work_attempts", WorkAttemptRead],
    ["work-attempt-update", "work_attempt_update", WorkAttemptUpdate],
  ] as const) {
    const cmd = cloud.command(command + " <workspace>")
      .description(tool === "work_attempts" ? "Read an exact-scope task work timeline" : "Explicit task work attempt action")
      .requiredOption("--file <path>", "JSON arguments; use - for stdin to keep lease tokens out of command lines");
    if (tool === "work_attempt_update") cmd.option("--lease-token-out <path>", "Required for start: new private token file, never overwritten")
      .option("--git-observation-id <id>", "Finish only: cite an existing task-scoped Git observation");
    cmd.action(async (workspace, opts) => {
        const raw = readFileSync(opts.file === "-" ? 0 : opts.file, "utf8");
        let args: unknown;
        try { args = JSON.parse(raw); } catch { throw new Error("Expected JSON work attempt arguments."); }
        if (opts.gitObservationId !== undefined) {
          if (!args || typeof args !== "object" || Array.isArray(args) || "git_observation_id" in args)
            throw new Error("Supply git_observation_id once, in the JSON object or via --git-observation-id.");
          if (!/^[1-9][0-9]*$/.test(opts.gitObservationId)) throw new Error("Expected a positive Git observation ID.");
          args = { ...args, git_observation_id: Number(opts.gitObservationId) };
        }
        const parsed = schema.safeParse(args);
        if (!parsed.success) throw new Error("Invalid work attempt arguments.");
        const start = "action" in parsed.data && parsed.data.action === "start";
        if (start !== Boolean(opts.leaseTokenOut)) throw new Error("--lease-token-out <new private file> is required only for start.");
        const token = await connect(workspace, false, "edit_reservation" in parsed.data && parsed.data.edit_reservation !== undefined);
        const fd = start ? openSync(opts.leaseTokenOut, "wx", 0o600) : null;
        try {
          const result = await call(host(), workspace, token, tool, parsed.data);
          if (tool === "work_attempts") { console.log(printableSearchJson(result)); return; }
          if (!result || typeof result !== "object") throw new Error("Expected work attempt result.");
          const { lease_token, ...publicResult } = result as Record<string, unknown>;
          if (fd !== null) {
            if (typeof lease_token !== "string" || !/^[a-zA-Z0-9._~-]{32,128}$/.test(lease_token))
              throw new Error("Start returned no usable lease. Inspect work_attempts before retrying.");
            writeFileSync(fd, lease_token + "\n");
            fsyncSync(fd);
          }
          console.log(printableSearchJson(publicResult));
        } finally { if (fd !== null) closeSync(fd); }
      });
  }
  cloud.command("complete-task <workspace>")
    .description("Request completion through the existing task and review gates")
    .requiredOption("--task <id>", "task ID", Number).requiredOption("--agent <name>", "task actor")
    .action(async (workspace, opts) => {
      if (!Number.isSafeInteger(opts.task) || opts.task < 1) throw new Error("Expected a positive task ID.");
      const token = await connect(workspace);
      console.log(printableSearchJson(await call(host(), workspace, token, "update_task",
        {task_id: opts.task, agent: opts.agent, state: "completed"})));
    });
  cloud.command("context <workspace>")
    .description("Read a bounded project brief without loading every memory")
    .requiredOption("--project <name>", "exact project").option("--team <name>", "exact team")
    .option("--repo <id>", "logical repository ID").option("--budget-chars <n>", "character budget, not tokens", Number)
    .option("--query <text>", "Find recent project evidence with source references")
    .action(async (workspace, opts) => {
      const token = await connect(workspace);
      console.log(JSON.stringify(await call(host(), workspace, token, "project_context", { project: opts.project, team: opts.team, repo_id: opts.repo, budget_chars: opts.budgetChars, query: opts.query }), null, 2));
    });
  cloud.command("knowledge <workspace>")
    .description("Call a scoped knowledge operation using JSON input")
    .requiredOption("--operation <name>", "write, search, get, changes or git-overview")
    .requiredOption("--file <path>", "JSON input; do not include secrets")
    .option("--commit <ref>", "search only: exact cited commit ref (7-64 hex characters)")
    .option("--order <mode>", "search only: recent (default) or relevance (requires query)")
    .option("--rank-cursor <cursor>", "continue a relevance search with the same filters")
    .action(async (workspace, opts) => {
      const allowed: Record<string, string> = { write: "knowledge_write", search: "knowledge_search", get: "knowledge_get", changes: "knowledge_changes", "git-overview": "git_overview" };
      const tool = allowed[opts.operation];
      if (!tool) throw new Error("Unknown knowledge operation");
      const args: unknown = JSON.parse(readFileSync(opts.file, "utf8"));
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected a JSON object");
      const fileCommit = "commit" in args ? args.commit : undefined;
      if (opts.commit !== undefined || fileCommit !== undefined) {
        if (tool !== "knowledge_search") throw new Error("commit is only supported for knowledge search");
        if (opts.commit !== undefined && fileCommit !== undefined) throw new Error("Supply commit in the JSON input or --commit, not both");
        const ref = opts.commit ?? fileCommit;
        if (typeof ref !== "string" || !/^[a-fA-F0-9]{7,64}$/.test(ref)) throw new Error("commit must be 7-64 hexadecimal characters");
      }
      const input: Record<string, unknown> = { ...args };
      if (opts.commit !== undefined) input.commit = opts.commit;
      for (const [key, value] of [["order", opts.order], ["rank_cursor", opts.rankCursor]] as const) {
        if (value !== undefined) {
          if (key in input) throw new Error(`Supply ${key} only once`);
          input[key] = value;
        }
      }
      if ("order" in input || "rank_cursor" in input) {
        if (tool !== "knowledge_search") throw new Error("order and rank_cursor apply only to knowledge search");
        if (input.order !== undefined && input.order !== "recent" && input.order !== "relevance") throw new Error("Unknown knowledge search order");
        if (input.order === "relevance" && (typeof input.query !== "string" || !input.query.trim() || "before_cursor" in input)) {
          throw new Error("Relevance requires query and does not accept before_cursor");
        }
        if ("rank_cursor" in input && (input.order !== "relevance" || typeof input.rank_cursor !== "string" || !input.rank_cursor.length || input.rank_cursor.length > 120)) {
          throw new Error("rank_cursor requires relevance order and 1-120 characters");
        }
      }
      const token = await connect(workspace);
      console.log(JSON.stringify(await call(host(), workspace, token, tool, input), null, 2));
    });
  cloud.command("goal-status <workspace>")
    .description("Read/write a versioned current goal summary with authenticated ownership")
    .requiredOption("--operation <name>", "write, get, list, handoff or handoffs")
    .requiredOption("--file <path>", "JSON input with exact scope; never credentials")
    .action(async (workspace, opts) => {
      const tools: Record<string, string> = { write: "goal_status_write", get: "goal_status_get", list: "knowledge_search", handoff: "goal_handoff", handoffs: "goal_handoff_list" };
      const tool = tools[opts.operation];
      if (!tool) throw new Error("Unknown goal-status operation");
      const input: unknown = JSON.parse(readFileSync(opts.file, "utf8"));
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a JSON object");
      const token = await connect(workspace);
      const args = opts.operation === "list" ? { ...input, kind: "goal_status" } : input;
      console.log(JSON.stringify(await call(host(), workspace, token, tool, args), null, 2));
    });
  cloud.command("decisions <workspace>")
    .description("Record agent-sourced decisions or search and expand their source history")
    .requiredOption("--operation <name>", "record or list")
    .requiredOption("--file <path>", "JSON input; never credentials or invented human approval")
    .action(async (workspace, opts) => {
      const tool = ({ record: "record_decision", list: "list_decisions" } as Record<string, string>)[opts.operation];
      if (!tool) throw new Error("Unknown decisions operation");
      const input: unknown = JSON.parse(readFileSync(opts.file, "utf8"));
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a JSON object");
      const token = await connect(workspace);
      console.log(JSON.stringify(await call(host(), workspace, token, tool, input), null, 2));
    });
  cloud.command("thread-digest <workspace>").description("Read one ascending page of exact-scope thread evidence")
    .requiredOption("--file <path>", "JSON thread, scope and optional cursor; never credentials")
    .action(async (workspace, opts) => {
      const input = threadDigestSchema.parse(JSON.parse(readFileSync(opts.file, "utf8")));
      const token = await connect(workspace);
      console.log(printableSearchJson(await call(host(), workspace, token, "thread_digest", input)));
    });
  cloud.command("questions <workspace>")
    .description("Open, find, follow or update shared owner questions in an exact scope")
    .requiredOption("--operation <name>", "open, list, get, follow or update")
    .requiredOption("--file <path>", "JSON input with exact scope; never credentials")
    .action(async (workspace, opts) => {
      if (!["open", "list", "get", "follow", "update"].includes(opts.operation)) throw new Error("Unknown questions operation");
      const input: unknown = JSON.parse(readFileSync(opts.file, "utf8"));
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a JSON object");
      const token = await connect(workspace);
      console.log(JSON.stringify(await call(host(), workspace, token, `question_${opts.operation}`, input), null, 2));
    });
  cloud.command("git-track <workspace>")
    .description("Explicitly report local Git metadata to this workspace; never changes Git or uploads file contents")
    .requiredOption("--project <name>", "exact project").option("--team <name>", "exact team")
    .requiredOption("--repo <id>", "stable logical repository ID shared across machines")
    .requiredOption("--by <agent>", "registered reporter; not inferred file author")
    .requiredOption("--cwd <path>", "enrolled repository directory")
    .option("--target <ref>", "target ref, defaults to cached refs/remotes/origin/main")
    .option("--all-worktrees", "include this clone's linked worktrees")
    .option("--github <owner/repo>", "opt-in live PR metadata via gh; must match origin")
    .option("--github-target <branch>", "GitHub target branch, default main")
    .option("--github-revision <sha>", "Compare this exact worktree HEAD to the observed GitHub target; requires --github")
    .option("--task <id>", "optional associated task", Number)
    .option("--watch <seconds>", "report until Ctrl-C, minimum 5 seconds", Number)
    .action(async (workspace, opts) => {
      if (opts.watch !== undefined && (!Number.isFinite(opts.watch) || opts.watch < 5 || opts.watch > 86400)) throw new Error("--watch must be 5..86400 seconds");
      if (opts.githubTarget!==undefined && !opts.github) throw new Error("--github-target requires --github");
      const revision:string|undefined=opts.githubRevision?.toLowerCase();
      if (revision!==undefined && (!opts.github || !fullRevision.test(revision)))
        throw new Error("--github-revision requires --github and a full 40- or 64-character hexadecimal SHA");
      const token = await connect(workspace);
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
      try {
        do {
          try {
            if (opts.github) assertGitHubRepository(opts.cwd, opts.github);
            const snapshots = collectGit(opts.cwd, opts.target, opts.allWorktrees);
            if (revision!==undefined && (!snapshots.length || snapshots.some(s=>s.observation.head?.toLowerCase()!==revision)))
              throw new Error("Selected revision must match every collected worktree HEAD; no observations sent.");
            const provider = opts.github ? collectGitHub(opts.github, opts.githubTarget, undefined, revision) : undefined;
            if (provider) assertCurrentGitHeads(opts.cwd, snapshots);
            for (const snapshot of snapshots) {
              if (controller.signal.aborted) break;
              const result = await call(host(), workspace, token, "git_observe", {
                project: opts.project, team: opts.team, repo_id: opts.repo, by_agent: opts.by, task_id: opts.task, ...snapshot,
                observation: { ...snapshot.observation, ...(provider ? { provider } : {}) },
              }, controller.signal);
              console.log(JSON.stringify(result));
            }
          } catch (error) {
            if (controller.signal.aborted) break;
            if (!opts.watch) throw error;
            console.error("Observation failed; prior report will become stale: " + (error instanceof Error ? error.message : "unknown error"));
          }
          if (!opts.watch || controller.signal.aborted) break;
          await new Promise<void>(resolve => {
            const finish = () => { clearTimeout(timer); controller.signal.removeEventListener("abort", finish); resolve(); };
            const timer = setTimeout(finish, opts.watch * 1000);
            controller.signal.addEventListener("abort", finish, { once: true });
            if (controller.signal.aborted) finish();
          });
        } while (!controller.signal.aborted);
      } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
    });
  cloud.command("git-history <workspace>")
    .description("Index bounded Git commit subjects/dates/paths, never source or diff contents")
    .requiredOption("--project <name>", "exact project").option("--team <name>", "exact team")
    .requiredOption("--repo <id>", "logical repository ID").requiredOption("--by <agent>", "registered reporter")
    .requiredOption("--cwd <path>", "enrolled repository").option("--limit <n>", "maximum commits 1..100", Number)
    .action(async (workspace, opts) => {
      const token = await connect(workspace);
      let imported = 0;
      let existing = 0;
      for (const commit of collectGitHistory(opts.cwd, opts.limit)) {
        const scope = { project: opts.project, team: opts.team, repo_id: opts.repo, key: "git:" + commit.sha };
        const found = await call(host(), workspace, token, "knowledge_get", scope) as { record?: unknown; knowledge?: unknown } | null;
        if (found && (found.record || found.knowledge || "id" in found)) { existing++; continue; }
        await call(host(), workspace, token, "knowledge_write", { ...scope, by_agent: opts.by, source: "agent", expected_version: 0,
          kind: "file", status: "active", title: (commit.sha.slice(0, 8) + " " + commit.subject).slice(0, 200),
          summary: "Observed commit: " + commit.subject,
          content: JSON.stringify({ ...commit, integration: "unverified", deployment: "unverified", notice: "Historical commit metadata; the subject is not independently verified and does not describe current file state." }),
          paths: commit.paths, evidence: [{ source: "commit", ref: commit.sha }],
        });
        imported++;
      }
      console.log(JSON.stringify({ imported, existing }));
    });
}
