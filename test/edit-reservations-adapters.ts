import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-reservation-adapters-"));
const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: dir })
  .filter((entry): entry is [string, string] => typeof entry[1] === "string"));
const client = new Client({ name: "reservation-fixture", version: "1" });
const transport = new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env });
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  const content = result.content as Array<{ text?: string }>;
  return JSON.parse(content[0]!.text!);
};
const cli = (command: string, args: object) => {
  const file = join(dir, "input.json"); writeFileSync(file, JSON.stringify(args));
  return JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", command, "--file", file],
    { env, encoding: "utf8", stdio: "pipe" }));
};
try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools;
  for (const name of ["edit_reserve", "edit_reservations", "edit_reservation_update"]) {
    const tool = tools.find(t => t.name === name);
    assert(tool, `missing ${name}`);
    assert.match(tool.description!, /Required/i);
    assert.match(tool.description!, /Next/i);
    assert(tool.inputSchema.required?.includes("repo_id"));
  }
  const scope = { project: "fixture", team: "core", repo_id: "logical-repo" };
  const ttlSchema = tools.find(t => t.name === "edit_reservation_update")!.inputSchema.properties!.ttl_seconds as Record<string, unknown>;
  assert(!Object.hasOwn(ttlSchema, "default"), "release discovery must not synthesize a forbidden TTL");
  for (const field of ["project", "team", "repo_id"]) {
    await assert.rejects(call("edit_reservations", { ...scope, [field]: "bad\ud800" }), /INVALID_INPUT/);
  }
  for (const name of ["editor", "peer"]) await call("register", { name, project: scope.project, team: scope.team });
  const input = { ...scope, by_agent: "editor", request_id: randomUUID(), paths: ["src/"], ttl_seconds: 60 };
  const first = await call("edit_reserve", input);
  assert.equal(first.advisory, true); assert.equal(first.replayed, false);
  assert.equal(first.reservation.state, "active");
  const replay = cli("edit-reserve", input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.reservation.id, first.reservation.id);
  assert.equal(replay.reservation.expires_at, first.reservation.expires_at);
  await assert.rejects(call("edit_reserve", { ...input, paths: ["other/"] }), /CONFLICT/);
  const peer = { ...input, by_agent: "peer", request_id: randomUUID(), paths: ["src/app.ts"] };
  await assert.rejects(call("edit_reserve", peer), /CONFLICT/);
  const page = cli("edit-reservations", scope);
  assert.equal(page.items.length, 1); assert.equal(page.items[0].id, first.reservation.id);
  assert.equal((await call("edit_reservations", { ...scope, team: "other" })).items.length, 0);
  const update = { ...scope, by_agent: "editor", reservation_id: first.reservation.id, expected_version: 1 };
  await assert.rejects(call("edit_reservation_update", { ...update, by_agent: "peer", action: "release" }), /FORBIDDEN/);
  const renewed = cli("edit-reservation-update", { ...update, action: "renew", ttl_seconds: 120 });
  assert.equal(renewed.reservation.version, 2);
  await assert.rejects(call("edit_reservation_update", { ...update, action: "release" }), /VERSION_CONFLICT/);
  const released = await call("edit_reservation_update", { ...update, expected_version: 2, action: "release" });
  assert.equal(released.reservation.state, "released");
  assert.equal(cli("edit-reservations", scope).items.length, 0);
  assert.equal(cli("edit-reservations", { ...scope, state: "released" }).items.length, 1);
  assert.equal((await call("edit_reserve", peer)).reservation.state, "active");
  await assert.rejects(call("edit_reserve", { ...input, request_id: randomUUID(), paths: ["../outside"] }));
  console.log("PASS reservation stdio discovery, CLI parity, retry identity, conflict protection, scoped reads and holder/CAS release");
} finally {
  await client.close(); await transport.close(); rmSync(dir, { recursive: true, force: true });
}
