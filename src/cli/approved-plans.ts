import type { Command } from "commander";
import { approvePlanAsLocalOperator, getApprovedPlan, reconcilePlanTaskAsLocalOperator } from "../bus.js";
import { attemptNumber } from "./work-attempts.js";

function scope(command: Command) {
  return command.allowExcessArguments(false).requiredOption("--project <name>", "exact project")
    .option("--team <name>", "exact team; omit for none").option("--repo <id>", "exact repository; omit for none");
}
const fields = (opts: { project: string; team?: string; repo?: string }) => ({ project: opts.project, team: opts.team ?? null, repo_id: opts.repo ?? null });
function print(value: unknown) {
  console.log(JSON.stringify(value, null, 2).replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));
}
export function registerApprovedPlanCommands(program: Command) {
  const plan = program.command("plan").description("Operator-approved plan revisions and explicit task reconciliation");
  scope(plan.command("get")).action(opts => print(getApprovedPlan(fields(opts))));
  scope(plan.command("approve <knowledge-key>"))
    .requiredOption("--expected-version <version>", "inspected knowledge version", attemptNumber)
    .requiredOption("--expected-approval-id <id>", "current approval ID, or 0 for first approval", raw => raw === "0" ? 0 : attemptNumber(raw))
    .requiredOption("--task-ids <ids>", "comma-separated complete affected task IDs; use none for no tasks")
    .requiredOption("--reason <text>", "operator explanation")
    .action((key, opts) => print(approvePlanAsLocalOperator({ ...fields(opts), key,
      expected_knowledge_version: opts.expectedVersion, expected_approval_id: opts.expectedApprovalId,
      task_ids: opts.taskIds === "none" ? [] : opts.taskIds.split(",").map(attemptNumber), reason: opts.reason })));
  scope(plan.command("reconcile-task <task-id>"))
    .requiredOption("--expected-approval-id <id>", "current inspected approval", attemptNumber)
    .requiredOption("--confirmed-effects-reviewed", "operator confirms possible old-plan effects were inspected")
    .requiredOption("--reason <text>", "inspection evidence and next action")
    .action((taskId, opts) => print(reconcilePlanTaskAsLocalOperator({ ...fields(opts), task_id: attemptNumber(taskId),
      expected_approval_id: opts.expectedApprovalId, confirmed_effects_reviewed: opts.confirmedEffectsReviewed, reason: opts.reason })));
}
