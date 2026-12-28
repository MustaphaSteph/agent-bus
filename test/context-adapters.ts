import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const tmp = mkdtempSync(join(tmpdir(), "agent-bus-context-adapters-"));
const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: tmp, PATH: tmp + ":" + process.env.PATH }).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
const transport = new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env });
const client = new Client({ name: "project-context-test", version: "1" });
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  const content = result.content as Array<{ text?: string }>;
  return JSON.parse(content[0]!.text!);
};
try {
  // No provider traffic: return only the three expected responses for the fixture commit.
  writeFileSync(join(tmp, "gh"), `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$AGENT_BUS_DIR/gh.calls"
read -r sha < "$AGENT_BUS_DIR/fixture.sha"
case "$4" in
  repos/fixture/repo/git/ref/heads/main) printf '{"ref":"refs/heads/main","object":{"type":"commit","sha":"%s"}}' "$sha";;
  repos/fixture/repo/pulls\?*)
    if [ -f "$AGENT_BUS_DIR/move-to" ]; then
      read -r next < "$AGENT_BUS_DIR/move-to"
      git -C "$AGENT_BUS_DIR/repo" switch --quiet --detach "$next"
    fi
    printf '[]';;
  "repos/fixture/repo/compare/$sha...$sha") printf '{"status":"identical","base_commit":{"sha":"%s"},"merge_base_commit":{"sha":"%s"},"ahead_by":0,"behind_by":0}' "$sha" "$sha";;
  *) exit 2;;
esac
`, { mode: 0o700 });
  writeFileSync(join(tmp, "gh.calls"), "");
  await client.connect(transport);
  const tools = await client.listTools();
  for (const name of ["knowledge_write", "knowledge_search", "knowledge_get", "knowledge_changes", "project_context", "git_observe", "git_overview", "git_collect", "git_history_import"]) {
    assert(tools.tools.some(tool => tool.name === name), `missing tool ${name}`);
  }
  await call("register", { name: "context-fixture", project: "context-fixture", team: "review", capabilities: [] });
  const scope = { project: "context-fixture", team: "review" };
  const revision = { ...scope, by_agent: "context-fixture", key: "plan", expected_version: 0, kind: "plan", status: "active", title: "Plan", summary: "Small summary", content: "Full source detail only on demand" };
  assert.equal((await call("knowledge_write", revision)).version, 1);
  const briefInput = { ...scope, query: "summary", budget_chars: 1024 };
  assert(tools.tools.find(t => t.name === "project_context")!.inputSchema.properties?.query);
  const packet = await client.callTool({ name: "project_context", arguments: briefInput });
  const raw = (packet.content as Array<{text: string}>)[0]!.text;
  assert(!packet.isError && raw.length <= 1024);
  const focused = JSON.parse(raw);
  assert.equal(focused.items.length, 1);
  assert(!raw.includes(revision.content));
  const { tool, input } = focused.items[0].lookup;
  assert.equal((await call(tool, input)).content, revision.content);
  assert.deepEqual(JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"), [
    "src/cli/index.ts", "context", "--project", scope.project, "--team", scope.team,
    "--query", briefInput.query, "--budget-chars", "1024"
  ], { env, encoding: "utf8" })), focused);
  for (const invalid of [{ view: "catch_up" }, { limit: 5 }, { budget_chars: 1023 }, { query: " " }])
    await assert.rejects(call("project_context", { ...briefInput, ...invalid }));
  assert.equal((await call("project_context", { ...briefInput, team: "other" })).status, "no_match");
  const search = await call("knowledge_search", { ...scope, query: "summary" });
  assert.equal(search.items.length, 1);
  assert(!("content" in search.items[0]));
  const output = execFileSync(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", "knowledge", "get", "plan", "--project", "context-fixture", "--team", "review"], { env, encoding: "utf8" });
  assert.equal(JSON.parse(output).content, revision.content);
  await assert.rejects(call("knowledge_write", revision), /VERSION_CONFLICT/);
  assert.equal((await call("knowledge_search", { project: "other" })).items.length, 0);
  const brief = await call("project_context", { ...scope, budget_chars: 1000 });
  assert(brief.used_chars <= 1000);
  const changes = await call("knowledge_changes", { ...scope, after_cursor: 0 });
  assert.equal(changes.items.length, 1);
  assert.equal((await call("knowledge_changes", { ...scope, after_cursor: changes.next_cursor })).items.length, 0);
  const commit = "bAC123456789";
  const schema = tools.tools.find(t=>t.name==="knowledge_search")!.inputSchema.properties?.commit;
  assert(schema && typeof schema === "object" && "pattern" in schema && new RegExp(String(schema.pattern)).test(commit));
  assert(!Object.hasOwn(tools.tools.find(t=>t.name==="knowledge_changes")!.inputSchema.properties ?? {}, "commit"));
  await call("knowledge_write", { ...revision, key:"cited", evidence:[{source:"commit",ref:commit}] });
  await call("knowledge_write", { ...revision, key:"uncited", content:commit, evidence:[{source:"other",ref:commit}] });
  const viaCli = (value:string) => JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"),[
    "src/cli/index.ts","knowledge","search","--project",scope.project,"--team",scope.team,"--commit",value
  ],{env,encoding:"utf8",stdio:"pipe"}));
  for(const [value,keys] of [[commit.toUpperCase(),["cited"]],[commit.slice(0,7),[]]] as const){
    const page=await call("knowledge_search",{...scope,commit:value});
    assert.deepEqual(page.items.map((row:{key:string})=>row.key),keys);
    assert.deepEqual(viaCli(value),page);
  }
  await assert.rejects(call("knowledge_search",{...scope,commit:"invalid"}));
  assert.throws(()=>viaCli("invalid"));
  const searchProps=tools.tools.find(t=>t.name==="knowledge_search")!.inputSchema.properties!;
  assert.deepEqual((searchProps.order as {enum:string[]}).enum,["recent","relevance"]);
  assert.equal((searchProps.rank_cursor as {maxLength:number}).maxLength,120);
  const changesProps=tools.tools.find(t=>t.name==="knowledge_changes")!.inputSchema.properties!;
  assert(!Object.hasOwn(changesProps,"order") && !Object.hasOwn(changesProps,"rank_cursor"));
  const rankArgs={...scope,query:"summary",order:"relevance",limit:1};
  const rankCli=(cursor?:string)=>JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"),["src/cli/index.ts",
    "knowledge","search","--project",scope.project,"--team",scope.team,"--query","summary","--order","relevance","--limit","1",
    ...(cursor?["--rank-cursor",cursor]:[])],{env,encoding:"utf8",stdio:"pipe"}));
  const rankPage=await call("knowledge_search",rankArgs);
  assert.equal(rankPage.order,"relevance");assert.equal(rankPage.next_cursor,null);assert(rankPage.next_rank_cursor);
  assert.deepEqual(rankCli(),rankPage);
  const older=await call("knowledge_search",{...rankArgs,rank_cursor:rankPage.next_rank_cursor});
  assert.deepEqual(rankCli(rankPage.next_rank_cursor),older);assert.notEqual(older.items[0].id,rankPage.items[0].id);
  await assert.rejects(call("knowledge_search",{...rankArgs,before_cursor:1,rank_cursor:rankPage.next_rank_cursor}));
  await assert.rejects(call("knowledge_search",{...scope,order:"relevance"}));
  await assert.rejects(call("knowledge_changes",{...scope,order:"relevance"}));
  assert.throws(()=>rankCli("bad-cursor"));
  const repo = join(tmp, "repo"); mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-b", "main"); git("config", "user.name", "Fixture"); git("config", "user.email", "test@example.invalid");
  writeFileSync(join(repo, "file.md"), "FILE_BODY_MUST_NOT_BE_IMPORTED"); git("add", "file.md"); git("commit", "-m", "Document setup");
  const collector = { ...scope, by_agent: "context-fixture", repo_id: "fixture-repo", cwd: repo };
  assert.equal((await call("git_history_import", collector)).imported, 1);
  assert.equal((await call("git_history_import", collector)).existing, 1);
  const imported = await call("knowledge_get", { ...scope, repo_id: "fixture-repo", key: "git:" + git("rev-parse", "HEAD") });
  assert(!JSON.stringify(imported).includes("FILE_BODY_MUST_NOT_BE_IMPORTED"));
  assert.deepEqual(imported.paths, ["file.md"]);
  await call("git_collect", { ...collector, target_ref: "refs/heads/main" });
  assert.equal((await call("git_overview", { ...scope, repo_id: "fixture-repo" })).observations[0].status, "clean");
  const holder={agent:"snapshot-holder",session_id:"snapshot-test-session"}, area="delivery";
  await call("register",{...scope,area,name:holder.agent,session_id:holder.session_id});
  const task=await call("create_task",{...scope,area,requested_by:"context-fixture",title:"Pin collected baseline"});
  await call("assign_task",{task_id:task.id,to_agent:holder.agent});
  const work={...scope,area,task_id:task.id};
  const started=await call("work_attempt_update",{...work,...holder,action:"start"});
  const report=(await call("git_collect",{...collector,target_ref:"refs/heads/main",task_id:task.id})).observations[0];
  const sha=git("rev-parse","HEAD");
  const args=["src/cli/index.ts","work-attempt-update","--project",scope.project,"--team",scope.team,"--area",area,
    "--task-id",String(task.id),"--agent",holder.agent,"--session-id",holder.session_id,"--action","finish",
    "--attempt-id",String(started.attempt.id),"--lease-token-file","-","--outcome","succeeded","--summary","Fixture Git check",
    "--git-observation-id",String(report.id)];
  const finish=()=>JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"),args,{env,input:started.lease_token,encoding:"utf8",stdio:"pipe"}));
  assert.equal(finish().attempt.git_observation.head,sha);
  writeFileSync(join(repo,"file.md"),"later state"); git("add","file.md"); git("commit","-m","Second fixture state");
  const latest=(await call("git_collect",{...collector,target_ref:"refs/heads/main",task_id:task.id})).observations[0];
  const currentSha=git("rev-parse","HEAD");
  const revisionSchema = tools.tools.find(t => t.name === "git_collect")!.inputSchema.properties!.github_revision as { pattern: string };
  const revisionPattern = new RegExp(revisionSchema.pattern);
  for (const length of [40, 64]) assert(revisionPattern.test("Ab".repeat(length / 2)));
  for (const invalid of ["f".repeat(39), "f".repeat(41), "g".repeat(64)]) assert(!revisionPattern.test(invalid));
  await assert.rejects(call("git_collect",{...collector,github_revision:currentSha}),/requires github/);
  await assert.rejects(call("git_collect",{...collector,github_target:"main"}),/github_target requires github/);
  git("remote","add","origin","https://github.com/fixture/repo.git");
  await assert.rejects(call("git_collect",{...collector,github:"fixture/repo",github_revision:sha}),/HEAD must match/);
  for (const [flags, message] of [
    [["--github-revision", currentSha], "github_revision requires github"],
    [["--github-target", "main"], "github_target requires github"],
    [["--github", "fixture/repo", "--github-revision", "not-a-sha"], "Expected a full Git revision SHA"],
  ] as const) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli/index.ts", "git-track",
      "--project", scope.project, "--team", scope.team, "--repo", collector.repo_id, "--by", collector.by_agent,
      "--cwd", repo, "--watch", "5", ...flags], { env, encoding: "utf8", timeout: 4000, killSignal: "SIGKILL" });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.split(message).length - 1, 1, result.stderr);
    assert.doesNotMatch(result.stderr, /last report will become stale/);
    assert.equal(result.stdout, "");
  }
  assert.equal(readFileSync(join(tmp, "gh.calls"), "utf8"), "");
  writeFileSync(join(tmp, "fixture.sha"), currentSha + "\n");
  const normalized = await call("git_collect", { ...collector, github: "fixture/repo", github_revision: currentSha.toUpperCase() });
  assert.equal(normalized.observations[0].observation.provider.revision_comparison.revision, currentSha);
  assert.equal(readFileSync(join(tmp, "gh.calls"), "utf8").trim().split("\n").length, 3);
  console.log("PASS uppercase Git revision discovery and collection; invalid watch inputs exit once before provider access");
  const comparison={revision:currentSha,target_sha:currentSha,status:"identical",ahead_by:0,behind_by:0,target_contains_revision:true};
  const supplied={...scope,repo_id:collector.repo_id,clone_id:latest.clone_id,worktree_id:latest.worktree_id,
    by_agent:"context-fixture",task_id:task.id,observation:{...latest.observation,provider:{source:"github_api",
      repository:"fixture/repo",observed_at:Date.now(),target_branch:"main",target_sha:currentSha,
      pull_requests:[],truncated:false,revision_comparison:comparison}}};
  assert.deepEqual((await call("git_observe",supplied)).observation.provider.revision_comparison,comparison);
  await assert.rejects(call("git_observe",{...supplied,observation:{...supplied.observation,head:sha}}),/Comparison must match/);
  assert.notEqual(latest.id,report.id);
  assert.equal((await call("git_overview",{...scope,repo_id:collector.repo_id})).observations[0].observation.head,git("rev-parse","HEAD"));
  assert.notEqual(git("rev-parse","HEAD"),sha);
  const cited=(await call("work_attempts",work)).attempts[0];
  assert.equal(cited.git_observation_id,report.id); assert.equal(cited.git_observation.head,sha);
  assert.equal(cited.git_observation.by_agent,collector.by_agent);
  assert.deepEqual(finish().attempt.git_observation,cited.git_observation);
  assert(!JSON.stringify(cited).includes(started.lease_token));
  console.log("PASS real stdio and CLI: collected Git HEAD pinned at finish, unchanged after a later commit/report and identical replay");
  const overview = () => call("git_overview", { ...scope, repo_id:collector.repo_id });
  const lastId = (await overview()).observations[0].id;
  writeFileSync(join(tmp,"move-to"), sha + "\n");
  await assert.rejects(call("git_collect", { ...collector, github:"fixture/repo", github_revision:currentSha }),
    /Worktree HEAD changed/);
  assert.equal(git("rev-parse","HEAD"), sha);
  assert.equal((await overview()).observations[0].id, lastId);
  writeFileSync(join(tmp,"move-to"), currentSha + "\n");
  const raced = spawnSync(process.execPath, ["--import", "tsx", "src/cli/index.ts", "git-track",
    "--project", scope.project, "--team", scope.team, "--repo", collector.repo_id, "--by", collector.by_agent,
    "--cwd", repo, "--github", "fixture/repo"], { env, encoding:"utf8" });
  assert.equal(raced.status, 1);
  assert.match(raced.stderr, /Worktree HEAD changed/);
  assert.equal(git("rev-parse","HEAD"), currentSha);
  assert.equal((await overview()).observations[0].id, lastId);
  console.log("PASS MCP and CLI: HEAD moved during mocked provider reads; neither wrote a stale observation");
  console.log("Context adapters passed: real stdio MCP discovery/calls, CLI interop, CAS errors, scope and bounded briefs/deltas.");
} finally {
  await client.close();
  await transport.close();
  rmSync(tmp, { recursive: true, force: true });
}
