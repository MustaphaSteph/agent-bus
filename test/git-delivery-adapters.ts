import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-delivery-adapters-"));
const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: dir })
  .filter((entry): entry is [string, string] => typeof entry[1] === "string"));
const client = new Client({ name: "delivery-fixture", version: "1" });
const transport = new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env });
const call = async (name: string, args: object) => {
  const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
};
const cli = (command: string, input: object) => {
  const file = join(dir, "args.json"); writeFileSync(file, JSON.stringify(input));
  return JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", command, "--file", file],
    { env, encoding: "utf8", stdio: "pipe" }));
};
try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools;
  for (const name of ["git_delivery_record", "git_delivery"]) {
    const tool = tools.find(t => t.name === name); assert(tool, name);
    assert.match(tool.description!, /Required/); assert.match(tool.description!, /Next/);
  }
  const scope = { project: "fixture", team: "core", repo_id: "repo" }, by_agent = "editor";
  await call("register", { name: by_agent, project: scope.project, team: scope.team });
  const revision = "a".repeat(40), at = Date.now() - 1000;
  const snapshot = { observed_at: at, head: revision, branch: "feature", target_ref: "refs/heads/main", target_sha: "b".repeat(40),
    upstream: null, upstream_sha: null, dirty: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 }, changed_paths: ["src/a.ts"],
    ahead: null, behind: null, target_ancestor: null, consistent: true, errors: [], coverage: { files_truncated: false, ignored_files: false, remote: "unavailable" } };
  const observed = await call("git_observe", { ...scope, by_agent, clone_id: "clone", worktree_id: "tree", observation: snapshot });
  const input = { ...scope, by_agent, request_id: randomUUID(), observation_id: observed.id, milestone: "tested", outcome: "succeeded",
    target_ref: "refs/heads/main", observed_at: at, expected_version: 0, summary: "Fixture test report, not independent verification",
    evidence: [{ source: "test", ref: "fixture:test-1" }] };
  const first = await call("git_delivery_record", input);
  assert.equal(first.verified, false); assert.equal(first.record.source_dirty, true);
  assert.equal(first.record.revision, revision); assert.equal(first.record.version, 1);
  const replay = cli("git-delivery-record", input);
  assert.equal(replay.replayed, true); assert.deepEqual(replay.record, first.record);
  const query = { ...scope, revision: revision.toUpperCase(), target_ref: input.target_ref };
  assert.deepEqual(cli("git-delivery", query).items, [first.record]);
  const replacement = cli("git-delivery-record", { ...input, request_id: randomUUID(), expected_version: 1,
    outcome: "failed", summary: "Later failure report", observed_at: at + 1 });
  assert.equal(replacement.record.version, 2);
  assert.equal((await call("git_delivery", query)).items[0].outcome, "failed");
  assert.equal((await call("git_delivery", { ...query, history: true })).items.length, 2);
  assert.deepEqual((await call("git_delivery_record", input)).record, first.record);
  await assert.rejects(call("git_delivery_record", { ...input, request_id: randomUUID() }), /VERSION_CONFLICT/);
  await assert.rejects(call("git_delivery_record", { ...input, summary: "Changed retry" }), /CONFLICT/);
  await assert.rejects(call("git_delivery_record", { ...input, team: "elsewhere", request_id: randomUUID() }), /SOURCE_INVALID/);
  assert.equal((await call("git_delivery", { ...query, team: "elsewhere" })).items.length, 0);
  assert.equal((await call("git_delivery", { ...query, milestone: "deployed" })).items.length, 0);
  await assert.rejects(call("git_delivery_record", { ...input, request_id: randomUUID(), milestone: "deployed" }));
  await call("git_observe", { ...scope, by_agent, clone_id: "clone", worktree_id: "tree", observation: { ...snapshot, head: "c".repeat(40), observed_at: Date.now() } });
  assert.deepEqual((await call("git_delivery", { ...query, history: true })).items.map((r: { observation_id: number }) => r.observation_id), [observed.id, observed.id]);
  console.log("PASS exact observation delivery via real stdio/CLI, dirty-source caution, independent milestones, replay, history and scope guards");
} finally {
  await client.close(); await transport.close(); rmSync(dir, { recursive: true, force: true });
}
