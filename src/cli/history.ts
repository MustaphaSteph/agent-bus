import type { Command } from "commander";
import { getMessage, listDecisions, searchHistory } from "../bus.js";
import { historySearchSchema, type HistorySearchInput } from "../core/history-search.js";
import { parseProjectInput } from "../core/project-context.js";
import { BusError } from "../util/errors.js";
import { formatWork } from "./message-work.js";

const base = historySearchSchema.innerType();
const sourceSchema = base.pick({ project: true, team: true, area: true, kind: true }).extend({ id: base.shape.task_id.unwrap() });
type Scope = Pick<HistorySearchInput, "project" | "team" | "area" | "kind">;

// Preserve line breaks, but never replay stored terminal or bidi controls.
const terminalText = (value: string) => value.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
  c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const terminalField = (value: string) => terminalText(value).replace(/\n/g, "\\n");
const terminalJson = (value: unknown) => terminalText(JSON.stringify(value, null, 2));

export function historySource(input: Scope & { id: number }) {
  const { kind, id, ...scope } = parseProjectInput(sourceSchema, input);
  if (kind === "decision") {
    const [decision] = listDecisions({ ...scope, id, exact_scope: true, status: "all", limit: 1, source_preview_chars: 16000 });
    if (decision) return { kind, decision } as const;
  } else {
    const { message } = getMessage({ ...scope, message_id: id, include_content: true, exact_scope: true });
    if ("content" in message) return { kind, message } as const;
  }
  throw new BusError("INVALID_INPUT", "Source not found in this exact scope.");
}

export function historyInput(values: Record<string, string>): HistorySearchInput {
  const numeric = ["since_ms", "until_ms", "before_id", "task_id", "limit"];
  return parseProjectInput(historySearchSchema, Object.fromEntries(Object.entries(values).map(([key, v]) =>
    [key, numeric.includes(key) ? (/^\d+$/.test(v) ? Number(v) : NaN) : v])));
}

function exactOptions(cmd: Command) {
  return cmd.requiredOption("--project <name>", "exact project").option("--team <name>", "exact team; omit for unteamed only")
    .option("--area <name>", "exact area; omit for no area only").requiredOption("--kind <kind>", "message or decision");
}

export function registerHistoryCommands(program: Command) {
  exactOptions(program.command("history-search").alias("search-history").description("Search a bounded page of exact-scope Local history"))
    .option("--query <text>", "literal substring").option("--agent <name>", "sender, recipient or recorder")
    .option("--thread-id <id>", "message thread").option("--goal-id <id>", "explicitly linked goal")
    .option("--file-path <path>", "exact file cited in message evidence").option("--commit <hash>", "exact commit cited in message evidence")
    .option("--task-id <id>", "explicitly linked task").option("--since-ms <ms>", "inclusive Unix milliseconds")
    .option("--until-ms <ms>", "exclusive Unix milliseconds").option("--status <status>", "decisions: active, superseded or all")
    .option("--before-id <id>", "returned continuation cursor").option("--limit <count>", "1 to 20; default 8")
    .option("--json", "print structured results and lookups").action((opts: Record<string, string> & { json?: boolean }) => {
      const { json, ...flags } = opts;
      const input = historyInput(Object.fromEntries(Object.entries(flags).map(([k,v]) => [k.replace(/[A-Z]/g, c => "_" + c.toLowerCase()),v])));
      const page = searchHistory(input);
      if (json) { console.log(terminalJson(page)); return; }
      const scopeFlags = ["--project", input.project, ...(input.team ? ["--team", input.team] : []), ...(input.area ? ["--area", input.area] : [])];
      for (const hit of page.items) {
        const context = hit.kind === "decision" ? ` | ${hit.status} | source: ${hit.verification}` :
          hit.thread_id == null ? "" : ` | thread: ${JSON.stringify(hit.thread_id)}`;
        console.log(terminalField(`#${hit.id} ${hit.kind} | ${new Date(hit.created_at).toISOString()} | ${hit.actor} | matched: ${hit.matched_field}${context}`));
        console.log(terminalText(JSON.stringify(hit.excerpt)));
        console.log(`  agent-bus history-source ${scopeFlags.join(" ")} --kind ${hit.kind} --id ${hit.id}`);
      }
      console.log(`${page.items.length} matches on this page; ${page.scanned} candidates scanned.` +
        (page.next_before_id === null ? " End of results." : ` Continue with the same filters and --before-id ${page.next_before_id}.`));
    });

  exactOptions(program.command("history-source").description("Read one full history source in the exact search scope"))
    .requiredOption("--id <id>", "source ID", Number).option("--json", "print source JSON")
    .action((opts: Scope & { id: number; json?: boolean }) => {
      const { json, ...input } = opts, source = historySource(input);
      if (source.kind === "message" && !json) {
        const m = source.message;
        console.log(terminalField(`#${m.id} ${new Date(m.created_at).toISOString()} | ${m.from_agent} -> ${m.to_agent} | ${m.kind}`));
        console.log(terminalText(m.content));
        if (m.work) console.log(terminalText(formatWork(m.work)));
      } else console.log(terminalJson(source.kind === "message" ? source.message : source.decision));
    });
}
