import { writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import type { Command } from "commander";
import { recentMessages, type Message } from "../bus.js";

const EXPORT_LIMIT = 1000;
const TRUNCATION_NOTICE = "Older messages may be missing: this export keeps the newest 1000 matching rows.";

export interface ThreadExportScope {
  project: string;
  team?: string;
  area?: string;
  thread_id: string;
}

export interface ThreadExportResult {
  markdown: string;
  truncated: boolean;
  count: number;
}

const stripUntrusted = (value: string) =>
  value.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, "");

const oneLine = (value: string) => stripUntrusted(value).replace(/\n/g, "\\n").replace(/\t/g, "\\t");

function fenceFor(body: string): string {
  const longest = [...body.matchAll(/`+/g)].reduce((max, match) => Math.max(max, match[0].length), 0);
  return "`".repeat(Math.max(3, longest + 1));
}

function exactScope(message: Message, scope: ThreadExportScope): boolean {
  return message.project === scope.project
    && message.team === (scope.team ?? null)
    && message.area === (scope.area ?? null)
    && message.thread_id === scope.thread_id;
}

export function loadThreadExport(scope: ThreadExportScope): { messages: Message[]; truncated: boolean } {
  const rows = recentMessages({
    limit: EXPORT_LIMIT,
    project: scope.project,
    team: scope.team,
    area: scope.area,
    thread_id: scope.thread_id,
  });
  return {
    messages: rows.filter((message) => exactScope(message, scope)),
    truncated: rows.length === EXPORT_LIMIT,
  };
}

export function renderThreadExport(scope: ThreadExportScope, messages: Message[], truncated: boolean): string {
  const scopeLabel = [
    `project=${scope.project}`,
    `team=${scope.team ?? "(none)"}`,
    `area=${scope.area ?? "(none)"}`,
  ].join(" ");
  const lines = [
    "# Thread export",
    "",
    `Thread: ${oneLine(scope.thread_id)}`,
    `Scope: ${oneLine(scopeLabel)}`,
    `Messages: ${messages.length}`,
  ];
  if (truncated) lines.push("", TRUNCATION_NOTICE);
  lines.push("", "Review this export before sharing it. Message bodies can contain secrets.", "");
  for (const message of messages) {
    const body = stripUntrusted(message.content);
    const fence = fenceFor(body);
    lines.push(`## Message #${message.id}`);
    lines.push(`From: ${oneLine(message.from_agent)}`);
    lines.push(`To: ${oneLine(message.to_agent)}`);
    lines.push(`Kind: ${oneLine(message.kind)}`);
    lines.push(`Time: ${new Date(message.created_at).toISOString()}`);
    lines.push(`Reply to: ${message.reply_to ?? "(none)"}`);
    if (message.work?.summary) lines.push(`Work summary: ${oneLine(message.work.summary)}`);
    if (message.attachments?.length) {
      lines.push(`Attachments: ${message.attachments.map((file) => oneLine(file.name)).join(", ")}`);
    }
    lines.push("", fence, body, fence, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function exportThread(scope: ThreadExportScope): ThreadExportResult {
  const { messages, truncated } = loadThreadExport(scope);
  if (messages.length === 0) {
    throw new Error(`No messages found for thread ${scope.thread_id} in this exact scope.`);
  }
  return { markdown: renderThreadExport(scope, messages, truncated), truncated, count: messages.length };
}

function writeExport(path: string, markdown: string, force: boolean): void {
  const parent = dirname(path);
  if (parent && parent !== "." && !existsSync(parent)) {
    throw new Error(`Output directory does not exist: ${parent}`);
  }
  try {
    writeFileSync(path, markdown, { encoding: "utf8", flag: force ? "w" : "wx" });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw new Error(`Refusing to overwrite ${path}. Pass --force to replace it.`);
    if (code === "ENOENT") throw new Error(`Output directory does not exist: ${parent}`);
    throw error;
  }
}

export function registerThreadExport(program: Command) {
  program.command("thread-export")
    .description("Export one exact-scope thread to Markdown")
    .argument("<thread-id>", "exact thread")
    .requiredOption("--project <name>", "exact project")
    .option("--team <name>", "omit for unteamed messages only")
    .option("--area <name>", "omit for no area only")
    .option("--out <file>", "write Markdown to this file instead of stdout")
    .option("--force", "overwrite --out if it already exists")
    .action((threadId: string, opts: { project: string; team?: string; area?: string; out?: string; force?: boolean }) => {
      const result = exportThread({
        thread_id: threadId,
        project: opts.project,
        team: opts.team,
        area: opts.area,
      });
      if (result.truncated) console.error(TRUNCATION_NOTICE);
      if (opts.out) writeExport(opts.out, result.markdown, opts.force === true);
      else process.stdout.write(result.markdown);
    });
}
