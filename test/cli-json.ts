// log --json and watch --json emit parseable Message JSON and keep text output unchanged.
// Isolated temporary AGENT_BUS_DIR. Always kills spawned watch processes.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-cli-json-"));
const env = { ...process.env, AGENT_BUS_DIR: dir, HOME: dir, NO_COLOR: "1" };
const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const scope = ["--project", "jsonfix", "--area", "all", "--team", "all"];

function run(args: string[], expectOk = true) {
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args], {
    cwd: dir, env, encoding: "utf8", timeout: 15000,
  });
  assert.ifError(result.error);
  if (expectOk) assert.equal(result.status, 0, result.stderr || result.stdout);
  else assert.notEqual(result.status, 0, result.stdout);
  return result;
}

function start(args: string[]): { child: ChildProcess; stdout: () => string; stderr: () => string } {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args], {
    cwd: dir, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
  return { child, stdout: () => stdout, stderr: () => stderr };
}

async function waitFor(read: () => string, predicate: (text: string) => boolean, timeoutMs = 10000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = read();
    if (predicate(text)) return text;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for watch JSON\n${read()}`);
}

async function stop(child: ChildProcess): Promise<void> {
  child.kill();
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("close", () => resolve());
  });
}

function parseLines(text: string): unknown[] {
  return text.split(/\r?\n/).filter((line) => line.length > 0).map((line) => JSON.parse(line));
}

async function waitUntilWatchingJson(stdout: () => string): Promise<void> {
  const deadline = Date.now() + 10000;
  let n = 0;
  while (Date.now() < deadline) {
    const marker = `WATCH_READY_${n++}`;
    run(["send", "--from", "ann", "--to", "ben", "--project", "jsonfix", "--message", marker]);
    const seenUntil = Date.now() + 400;
    while (Date.now() < seenUntil) {
      if (stdout().includes(marker)) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw new Error(`watch --json did not start tailing\n${stdout()}`);
}

try {
  run(["register", "--name", "ann", "--project", "jsonfix", "--replace"]);
  run(["register", "--name", "ben", "--project", "jsonfix", "--replace"]);

  const empty = run(["log", ...scope, "--json"]);
  assert.equal(empty.stdout.trim(), "[]");
  assert.equal(empty.stderr, "");
  assert.deepEqual(JSON.parse(empty.stdout), []);

  const tricky = "line1\nline2 \"quotes\" 🚀 \u001b[31mred";
  run(["send", "--from", "ann", "--to", "ben", "--project", "jsonfix", "--message", "FIRST_JSON"]);
  run(["send", "--from", "ben", "--to", "ann", "--project", "jsonfix", "--message", tricky]);
  run(["send", "--from", "ann", "--to", "ann", "--project", "jsonfix", "--message", "SELF_JSON"]);

  const logged = run(["log", ...scope, "--json"]);
  assert.doesNotMatch(logged.stdout, /scoped:/);
  assert.doesNotMatch(logged.stdout, /\(no messages yet\)/);
  const rows = JSON.parse(logged.stdout) as Array<{ id: number; content: string; claim_token?: string }>;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.id), [...rows.map((row) => row.id)].sort((a, b) => a - b));
  assert.equal(rows[1]?.content, tricky);
  for (const row of rows) assert.equal(row.claim_token, undefined);

  const filtered = JSON.parse(run(["log", ...scope, "--agent", "ben", "--json"]).stdout) as Array<{ content: string }>;
  assert.deepEqual(filtered.map((row) => row.content), ["FIRST_JSON", tricky]);

  const text = run(["log", ...scope]).stdout;
  assert.match(text, /scoped: jsonfix/);
  assert.match(text, /FIRST_JSON/);
  assert.doesNotMatch(text, /^\s*\[/);

  const invalid = run(["log", ...scope, "--agent", "bad name", "--json"], false);
  assert.match(invalid.stderr, /error:/);
  assert.equal(invalid.stdout.trim(), "");

  const watch = start(["watch", ...scope, "--json", "--interval", "50"]);
  try {
    await waitUntilWatchingJson(watch.stdout);
    run(["send", "--from", "ann", "--to", "ben", "--project", "jsonfix", "--message", "WATCH_JSON"]);
    const out = await waitFor(watch.stdout, (value) => value.includes("WATCH_JSON"));
    assert.doesNotMatch(out, /agent-bus watch/);
    assert.doesNotMatch(out, /scoped:/);
    const messages = parseLines(out) as Array<{ content: string; claim_token?: string }>;
    const watched = messages.filter((message) => message.content === "WATCH_JSON");
    assert.equal(watched.length, 1);
    assert.equal(watched[0]?.claim_token, undefined);
  } finally {
    await stop(watch.child);
  }

  const piped = start(["watch", ...scope, "--json", "--interval", "50"]);
  try {
    await waitUntilWatchingJson(piped.stdout);
    run(["send", "--from", "ann", "--to", "ben", "--project", "jsonfix", "--message", "PIPE_JSON"]);
    await waitFor(piped.stdout, (value) => value.includes("PIPE_JSON"));
    piped.child.stdout?.destroy();
    run(["send", "--from", "ann", "--to", "ben", "--project", "jsonfix", "--message", "AFTER_PIPE_CLOSE"]);
    const exit = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 5000);
      piped.child.once("close", (code) => { clearTimeout(timer); resolve(code); });
    });
    assert.notEqual(exit, null, "watch --json should exit after the pipe closes");
    assert.equal(exit, 0, piped.stderr());
  } finally {
    if (piped.child.exitCode === null && piped.child.signalCode === null) await stop(piped.child);
  }

  console.log("PASS log and watch --json emit Message JSON");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
