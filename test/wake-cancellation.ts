import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CodexWake, CodexTurnFailure, type CodexExecutionState } from "../src/cli/wake/codex.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-cancel-"));
// No bus, account, real host, or project settings are accessed by these fixtures.
const expected: Record<string, CodexExecutionState> = {
  "confirmed-before-result": "interrupted", "confirmed-after-result": "interrupted",
  "confirmed-lost-result": "interrupted", "accepted-only": "unknown", "unrelated": "unknown",
  "disconnect": "unknown", "lost-start": "unknown", "completed-race": "terminal",
};
try {
  for (const [mode, state] of Object.entries(expected)) {
    const log = join(dir, mode + ".log");
    const host = new CodexWake({ thread: "owned-thread", cwd: dir, sandbox: "read-only",
      executable: process.execPath, args: [new URL("./fixtures/codex-cancellation.mjs", import.meta.url).pathname, mode, log] });
    try {
      await host.start();
      const abort = new AbortController();
      const message = { id: 1, claim_token: "disposable", claim_deadline: Date.now() + 300000 };
      const result = host.handle(message, abort.signal).then(
        () => { throw new Error("Canceled delivery must not return a reply"); },
        error => error as unknown,
      );
      const deadline = Date.now() + 5000;
      while (!existsSync(log) || !readFileSync(log, "utf8").includes("turn/start")) {
        assert(Date.now() < deadline, "fixture did not start"); await delay(5);
      }
      // A second delivery must not replace the first one's callbacks or interrupt it.
      await assert.rejects(host.handle({ ...message, id: 2 }, new AbortController().signal), /active delivery/);
      if (mode !== "lost-start") await delay(30);
      const start = Date.now(); abort.abort();
      const error = await result;
      assert(error instanceof CodexTurnFailure);
      assert.equal(error.executionState, state, mode);
      assert.match(error.message, /Delivery remains pending; inspect side effects/);
      assert(Date.now() - start < 4000, "cancellation must be bounded even with a lost response");
      const calls = readFileSync(log, "utf8").trim().split("\n");
      assert.equal(calls.filter(v => v === "turn/start").length, 1);
      assert.equal(calls.filter(v => v === "turn/interrupt").length, mode === "lost-start" ? 0 : 1);
      await assert.rejects(host.handle(message, new AbortController().signal), /unavailable/);
      console.log("PASS Codex cancellation: " + mode + " -> " + state);
    } finally { await host.close(); }
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log("8 fake-host cancellation scenarios passed");
