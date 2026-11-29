import type { Command } from "commander";
import { getMessage, listDecisions, readThreadDigest } from "../bus.js";

export type DigestInput = Parameters<typeof readThreadDigest>[0];
type Selection = { message_id?: number; decision_id?: number; before_decision_id?: number };
export const digestNote = "Page-local evidence only. Earlier requests are not covered; a requested action is not proof of completion or approval.";

export function digestNumber(raw: string): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n)) throw new Error("Expected a nonnegative safe integer.");
  return n;
}
const printable = (s: string) => s.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
  c => "\\u" + c.charCodeAt(0).toString(16).padStart(4,"0"));
const field = (s: string) => printable(s).replace(/\n/g, "\\n");

export function digestView(input: DigestInput, selection: Selection = {}) {
  const { message_id, decision_id, before_decision_id } = selection;
  for (const id of [message_id, decision_id, before_decision_id])
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) throw new Error("Source IDs must be positive safe integers.");
  if (message_id === undefined && (decision_id !== undefined || before_decision_id !== undefined))
    throw new Error("Choose the source message first.");
  const page = readThreadDigest(input);
  if (message_id === undefined) return { view: "page", data: page } as const;
  const item = page.items.find(row => row.message_id === message_id);
  if (!item) throw new Error("Source message is not on this exact thread page.");
  const scope = {project: input.project, team: input.team, area: input.area, exact_scope: true};
  if (decision_id !== undefined) {
    const [decision] = listDecisions({...scope, source_message_id: message_id, id: decision_id, status:"all", limit:1, source_preview_chars:16000});
    if (!decision || decision.source.kind !== "message" || decision.source.message_id !== message_id) throw new Error("Decision not found for this exact message source.");
    return { view:"decision", data:decision } as const;
  }
  if (before_decision_id !== undefined) {
    const rows = listDecisions({...scope, source_message_id:message_id, status:"all", before_id:before_decision_id,
      limit:9, source_preview_chars:0}).sort((a,b) => b.id-a.id);
    const decisions = rows.slice(0,8).map(d => ({id:d.id, excerpt:Array.from(d.decision.slice(0,240)).slice(0,120).join(""), status:d.status, verification:d.source.verification}));
    return { view:"related", data:{decisions, next_before_decision_id:rows.length > 8 ? decisions.at(-1)!.id : null} } as const;
  }
  const {message} = getMessage({...scope, message_id, include_content:true});
  if (message.thread_id !== input.thread_id || !("content" in message)) throw new Error("Message not found in the exact thread.");
  return {view:"message", data:message} as const;
}

export function registerThreadDigest(program: Command) {
  program.command("thread-digest").description("Read a compact page of messages and their directly sourced decisions")
    .requiredOption("--project <name>", "exact project").option("--team <name>", "omit for unteamed messages only")
    .option("--area <name>", "omit for no area only").requiredOption("--thread-id <id>", "exact thread")
    .option("--after-message-id <id>", "exclusive message cursor; default 0", digestNumber)
    .option("--limit <n>", "messages per page, 1 to 20; default 8", digestNumber)
    .option("--message-id <id>", "expand a message from this page", digestNumber)
    .option("--decision-id <id>", "expand a decision sourced from --message-id", digestNumber)
    .option("--before-decision-id <id>", "older decisions sourced from --message-id", digestNumber)
    .option("--json", "print the structured response")
    .action(opts => {
      const result = digestView({project:opts.project,team:opts.team,area:opts.area,thread_id:opts.threadId,
        after_message_id:opts.afterMessageId,limit:opts.limit}, {message_id:opts.messageId,decision_id:opts.decisionId,before_decision_id:opts.beforeDecisionId});
      if (opts.json || result.view !== "page") { console.log(printable(JSON.stringify(result.data,null,2))); return; }
      console.log(digestNote);
      for (const item of result.data.items) {
        console.log(field(`#${item.message_id} ${item.kind} | ${item.from_agent} -> ${item.to_agent} | ${new Date(item.created_at).toISOString()}${item.request_state ? " | " + item.request_state : ""}`));
        console.log("  " + field(item.excerpt));
        if (item.evidence_count) console.log(field(`  Reported evidence (${item.evidence_count}): ${item.evidence_labels.join("; ")}`));
        console.log(`  Expand: --message-id ${item.message_id}`);
        for (const d of item.decisions) console.log(field(`  Decision #${d.id} [${d.status}; ${d.verification}] ${d.excerpt} | --message-id ${item.message_id} --decision-id ${d.id}`));
        if (item.more_decisions) console.log(`  Older decisions: --message-id ${item.message_id} --before-decision-id ${item.decisions.at(-1)!.id}`);
      }
      console.log(`Through #${result.data.through_message_id}. ` + (result.data.has_more ? `Next page: --after-message-id ${result.data.next_after_message_id}` : "End of thread in this scope."));
    });
}
