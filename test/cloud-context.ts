import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import cp, { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { Command } from "commander";
import { registerCloudContextCommands } from "../src/cli/cloud-context.js";
import { gitSnapshotSchema } from "../src/core/project-context.js";

const tmp = mkdtempSync(join(tmpdir(), "cloud-context-cli-"));
const oldToken = process.env.AGENT_BUS_CLOUD_TOKEN;
const oldDir = process.env.AGENT_BUS_DIR;
process.env.AGENT_BUS_DIR = join(tmp, "bus");
process.env.AGENT_BUS_CLOUD_TOKEN = "isolated-fixture-token";
const calls: Array<{ tool: string; input: any }> = [];
const records = new Map<string, unknown>();
let workCapable = true;
const run = async (args: string[]) => {
  const program = new Command().exitOverride();
  const cloud = program.command("cloud");
  registerCloudContextCommands(cloud, () => "https://fixture.invalid", async (host, workspace, token, tool, input) => {
    assert.equal(host, "https://fixture.invalid"); assert.equal(workspace, "fixture"); assert.equal(token, "isolated-fixture-token");
    calls.push({ tool, input });
    if (tool === "cloud_workspace") return { capabilities: { structured_direct_send: workCapable } };
    if (tool === "knowledge_get") return { record: records.get((input as any).key) ?? null };
    if (tool === "knowledge_write") {
      assert.equal((input as any).source, "agent");
      assert.equal((input as any).expected_version, 0);
      records.set((input as any).key, input);
      return { record: input };
    }
    return { ok: true };
  });
  await program.parseAsync(["node", "fixture", "cloud", ...args]);
};
try {
  const git = (...args: string[]) => execFileSync("git", ["-C", tmp, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-b", "main"); git("config", "user.email", "test@example.invalid"); git("config", "user.name", "Fixture");
  writeFileSync(join(tmp, "a.md"), "Never upload this file body"); git("add", "a.md"); git("commit", "-m", "Document setup");
  const head = git("rev-parse", "HEAD");
  const options = ["fixture", "--project", "p", "--repo", "r", "--by", "agent", "--cwd", tmp];
  await run(["git-track", ...options, "--target", "refs/heads/main"]);
  const observed = calls.find(call => call.tool === "git_observe")!;
  assert.equal(calls[0]!.tool, "cloud_workspace");
  assert.equal(calls[0]!.input.expected_workspace, "fixture");
  assert.equal(observed.input.observation.head, head);
  assert(!JSON.stringify(observed.input).includes("Never upload this file body"));
  assert(!JSON.stringify(observed.input).includes(tmp));
  const optIn=["git-track",...options,"--github","fixture/repo","--github-revision",head.toUpperCase()];
  const originalExec = cp.execFileSync, bin=mkdtempSync(join(tmpdir(),"private-fake-gh-"));
  try {
    const log=join(bin,"calls"); writeFileSync(log,"");
    writeFileSync(join(bin,"gh"),`#!${process.execPath}
const p=process.argv.slice(2); if (p.length!==4 || p.slice(0,3).join(" ")!=="api --hostname github.com") process.exit(1);
require("fs").appendFileSync(${JSON.stringify(log)},p[3]+"\\n");
if(p[3]==="repos/fixture/repo/git/ref/heads/main") console.log(JSON.stringify({ref:"refs/heads/main",object:{type:"commit",sha:"${head}"}}));
else if(p[3].startsWith("repos/fixture/repo/pulls?")) console.log("[]");
else if(p[3]==="repos/fixture/repo/compare/${head}...${head}") console.log(JSON.stringify({base_commit:{sha:"${head}"},merge_base_commit:{sha:"${head}"},status:"identical",ahead_by:0,behind_by:0}));
else process.exit(1);
`,{mode:0o700});
    // Never allow an inherited PATH or a host shim to contact GitHub from this test.
    cp.execFileSync=new Proxy(originalExec,{apply(target,self,args) {
      if (args[0]==="gh") args.splice(0,2,process.execPath,[join(bin,"gh"),...args[1]]);
      return Reflect.apply(target,self,args);
    }});
    syncBuiltinESMExports();
    git("remote","add","origin","https://github.com/fixture/repo.git");
    const count=calls.length;
    await assert.rejects(run(["git-track",...options,"--github-revision",head]),/requires --github/);
    await assert.rejects(run([...optIn.slice(0,-1),"main"]),/hexadecimal SHA/);
    assert.equal(calls.length,count);
    await run(optIn);
    const withProvider=calls.at(-1)!.input.observation;
    assert.deepEqual(gitSnapshotSchema.parse(withProvider).provider?.revision_comparison,{
      revision:head,target_sha:head,status:"identical",ahead_by:0,behind_by:0,target_contains_revision:true});
    const other="a".repeat(64), revision="b".repeat(64);
    for(const [status,ahead_by,behind_by,contains] of [
      ["ahead",Number.MAX_SAFE_INTEGER,0,true],["behind",0,2,false],["diverged",1,2,false],["identical",0,0,true],
    ] as const) {
      const target_sha=status==="identical"?revision:other;
      const comparison={revision,target_sha,status,ahead_by,behind_by,target_contains_revision:contains};
      const sample={...withProvider,head:revision,provider:{...withProvider.provider,target_sha,revision_comparison:comparison}};
      assert(gitSnapshotSchema.safeParse(sample).success);
      for(const patch of [{target_contains_revision:!contains},{ahead_by:-1},{behind_by:1.2},{ahead_by:2**53},
        {revision:head.slice(0,39)},{status:status==="ahead"?"behind":"ahead"}]) {
        assert(!gitSnapshotSchema.safeParse({...sample,provider:{...sample.provider,revision_comparison:{...comparison,...patch}}}).success);
      }
      for(const patch of [{head:null},{head:other},{provider:{...sample.provider,target_sha:null}}])
        assert(!gitSnapshotSchema.safeParse({...sample,...patch}).success);
    }
    const ghCalls=readFileSync(log,"utf8"); assert.equal(ghCalls.trim().split("\n").length,3);
    const writes=calls.filter(c=>c.tool==="git_observe").length;
    git("worktree","add","--detach",join(tmp,"linked"),head);
    git("-C",join(tmp,"linked"),"commit","--allow-empty","-m","Another HEAD");
    await assert.rejects(run([...optIn,"--all-worktrees"]),/every collected worktree HEAD/);
    await assert.rejects(run([...optIn.slice(0,-1),"f".repeat(40)]),/worktree HEAD/);
    assert.equal(readFileSync(log,"utf8"),ghCalls,"mismatched worktrees must fail before any provider lookup");
    assert.equal(calls.filter(c=>c.tool==="git_observe").length,writes,"no prefix of the batch may be reported");
  } finally {cp.execFileSync=originalExec;syncBuiltinESMExports();rmSync(bin,{recursive:true,force:true});}
  await run(["git-history", ...options]);
  assert.equal(records.size, 1);
  const written = calls.filter(call => call.tool === "knowledge_write").length;
  await run(["git-history", ...options]);
  assert.equal(calls.filter(call => call.tool === "knowledge_write").length, written, "idempotent history import");
  await run(["context", "fixture", "--project", "p", "--budget-chars", "1000"]);
  assert.equal(calls.at(-1)!.input.budget_chars, 1000);
  const searchFile = join(tmp, "knowledge-search.json");
  const search = ["knowledge", "fixture", "--operation", "search", "--file", searchFile];
  const filter = { project: "p", query: "needle", commit: head.toUpperCase() };
  writeFileSync(searchFile, JSON.stringify({ project: filter.project, query: filter.query }));
  await run([...search, "--commit", filter.commit]);
  assert.deepEqual(calls.at(-1), { tool: "knowledge_search", input: filter });
  writeFileSync(searchFile, JSON.stringify(filter));
  await run(search);
  assert.deepEqual(calls.at(-1), { tool: "knowledge_search", input: filter });
  const prior = calls.length;
  await assert.rejects(run([...search, "--commit", head]), /not both/);
  await assert.rejects(run(search.map(s => s === "search" ? "changes" : s)), /only supported/);
  writeFileSync(searchFile, JSON.stringify({ ...filter, commit: "12345g7" }));
  await assert.rejects(run(search), /hexadecimal/);
  assert.equal(calls.length, prior);
  writeFileSync(searchFile, JSON.stringify(filter));
  await run([...search, "--order", "relevance", "--rank-cursor", "opaque"]);
  assert.deepEqual(calls.at(-1), { tool: "knowledge_search", input: { ...filter, order:"relevance", rank_cursor:"opaque" } });
  const beforeBadRank = calls.length;
  await assert.rejects(run([...search, "--rank-cursor", "opaque"]), /requires relevance/);
  await assert.rejects(run([...search, "--order", "relevance", "--rank-cursor", "a".repeat(121)]), /120/);
  writeFileSync(searchFile, JSON.stringify({ project:"p", query:"needle", before_cursor:3 }));
  await assert.rejects(run([...search, "--order", "relevance"]), /before_cursor/);
  writeFileSync(searchFile, JSON.stringify({ project:"p" }));
  await assert.rejects(run([...search, "--order", "relevance"]), /requires query/);
  await assert.rejects(run([...search.map(s => s === "search" ? "changes" : s), "--order", "recent"]), /only to knowledge search/);
  assert.equal(calls.length, beforeBadRank);
  const goal = { project: "p", goal_id: "release", expected_version: 1 };
  const workFile = join(tmp, "work.json");
  writeFileSync(workFile, JSON.stringify({ intent: "info", action_required: false, summary: "Ready" }));
  const send = ["send", "fixture", "--from", "agent", "--to", "peer", "--message", "Update", "--work-file", workFile, "--idempotency-key", "report-1"];
  const beforeEmptyPath = calls.length;
  await assert.rejects(run(send.map(arg => arg === workFile ? "" : arg)), /--work-file requires a nonempty path/);
  assert.equal(calls.length, beforeEmptyPath, "an explicit empty work path must fail before connecting");
  await run(send);
  assert.equal(calls.at(-1)!.tool, "send"); assert.equal(calls.at(-1)!.input.work.outcome, "unknown");
  assert.equal(calls.at(-1)!.input.idempotency_key, "report-1");
  workCapable = false;
  await assert.rejects(run(send), /nothing sent/); assert.equal(calls.at(-1)!.tool, "cloud_workspace");
  workCapable = true;
  const goalFile = join(tmp, "goal.json"); writeFileSync(goalFile, JSON.stringify(goal));
  await run(["goal-status", "fixture", "--operation", "write", "--file", goalFile]);
  assert.equal(calls.at(-2)!.tool, "cloud_workspace");
  assert.equal(calls.at(-1)!.tool, "goal_status_write"); assert.deepEqual(calls.at(-1)!.input, goal);
  await run(["goal-status", "fixture", "--operation", "get", "--file", goalFile]);
  assert.equal(calls.at(-1)!.tool, "goal_status_get");
  for (const operation of ["handoff", "handoffs"]) {
    await run(["goal-status", "fixture", "--operation", operation, "--file", goalFile]);
    assert.equal(calls.at(-1)!.tool, operation === "handoff" ? "goal_handoff" : "goal_handoff_list");
    assert.deepEqual(calls.at(-1)!.input, goal);
  }
  writeFileSync(goalFile, JSON.stringify({ project: "p" }));
  await run(["goal-status", "fixture", "--operation", "list", "--file", goalFile]);
  assert.equal(calls.at(-1)!.tool, "knowledge_search"); assert.equal(calls.at(-1)!.input.kind, "goal_status");
  const count = calls.length;
  await assert.rejects(run(["goal-status", "fixture", "--operation", "invalid", "--file", goalFile]), /Unknown/);
  assert.equal(calls.length, count);
  const decision = { by_agent: "agent", decision: "Review before release", source: { kind: "external_quote", author: "Owner", text: "Review first", reference: "fixture://source" } };
  writeFileSync(goalFile, JSON.stringify(decision));
  for (const operation of ["record", "list"]) {
    await run(["decisions", "fixture", "--operation", operation, "--file", goalFile]);
    assert.equal(calls.at(-2)!.tool, "cloud_workspace");
    assert.equal(calls.at(-2)!.input.expected_workspace, "fixture");
    assert.equal(calls.at(-1)!.tool, operation === "record" ? "record_decision" : "list_decisions");
    assert.deepEqual(calls.at(-1)!.input, decision);
  }
  const beforeInvalidDecision = calls.length;
  await assert.rejects(run(["decisions", "fixture", "--operation", "human", "--file", goalFile]), /Unknown/);
  writeFileSync(goalFile, "[]");
  await assert.rejects(run(["decisions", "fixture", "--operation", "record", "--file", goalFile]), /JSON object/);
  assert.equal(calls.length, beforeInvalidDecision);
  writeFileSync(goalFile, JSON.stringify({ project: "p", question_id: 1 }));
  for (const operation of ["open", "get", "list", "follow", "update"]) {
    await run(["questions", "fixture", "--operation", operation, "--file", goalFile]);
    assert.equal(calls.at(-2)!.tool, "cloud_workspace"); assert.equal(calls.at(-1)!.tool, `question_${operation}`);
    assert.deepEqual(calls.at(-1)!.input, { project: "p", question_id: 1 });
  }
  await assert.rejects(run(["questions", "fixture", "--operation", "human", "--file", goalFile]), /Unknown/);
  assert.equal(git("rev-parse", "HEAD"), head);
  delete process.env.AGENT_BUS_CLOUD_TOKEN;
  await assert.rejects(run(["context", "fixture", "--project", "p"]), /securely/);
  console.log("Cloud context CLI passed: workspace guard, environment-only token, metadata-only snapshots, history idempotency and brief budget. Mock transport only.");
} finally {
  if (oldToken === undefined) delete process.env.AGENT_BUS_CLOUD_TOKEN; else process.env.AGENT_BUS_CLOUD_TOKEN = oldToken;
  if (oldDir === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = oldDir;
  rmSync(tmp, { recursive: true, force: true });
}
