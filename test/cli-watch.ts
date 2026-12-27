// watch and team-chat --watch tail new messages instead of replaying history.
// Isolated temporary AGENT_BUS_DIR. Spawns the CLI asynchronously and always kills it.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-cli-watch-"));
process.env.AGENT_BUS_DIR = dir;
const env = { ...process.env, AGENT_BUS_DIR: dir, HOME: dir, NO_COLOR: "1" };
const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const scope = ["--project", "watchfix", "--area", "all", "--team", "all"];

function run(...args: string[]) {
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args], {
    cwd: dir, env, encoding: "utf8", timeout: 15000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

function start(args: string[]): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args], {
    cwd: dir, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
  child.on("error", (error) => { stderr += error.message; });
  return {
    child,
    output: () => stdout + (stderr ? `\n${stderr}` : ""),
  };
}

async function waitFor(output: () => string, needle: string, timeoutMs = 10000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = output();
    if (text.includes(needle)) return text;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${JSON.stringify(needle)}\n${output()}`);
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

async function withWatch(args: string[], ready: string, body: (output: () => string) => Promise<void>): Promise<void> {
  const watch = start(args);
  try {
    await waitFor(watch.output, ready);
    await body(watch.output);
  } finally {
    watch.child.kill();
    await new Promise<void>((resolve) => {
      if (watch.child.exitCode !== null || watch.child.signalCode !== null) resolve();
      else watch.child.once("close", () => resolve());
    });
  }
}

try {
  run("register", "--name", "alice", "--project", "watchfix", "--replace");
  run("register", "--name", "bob", "--project", "watchfix", "--replace");
  run("register", "--name", "cara", "--project", "otherproj", "--replace");
  run("register", "--name", "dana", "--project", "watchfix", "--team", "red", "--replace");
  run("register", "--name", "erin", "--project", "watchfix", "--team", "red", "--replace");

  run("send", "--from", "alice", "--to", "bob", "--project", "watchfix", "--message", "OLD_HISTORY_SENTINEL");

  await withWatch(["watch", ...scope, "--interval", "50"], "agent-bus watch", async (output) => {
    run("send", "--from", "alice", "--to", "bob", "--project", "watchfix", "--message", "NEW_AFTER_START");
    const text = await waitFor(output, "NEW_AFTER_START");
    assert.equal(countOccurrences(text, "OLD_HISTORY_SENTINEL"), 0, text);
    assert.equal(countOccurrences(text, "NEW_AFTER_START"), 1, text);
  });

  const emptyDir = mkdtempSync(join(tmpdir(), "agent-bus-cli-watch-empty-"));
  const emptyEnv = { ...env, AGENT_BUS_DIR: emptyDir, HOME: emptyDir };
  const empty = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "watch", ...scope, "--interval", "50"], {
    cwd: emptyDir, env: emptyEnv, stdio: ["ignore", "pipe", "pipe"],
  });
  let emptyOut = "";
  empty.stdout?.on("data", (chunk) => { emptyOut += chunk.toString(); });
  empty.stderr?.on("data", (chunk) => { emptyOut += chunk.toString(); });
  try {
    await waitFor(() => emptyOut, "agent-bus watch");
    const registered = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "register", "--name", "alice", "--project", "watchfix", "--replace"], {
      cwd: emptyDir, env: emptyEnv, encoding: "utf8", timeout: 15000,
    });
    assert.equal(registered.status, 0, registered.stderr);
    const registeredBob = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "register", "--name", "bob", "--project", "watchfix", "--replace"], {
      cwd: emptyDir, env: emptyEnv, encoding: "utf8", timeout: 15000,
    });
    assert.equal(registeredBob.status, 0, registeredBob.stderr);
    const sent = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "send", "--from", "alice", "--to", "bob", "--project", "watchfix", "--message", "FIRST_MESSAGE"], {
      cwd: emptyDir, env: emptyEnv, encoding: "utf8", timeout: 15000,
    });
    assert.equal(sent.status, 0, sent.stderr);
    const text = await waitFor(() => emptyOut, "FIRST_MESSAGE");
    assert.equal(countOccurrences(text, "FIRST_MESSAGE"), 1, text);
  } finally {
    empty.kill();
    await new Promise<void>((resolve) => {
      if (empty.exitCode !== null || empty.signalCode !== null) resolve();
      else empty.once("close", () => resolve());
    });
    rmSync(emptyDir, { recursive: true, force: true });
  }

  await withWatch(["watch", ...scope, "--interval", "50"], "agent-bus watch", async (output) => {
    run("send", "--from", "cara", "--to", "cara", "--project", "otherproj", "--message", "OTHER_PROJECT_HIDDEN");
    run("send", "--from", "alice", "--to", "bob", "--project", "watchfix", "--message", "SCOPED_VISIBLE");
    const text = await waitFor(output, "SCOPED_VISIBLE");
    assert.equal(countOccurrences(text, "OTHER_PROJECT_HIDDEN"), 0, text);
  });

  await withWatch(["watch", "--global", "--interval", "50"], "agent-bus watch", async (output) => {
    run("send", "--from", "cara", "--to", "cara", "--project", "otherproj", "--message", "OTHER_PROJECT_GLOBAL");
    const text = await waitFor(output, "OTHER_PROJECT_GLOBAL");
    assert.equal(countOccurrences(text, "OTHER_PROJECT_GLOBAL"), 1, text);
  });

  const bus = await import("../src/bus.js");
  bus.register({ name: "dana", project: "watchfix", team: "red", replace: true });
  bus.register({ name: "erin", project: "watchfix", team: "red", replace: true });
  const snapshotBase = bus.send({
    from: "dana", to: "erin", project: "watchfix", team: "red", content: "CURSOR_BASE",
  });
  const cursor = bus.recentMessages({
    limit: 1, project: "watchfix", team: "red",
  }).at(-1)!.id;
  assert.equal(cursor, snapshotBase.id);
  const afterCursor = bus.send({
    from: "dana", to: "erin", project: "watchfix", team: "red", content: "AFTER_CURSOR",
  });
  const capped = bus.recentMessages({
    limit: 10, project: "watchfix", team: "red", until_id: cursor,
  });
  assert.deepEqual(capped.map((message) => message.content), ["CURSOR_BASE"]);
  assert.equal(capped.some((message) => message.id === afterCursor.id), false);
  assert.equal(
    bus.messagesSince(cursor, 10, "watchfix", undefined, "red").some((message) => message.content === "AFTER_CURSOR"),
    true,
  );

  run("send", "--from", "dana", "--to", "erin", "--project", "watchfix", "--team", "red", "--message", "TEAM_OLD_SNAPSHOT");
  await withWatch(
    ["team-chat", "--team", "red", "--project", "watchfix", "--area", "all", "--watch", "--interval", "50"],
    "watching team chat",
    async (output) => {
      const before = output();
      assert.match(before, /TEAM_OLD_SNAPSHOT/);
      run("send", "--from", "dana", "--to", "erin", "--project", "watchfix", "--team", "red", "--message", "TEAM_NEW_AFTER_WATCH");
      const text = await waitFor(output, "TEAM_NEW_AFTER_WATCH");
      const watchingAt = text.indexOf("watching team chat");
      assert.notEqual(watchingAt, -1, text);
      const after = text.slice(watchingAt);
      assert.equal(countOccurrences(after, "TEAM_OLD_SNAPSHOT"), 0, text);
      assert.equal(countOccurrences(text, "TEAM_NEW_AFTER_WATCH"), 1, text);
    },
  );

  console.log("PASS watch tails new messages without replaying history");
} finally {
  const { closeDb } = await import("../src/db.js");
  closeDb();
  rmSync(dir, { recursive: true, force: true });
}
