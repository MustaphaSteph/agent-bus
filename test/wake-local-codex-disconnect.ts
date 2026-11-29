import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "agent-bus-codex-disconnect-"));
const previous = process.env.AGENT_BUS_DIR;
try {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const mock = join(bin, "codex.mjs");
  copyFileSync(new URL("./fixtures/codex-idle-host.mjs", import.meta.url), mock);
  chmodSync(mock, 0o700);
  symlinkSync(mock, join(bin, "codex"));
  symlinkSync(process.execPath, join(bin, "node"));

  for (const mode of ["disconnect", "stop", "rebind"] as const) {
    const cwd = join(root, mode), home = join(cwd, "home"), busDir = join(cwd, "bus");
    const scratch = join(cwd, "tmp"), control = join(cwd, "control");
    for (const path of [home, scratch, control]) mkdirSync(path, { recursive: true });
    process.env.AGENT_BUS_DIR = busDir;
    const bus = await import("../src/bus.js");
    const { getDb, closeDb } = await import("../src/db.js");
    try {
      const agent = "idle-receiver", thread = "fixture-thread";
      for (const name of [agent, "sender"]) bus.register({ name, project: "fixture" });
      const db = getDb(), wake = join(busDir, "wake");
      const presence = () => db.prepare("SELECT listening_until FROM agents WHERE name=?").pluck().get(agent) as number | null;
      const messages = () => db.prepare("SELECT count(*) FROM messages").pluck().get();
      assert.equal(presence(), null);
      const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "codex-listen",
        "--agent", agent, "--project", "fixture", "--thread", thread, "--cwd", cwd], {
        cwd, stdio: ["ignore", "ignore", "pipe"],
        env: { PATH: bin, HOME: home, CODEX_HOME: join(home, ".codex"), XDG_CONFIG_HOME: join(home, ".config"),
          TMPDIR: scratch, TSX_DISABLE_CACHE: "1", AGENT_BUS_DIR: busDir, AGENT_BUS_POLL_MS: "50",
          FIXTURE_CWD: cwd, FIXTURE_CONTROL: control, FIXTURE_THREAD: thread },
      });
      let stderr = "";
      child.stderr.on("data", chunk => { stderr += chunk; });
      const closed = once(child, "close");
      try {
        const deadline = Date.now() + 10000;
        while (!existsSync(join(control, "bound")) || (presence() ?? 0) <= Date.now()) {
          assert(child.exitCode === null && child.signalCode === null && Date.now() < deadline,
            "Listener failed to bind and enter a live SQLite inbox poll: " + stderr);
          await delay(20);
        }
        assert.equal(messages(), 0, "listener must be idle at shutdown");
        if (mode === "disconnect") writeFileSync(join(control, "exit-host"), "");
        else if (mode === "rebind") bus.register({ name: agent, project: "fixture", session_id: "replacement-session", replace: true });
        else assert(child.kill("SIGTERM"));

        // Bound exit independently of the 110s inbox timeout; never send a message to wake it.
        const timer = new AbortController();
        try {
          const [code, signal] = await Promise.race([closed, delay(4000, undefined, { signal: timer.signal })
            .then(() => { throw Error("Listener did not exit promptly after " + mode + ": " + stderr); })]);
          assert.equal(signal, null, stderr);
          assert.equal(code, mode === "stop" ? 0 : 1, stderr);
          if (mode === "disconnect") assert.match(stderr, /Codex App Server closed/);
          if (mode === "rebind") assert.match(stderr, /binding/i);
        } finally { timer.abort(); }
        assert.equal(presence(), null, "clear the live poll, not just let it expire");
        const message = bus.send({ from: "sender", to: agent, content: "Sent after listener exit" });
        assert.deepEqual(db.prepare("SELECT status,claimed_by,claim_deadline,delivered_at,replied_at FROM messages WHERE id=?").get(message.id),
          { status: "pending", claimed_by: null, claim_deadline: null, delivered_at: null, replied_at: null });
        assert.equal(messages(), 1, "no host reply");
        assert.equal(db.prepare("SELECT count(*) FROM wake_receipts").pluck().get(), 0);
        assert.deepEqual(readdirSync(wake), [], "no cursor, handled journal or stale listener locks");
        assert.deepEqual(readdirSync(home), [], "no user or client configuration written");
        console.log("PASS idle Local codex-listen " + mode + ": prompt exit, cleared presence, pending message and no checkpoint");
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await closed;
      }
    } finally { closeDb(); }
  }
} finally {
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
  rmSync(root, { recursive: true, force: true });
}
