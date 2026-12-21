import { execFile } from "node:child_process";
import type { Command } from "commander";
import { z } from "zod";
import { evaluateGate } from "../core/autonomy-policy.js";
import { operatorOverview } from "./autonomy.js";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z.string().regex(/^[1-9][0-9]*$/).transform(Number).pipe(z.number().int().safe().positive());
const name = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const options = z.object({
  project: name, team: name.optional(), taskId: id,
  repo: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/)
    .refine(repo => !/\/\.{1,2}$/.test(repo)),
  pr: id, base: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}$/)
    .refine(base => !base.includes("..") && !base.includes("//") && !/[./]$/.test(base)),
  head: sha, approve: sha.optional(),
  recipe: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/), digest: z.string().regex(/^[a-f0-9]{64}$/),
  cloudHost: z.string().url().optional(), workspace: name.optional(),
}).strict().refine(o => o.approve === undefined || o.approve === o.head)
  .refine(o => (o.cloudHost === undefined) === (o.workspace === undefined));
type Options = z.infer<typeof options>;

const query = `query Inspect($owner:String!, $repo:String!, $number:Int!) {
  repository(owner:$owner, name:$repo) {
    nameWithOwner viewerPermission
    pullRequest(number:$number) {
      id number state isDraft author { login } baseRefName baseRefOid headRefOid
      mergeable mergeStateStatus reviewDecision autoMergeRequest { enabledAt }
      changedFiles files(first:100) { totalCount pageInfo { hasNextPage } nodes { path changeType } }
      latestOpinionatedReviews(first:100, writersOnly:true) {
        totalCount pageInfo { hasNextPage }
        nodes { state author { __typename login } commit { oid } }
      }
      commits(last:1) { nodes { commit { oid statusCheckRollup {
        state contexts(first:100) { totalCount pageInfo { hasNextPage } nodes {
          __typename
          ... on CheckRun { status conclusion }
          ... on StatusContext { state }
        } }
      } } } }
    }
  }
}`;

const mutation = `mutation Merge($id:ID!, $head:GitObjectID!) {
  mergePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head,mergeMethod:SQUASH}) {
    pullRequest { id state headRefOid baseRefName mergeCommit { oid } }
  }
}`;

async function github(document: string, variables: Record<string, unknown>): Promise<unknown> {
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile("gh", ["api", "--hostname", "github.com", "--method", "POST", "graphql", "--input", "-"], {
        timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024, encoding: "utf8",
        env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_DEBUG: "" },
      }, (error, output) => error ? reject(error) : resolve(output));
      child.stdin?.on("error", reject).end(JSON.stringify({ query: document, variables }));
    });
    const response = JSON.parse(stdout);
    if (!response?.data || response.errors !== undefined) throw new Error();
    return response.data;
  } catch {
    // gh errors and malformed responses may contain credentials or private content.
    throw new Error("GitHub request failed or returned incomplete data.");
  }
}

function complete<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    totalCount: z.number().int().min(1).max(100),
    pageInfo: z.object({ hasNextPage: z.literal(false) }),
    nodes: z.array(item).max(100),
  }).refine(page => page.nodes.length === page.totalCount);
}

const success = z.literal("SUCCESS");
const contexts = complete(z.discriminatedUnion("__typename", [
  z.object({ __typename: z.literal("CheckRun"), status: z.literal("COMPLETED"), conclusion: success }),
  z.object({ __typename: z.literal("StatusContext"), state: success }),
]));
const login = z.string().min(1);
const snapshot = z.object({ repository: z.object({
  nameWithOwner: z.string(), viewerPermission: z.enum(["WRITE", "MAINTAIN"]),
  pullRequest: z.object({
    id: z.string().min(1), number: z.number(), state: z.literal("OPEN"), isDraft: z.literal(false),
    author: z.object({ login }), baseRefName: z.string(), baseRefOid: sha, headRefOid: sha,
    mergeable: z.literal("MERGEABLE"), mergeStateStatus: z.literal("CLEAN"), autoMergeRequest: z.null(),
    changedFiles: z.number().int().positive(),
    // GraphQL does not expose the original path. Never infer it from the destination.
    files: complete(z.object({ path: z.string(), changeType: z.enum(["ADDED", "MODIFIED"]) })),
    reviewDecision: z.literal("APPROVED"),
    latestOpinionatedReviews: complete(z.object({
      state: z.literal("APPROVED"), author: z.object({ __typename: z.literal("User"), login }),
      commit: z.object({ oid: sha }),
    })),
    commits: z.object({ nodes: z.tuple([z.object({ commit: z.object({
      oid: sha, statusCheckRollup: z.object({ state: success, contexts }),
    }) })]) }),
  }),
}) });

async function inspect(o: Options, overview: typeof operatorOverview) {
  const { project, team, cloudHost, workspace } = o;
  const { level, receipts, tasks, can_verify } = await overview({ project, team }, { cloudHost, workspace });
  if ((cloudHost && can_verify !== true) || !tasks.some(task => task.id === o.taskId))
    throw new Error("Operator access and a task in the exact scope are required.");
  const [owner, repo] = o.repo.split("/");
  const result = snapshot.safeParse(await github(query, { owner, repo, number: o.pr }));
  if (!result.success) {
    const field = result.error.issues[0]?.path.join(".") || "response";
    throw new Error(`GitHub gate rejected ${field}. Check PR eligibility, file coverage, writer reviews and head checks.`);
  }
  const { nameWithOwner, pullRequest: pr } = result.data.repository;
  if (nameWithOwner.toLowerCase() !== o.repo.toLowerCase() || pr.number !== o.pr ||
      pr.baseRefName !== o.base || pr.headRefOid !== o.head || pr.commits.nodes[0].commit.oid !== o.head)
    throw new Error("GitHub repository, PR, base or checked head did not match.");
  const files = pr.files.nodes.map(file => file.path);
  if (new Set(files).size !== pr.changedFiles || files.length !== pr.changedFiles)
    throw new Error("Incomplete or duplicate GitHub file paths.");
  const reviewed = pr.latestOpinionatedReviews.nodes.every(review =>
    review.commit.oid === o.head && review.author.login.toLowerCase() !== pr.author.login.toLowerCase());
  // Overview is newest first. A later failed run or digest change must invalidate an older pass.
  const checks = receipts.filter(r => r.task_id === o.taskId && r.recipe === o.recipe).reverse()
    .map(r => ({ recipe: r.recipe, revision: r.revision, passed: r.passed === true && r.digest === o.digest }));
  const gate = evaluateGate({
    level, revision: o.head, head: pr.headRefOid, files, checks, required: [o.recipe],
    reviewed, approved: o.approve === o.head,
  });
  return { gate, id: pr.id, baseOid: pr.baseRefOid, files };
}

async function run(o: Options, overview: typeof operatorOverview) {
  const first = await inspect(o, overview);
  const target = { repo: o.repo, pr: o.pr, base: o.base, head: o.head };
  if (!o.approve) return { ...target, dry_run: true, files: first.files, ...first.gate };
  if (!first.gate.allowed) throw new Error(first.gate.reasons.join(" "));
  const fresh = await inspect(o, overview);
  if (!fresh.gate.allowed) throw new Error(fresh.gate.reasons.join(" "));
  if (fresh.id !== first.id || fresh.baseOid !== first.baseOid ||
      JSON.stringify(fresh.files) !== JSON.stringify(first.files))
    throw new Error("GitHub PR, base or files changed during approval.");

  try {
    const response = await github(mutation, { id: fresh.id, head: o.head });
    const merged = z.object({ mergePullRequest: z.object({ pullRequest: z.object({
      id: z.literal(fresh.id), state: z.literal("MERGED"), headRefOid: z.literal(o.head),
      baseRefName: z.literal(o.base), mergeCommit: z.object({ oid: sha }),
    }) }) }).parse(response);
    return { ...target, dry_run: false, merged: true, revision: merged.mergePullRequest.pullRequest.mergeCommit.oid };
  } catch {
    throw new Error("Merge not confirmed. Inspect the PR on GitHub before taking any further action.");
  }
}

export function registerAutonomyMerge(program: Command, overview = operatorOverview): void {
  program.command("autonomy-merge").description("Operator docs-only PR gate (dry run unless --approve matches --head)")
    .allowExcessArguments(false)
    .requiredOption("--project <name>").option("--team <name>")
    .option("--cloud-host <url>").option("--workspace <name>")
    .requiredOption("--task-id <id>").requiredOption("--recipe <name>").requiredOption("--digest <sha256>")
    .requiredOption("--repo <owner/repo>").requiredOption("--pr <number>").requiredOption("--base <branch>")
    .requiredOption("--head <sha>", "expected full GitHub head SHA")
    .option("--approve <sha>", "merge this run only; repeat the full inspected head SHA")
    .action(async raw => {
      const parsed = options.safeParse(raw);
      if (!parsed.success) throw new Error("Invalid merge scope, target, recipe digest or approval. Check --help.");
      console.log(JSON.stringify(await run(parsed.data, overview), null, 2));
    });
}
