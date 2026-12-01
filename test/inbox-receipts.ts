// Per-message claim receipts, token-checked ack, ack_and_wait retries, claim ages and
// the local listener backoff. Isolated: a temporary AGENT_BUS_DIR, never the real bus.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-receipts-"));
process.env.AGENT_BUS_DIR = dir;

const { ack, ackAndWait, inbox, inboxStatus, register, send, setPaused, wakeAck, wakeInbox, wakeReply } = await import("../src/bus.js");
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

  // 8b. Overlapping calls with one request_id share a result, and nothing is claimed for nobody.
  getDb().exec("UPDATE messages SET status='delivered', claim_token=NULL, claim_deadline=NULL, claimed_by=NULL WHERE to_agent='worker'");
  const overlapped = [ackAndWait({ agent: "worker", request_id: "overlap", claim_s: 60, wait_s: 5 }), ackAndWait({ agent: "worker", request_id: "overlap", claim_s: 60, wait_s: 5 })];
  send({ from: "sender", to: "worker", content: "overlap-a" }); send({ from: "sender", to: "worker", content: "overlap-b" });
  const shared = await Promise.all(overlapped);
  assert.equal(shared[1]!.messages.length, 1, "the newest call gets the lease");
  for (const m of shared[0]!.messages) assert.equal(m.claim_token, shared[1]!.messages[0]!.claim_token, "an older call never holds a different lease");
  assert.equal(inboxStatus({ agent: "worker" }).claims.length, 1, "the second message stays available");
  const third = await ackAndWait({ agent: "worker", request_id: "overlap", claim_s: 60 });
  assert.equal(third.replayed, true); assert.equal(third.messages[0]!.claim_token, shared[1]!.messages[0]!.claim_token, "a later retry still finds it");
  const zombie = ackAndWait({ agent: "worker", request_id: "zombie", claim_s: 60, wait_s: 3, thread_id: "t_zombie" });
  send({ from: "sender", to: "worker", content: "zombie-a", thread_id: "t_zombie" });
  const took = await ackAndWait({ agent: "worker", request_id: "zombie", claim_s: 60, thread_id: "t_zombie" });
  ack({ agent: "worker", message_id: took.messages[0]!.id, claim_token: took.messages[0]!.claim_token });
  send({ from: "sender", to: "worker", content: "zombie-b", thread_id: "t_zombie" });
  assert.deepEqual((await zombie).messages, [], "an abandoned wait stops once its request was finished elsewhere");
  const old = ackAndWait({ agent: "worker", request_id: "replaced", claim_s: 60, wait_s: 2, thread_id: "t_replaced" });
  assert.deepEqual((await ackAndWait({ agent: "worker", request_id: "replaced", claim_s: 60, thread_id: "t_replaced" })).messages, []);
  send({ from: "sender", to: "worker", content: "after-replaced", thread_id: "t_replaced" });
  assert.deepEqual((await old).messages, [], "an older wait never claims after a retry returned empty");
  assert.equal((await inbox({ agent: "worker", thread_id: "t_replaced", claim_s: 30 })).length, 1);
  const abort = new AbortController();
  const aborted = ackAndWait({ agent: "worker", request_id: "aborted", claim_s: 60, wait_s: 5, thread_id: "t_abort" }, abort.signal);
  abort.abort(); await assert.rejects(aborted);
  send({ from: "sender", to: "worker", content: "after-abort", thread_id: "t_abort" });
  await sleep(1100);
  assert.equal((await inbox({ agent: "worker", thread_id: "t_abort", claim_s: 30 })).length, 1, "a cancelled wait claims nothing");
  const idleRows = getDb().prepare("SELECT COUNT(*) AS n FROM inbox_requests").get() as { n: number };
  await ackAndWait({ agent: "other", request_id: "idle", claim_s: 30, wait_s: 1 });
  assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM inbox_requests").get() as { n: number }).n, idleRows.n, "an empty wait records nothing");
  pass("overlapping, abandoned and cancelled waits never strand or duplicate a lease");

  // 8c. A retry only ever returns the leases it was issued.
  send({ from: "sender", to: "worker", content: "foreign", thread_id: "t_foreign" });
  const mine = await ackAndWait({ agent: "worker", request_id: "foreign", claim_s: 1, thread_id: "t_foreign" });
  await sleep(1100);
  const theirs = (await inbox({ agent: "worker", claim_s: 60, thread_id: "t_foreign" }))[0]!;
  assert.equal(theirs.id, mine.messages[0]!.id);
  const stale = await ackAndWait({ agent: "worker", request_id: "foreign", claim_s: 30, thread_id: "t_foreign" });
  assert.deepEqual(stale.messages, [], "another lease's receipt is never replayed");
  assert.equal(code(() => ack({ agent: "worker", message_id: theirs.id, claim_token: mine.messages[0]!.claim_token })), "CLAIM_RECEIPT_INVALID");
  ack({ agent: "worker", message_id: theirs.id, claim_token: theirs.claim_token });
  send({ from: "sender", to: "worker", content: "filters", thread_id: "t_filters" });
  const filtered = await ackAndWait({ agent: "worker", request_id: "filters", claim_s: 60, thread_id: "t_filters" });
  await assert.rejects(ackAndWait({ agent: "worker", request_id: "filters", claim_s: 60, thread_id: "t_other" }), /different filters/);
  setPaused("worker", true);
  assert.deepEqual((await ackAndWait({ agent: "worker", request_id: "filters", claim_s: 60, thread_id: "t_filters" })).messages, [], "a paused agent receives nothing, including replays");
  setPaused("worker", false);
  // A 0.43.0 process re-leases by changing only the deadline and holder.
  getDb().prepare("UPDATE messages SET claim_deadline = ?, claimed_by = 'worker' WHERE id = ?").run(Date.now() + 90000, filtered.messages[0]!.id);
  assert.equal(code(() => ack({ agent: "worker", message_id: filtered.messages[0]!.id, claim_token: filtered.messages[0]!.claim_token })), "CLAIM_RECEIPT_INVALID", "an older release's re-lease revokes the earlier receipt");
  assert.deepEqual((await ackAndWait({ agent: "worker", request_id: "filters", claim_s: 60, thread_id: "t_filters" })).messages, []);
  pass("replay is bound to issued receipts, filters, pause state and older-release re-leases");

  // 8d. Native wake uses the message's own receipt, so an old wake receipt cannot finish a newer lease.
  register({ name: "waker", project: "p", session_id: "wake-session" }); register({ name: "wake-sender", project: "p" });
  send({ from: "wake-sender", to: "waker", content: "wake-one" });
  const woken = (await wakeInbox({ agent: "waker", wait_s: 0 }, new AbortController().signal)).messages[0]!;
  assert.equal((getDb().prepare("SELECT claim_token FROM messages WHERE id = ?").get(woken.id) as { claim_token: string }).claim_token, woken.claim_token);
  getDb().prepare("UPDATE messages SET claim_deadline = 1, claim_token = 'lapsed' WHERE id = ?").run(woken.id);
  const releasedTo = (await inbox({ agent: "waker", claim_s: 60 }))[0]!;
  assert.equal(releasedTo.id, woken.id);
  assert.throws(() => wakeReply({ agent: "waker", message_id: woken.id, claim_token: woken.claim_token!, message: "late" }), /lease expired/);
  ack({ agent: "waker", message_id: woken.id, claim_token: releasedTo.claim_token });
  send({ from: "wake-sender", to: "waker", content: "wake-two" });
  const again = (await wakeInbox({ agent: "waker", wait_s: 0 }, new AbortController().signal)).messages[0]!;
  wakeReply({ agent: "waker", message_id: again.id, claim_token: again.claim_token!, message: "done" });
  assert.equal(wakeAck({ agent: "waker", message_id: again.id, claim_token: again.claim_token! }).status, "delivered");
  pass("native wake and inbox share one receipt per lease");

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
  const tried: number[] = []; const batchStop = new AbortController(); let once = false;
  await runLocalListener({ receive: async () => { if (once) { batchStop.abort(); return []; } once = true; return [{ id: 1 }, { id: 2 }, { id: 3 }]; },
    deliver: (m) => { tried.push(m.id); if (m.id === 1) throw new Error("database is locked"); }, wait: async () => {}, signal: batchStop.signal });
  assert.deepEqual(tried, [1, 2, 3], "one failed message does not strand the rest of the batch");
  pass("listen: capped jittered backoff on transient errors, stops on bus errors");

  getDb().exec("UPDATE messages SET status='delivered', claim_token=NULL, claim_deadline=NULL, claimed_by=NULL WHERE to_agent='worker'");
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
