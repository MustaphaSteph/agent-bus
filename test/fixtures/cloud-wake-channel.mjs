import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Command } from "commander";
import { registerCloudWakeCommands } from "../../src/cli/wake/cloud.ts";

// Real command and stdio transport; only the Cloud call is simulated.
const dir = process.env.AGENT_BUS_DIR;
const deliveries = JSON.parse(readFileSync(join(dir, "deliveries.json"), "utf8"));
const legacy = process.argv.includes("--legacy"), stringVersion = process.argv.includes("--string-version");
const cli = new Command();
registerCloudWakeCommands(cli, () => "https://fixture.invalid", async (_host, workspace, _token, tool, input, signal) => {
  assert.equal(workspace, "demo");
  if (tool === "inbox") {
    assert.equal(input.limit, 1); assert(input.claim_s > 0);
    assert(!("binding_generation" in input));
    if (legacy || stringVersion) assert(!("include_wake_context" in input)); else assert.equal(input.include_wake_context, true);
  } else assert(!("include_wake_context" in input));
  appendFileSync(join(dir, "calls"), tool + "\n");
  if (tool === "cloud_workspace") {
    assert.deepEqual(input, { expected_workspace: "demo" });
    return { workspace: "demo", role: "agent", ...(legacy ? {} : { delivery: { native_wake_receipt_version: stringVersion ? "1" : 1 } }) };
  }
  if (tool === "reply" && (legacy || stringVersion)) assert(!("claim_token" in input), "legacy reply schema");
  if (tool === "reply" || tool === "ack") appendFileSync(join(dir, "writes.jsonl"), JSON.stringify({ tool, input }) + "\n");
  if (tool === "reply" && process.argv.includes("--lose-reply")) throw new Error("Fixture lost the reply response after recording it");
  if (tool !== "inbox") return {};
  const next = deliveries.shift();
  if (next) return { messages: [next] };
  await delay(30000, null, { signal });
  return { messages: [] };
});
await cli.parseAsync(["claude-channel", "demo", "--agent", "fixture"], { from: "user" });
