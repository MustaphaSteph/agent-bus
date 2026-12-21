import { readFileSync } from "node:fs";
import { Command } from "commander";
import { dispatchProjectContext, parseGitCollectInput } from "../mcp/project-context.js";

function scope(command: Command): Command {
  return command.requiredOption("--project <name>", "exact project")
    .option("--team <name>", "exact team; omitted means unteamed")
    .option("--repo <id>", "logical repository ID");
}
function preview(command: Command): Command {
  return command.option("--limit <n>", "maximum items", Number)
    .option("--preview-chars <n>", "maximum summary characters per item", Number)
    .option("--budget-chars <n>", "JSON payload character budget, not tokens", Number);
}
function input(opts: Record<string, unknown>): Record<string, unknown> {
  if (opts.githubRevision!==undefined) { opts.github_revision=opts.githubRevision; delete opts.githubRevision; }
  const names: Record<string, string> = { repo: "repo_id", revision: "version", previewChars: "preview_chars", budgetChars: "budget_chars", after: "after_cursor", before: "before_cursor", rankCursor: "rank_cursor", staleAfterMs: "stale_after_ms", clone: "clone_id", worktree: "worktree_id", by: "by_agent", target: "target_ref", allWorktrees: "all_worktrees", task: "task_id", githubTarget: "github_target" };
  return Object.fromEntries(Object.entries(opts).filter(([key, value]) => value !== undefined && !["file", "watch"].includes(key)).map(([key, value]) => [names[key] ?? key, value]));
}
function run(tool: string, args: unknown): void {
  console.log(JSON.stringify(dispatchProjectContext(tool, args), null, 2));
}

export function registerProjectContextCommands(program: Command): void {
  for (const [name, tool, description] of [
    ["receiver-check-start", "receiver_check_start", "Opt-in native receiving-path challenge; may consume a model turn"],
    ["receiver-check-get", "receiver_check_get", "Read historical receiving-path evidence, not live readiness"],
    ["git-attention", "git_attention", "Review bounded reported Git recovery signals; no Git operations"],
    ["knowledge-assess", "knowledge_assess", "Append a reported assessment of an exact knowledge revision; never approval"],
    ["knowledge-assessments", "knowledge_assessments", "Inspect current reported judgments or immutable assessment history"],
    ["knowledge-assessment-changes", "knowledge_assessment_changes", "Read bounded assessment headers after a handled cursor"],
    ["git-delivery-record", "git_delivery_record", "Append an evidence-cited reported milestone for an exact Git observation"],
    ["git-delivery", "git_delivery", "Inspect exact-revision reported delivery milestones or their history"],
    ["edit-reserve", "edit_reserve", "Acquire an expiring advisory edit reservation; not a filesystem lock"],
    ["edit-reservations", "edit_reservations", "List exact-scope active, expired or released edit reservations"],
    ["edit-reservation-update", "edit_reservation_update", "Holder-only renewal or release with expected_version"],
  ] as const) {
    program.command(name).description(description)
      .requiredOption("--file <path>", "JSON arguments with exact project/team/repo; no credentials")
      .action(opts => run(tool, JSON.parse(readFileSync(opts.file, "utf8"))));
  }
  const questions = program.command("question").description("Shared owner questions, sourced answers and revision history");
  const questionScope = (command: Command) => scope(command).option("--area <name>", "exact area; omitted means unscoped");
  for (const action of ["open", "update"] as const) {
    questionScope(questions.command(action).description(action === "open" ? "Open/link a question from JSON" : "Answer/cancel/reopen from JSON with expected_version"))
      .requiredOption("--by <agent>", "registered requester/follower")
      .requiredOption("--file <path>", "question JSON; no secrets")
      .action(opts => {
        const payload: unknown = JSON.parse(readFileSync(opts.file, "utf8"));
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Expected a JSON object");
        run("question_" + action, { ...payload, ...input(opts) });
      });
  }
  questionScope(questions.command("list").description("Pending previews by default; expand only relevant IDs"))
    .option("--state <state>", "open, answered, cancelled or all").option("--query <text>", "literal question/key search")
    .option("--task <id>", "linked task", Number).option("--goal <id>", "linked goal")
    .option("--blocking-task <id>", "restrict to explicit task blockers", Number)
    .option("--before-id <id>", "next_cursor from the previous page", Number).option("--limit <n>", "maximum 100", Number)
    .action(opts => { const { goal, beforeId, blockingTask, ...args } = input(opts); run("question_list", { ...args, goal_id: goal, before_id: beforeId, blocking_task_id: blockingTask }); });
  questionScope(questions.command("get <id>").description("Expand a question and sourced answer"))
    .option("--before-event-id <id>", "older event page", Number).option("--limit <n>", "maximum 100 events", Number)
    .option("--source-preview-chars <n>", "source expansion, default 240", Number)
    .action((id, opts) => { const { beforeEventId, sourcePreviewChars, ...args } = input(opts); run("question_get", { ...args, question_id: Number(id), before_event_id: beforeEventId, source_preview_chars: sourcePreviewChars }); });
  questionScope(questions.command("follow <id>").description("Follow instead of asking again"))
    .requiredOption("--by <agent>", "registered follower")
    .action((id, opts) => run("question_follow", { ...input(opts), question_id: Number(id) }));
  const goals = program.command("goal-status").description("Current goal status, evidence and activity coverage with revision history");
  scope(goals.command("write").description("Create/update from JSON with goal_id, title, expected_version and data"))
    .requiredOption("--by <agent>", "registered goal maintainer")
    .requiredOption("--file <path>", "full status revision JSON")
    .action(opts => {
      const payload: unknown = JSON.parse(readFileSync(opts.file, "utf8"));
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Expected a JSON object");
      run("goal_status_write", { ...payload, ...input(opts) });
    });
  scope(goals.command("get <goal_id>").description("Read a status revision and current unreflected activity"))
    .option("--revision <n>", "historical status revision (not the CLI version)", Number)
    .option("--stale-after-ms <n>", "age threshold", Number)
    .option("--before-question-id <id>", "exclusive live question cursor", Number)
    .option("--before-decision-id <id>", "exclusive live decision cursor", Number)
    .action((goal_id, opts) => { const { beforeQuestionId, beforeDecisionId, ...args } = input(opts);
      run("goal_status_get", { ...args, goal_id, before_question_id: beforeQuestionId, before_decision_id: beforeDecisionId }); });
  preview(scope(goals.command("list").description("Find bounded current status previews")))
    .option("--before <cursor>", "next_cursor from a prior page", Number)
    .option("--status <status>", "active or archived")
    .action(opts => run("knowledge_search", { ...input(opts), kind: "goal_status" }));
  const knowledge = program.command("knowledge").description("Versioned project plans, decisions and file memory; previews before details");
  for (const [name, tool] of [["recall", "knowledge_recall"], ["recall-expand", "knowledge_recall_expand"]] as const) {
    knowledge.command(name).description("Optional exact-scope summary retrieval; provider consent is operator configuration, not tool input")
      .requiredOption("--file <path>", "JSON arguments; team and repo_id must be explicit strings or null")
      .action(async opts => console.log(JSON.stringify(await dispatchProjectContext(tool, JSON.parse(readFileSync(opts.file, "utf8"))), null, 2)));
  }
  scope(knowledge.command("write").description("Append a revision from JSON; expected_version=0 creates a key"))
    .requiredOption("--by <agent>", "registered author")
    .requiredOption("--file <path>", "JSON knowledge revision (no secrets)")
    .action(opts => {
      const payload: unknown = JSON.parse(readFileSync(opts.file, "utf8"));
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Expected a JSON object");
      run("knowledge_write", { ...payload, ...input(opts) });
    });
  preview(scope(knowledge.command("search").description("Search current compact previews")))
    .option("--query <text>", "keyword query").option("--path <path>", "exact repository-relative file")
    .option("--commit <hex>", "exact reported commit evidence ref (7-64 hex characters; case-insensitive)")
    .option("--order <order>", "recent (default) or relevance within bounded windows")
    .option("--rank-cursor <cursor>", "next_rank_cursor from relevance search; keep the query and filters unchanged")
    .option("--kind <kind>", "plan, decision, file, lesson, risk, handoff or goal_status").option("--status <status>", "proposed, active or archived")
    .option("--before <cursor>", "search next page using next_cursor", Number)
    .action(opts => run("knowledge_search", input(opts)));
  scope(knowledge.command("get <key>").description("Expand one key/version"))
    .option("--version <n>", "historical version", Number)
    .action((key, opts) => run("knowledge_get", { ...input(opts), key }));
  preview(scope(knowledge.command("changes").description("Revision previews since a handled cursor, including archival")))
    .option("--after <cursor>", "last handled cursor", Number)
    .option("--path <path>", "exact file").option("--kind <kind>", "knowledge kind")
    .action(opts => run("knowledge_changes", input(opts)));
  preview(scope(program.command("context").description("Bounded project brief with evidence references; fetch details only as needed")))
    .option("--query <text>", "Find recent project evidence; omit --limit and --preview-chars")
    .action(opts => run("project_context", input(opts)));
  scope(program.command("git-overview").description("Reported worktrees, freshness and overlapping files; never a deployment claim"))
    .option("--clone <id>", "clone ID").option("--worktree <id>", "worktree ID")
    .option("--limit <n>", "maximum observations", Number)
    .option("--before <cursor>", "next_cursor from the previous page; keep filters unchanged")
    .option("--stale-after-ms <n>", "freshness threshold", Number)
    .action(opts => run("git_overview", input(opts)));
  scope(program.command("git-history").description("Index commit metadata and changed paths for progressive file history; no source content"))
    .requiredOption("--by <agent>", "registered reporter").requiredOption("--cwd <path>", "enrolled repository")
    .option("--limit <n>", "maximum commits, 1..100", Number)
    .action(opts => {
      if (!opts.repo) throw new Error("--repo is required");
      run("git_history_import", input(opts));
    });
  scope(program.command("git-track").description("Read and report an explicitly enrolled local repository; no Git mutations or fetch"))
    .requiredOption("--by <agent>", "registered reporting agent")
    .requiredOption("--cwd <path>", "repository directory")
    .option("--target <ref>", "target ref (cached); defaults to refs/remotes/origin/main")
    .option("--all-worktrees", "include linked worktrees of this clone")
    .option("--github <owner/repo>", "opt-in live PR metadata via gh; must match origin")
    .option("--github-target <branch>", "GitHub target branch (default main), separate from cached target ref")
    .option("--github-revision <sha>", "opt-in exact HEAD comparison against the observed GitHub target SHA")
    .option("--task <id>", "associated task", Number)
    .option("--watch <seconds>", "repeat until Ctrl-C; minimum 5 seconds", Number)
    .action(async opts => {
      if (!opts.repo) throw new Error("--repo is required: choose one stable ID for the same logical repository on all machines");
      if (opts.watch !== undefined && (!Number.isFinite(opts.watch) || opts.watch < 5 || opts.watch > 86400)) throw new Error("--watch must be 5..86400 seconds");
      const args = parseGitCollectInput(input(opts));
      if (!opts.watch) { run("git_collect", args); return; }
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
      try {
        while (!controller.signal.aborted) {
          try { run("git_collect", args); }
          catch (error) { console.error("Git observation failed; last report will become stale: " + (error instanceof Error ? error.message : "unknown error")); }
          await new Promise<void>(resolve => {
            if (controller.signal.aborted) { resolve(); return; }
            const finish = () => { clearTimeout(timer); controller.signal.removeEventListener("abort", finish); resolve(); };
            const timer = setTimeout(finish, opts.watch * 1000);
            controller.signal.addEventListener("abort", finish, { once: true });
          });
        }
      } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
    });
}
