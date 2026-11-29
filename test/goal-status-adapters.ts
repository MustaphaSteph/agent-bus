import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-goal-adapters-"));
const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: dir }).filter((e): e is [string, string] => typeof e[1] === "string"));
const transport = new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env });
const client = new Client({ name: "goal-status-fixture", version: "1" });
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ text: string }>;
  if (result.isError) throw new Error(content[0]!.text);
  return JSON.parse(content[0]!.text);
};
try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools;
  for (const name of ["goal_status_write", "goal_status_get"]) assert.match(tools.find(t => t.name === name)!.description!, /When:.*\nRequired workflow:.*\nNext:/);
  const scope = { project: "fixture", team: "test" };
  await call("register", { name: "owner", ...scope });
  const input = { ...scope, by_agent: "owner", goal_id: "release", expected_version: 0, title: "Release",
    data: { owner: "owner", objective: "Review", summary: "Waiting on evidence", state: "review", next_action: "Inspect evidence" } };
  assert.equal((await call("goal_status_write", input)).record.version, 1);
  await assert.rejects(call("goal_status_write", input), /KNOWLEDGE_VERSION_CONFLICT/);
  assert.equal((await call("goal_status_get", { ...scope, goal_id: "release" })).data.owner, "owner");
  assert.equal((await call("knowledge_search", { ...scope, kind: "goal_status" })).items.length, 1);
  const file = join(dir, "revision.json"); writeFileSync(file, JSON.stringify({ ...input, expected_version: 1 }));
  const cli = (...args: string[]) => JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", ...args], { env, encoding: "utf8" }));
  assert.equal(cli("goal-status", "write", "--file", file, "--by", "owner", "--project", "fixture", "--team", "test").record.version, 2);
  assert.equal(cli("goal-status", "get", "release", "--project", "fixture", "--team", "test", "--revision", "1").record.version, 1);
  for (let i = 0; i < 7; i++) {
    await call("question_open", { ...scope, goal_id: "release", by_agent: "owner", key: "q"+i, question: "Choose " + i, decision_maker: "Owner" });
    await call("record_decision", { ...scope, goal_id: "release", by_agent: "owner", decision: "Decision " + i });
  }
  const historical = await call("goal_status_get", { ...scope, goal_id: "release", version: 1 });
  assert.equal(historical.record.version, 1);
  const first = historical.live_links;
  assert.equal(first.questions.length, 5); assert.equal(first.decisions.length, 5);
  assert.equal((await call("question_get", first.questions[0].lookup)).question.question, first.questions[0].preview);
  const second = cli("goal-status", "get", "release", "--project", "fixture", "--team", "test", "--revision", "1",
    "--before-question-id", String(first.next_question_cursor), "--before-decision-id", String(first.next_decision_cursor)).live_links;
  assert.deepEqual(second.questions.map((q: {preview:string}) => q.preview), ["Choose 1", "Choose 0"]);
  assert.deepEqual(second.decisions.map((d: {preview:string}) => d.preview), ["Decision 1", "Decision 0"]);
  assert.equal(second.next_question_cursor, null); assert.equal(second.next_decision_cursor, null);
  assert.equal(cli("goal-status", "list", "--project", "fixture", "--team", "test").items[0].version, 2);
  console.log("PASS goal MCP/CLI discovery, write/read/revision, CAS rejection, knowledge previews and interoperable payloads");
} finally { await client.close(); await transport.close(); rmSync(dir, { recursive: true, force: true }); }
