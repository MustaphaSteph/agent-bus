import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";

const head = "a".repeat(40), other = "b".repeat(40), digest = "d".repeat(64);
const receipt = { task_id: 7, recipe: "unit", digest, revision: head, passed: true, created_at: 10 };
const board = {
  project: "app", team: "qa", tasks: [{ id: 7 }], level: 5, can_verify: true, receipts: [receipt],
};
const page = <T>(...nodes: T[]) => ({ totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes });
const review = { state: "APPROVED", author: { __typename: "User", login: "writer" }, commit: { oid: head } };
const check = { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" };
const status = { __typename: "StatusContext", state: "SUCCESS" };
const rollup = { state: "SUCCESS", contexts: page<typeof check | typeof status>(check, status) };
const commit = { oid: head, statusCheckRollup: rollup };
const file = { path: "docs/help.md", changeType: "MODIFIED" };
const pr = {
  id: "PR_id", number: 9, state: "OPEN", isDraft: false, author: { login: "author" },
  baseRefName: "main", baseRefOid: other, headRefOid: head, mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN", autoMergeRequest: null, files: page(file), changedFiles: 1,
  reviewDecision: "APPROVED", latestOpinionatedReviews: page(review), commits: { nodes: [{ commit }] },
};
function read(patch: object = {}, repo: object = {}) {
  return { data: { repository: {
    nameWithOwner: "owner/repo", viewerPermission: "WRITE", pullRequest: { ...pr, ...patch }, ...repo,
  } } };
}
const merged = { data: { mergePullRequest: { pullRequest: {
  ...pr, state: "MERGED", mergeCommit: { oid: other },
} } } };
const args = [
  "autonomy-merge", "--project", "app", "--team", "qa", "--task-id", "7",
  "--repo", "owner/repo", "--pr", "9", "--base", "main", "--head", head, "--recipe", "unit", "--digest", digest,
];
const approve = ["--approve", head];
const cloud = ["--cloud-host", "https://cloud.invalid", "--workspace", "dev"];
const root = mkdtempSync(join(tmpdir(), "autonomy-merge-"));
const log = join(root, "requests");
const previous = process.env;
const print = console.log;
try {
  // No inherited credentials or executable fallback, even on the mutation path.
  process.env = { AGENT_BUS_DIR: root, HOME: root, PATH: root, LOG: log };
  symlinkSync(process.execPath, join(root, "node"));
  writeFileSync(join(root, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const assert = require("node:assert/strict");
assert.deepEqual(process.argv.slice(2), ["api", "--hostname", "github.com", "--method", "POST", "graphql", "--input", "-"]);
assert.equal(process.env.GH_PROMPT_DISABLED, "1");
const index = fs.readFileSync(process.env.LOG, "utf8").split("\\n").length - 1;
const body = fs.readFileSync(0, "utf8");
fs.appendFileSync(process.env.LOG, body + "\\n");
const reply = JSON.parse(process.env.REPLIES)[index];
if (!reply) { console.error("fixture-secret"); process.exit(1); }
process.stdout.write(JSON.stringify(reply));
`, { mode: 0o700 });
  const { registerAutonomyMerge } = await import("../src/cli/autonomy-merge.js");
  const calls = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean)
    .map(line => JSON.parse(line) as { query: string; variables: object });
  let reads = 0;
  async function run(argv = [...args, ...approve], replies: unknown[] = [read(), read(), merged],
                     boards = [board, board]) {
    reads = 0;
    writeFileSync(log, "");
    process.env.REPLIES = JSON.stringify(replies);
    const program = new Command().exitOverride();
    registerAutonomyMerge(program, async (scope, dest) => {
      assert.deepEqual(scope, { project: "app", team: "qa" });
      assert.deepEqual(dest, argv.includes("--workspace") ? { cloudHost: cloud[1], workspace: "dev" }
        : { cloudHost: undefined, workspace: undefined });
      return boards[reads++]!;
    });
    let output = "";
    console.log = value => { output = String(value); };
    await program.parseAsync(argv, { from: "user" });
    return JSON.parse(output);
  }
  async function deny(replies: unknown[], boards = [board, board], argv = [...args, ...approve]) {
    await assert.rejects(run(argv, replies, boards), /GitHub|approval|Operator|check|documentation|level|Review/);
    assert.equal(calls().length, replies.length, "must stop at the rejected snapshot");
    assert.ok(calls().every(c => c.query.startsWith("query ")));
  }

  const dry = await run(args);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.allowed, false);
  assert.deepEqual(dry.reasons, ["Explicit operator approval required."]);
  assert.equal(calls().length, 1);
  assert.match(calls()[0]!.query, /^query Inspect/);
  assert.deepEqual(calls()[0]!.variables, { owner: "owner", repo: "repo", number: 9 });
  for (const argv of [
    [...args, "--approve", other], [...args, "--approve", head.slice(0, 7)], [...args, "--workspace", "dev"],
    args.map(a => a === "owner/repo" ? "owner/repo;bad" : a), args.map(a => a === digest ? "short" : a),
  ]) {
    await deny([], [], argv);
    assert.equal(reads, 0);
    assert.equal(calls().length, 0);
  }

  for (const patch of [
    { state: "CLOSED" }, { isDraft: true }, { number: 8 }, { baseRefName: "other" }, { headRefOid: other },
    { mergeable: "UNKNOWN" }, { mergeStateStatus: "BLOCKED" }, { autoMergeRequest: {} },
    { changedFiles: 2 }, { files: { ...page(file), pageInfo: { hasNextPage: true } } },
    { changedFiles: 2, files: page(file, file) }, { files: page({ ...file, path: "src/run.ts" }) },
    { files: page({ ...file, changeType: "RENAMED", previous_filename: "src/run.ts" }) },
    { reviewDecision: "CHANGES_REQUESTED" }, { latestOpinionatedReviews: page({ ...review, commit: { oid: other } }) },
    { latestOpinionatedReviews: page({ ...review, state: "DISMISSED" }) },
    { latestOpinionatedReviews: page({ ...review, author: { ...review.author, login: "Author" } }) },
    { latestOpinionatedReviews: { ...page(review), totalCount: 2 } },
    { commits: { nodes: [{ commit: { ...commit, oid: other } }] } },
    ...[null, { ...rollup, state: "PENDING" }, { ...rollup, contexts: page() },
      { ...rollup, contexts: page({ ...check, conclusion: "SKIPPED" }) },
      { ...rollup, contexts: page({ ...status, state: "FAILURE" }) },
      { ...rollup, contexts: { ...page(check), totalCount: 2 } },
    ].map(statusCheckRollup => ({ commits: { nodes: [{ commit: { ...commit, statusCheckRollup } }] } })),
  ]) await deny([read(patch)]);
  await deny([read({}, { nameWithOwner: "owner/wrong" })]);
  await deny([read({}, { viewerPermission: "ADMIN" })]);
  await deny([{ ...read(), errors: [{ message: "fixture-secret" }] }]);
  await assert.rejects(run(undefined, []), /^Error: GitHub request failed or returned incomplete data\.$/);

  for (const receipts of [
    [], [{ ...receipt, task_id: 8 }], [{ ...receipt, recipe: "other" }],
    [{ ...receipt, passed: false }, receipt], [{ ...receipt, digest: "e".repeat(64) }, receipt],
    [{ ...receipt, revision: other }, receipt],
  ]) await deny([read()], [{ ...board, receipts }]);
  await deny([], [{ ...board, tasks: [] }]);
  await deny([], [{ ...board, can_verify: false }], [...args, ...cloud, ...approve]);
  await deny([read()], [board, { ...board, can_verify: false }], [...args, ...cloud, ...approve]);
  await deny([read(), read()], [board, { ...board, level: 4 }]);
  await deny([read(), read()], [board, { ...board, receipts: [] }]);
  for (const change of [{ baseRefOid: head }, { id: "other" }, { files: page({ ...file, path: "README.md" }) },
    { headRefOid: other }, { reviewDecision: "REVIEW_REQUIRED" }]) await deny([read(), read(change)]);

  const latest = { ...board, receipts: [{ ...receipt, task_id: 8, passed: false }, receipt, { ...receipt, passed: false }] };
  for (const target of [[], cloud]) {
    const result = await run([...args, ...target, ...approve], undefined, [latest, latest]);
    assert.equal(result.merged, true);
    assert.equal(reads, 2);
    const requests = calls();
    assert.deepEqual(requests.map(r => r.query.split(" ")[0]), ["query", "query", "mutation"]);
    assert.deepEqual(requests[0], requests[1]);
    assert.deepEqual(requests[2]!.variables, { id: pr.id, head });
    assert.match(requests[2]!.query, /expectedHeadOid:\$head/);
    assert.doesNotMatch(requests[2]!.query, /force|admin|bypass/i);
  }
  await assert.rejects(run(undefined, [read(), read(), read()]), /Merge not confirmed/);
  assert.equal(calls().length, 3);
  print("PASS autonomy merge: dry run, scope, evidence, GitHub fixtures, recheck and pinned mutation");
} finally {
  console.log = print;
  process.env = previous;
  rmSync(root, { recursive: true, force: true });
}
