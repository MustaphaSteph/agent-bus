import { execFile } from "node:child_process";
import { z } from "zod";
import { reportUrl } from "../core/autonomy-input.js";

interface Signal {
  project: string;
  team?: string;
  source: string;
  external_id: string;
  title: string;
  url?: string;
}

const maxItems = 100;
const scope = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const routing = { project: scope, team: scope.optional() };
const sourceName = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,49}$/);
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/#-]{0,149}$/);
const repository = z.string().max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/)
  .refine(name => !/\/\.{1,2}$/.test(name));
const github = z.object({
  ...routing, source: z.literal("github"), live: z.literal(true), repository,
  limit: z.number().int().min(1).max(maxItems).default(30),
}).strict();

// Bound the array before parsing individual rows, including on rejected feeds.
const items = z.custom<unknown[]>(value => Array.isArray(value) && value.length <= maxItems);
const offline = z.union([
  z.object({ ...routing, source: z.literal("slack"), channel: scope, items }).strict(),
  z.object({ ...routing, source: sourceName.refine(s => s !== "github" && s !== "slack"), items }).strict(),
]);

const link = reportUrl.optional();
const text = z.string().max(40_000)
  .transform(value => value.replace(/[\r\n\t\u2028\u2029]+/g, " ").trim())
  .pipe(z.string().min(1).regex(/^[^\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]+$/u));
const excerpt = text.transform(value => value.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "").trimEnd());
const generic = z.object({
  external_id: identifier, title: text.pipe(z.string().max(200)), url: link,
}).strict();
const sentry = z.object({
  id: z.union([identifier, z.number().int().positive().safe()]).transform(String),
  title: excerpt, permalink: link,
});
const slack = z.object({ ts: z.string().regex(/^\d{1,16}\.\d{1,6}$/), text: excerpt, permalink: link });
const issue = z.object({ number: z.number().int().positive().safe(), title: excerpt, html_url: reportUrl });

async function readIssues(repo: string, limit: number): Promise<unknown[]> {
  const path = `repos/${repo}/issues?state=open&sort=updated&direction=desc&per_page=${limit}`;
  let result: unknown;
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile("gh", ["api", "--hostname", "github.com", "--method", "GET", path], {
        encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_DEBUG: "" },
      }, (error, output) => error ? reject(error) : resolve(output));
      child.stdin?.end();
    });
    result = JSON.parse(stdout);
  } catch {
    // Neither gh diagnostics nor JSON parser errors are safe to print.
    throw new Error("GitHub intake failed. Check gh access, timeout and response size.");
  }
  if (!Array.isArray(result) || result.length > limit) throw new Error("Invalid GitHub issue page");
  return result;
}

/** Collect one explicitly scoped feed. No bus access, persistence or deduplication. */
export async function collectSignals(input: unknown): Promise<Signal[]> {
  const parsed = z.union([github, offline]).safeParse(input);
  if (!parsed.success) throw new Error("Invalid intake feed: check project, team, source and feed options (max 100 items)");
  const feed = parsed.data;
  const { project, team, source } = feed;
  const rows = "repository" in feed ? await readIssues(feed.repository, feed.limit) : feed.items;
  const signals: Signal[] = [];
  for (const [index, row] of rows.entries()) {
    const invalid = new Error(`Invalid signal at item ${index + 1}`);
    let external_id: string, title: string, url: string | undefined;
    if ("repository" in feed) {
      // GitHub's REST issues page includes pull requests in the same window.
      if (row && typeof row === "object" && Object.hasOwn(row, "pull_request")) continue;
      const entry = issue.safeParse(row);
      if (!entry.success) throw invalid;
      const repo = feed.repository.toLowerCase();
      const { number, html_url } = entry.data;
      if (html_url.toLowerCase() !== `https://github.com/${repo}/issues/${number}`) throw invalid;
      external_id = `${repo}#${number}`;
      title = entry.data.title;
      url = html_url;
    } else if ("channel" in feed) {
      const entry = slack.safeParse(row);
      if (!entry.success) throw invalid;
      external_id = `${feed.channel}:${entry.data.ts}`;
      title = entry.data.text;
      url = entry.data.permalink;
    } else if (source === "sentry") {
      const entry = sentry.safeParse(row);
      if (!entry.success) throw invalid;
      external_id = entry.data.id;
      title = entry.data.title;
      url = entry.data.permalink;
    } else {
      const entry = generic.safeParse(row);
      if (!entry.success) throw invalid;
      ({ external_id, title, url } = entry.data);
    }
    signals.push({ project, ...(team && { team }), source, external_id, title, ...(url && { url }) });
  }
  return signals;
}
