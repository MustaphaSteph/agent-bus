// Per-message claim receipts, token-checked ack, ack_and_wait retries, claim ages and
// the local listener backoff. Isolated: a temporary AGENT_BUS_DIR, never the real bus.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-receipts-"));
process.env.AGENT_BUS_DIR = dir;

const { ack, ackAndWait, inbox, inboxStatus, register, send, setPaused } = await import("../src/bus.js");
const { BusError } = await import("../src/util/errors.js");
const { describeClaim, reconnectDelayMs, runLocalListener } = await import("../src/cli/local-listen.js");
const { closeDb, getDb } = await import("../src/db.js");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = (fn: () => unknown) => { try { fn(); } catch (error) { return error instanceof BusError ? error.code : String(error); } return "none"; };
const pass = (name: string) => console.log(`PASS ${name}`);

try {
  register({ name: "sender" });
  register({ name: "worker" });
  register({ name: "other" });

  // 1. Each leased message gets its own receipt and lease start.
  for (const n of [1, 2, 3]) send({ from: "sender", to: "worker", content: `batch-${n}` });
  const batch = await inbox({ agent: "worker", claim_s: 1, limit: 3 });
  assert.equal(batch.length, 3);
  assert.equal(new Set(batch.map((m) => m.claim_token)).size, 3, "tokens must be distinct per message");
  for (const m of batch) {
    assert.match(m.claim_token ?? "", /^[0-9a-f-]{36}$/);
    assert.equal(typeof m.claimed_at, "number");
    assert(m.claim_deadline! > m.claimed_at!);
  }
  const plain = getDb().prepare("SELECT claim_token FROM messages WHERE id = ?").get(batch[0]!.id) as { claim_token: string };
  assert.equal(plain.claim_token, batch[0]!.claim_token);
  pass("per-message claim tokens and claimed_at");

  // 2. Token checks: wrong token and wrong claimer fail; no token keeps legacy behaviour; re-ack is a no-op.
  assert.equal(code(() => ack({ agent: "worker", message_id: batch[0]!.id, claim_token: "not-the-token" })), "CLAIM_RECEIPT_INVALID");
  assert.equal(code(() => ack({ agent: "other", message_id: batch[0]!.id, claim_token: batch[0]!.claim_token })), "INVALID_INPUT");
  assert.equal(code(() => ack({ agent: "worker", message_id: batch[0]!.id, claim_token: "" })), "INVALID_INPUT");
  const first = ack({ agent: "worker", message_id: batch[0]!.id, claim_token: batch[0]!.claim_token });
  assert.equal(first.status, "delivered");
  assert.equal(ack({ agent: "worker", message_id: batch[0]!.id, claim_token: batch[0]!.claim_token }).status, "delivered", "re-ack is idempotent");
  assert.equal(ack({ agent: "worker", message_id: batch[1]!.id }).status, "delivered", "token-less ack still works");
  pass("ack: wrong token/claimer rejected, token-less legacy ack, idempotent re-ack");

  // 3. Partial batch: only the unacknowledged third message returns after its lease expires.
  await sleep(1100);
  assert.equal(code(() => ack({ agent: "worker", message_id: batch[2]!.id, claim_token: batch[2]!.claim_token })), "CLAIM_EXPIRED");
  const redelivered = await inbox({ agent: "worker", claim_s: 30 });
  assert.deepEqual(redelivered.map((m) => m.id), [batch[2]!.id]);
  assert.notEqual(redelivered[0]!.claim_token, batch[2]!.claim_token, "a new lease gets a new receipt");
  assert.equal(code(() => ack({ agent: "worker", message_id: batch[2]!.id, claim_token: batch[2]!.claim_token })), "CLAIM_RECEIPT_INVALID", "stale receipt cannot ack the new lease");
  pass("limit 3, ack 2: only the third is redelivered, with a fresh receipt");

  // 4. inbox_status shows claim age and time left against server_now.
  const status = inboxStatus({ agent: "worker" });
  assert.equal(typeof status.server_now, "number");
  assert.equal(status.claims.length, 1);
  const claim = status.claims[0]!;
  assert.equal(claim.message_id, batch[2]!.id);
  assert(claim.claim_age_ms !== null && claim.claim_age_ms >= 0 && claim.claim_age_ms < 5000);
  assert(claim.claim_expires_in_ms > 20000 && claim.claim_expires_in_ms <= 30000);
  assert.match(describeClaim({ claimed_at: status.server_now - 12000, claim_deadline: status.server_now + 48000 }, status.server_now), /^claimed 12s ago, expires in 48s$/);
  assert.match(describeClaim({ claimed_at: null, claim_deadline: status.server_now - 1 }, status.server_now), /claim start unknown, expired/);
  ack({ agent: "worker", message_id: batch[2]!.id, claim_token: redelivered[0]!.claim_token });
  pass("inbox_status claims: claim_age_ms, claim_expires_in_ms, server_now; CLI wording");

  // 5. ack_and_wait acknowledges the previous message and leases the next without acknowledging it.
  send({ from: "sender", to: "worker", content: "step-a" });
  const a = await ackAndWait({ agent: "worker", request_id: "step-1", claim_s: 30 });
  assert.equal(a.completed, null);
  assert.equal(a.messages[0]!.content, "step-a");
  send({ from: "sender", to: "worker", content: "step-b" });
  const b = await ackAndWait({ agent: "worker", request_id: "step-2", claim_s: 30, ack: { message_id: a.messages[0]!.id, claim_token: a.messages[0]!.claim_token } });
  assert.equal(b.completed?.message_id, a.messages[0]!.id);
  assert.equal(typeof b.completed?.acknowledged_at, "number");
  assert.equal(b.messages[0]!.content, "step-b");
  const bRow = getDb().prepare("SELECT status, claimed_by FROM messages WHERE id = ?").get(b.messages[0]!.id) as { status: string; claimed_by: string };
  assert.deepEqual(bRow, { status: "pending", claimed_by: "worker" }, "the newly returned message stays claimed, not acknowledged");
  pass("ack_and_wait acks previous, claims next, never acks the new one");

  // 6. A retried request_id returns the same message and receipt; the repeated ack is a no-op.
  send({ from: "sender", to: "worker", content: "step-c" });
  const retry = await ackAndWait({ agent: "worker", request_id: "step-2", claim_s: 30, ack: { message_id: a.messages[0]!.id, claim_token: a.messages[0]!.claim_token } });
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.messages.map((m) => [m.id, m.claim_token]), b.messages.map((m) => [m.id, m.claim_token]));
  assert.equal(retry.completed?.message_id, a.messages[0]!.id);
  const pendingC = getDb().prepare("SELECT claimed_by FROM messages WHERE content = 'step-c'").get() as { claimed_by: string | null };
  assert.equal(pendingC.claimed_by, null, "a replay must not claim additional messages");
  pass("retry with same request_id replays the same message and token");

  // 7. After the replayed lease expires, the same request_id leases fresh work.
  const short = await ackAndWait({ agent: "worker", request_id: "step-3", claim_s: 1, ack: { message_id: b.messages[0]!.id, claim_token: b.messages[0]!.claim_token } });
  assert.equal(short.messages[0]!.content, "step-c");
  await sleep(1100);
  const fresh = await ackAndWait({ agent: "worker", request_id: "step-3", claim_s: 30 });
  assert.equal(fresh.replayed, false);
  assert.equal(fresh.messages[0]!.id, short.messages[0]!.id, "expired work is offered again");
  assert.notEqual(fresh.messages[0]!.claim_token, short.messages[0]!.claim_token);
  ack({ agent: "worker", message_id: fresh.messages[0]!.id, claim_token: fresh.messages[0]!.claim_token });
  pass("retry after lease expiry leases fresh with a new receipt");

  // 8. Waiting, validation, pausing and request-row pruning.
  const started = Date.now();
  const empty = await ackAndWait({ agent: "worker", request_id: "step-4", claim_s: 30, wait_s: 1 });
  assert.deepEqual(empty.messages, []); assert(Date.now() - started >= 900, "wait_s blocks for the next message");
  await assert.rejects(ackAndWait({ agent: "worker", request_id: "", claim_s: 30 }), /request_id/);
  await assert.rejects(ackAndWait({ agent: "worker", request_id: "x", claim_s: 0 }), /claim_s/);
  await assert.rejects(ackAndWait({ agent: "worker", request_id: "x", claim_s: 30, limit: 26 }), /limit/);
  send({ from: "sender", to: "worker", content: "while-paused" });
  setPaused("worker", true);
  assert.deepEqual((await ackAndWait({ agent: "worker", request_id: "step-5", claim_s: 30 })).messages, []);
  setPaused("worker", false);
  getDb().prepare("UPDATE inbox_requests SET created_at = 0 WHERE request_id = 'step-1'").run();
  await ackAndWait({ agent: "worker", request_id: "step-6", claim_s: 30 });
  assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM inbox_requests WHERE request_id = 'step-1'").get() as { n: number }).n, 0, "old request rows are pruned");
  pass("ack_and_wait wait_s, validation, paused agent and request pruning");

  // 9. Listener backoff: transient errors retry with capped jitter; bus errors stop the loop.
  assert.equal(reconnectDelayMs(0, () => 1), 1000);
  assert.equal(reconnectDelayMs(3, () => 0), 4000);
  assert.equal(reconnectDelayMs(50, () => 1), 30000, "capped at 30s");
  const waits: number[] = [], delivered: number[] = [];
  let calls = 0;
  const controller = new AbortController();
  await runLocalListener({
    receive: async () => {
      calls++;
      if (calls <= 2) throw new Error("database is locked");
      if (calls === 3) return [{ id: 7 }];
      controller.abort(); return [];
    },
    deliver: (m) => delivered.push(m.id),
    wait: async (ms) => { waits.push(ms); },
    random: () => 1,
    signal: controller.signal,
  });
  assert.deepEqual(waits, [1000, 2000]); assert.deepEqual(delivered, [7]);
  await assert.rejects(runLocalListener({ receive: async () => { throw new BusError("UNKNOWN_AGENT", "no such agent"); }, deliver: () => {}, wait: async () => {} }), /no such agent/);
  pass("listen: capped jittered backoff on transient errors, stops on bus errors");

  // 10. The real MCP server exposes ack_and_wait and token-checked ack.
  closeDb();
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: dir }).filter((e): e is [string, string] => typeof e[1] === "string"));
  const transport = new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env });
  const client = new Client({ name: "receipt-fixture", version: "1" });
  try {
    await client.connect(transport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
      return { isError: Boolean(response.isError), text: response.content[0]!.text };
    };
    const tools = (await client.listTools()).tools;
    assert(tools.some((t) => t.name === "ack_and_wait"));
    assert(tools.some((t) => t.name === "inbox") && tools.some((t) => t.name === "ack"), "separate inbox and ack remain");
    await call("send", { from: "sender", to: "worker", message: "via-mcp" });
    const got = JSON.parse((await call("ack_and_wait", { agent: "worker", request_id: "mcp-1", claim_s: 30 })).text);
    assert.equal(got.messages[0].content, "via-mcp"); assert(got.messages[0].claim_token);
    assert.equal((await call("ack", { agent: "worker", message_id: got.messages[0].id, claim_token: "wrong" })).isError, true);
    const done = JSON.parse((await call("ack_and_wait", { agent: "worker", request_id: "mcp-2", claim_s: 30,
      ack: { message_id: got.messages[0].id, claim_token: got.messages[0].claim_token } })).text);
    assert.equal(done.completed.message_id, got.messages[0].id);
  } finally {
    await client.close().catch(() => {});
  }
  pass("MCP: ack_and_wait tool, token-checked ack, separate inbox/ack tools");
  console.log("Inbox receipt tests passed.");
} finally {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
}
