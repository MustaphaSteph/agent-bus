import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

const dir = mkdtempSync(join(tmpdir(), "receiver-check-adapters-"));
process.env.AGENT_BUS_DIR = dir;
process.env.AGENT_BUS_POLL_MS = "10";
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { CodexWake } = await import("../src/cli/wake/codex.js");
const { callLocalWake } = await import("../src/cli/wake/local.js");
const { listenDeliveries } = await import("../src/cli/delivery.js");
const env = { PATH: process.env.PATH!, HOME: dir, AGENT_BUS_DIR: dir, AGENT_BUS_POLL_MS: "10" };
const client = new Client({ name: "receiver-check-fixture", version: "1" });
const transport = new StdioClientTransport({ command: process.execPath, args: [resolve("dist/mcp/server.js")], env });
async function call(name: string, args: object) {
  const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
  if (result.isError) throw Error(JSON.stringify(result.content));
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
}
function cli(command: string, args: object) {
  const file = join(dir, "input.json"); writeFileSync(file, JSON.stringify(args));
  return JSON.parse(execFileSync(process.execPath, [resolve("dist/cli/index.js"), command, "--file", file], { env, encoding: "utf8", stdio: "pipe" }));
}
const scope = { project: "fixture", team: "test" };
async function until(check: () => boolean) {
  const deadline = Date.now() + 10000;
  while (!check()) { assert(Date.now() < deadline, "timed out"); await delay(10); }
}
try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools;
  for (const name of ["receiver_check_start", "receiver_check_get"]) {
    const tool = tools.find(t => t.name === name); assert(tool);
    assert.match(tool.description!, /Required workflow/); assert.match(tool.description!, /Next/);
  }
  assert.equal(tools.find(t => t.name === "receiver_check_get")!.annotations?.readOnlyHint, true);
  for (const name of ["sender", "codex-fixture", "claude-fixture"])
    await call("register", { name, ...scope, session_id: "fixture-" + name });
  const start = { ...scope, by_agent: "sender", agent: "codex-fixture", receiving_mode: "codex-listen", request_id: randomUUID(), allow_model_turn: true };
  await assert.rejects(call("receiver_check_start", { ...start, allow_model_turn: false }));
  const check = await call("receiver_check_start", start);
  assert.equal(check.state, "queued");
  assert.equal(cli("receiver-check-start", start).check_id, check.check_id);
  const lookup = { ...scope, check_id: check.check_id };
  assert.equal(cli("receiver-check-get", lookup).state, "queued");
  await assert.rejects(call("receiver_check_get", { ...lookup, team: "foreign" }));
  const host = new CodexWake({ thread: "fixture-thread", cwd: dir, sandbox: "read-only", executable: process.execPath,
    args: [new URL("./fixtures/codex-wake.mjs", import.meta.url).pathname, "receiver-check"] });
  const controller = new AbortController();
  try {
    await host.start();
    await listenDeliveries({ agent: "codex-fixture", cursor: 0, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]), call: callLocalWake,
      handle: async (message, signal) => {
        const answer = await host.handle(message, signal);
        bus.wakeReply({ agent: "codex-fixture", message_id: message.id, claim_token: message.claim_token, message: answer });
        assert.equal(bus.receiverCheckGet(lookup).state, "replied");
      },
      saveCursor: id => { assert.equal(id, check.message_id); assert.equal(bus.receiverCheckGet(lookup).state, "passed"); controller.abort(); },
    });
  } finally { await host.close(); }
  const passed = await call("receiver_check_get", lookup);
  assert.equal(passed.state, "passed"); assert(passed.replied_at); assert(passed.acknowledged_at);
  assert.doesNotMatch(JSON.stringify(passed), /AGENT_BUS_CHECK_|claim_token|fixture-codex-fixture/);

  const channel = new Client({ name: "fake-claude-receiver", version: "1" });
  const notifications = new Map<number, string>();
  channel.setNotificationHandler(z.object({ method: z.literal("notifications/claude/channel"), params: z.object({ content: z.string() }) }), notice => {
    const packet = JSON.parse(notice.params.content);
    notifications.set(packet.message_id, notice.params.content);
  });
  const channelTransport = new StdioClientTransport({ command: process.execPath, args: [resolve("dist/cli/index.js"), "claude-channel", "--agent", "claude-fixture"], env });
  try {
    await channel.connect(channelTransport);
    const challenge = cli("receiver-check-start", { ...start, agent: "claude-fixture", receiving_mode: "claude-channel", request_id: randomUUID() });
    const query = { ...scope, check_id: challenge.check_id };
    await until(() => notifications.has(challenge.message_id));
    assert.equal(cli("receiver-check-get", query).state, "queued", "notification alone cannot pass");
    const answer = notifications.get(challenge.message_id)!.match(/AGENT_BUS_CHECK_[0-9a-f-]{36}/)?.[0];
    assert(answer);
    const result = await channel.callTool({ name: "channel_complete", arguments: { message_id: challenge.message_id, reply: answer } });
    assert(!result.isError);
    await until(() => bus.receiverCheckGet(query).state === "passed");
  } finally { await channel.close(); await channelTransport.close(); }
  await call("register", { name: "codex-fixture", ...scope, session_id: "replacement", replace: true });
  assert.equal(cli("receiver-check-get", lookup).state, "stale");
  console.log("PASS receiving-path adapters: real Local MCP/CLI, fake Codex protocol and fake Claude channel reply+ack, notification cannot pass, binding invalidation. No real model or idle-session wake proof.");
} finally { await client.close(); await transport.close(); closeDb(); rmSync(dir, { recursive: true, force: true }); }
