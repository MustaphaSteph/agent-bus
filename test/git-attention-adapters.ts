import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "git-attention-adapters-"));
const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: dir })
  .filter((entry): entry is [string, string] => typeof entry[1] === "string"));
const client = new Client({ name: "git-attention-fixture", version: "1" });
const transport = new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env });
async function call(name: string, args: object) {
  const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
  if (result.isError) throw Error(JSON.stringify(result.content));
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
}
function cli(input: object) {
  const file = join(dir, "query.json"); writeFileSync(file, JSON.stringify(input));
  return JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", "git-attention", "--file", file],
    { env, encoding: "utf8", stdio: "pipe" }));
}
try {
  await client.connect(transport);
  const tool = (await client.listTools()).tools.find(t => t.name === "git_attention");
  assert(tool); assert.equal(tool.annotations?.readOnlyHint, true);
  assert.match(tool.description!, /Required/); assert.match(tool.description!, /Next/);
  const scope = { project: "fixture", team: "core", repo_id: "repo" }, actor = "editor", session_id = "fixture-session";
  const target_ref = "refs/heads/main", query = { ...scope, target_ref };
  const empty = await call("git_attention", query);
  assert.deepEqual(empty.items, []); assert.equal(empty.coverage.inventory_complete, false);
  await call("register", { name: actor, project: scope.project, team: scope.team, session_id });
  const task = await call("create_task", { project: scope.project, team: scope.team, requested_by: actor, title: "Fixture work" });
  await call("claim_task", { agent: actor, task_id: task.id });
  const started = await call("work_attempt_update", { project: scope.project, team: scope.team, task_id: task.id, agent: actor, session_id, action: "start" });
  const at = Date.now() - 10000, head = "a".repeat(40);
  const snapshot = { observed_at: at, head, branch: "feature", target_ref, target_sha: "b".repeat(40),
    upstream: "refs/remotes/origin/feature", upstream_sha: "c".repeat(40), ahead: 2, behind: 0, target_ancestor: false,
    dirty: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 }, changed_paths: ["private-file-not-in-composite.ts"],
    consistent: true, errors: [], coverage: { files_truncated: false, ignored_files: false, remote: "cached" } };
  const source = await call("git_observe", { ...scope, by_agent: actor, task_id: task.id, clone_id: "clone", worktree_id: "one", observation: snapshot });
  await call("work_attempt_update", { project: scope.project, team: scope.team, task_id: task.id, agent: actor, session_id,
    action: "finish", attempt_id: started.attempt.id, lease_token: started.lease_token, outcome: "succeeded", summary: "Fixture completion", git_observation_id: source.id });
  await call("update_task", { agent: actor, task_id: task.id, state: "completed" });
  await call("git_observe", { ...scope, by_agent: actor, task_id: task.id, clone_id: "clone", worktree_id: "one",
    observation: { ...snapshot, observed_at: at + 1, head: "d".repeat(40), target_ref: "refs/heads/other" } });
  await call("git_observe", { ...scope, by_agent: actor, clone_id: "clone", worktree_id: "two", observation: snapshot });

  const worktrees = await call("git_attention", query);
  assert.equal(worktrees.items.length, 2);
  assert(!JSON.stringify(worktrees).includes("private-file-not-in-composite"));
  const reused = worktrees.items.find((r: any) => r.observation?.worktree_id === "one");
  assert.equal(reused.observation.head, "d".repeat(40));
  assert(reused.reasons.includes("target_evidence_unknown"));
  assert(reused.reasons.includes("ahead_of_cached_upstream"));
  const completed = cli({ ...query, section: "completed_tasks" });
  assert.equal(completed.items.length, 1);
  assert.equal(completed.items[0].observation.id, source.id);
  assert.equal(completed.items[0].source_basis, "latest_attempt_finish");
  assert(completed.items[0].reasons.includes("integration_unreported"));
  assert.equal(completed.items[0].attempt.id, started.attempt.id);
  assert.equal(completed.used_chars, JSON.stringify(completed.items).length);
  const delivery = { ...scope, by_agent: actor, request_id: randomUUID(), observation_id: source.id, milestone: "integrated",
    outcome: "succeeded", target_ref, expected_version: 0, observed_at: at + 2, summary: "Reported squash", integration_method: "squash",
    result_revision: "e".repeat(40), evidence: [{ source: "review", ref: "fixture:integration" }] };
  const success = await call("git_delivery_record", delivery);
  const integrated = await call("git_attention", { ...query, section: "completed_tasks" });
  assert.equal(integrated.items[0].delivery.integrated.id, success.record.id);
  assert(!integrated.items[0].reasons.includes("integration_unreported"));
  await call("git_delivery_record", { ...delivery, request_id: randomUUID(), expected_version: 1, outcome: "unknown",
    observed_at: at + 3, summary: "Later remote state not confirmed" });
  const corrected = await call("git_attention", { ...query, section: "completed_tasks" });
  assert.equal(corrected.items[0].delivery.integrated.outcome, "unknown");
  assert(corrected.items[0].reasons.includes("integration_unknown"));

  const first = cli({ ...query, limit: 1 }); assert(first.has_more); assert(first.next_cursor);
  const second = await call("git_attention", { ...query, limit: 1, before_cursor: first.next_cursor });
  assert.notEqual(first.items[0].id, second.items[0].id);
  for (const patch of [{ team: "foreign" }, { repo_id: "other" }, { target_ref: "refs/heads/other" }, { section: "completed_tasks" }, { stale_after_ms: 1000 }])
    await assert.rejects(call("git_attention", { ...query, before_cursor: first.next_cursor, ...patch }));
  const tiny = await call("git_attention", { ...query, budget_chars: 512 });
  assert.equal(tiny.items.length, 0); assert(tiny.required_chars > 512);
  const retry = await call("git_attention", { ...query, budget_chars: tiny.required_chars });
  assert.equal(retry.items.length, 1); assert.equal(retry.items[0].id, first.items[0].id);
  assert.equal((await call("git_attention", { ...query, team: "foreign" })).items.length, 0);
  assert.equal((await call("git_attention", { ...query, section: "expired_reservations" })).items.length, 0);
  await assert.rejects(call("git_attention", { ...query, project: "*" }));
  await assert.rejects(call("git_attention", { ...query, command: "git clean" }));
  console.log("PASS real MCP/CLI Git attention: exact finish pin, target changes, correction evidence, unknown coverage, compact budgets, scope-bound continuation and read-only discovery");
} finally { await client.close(); await transport.close(); rmSync(dir, { recursive: true, force: true }); }
