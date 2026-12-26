// Runtime-independent task policies for the local SQLite bus.
import { unresolvedFailures } from "./task-brief.js";

export const TASK_TRANSITIONS = {
  backlog: ["open", "canceled"],
  open: ["backlog", "claimed", "canceled"],
  claimed: ["working", "completed", "open", "canceled", "failed"],
  working: ["blocked", "completed", "failed", "canceled"],
  blocked: ["working", "completed", "failed", "canceled"],
  completed: [],
  failed: [],
  canceled: [],
} as const;

export const KANBAN_ACTIVE_COLUMNS = ["Backlog", "Todo", "Accepted", "Doing", "Testing", "Review", "Blocked"] as const;
export const KANBAN_COLUMNS = [...KANBAN_ACTIVE_COLUMNS, "Done"] as const;
export type KanbanColumn = (typeof KANBAN_COLUMNS)[number];

export interface KanbanTaskLike {
  state: string;
  phase?: string | null;
  review_required?: boolean;
  review_state?: string | null;
}

function normalizePhase(phase: string | null | undefined): string {
  return phase?.trim().toLowerCase().replace(/[\s-]+/g, "_") ?? "";
}

/**
 * Canonical, mutually exclusive Kanban column classifier shared by CLI and UI.
 * Every task maps to exactly one column: terminal states always land in Done.
 */
export function kanbanColumn(task: KanbanTaskLike): KanbanColumn {
  if (task.state === "completed" || task.state === "failed" || task.state === "canceled") return "Done";
  if (task.state === "backlog") return "Backlog";
  if (task.state === "open") return "Todo";
  if (task.state === "claimed") return "Accepted";
  if (task.state === "blocked") return "Blocked";
  const phase = normalizePhase(task.phase);
  if ((task.review_required && task.review_state === "pending") || phase === "review" || phase === "reviewing" || phase === "waiting_review") {
    return "Review";
  }
  if (phase === "testing" || phase === "test" || phase === "qa" || phase === "verification" || phase === "verify") {
    return "Testing";
  }
  return "Doing";
}

export interface ReportTask {
  id: number;
  title: string;
  state: string;
  mode: string;
  blocked_reason: string | null;
  stale?: boolean;
  final_answer: string | null;
  result: string | null;
  manager_reviewed: boolean;
  review_required: boolean;
  review_state: string;
}

export interface ReportTest {
  id: number;
  task_id: number | null;
  status: string;
  command: string;
  output_summary?: string | null;
  git_ref?: string | null;
  cwd?: string | null;
}

export function buildFinalReport<T extends ReportTest>(tasks: ReportTask[], testResults: T[], warnings: string[] = []) {
  const implemented = tasks.filter(task => task.state === "completed").map(task => task.title);
  const notImplemented = tasks.filter(task => !["backlog", "completed", "canceled"].includes(task.state)).map(task => task.title);
  const knownRisks = tasks.filter(task => task.blocked_reason !== null || task.state === "failed" || task.stale === true)
    .map(task => `#${task.id} ${task.title}${task.blocked_reason ? `: ${task.blocked_reason}` : ""}`);
  const testsPassed = tasks.filter(task => task.mode === "test_only" && task.state === "completed")
    .map(task => task.final_answer ?? task.result ?? task.title);
  for (const result of testResults.filter(row => row.status === "passed")) {
    testsPassed.push(`${result.command}${result.output_summary ? ` - ${result.output_summary}` : ""}${result.git_ref ? ` @${result.git_ref}` : ""}${result.cwd ? ` cwd=${result.cwd}` : ""}`);
  }
  // A completed task is not evidence that its change was ever checked.
  const completed = new Set(tasks.filter(task => task.state === "completed").map(task => task.id));
  const failures = unresolvedFailures(testResults.map(row => ({ ...row, cwd: row.cwd ?? null })));
  for (const row of failures) {
    if (row.task_id !== null && completed.has(row.task_id)) knownRisks.push(`#${row.task_id} test result #${row.id} failed with no later pass: ${row.command}`);
    else if (row.task_id === null) warnings = [...warnings, `Test result #${row.id} failed with no later pass: ${row.command}`];
  }
  const passedTasks = new Set(testResults.filter(row => row.status === "passed").map(row => row.task_id));
  const unchecked = tasks.filter(task => task.state === "completed" && task.mode === "edit_files" && !passedTasks.has(task.id))
    .sort((left, right) => left.id - right.id);
  if (unchecked.length) {
    const names = unchecked.slice(0, 10).map(task => `#${task.id}`).join(", ") + (unchecked.length > 10 ? ` and ${unchecked.length - 10} more` : "");
    if (testsPassed.length) warnings = [...warnings, `No passing check is linked to completed edit task(s) ${names}.`];
    else knownRisks.push(`Completed edit task(s) ${names} have no passing check recorded.`);
  }
  const manualTestsNeeded = tasks.filter(task => task.state !== "backlog" && task.state !== "canceled" &&
    (task.state !== "completed" || task.manager_reviewed === false || (task.review_required && task.review_state !== "approved")))
    .map(task => task.title);
  const safe = notImplemented.length === 0 && knownRisks.length === 0 && manualTestsNeeded.length === 0;
  return {
    implemented, not_implemented: notImplemented, known_risks: knownRisks,
    tests_passed: testsPassed, test_results: testResults, manual_tests_needed: manualTestsNeeded, warnings,
    safe_to_commit: safe, safe_to_push: safe, safe_to_deploy: false as const,
  };
}
