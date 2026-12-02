// Cloud client: native wake bridges against a simulated Cloud server (no network, temporary HOME and AGENT_BUS_DIR).
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexWake } from "../src/cli/wake/codex.js";
import { cloudWakeContext } from "../src/cli/cloud-listen.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

let count = 0;
async function test(name: string, run: () => Promise<void>) { await run(); console.log("PASS " + name); count++; }
const cwd = mkdtempSync(join(tmpdir(), "agent-bus-wake-test-"));
const scope = { project: "project", team: "team", area: "area" };
const clean = { status: "task", authority: "context_only", workspace: "demo", as_of: 123, scope,
  execution: { latest_attempt_id: 17, state: "needs_reconciliation", has_queued_work: false, transfer_check_required: false },
  task: { id: 42, title_preview: "Investigate", state: "working", recipient_role: "holder", lookup: { task_id: 42 } },
  blocked_by_owner_question: true, questions_omitted: true, questions: [{ ...scope, repo_id: "repo", question_id: 8 }] };
const secret = { claim_token: "PRIVATE_RECEIPT", api_key: "PRIVATE_KEY" };
const work = { intent: "review_request", action_required: true, summary: "Please review", requested_action: "Check https://example.invalid/private", outcome: "passed",
  test_scope: "PRIVATE_TEST_SCOPE", evidence: [{ kind: "run", label: "PRIVATE_LABEL", ref: "https://example.invalid/run" }], environment: "PRIVATE_ENV" };
const expectedWork = { intent: work.intent, action_required: true, summary: work.summary, requested_action: "Check [link]", outcome: "passed", production_touched: "unknown" };
const noisy = { ...clean, ...secret, wake_receipt_version: 1, wake_handled: true, scope: { ...scope, ...secret },
  execution: { ...clean.execution, lease_token:"PRIVATE_LEASE", summary:"PRIVATE_SUMMARY", session_id:"PRIVATE_SESSION" },
  task: { ...clean.task, ...secret, lookup: { task_id: 42, ...secret } }, questions: [{ ...clean.questions[0], ...secret }] };
const delivery = { id: 1, ...secret, claim_deadline: Date.now() + 300000, wake_context: noisy, wake_receipt_version: 1,
  content: "Review the task", from_agent: "sender", thread_id: "thread", work };
async function fixture(dir: string, rows: unknown[], ...flags: string[]) {
  writeFileSync(join(dir, "deliveries.json"), JSON.stringify(rows));
  const client = new Client({ name: "simulated-claude", version: "1" });
  const notices: string[] = [];
  client.setNotificationHandler(z.object({ method: z.literal("notifications/claude/channel"), params: z.object({ content: z.string() }) }),
    async notice => { notices.push(notice.params.content); });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: ["--import", "tsx", new URL("./fixtures/cloud-wake-channel.mjs", import.meta.url).pathname, ...flags],
    env: { PATH: process.env.PATH!, HOME: dir, AGENT_BUS_DIR: dir, AGENT_BUS_CLOUD_TOKEN: "disposable-fixture" }, stderr: "pipe" });
  transport.stderr?.resume();
  await client.connect(transport);
  return { client, notices, calls: () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n"),
    writes: () => readFileSync(join(dir, "writes.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)),
    complete: (id: number) => client.callTool({ name: "channel_complete", arguments: { message_id: id, reply: "Handled" } }),
    wait: async (count: number) => { const end = Date.now() + 5000; while (notices.length < count) { assert(Date.now() < end, "missing notification"); await delay(10); } },
  };
}
try {
  await test("Cloud packet allowlist, exact lookups, statuses and UTF-16 JSON boundary", async () => {
    const safe = (raw: unknown) => cloudWakeContext(raw, "demo");
    assert.deepEqual(safe(noisy), clean);
    for (const bad of [undefined, {}, [], { ...clean, authority: "approval" }, { ...clean, workspace: "elsewhere" },
      { ...clean, questions: [{ ...clean.questions[0], area: "elsewhere" }] }, { ...clean, task: { ...clean.task, lookup: { task_id: 43 } } },
      { ...clean, questions: Array(4).fill(clean.questions[0]) }, { ...clean, task: { ...clean.task, title_preview: secret } }]) {
      assert.equal(safe(bad), undefined);
    }
    assert.equal(cloudWakeContext(noisy, undefined), undefined, "Local must not forward Cloud context");
    for (const status of ["scope_too_large", "context_too_large"]) {
      assert.deepEqual(safe({ ...noisy, status }), { workspace: "demo", status, authority: "context_only" });
    }
    const none = { status: "no_linked_task", authority: "context_only", as_of: 0, scope: { ...scope, project: "p" } };
    const remaining = 4096 - JSON.stringify(none).length;
    none.scope.project += String.fromCodePoint(0x1f600).repeat(Math.floor(remaining / 2)) + "p".repeat(remaining % 2);
    assert.equal(JSON.stringify(safe(none)).length, 4096);
    none.scope.project += "p"; assert.equal(safe(none), undefined);
  });
  await test("simulated Codex turn/start receives only the scoped packet; missing context adds nothing", async () => {
    const host = new CodexWake({ thread: "test-thread", cwd, sandbox: "read-only", cloudWorkspace: "demo", executable: process.execPath,
      args: [new URL("./fixtures/codex-wake.mjs", import.meta.url).pathname, "echo-prompt"] });
    try {
      await host.start();
      for (const context of [noisy, undefined]) {
        const prompt = await host.handle({ ...delivery, wake_context: context, work: context ? work : { ...work, requested_action: secret } }, AbortSignal.timeout(5000));
        const packet = JSON.parse(prompt.split("\n").at(-1)!);
        assert.deepEqual(packet.wake_context, context ? clean : undefined);
        assert.deepEqual(packet.work_preview, context ? expectedWork : undefined);
        if (context) assert.match(prompt, /get_message/);
        assert.doesNotMatch(prompt, /example\.invalid|evidence":/);
        if (context) { assert.match(prompt, /get_task/); assert.match(prompt, /question_get/); assert.match(prompt, /not authorization/); }
        assert.doesNotMatch(prompt, /PRIVATE_|claim_token|api_key|claim_deadline|wake_receipt_version|wake_handled/);
        assert.equal(packet.id, 1); assert.match(prompt, /Do not poll or acknowledge/);
      }
    } finally { await host.close(); }
  });
  await test("Cloud native Claude command, stdio notification, legacy delivery and explicit completion", async () => {
    const { client, notices, calls, wait, complete } = await fixture(cwd, [delivery, { ...delivery, id: 2, wake_context: undefined, wake_receipt_version: undefined, wake_handled: true }]);
    try {
      await wait(1);
      assert.match(client.getInstructions()!, /question_get/); assert.match(client.getInstructions()!, /not authorization/);
      assert.deepEqual(JSON.parse(notices[0]!).wake_context, clean); assert.doesNotMatch(notices.join(""), /PRIVATE_|claim_token|api_key|claim_deadline|wake_handled|wake_receipt_version/);
      assert.deepEqual(JSON.parse(notices[0]!).work_preview, expectedWork);
      assert(!notices[0]!.includes("example.invalid")); assert.match(client.getInstructions()!, /get_message/);
      assert.deepEqual(calls(), ["cloud_workspace", "inbox"]);
      assert(!(await complete(1)).isError);
      await wait(2); assert(!("wake_context" in JSON.parse(notices[1]!)));
    } finally { await client.close(); }
    assert.deepEqual(calls(), ["cloud_workspace", "inbox", "reply", "ack", "inbox"]);
  });
  await test("lost fenced reply response: restart acks a proven replay with fresh receipt; old protocol cannot skip", async () => {
    const dir = mkdtempSync(join(cwd, "restart-"));
    const first = await fixture(dir, [delivery], "--lose-reply");
    try {
      await first.wait(1); assert.equal((await first.complete(1)).isError, true);
      assert.deepEqual(first.calls(), ["cloud_workspace", "inbox", "reply"]);
      assert.deepEqual(first.writes(), [{ tool: "reply", input: { from: "fixture", message_id: 1, message: "Handled", claim_token: secret.claim_token, idempotency_key: "wake:fixture:1" } }]);
    } finally { await first.client.close(); }
    assert(!readdirSync(join(dir, "wake")).some(path => path.endsWith(".json")), "no local completion checkpoint");
    const replay = { ...delivery, claim_token: "renewed-lease", wake_handled: true };
    const second = await fixture(dir, [replay, { ...replay, id: 2, wake_receipt_version: "1" }, { ...replay, id: 3, wake_handled: "true" }]);
    try {
      await second.wait(1); assert.deepEqual(second.notices.map(raw => JSON.parse(raw).message_id), [2]);
      assert.deepEqual(second.writes().slice(1), [{ tool: "ack", input: { agent: "fixture", message_id: 1, claim_token: "renewed-lease" } }]);
      assert(!(await second.complete(2)).isError); await second.wait(2);
      assert.deepEqual(second.writes()[2], { tool: "reply", input: { from: "fixture", message_id: 2, message: "Handled", idempotency_key: "wake:fixture:2" } });
      assert.deepEqual(second.notices.map(raw => JSON.parse(raw).message_id), [2, 3]);
      assert.doesNotMatch(second.notices.join(""), /wake_receipt_version|wake_handled|renewed-lease/);
    } finally { await second.client.close(); }
  });
  for (const mode of ["--legacy", "--string-version"]) {
    await test("strict Cloud handshake " + mode + ": legacy polls and replies; no unsolicited context or replay skip", async () => {
      const bridge = await fixture(mkdtempSync(join(cwd, "legacy-")), [
        { ...delivery, wake_handled: true }, { ...delivery, id: 2 },
      ], mode);
      try {
        await bridge.wait(1);
        assert.equal(JSON.parse(bridge.notices[0]!).message_id, 1); assert(!("wake_context" in JSON.parse(bridge.notices[0]!)));
        assert.deepEqual(bridge.calls(), ["cloud_workspace", "inbox"]);
        assert(!(await bridge.complete(1)).isError); await bridge.wait(2);
        assert.deepEqual(bridge.calls(), ["cloud_workspace", "inbox", "reply", "ack", "inbox"]);
      } finally { await bridge.client.close(); }
    });
  }
} finally { rmSync(cwd, { recursive: true, force: true }); }
console.log(`${count} Cloud client wake scenarios passed`);
