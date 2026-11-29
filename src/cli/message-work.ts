import { previewMessageWork, type MessageWork, type MessageWorkPreview } from "../core/message-work.js";

export function withWorkPreview<T extends { work?: MessageWork | null }>(message: T) {
  const { work, ...rest } = message;
  return work ? { ...rest, work_preview: previewMessageWork(work) } : rest;
}

const labels = {
  intent: "Intent", action_required: "Action required", summary: "Summary",
  requested_action: "Requested action", waiting_on: "Waiting on", outcome: "Outcome",
  test_scope: "Test scope", environment: "Environment", production_touched: "Production touched",
  task_id: "Task ID", goal_id: "Goal ID", repo_id: "Repository",
} satisfies Record<Exclude<keyof MessageWork, "evidence">, string>;

export function workRows(work: MessageWork) {
  return (Object.keys(labels) as (keyof typeof labels)[]).flatMap(key => {
    const value = work[key];
    return value == null ? [] : [[labels[key], typeof value === "boolean" ? (value ? "yes" : "no") : String(value)] as const];
  });
}

export function compactWork(work?: MessageWorkPreview | null) {
  return work ? `Reported work: ${work.intent} | Action required: ${work.action_required ? "yes" : "no"} | ${work.summary} | Outcome: ${work.outcome} | Production touched: ${work.production_touched}` : "";
}

export function formatWork(work: MessageWork) {
  return ["Reported work:", ...workRows(work).map(([label, value]) => `  ${label}: ${value}`),
    ...work.evidence.map(e => `  Reported evidence (${e.kind}): ${e.label} - ${e.ref}`)].join("\n");
}
