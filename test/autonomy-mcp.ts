import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-autonomy-mcp-"));
const previous = process.env.AGENT_BUS_DIR;
process.env.AGENT_BUS_DIR = dir;
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["--import", import.meta.resolve("tsx"), resolve("src/mcp/server.ts")],
  cwd: dir,
  env: { AGENT_BUS_DIR: dir, HOME: dir, TMPDIR: dir, TSX_DISABLE_CACHE: "1" },
});
const client = new Client({ name: "autonomy-fixture", version: "1" });
type Args = Record<string, unknown>;
async function call(name: string, args: Args, expectedError?: RegExp) {
  const result = await client.callTool({ name, arguments: args });
  const [first] = result.content as Array<{ type: string; text: string }>;
  assert.ok(first?.type === "text");
  const body = JSON.parse(first.text);
  assert.equal(Boolean(result.isError), Boolean(expectedError), first.text);
  if (expectedError) {
    assert.match(body.error.code, expectedError);
    // The adapter currently wraps Zod validation as INTERNAL. Never accept an unrelated failure.
    if (body.error.code === "INTERNAL") {
      const issues = JSON.parse(body.error.message);
      assert.ok(Array.isArray(issues) && issues.length && Array.isArray(issues[0].path));
    }
  }
  return body;
}
const scope = { project: "fixture", team: "alpha" };
const overview = (target: Args = scope) => call("autonomy", { action: "overview", ...target });
const report = {
  action: "signal", source: "tracker", external_id: "T-7",
  title: "Upload failed", url: "https://tracker.example.com/T-7".padEnd(1024, "x"),
};
const signal = { ...scope, ...report };
const forbidden = /^TASK_FORBIDDEN$/;

try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools.filter(t => t.name === "autonomy");
  assert.equal(tools.length, 1);
  const schema = tools[0]!.inputSchema;
  assert.equal((schema.properties?.url as { maxLength: number }).maxLength, 1024);
  assert.deepEqual((schema.properties?.action as { enum: string[] }).enum, ["overview", "signal"]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(new Set(schema.required), new Set(["project", "action"]));

  await call("register", { ...scope, name: "worker", status: "idle" });
  const task = await call("create_task", { ...scope, requested_by: "worker", title: "Scoped work" });
  const first = await call("autonomy", signal);
  assert.equal(first.level, 1);
  assert.deepEqual(first.agents, ["worker"]);
  assert.equal(first.tasks.length, 1);
  assert.equal(first.tasks[0].id, task.id);
  assert.equal(first.signals.length, 1);
  const group = first.signals[0];
  assert.equal(group.count, 1);
  assert.equal(group.title, signal.title);
  assert.equal(group.url, signal.url);
  assert.equal(group.task_id, null);

  // A changed payload with the same source ID must not create or rewrite a group.
  const replay = await call("autonomy", { ...signal, title: "Stale title", url: "https://old.example.com" });
  assert.deepEqual(replay.signals, first.signals);
  await call("autonomy", { ...signal, external_id: "T-8", title: "UPLOAD   FAILED" });
  const grouped = await call("autonomy", { ...signal, source: "monitor" });
  assert.equal(grouped.signals.length, 1);
  assert.equal(grouped.signals[0].id, group.id);
  assert.equal(grouped.signals[0].count, 3);
  assert.equal(grouped.tasks.length, 1);

  const others: Array<{ project: string; team?: string }> = [
    { project: scope.project }, { ...scope, team: "beta" }, { ...scope, project: "other" },
  ];
  const ids = new Set([group.id]);
  for (const target of others) {
    const empty = await overview(target);
    assert.equal(empty.project, target.project);
    assert.equal(empty.team, target.team ?? null);
    for (const key of ["agents", "tasks", "routes", "signals"]) assert.deepEqual(empty[key], []);
    const result = await call("autonomy", { ...target, ...report });
    assert.equal(result.signals.length, 1);
    assert.equal(result.signals[0].count, 1);
    ids.add(result.signals[0].id);
  }
  assert.equal(ids.size, 4);
  assert.deepEqual((await overview()).signals, grouped.signals);

  for (const invalid of [
    { action: "overview" }, { action: "overview", ...scope, team: "*" }, { ...signal, project: "*" },
    { ...scope, action: "signal" }, { ...signal, source: "x".repeat(51) },
    { ...signal, external_id: " " }, { ...signal, external_id: "x".repeat(151) },
    { ...signal, title: "x".repeat(201) }, { ...signal, title: "bad\u202etitle" },
    ...["javascript:void(0)", "https://user@tracker.example.com/", "https://tracker.example.com/?token=synthetic",
      "https://tracker.example.com/#private", "https://127.0.0.1", "https://host.internal",
      "https://bad..example.com", "https:///tracker.example.com", signal.url + "x"].map(url => ({ ...signal, url })),
    { ...signal, access: "operator" }, { action: "overview", ...scope, expected_version: 0 },
    { action: "receipt", ...scope, task_id: task.id, passed: true },
  ]) await call("autonomy", invalid, /^(INVALID_INPUT|INTERNAL)$/);

  // Use the operator API only for fixture policy transitions. Keep the same MCP session.
  const { autonomy } = await import("../src/bus.js");
  const policy = (level: number) => autonomy({ ...scope, action: "policy", level }, "operator");
  policy(5);
  assert.equal((await overview()).level, 5);
  for (const action of [
    { action: "policy", level: 0 }, { action: "promote", group_id: group.id },
    { action: "route", task_id: task.id, agent: "worker" },
    { action: "decide", group_id: group.id, approve: true },
    { action: "gate", task_id: task.id, revision: "a".repeat(40) },
  ]) await call("autonomy", { ...scope, ...action }, forbidden);
  const unchanged = await overview();
  assert.equal(unchanged.level, 5);
  assert.deepEqual(unchanged.tasks, first.tasks);
  assert.deepEqual(unchanged.signals, grouped.signals);

  // Age the disposable worker without sleeping or restarting the server.
  assert.equal(unchanged.routes[0].task_id, task.id);
  assert.equal(unchanged.routes[0].agent, "worker");
  const { getDb } = await import("../src/db.js");
  getDb().prepare("UPDATE agents SET last_seen=? WHERE name=?").run(Date.now() - 301_000, "worker");
  assert.deepEqual((await overview()).routes, []);

  const pending = { ...signal, external_id: "T-9", title: "Pending report" };
  policy(0);
  await call("autonomy", pending, forbidden);
  await call("autonomy", signal, forbidden);
  const disabled = await overview();
  assert.equal(disabled.level, 0);
  assert.deepEqual(disabled.routes, []);
  assert.deepEqual(disabled.signals, grouped.signals);
  for (const target of others) assert.equal((await overview(target)).level, 1);
  policy(1);
  assert.equal((await call("autonomy", pending)).signals.length, 2);
  console.log("PASS autonomy MCP: discovery, exact scopes, dedup, invalid requests and policy revocation");
} finally {
  await client.close();
  await transport.close();
  (await import("../src/db.js")).closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
