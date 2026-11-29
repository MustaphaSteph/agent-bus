import { closeSync, fsyncSync, openSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import type { Command } from "commander";
import { listWorkAttempts, changeWorkAttempt, claimTask } from "../bus.js";
import { EditReservationRef } from "../core/edit-reservations.js";

export function attemptNumber(raw: string): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1) throw new Error("Expected a positive decimal safe integer.");
  return n;
}

export function tokenFrom(path: string): string {
  if (!path || (path === "-" && process.stdin.isTTY)) throw new Error("Provide a token file or pipe the token on stdin.");
  const fd = path === "-" ? 0 : openSync(path, "r");
  try {
    const bytes = Buffer.alloc(131);
    let n = 0;
    while (n < bytes.length) {
      const count = readSync(fd, bytes, n, bytes.length-n, null);
      if (!count) break;
      n += count;
    }
    const raw = bytes.toString("utf8",0,n).replace(/\r?\n$/, "");
    if (!/^[a-zA-Z0-9._~-]{32,128}$/.test(raw)) throw new Error("Invalid lease token file.");
    return raw;
  } finally { if (fd !== 0) closeSync(fd); }
}

function print(v: unknown) {
  console.log(JSON.stringify(v,null,2).replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, c => "\\u"+c.charCodeAt(0).toString(16).padStart(4,"0")));
}

function scoped(command: Command) {
  return command.requiredOption("--project <name>", "exact task project")
    .option("--team <name>", "omit for unteamed tasks only").option("--area <name>", "omit for tasks without an area")
    .requiredOption("--task-id <id>", "task ID", attemptNumber);
}
function reservationOptions(command: Command) {
  return command.option("--reservation-repo <id>", "logical repository for an explicit task-tagged reservation")
    .option("--reservation-id <id>", "reservation to bind; supply all three reservation options", attemptNumber)
    .option("--reservation-version <version>", "expected current reservation version", attemptNumber);
}
function reservationFrom(opts: {reservationRepo?:string;reservationId?:number;reservationVersion?:number}) {
  if (opts.reservationRepo === undefined && opts.reservationId === undefined && opts.reservationVersion === undefined) return undefined;
  const result = EditReservationRef.safeParse({repo_id:opts.reservationRepo,reservation_id:opts.reservationId,expected_version:opts.reservationVersion});
  if (!result.success) throw new Error("Supply valid --reservation-repo, --reservation-id and --reservation-version together.");
  return result.data;
}
export function registerWorkAttempts(program: Command) {
  reservationOptions(program.command("task-claim <task-id>").description("Claim an open task, optionally enrolling its edit reservation"))
    .requiredOption("--agent <name>", "registered claimant").option("--allow-conflicts", "allow legacy task-scope conflicts, not reservation conflicts")
    .action((taskId, opts) => print(claimTask({task_id:attemptNumber(taskId),agent:opts.agent,
      allow_conflicts:opts.allowConflicts,edit_reservation:reservationFrom(opts)})));
  scoped(program.command("work-attempts").description("Read task work events and attempt reports without acquiring a lease"))
    .option("--before-id <id>", "exclusive older-attempt cursor", attemptNumber).option("--limit <n>", "attempts per page", attemptNumber)
    .option("--before-event-id <id>", "exclusive older-work-event cursor", attemptNumber)
    .action(opts => print(listWorkAttempts({ project:opts.project, team:opts.team, area:opts.area, task_id:opts.taskId,
      before_id:opts.beforeId, before_event_id:opts.beforeEventId, limit:opts.limit })));
  reservationOptions(scoped(program.command("work-attempt-update").description("Explicitly start, renew, finish or reconcile one work attempt")))
    .requiredOption("--action <action>", "start, renew, finish or reconcile").requiredOption("--agent <name>", "current task holder")
    .requiredOption("--session-id <id>", "exact registered session").option("--attempt-id <id>", "attempt ID", attemptNumber)
    .option("--scope-event-id <id>", "transfer notice ID instead of attempt ID, reconcile only", attemptNumber)
    .option("--git-observation-id <id>", "finish only; pin an exact task-tagged Git observation", attemptNumber)
    .option("--lease-s <seconds>", "lease lifetime", attemptNumber).option("--plan-revision <revision>", "reported plan revision", attemptNumber)
    .option("--plan-approval-id <id>", "exact operator approval ID for enrolled task, start only", attemptNumber)
    .option("--outcome <outcome>", "succeeded, failed, blocked, or retry (reconcile only)").option("--summary <text>", "self-reported outcome")
    .option("--lease-token-file <path>", "renew/finish only; use - for piped stdin").option("--lease-token-out <path>", "start only; create a new private file")
    .action(opts => {
      const start = opts.action === "start", needsToken = opts.action === "renew" || opts.action === "finish";
      const edit_reservation = reservationFrom(opts);
      if (edit_reservation !== undefined && !start) throw new Error("Reservation options apply only to start; renewal uses the pinned reservation.");
      if (start !== (opts.leaseTokenOut !== undefined) || (start && (!opts.leaseTokenOut || opts.leaseTokenOut === "-")))
        throw new Error("Start requires --lease-token-out <new file>; other actions do not accept it.");
      if (needsToken !== (opts.leaseTokenFile !== undefined)) throw new Error("Only renew and finish require --lease-token-file <path or ->.");
      const lease_token = needsToken ? tokenFrom(opts.leaseTokenFile) : undefined;
      // Reserve the destination before starting: an existing file must never consume a lease.
      const fd = start ? openSync(opts.leaseTokenOut, "wx", 0o600) : undefined;
      let committed = false;
      try {
        const result = changeWorkAttempt({ project:opts.project, team:opts.team, area:opts.area, task_id:opts.taskId,
          action:opts.action, agent:opts.agent, session_id:opts.sessionId, attempt_id:opts.attemptId, lease_s:opts.leaseS,
          scope_event_id:opts.scopeEventId, plan_revision:opts.planRevision, plan_approval_id:opts.planApprovalId, git_observation_id:opts.gitObservationId,
          outcome:opts.outcome, summary:opts.summary, lease_token, edit_reservation });
        committed = true;
        if (fd !== undefined) {
          if (!result.lease_token) throw new Error("Attempt started without a returned token; reconciliation may be required.");
          try { writeFileSync(fd,result.lease_token+"\n"); fsyncSync(fd); }
          catch { throw new Error("Attempt started but the lease token could not be saved; reconciliation may be required."); }
        }
        print(result.scope_gate ? {scope_gate:result.scope_gate} : {attempt:result.attempt,...("edit_guard" in result ? {edit_guard:result.edit_guard} : {})});
      } finally {
        if (fd !== undefined) { closeSync(fd); if (!committed) unlinkSync(opts.leaseTokenOut); }
      }
    });
}
