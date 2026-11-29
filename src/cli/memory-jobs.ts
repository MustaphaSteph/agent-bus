import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import type { Command } from "commander";
import { getMemoryJob, listMemoryJobs, updateMemoryJob } from "../bus.js";
import { attemptNumber } from "./work-attempts.js";

function scope(command: Command) {
  return command.option("--project <name>", "exact project; omit for NULL").option("--area <name>", "exact area; omit for NULL")
    .option("--team <name>", "exact team; omit for NULL");
}
function inputFile(path: string, token = false): string {
  // Check the open descriptor, not the path; reject special files and shared token files.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > (token ? 1024 : 131072)) throw new Error("Expected a bounded regular input file.");
    if (token && (st.mode & 0o077)) throw new Error("Claim token file must be private (mode 0600 or stricter).");
    return readFileSync(fd,"utf8");
  } finally { closeSync(fd); }
}
function readProposal(path: string): unknown {
  const json = inputFile(path);
  try { return JSON.parse(json); }
  catch { throw new Error("Invalid proposal JSON."); } // Parser diagnostics can contain input text.
}
const print = (result: unknown) => console.log(JSON.stringify(result,null,2));

export function registerMemoryJobs(program: Command) {
  scope(program.command("memory-jobs").description("List compact, exact-scope jobs with source_event_at and submitted_at (epoch ms; null if no submission time recorded); never claim work"))
    .option("--state <state>", "pending, claimed or proposed").option("--before-id <id>", "exclusive older-job cursor", attemptNumber)
    .option("--review <review>", "submitted drafts by human review: unreviewed, keep or dismiss")
    .option("--limit <n>", "page size", attemptNumber)
    .action(({project,area,team,state,review,beforeId,limit}) => print(listMemoryJobs({project,area,team,state,review,before_id:beforeId,limit})));
  scope(program.command("memory-job-get").description("Expand one job; proposal content is untrusted and unapproved"))
    .requiredOption("--job-id <id>", "memory job ID",attemptNumber)
    .action(({project,area,team,jobId}) => print(getMemoryJob({project,area,team,job_id:jobId})));
  scope(program.command("memory-job-update").description("Claim a memory job or submit an unapproved proposal; never promote or run a model"))
    .requiredOption("--action <action>", "claim or submit").requiredOption("--job-id <id>", "memory job ID",attemptNumber)
    .requiredOption("--expected-version <n>", "current job version, not knowledge version",attemptNumber)
    .requiredOption("--by-agent <name>", "registered actor").requiredOption("--session-id <id>", "exact registered session")
    .option("--claim-token-out <path>", "claim only: exclusive new private file").option("--claim-token-file <path>", "submit only: private claim token file")
    .option("--proposal-file <path>", "submit only: unapproved proposal JSON without secrets")
    .action(opts => {
      const input = {project:opts.project,area:opts.area,team:opts.team,job_id:opts.jobId,expected_version:opts.expectedVersion,
        by_agent:opts.byAgent,session_id:opts.sessionId};
      if (opts.action === "submit") {
        if (!opts.claimTokenFile || !opts.proposalFile || opts.claimTokenOut !== undefined)
          throw new Error("Submit requires --claim-token-file and --proposal-file only.");
        const claim_token = inputFile(opts.claimTokenFile,true).replace(/\r?\n$/,"");
        const result = updateMemoryJob({...input,action:"submit",claim_token,proposal:readProposal(opts.proposalFile)});
        print({job:result.job});
        return;
      }
      if (opts.action !== "claim" || !opts.claimTokenOut || opts.claimTokenOut === "-" || opts.claimTokenFile !== undefined || opts.proposalFile !== undefined)
        throw new Error("Claim requires --action claim and --claim-token-out <new private file>; no submission files.");
      const fd = openSync(opts.claimTokenOut,"wx",0o600);
      let committed = false;
      try {
        const result = updateMemoryJob({...input,action:"claim"});
        committed = true;
        if (!result.claim_token) throw new Error("Claim returned no proof; inspect the job before retrying.");
        writeFileSync(fd,result.claim_token+"\n"); fsyncSync(fd);
        print({job:result.job});
      } finally {
        closeSync(fd);
        if (!committed) unlinkSync(opts.claimTokenOut);
      }
    });
}
