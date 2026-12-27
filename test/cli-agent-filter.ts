// log --agent and watch --agent keep only messages sent or received by that name.
// Isolated temporary AGENT_BUS_DIR. Always kills spawned watch processes.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-cli-agent-"));
const env = { ...process.env, AGENT_BUS_DIR: dir, HOME: dir, NO_COLOR: "1" };
const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));

function run(args: string[], expectOk = true) {
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args], {
    cwd: dir, env, encoding: "utf8", timeout: 15000,
  });
  assert.ifError(result.error);
  if (expectOk) assert.equal(result.status, 0, result.stderr || result.stdout);
  else assert.notEqual(result.status, 0, result.stdout);
  return result;
}

function start(args: string[]): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args], {
    cwd: dir, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout?.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr?.on("data", (chunk) => { stdout += chunk.toString(); });
  return { child, output: () => stdout };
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

async function stop(child: ChildProcess): Promise<void> {
  child.kill();
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("close", () => resolve());
  });
}

try {
  for (const name of ["ann", "ben", "cal", "dee"]) {
    run(["register", "--name", name, "--project", "alpha", "--team", "red", "--replace"]);
  }
  run(["register", "--name", "eve", "--project", "beta", "--team", "blue", "--replace"]);

  run(["send", "--from", "ann", "--to", "ben", "--project", "alpha", "--team", "red", "--message", "ANN_TO_BEN"]);
  run(["send", "--from", "ben", "--to", "ann", "--project", "alpha", "--team", "red", "--message", "BEN_TO_ANN"]);
  run(["send", "--from", "cal", "--to", "dee", "--project", "alpha", "--team", "red", "--message", "UNRELATED_CAL_DEE"]);
  run(["send", "--from", "eve", "--to", "eve", "--project", "beta", "--team", "blue", "--message", "OTHER_PROJECT"]);

  const sender = run(["log", "--project", "alpha", "--area", "all", "--team", "all", "--agent", "ann"]).stdout;
  assert.match(sender, /ANN_TO_BEN/);
  assert.match(sender, /BEN_TO_ANN/);
  assert.doesNotMatch(sender, /UNRELATED_CAL_DEE/);

  for (let i = 0; i < 12; i++) {
    run(["send", "--from", "cal", "--to", "dee", "--project", "alpha", "--team", "red", "--message", `NOISE_${i}`]);
  }
  run(["send", "--from", "ann", "--to", "ben", "--project", "alpha", "--team", "red", "--message", "ANN_OLDER_KEEP"]);
  for (let i = 0; i < 12; i++) {
    run(["send", "--from", "cal", "--to", "dee", "--project", "alpha", "--team", "red", "--message", `LATER_NOISE_${i}`]);
  }
  const limited = run(["log", "-n", "2", "--project", "alpha", "--area", "all", "--team", "all", "--agent", "ann"]).stdout;
  assert.match(limited, /BEN_TO_ANN/);
  assert.match(limited, /ANN_OLDER_KEEP/);
  assert.doesNotMatch(limited, /NOISE_/);
  assert.doesNotMatch(limited, /LATER_NOISE_/);

  const combined = run(["log", "--project", "alpha", "--area", "all", "--team", "red", "--agent", "ann"]).stdout;
  assert.match(combined, /ANN_TO_BEN/);
  assert.doesNotMatch(combined, /OTHER_PROJECT/);
  assert.doesNotMatch(combined, /UNRELATED_CAL_DEE/);

  const unknown = run(["log", "--project", "alpha", "--area", "all", "--team", "all", "--agent", "nobody"]);
  assert.match(unknown.stdout, /\(no messages yet\)/);

  const invalid = run(["log", "--project", "alpha", "--agent", "bad name"], false);
  assert.match(invalid.stderr, /error:/);
  const empty = run(["log", "--project", "alpha", "--agent", ""], false);
  assert.match(empty.stderr, /error:/);
  const watchInvalid = run(["watch", "--project", "alpha", "--agent", "bad name"], false);
  assert.match(watchInvalid.stderr, /error:/);

  const cased = run(["log", "--project", "alpha", "--area", "all", "--team", "all", "--agent", "Ann"]);
  assert.match(cased.stdout, /\(no messages yet\)/);

  const watch = start(["watch", "--project", "alpha", "--area", "all", "--team", "all", "--agent", "ann", "--interval", "50"]);
  try {
    await waitFor(watch.output, "agent-bus watch");
    run(["send", "--from", "cal", "--to", "dee", "--project", "alpha", "--team", "red", "--message", "WATCH_UNRELATED"]);
    run(["send", "--from", "ben", "--to", "ann", "--project", "alpha", "--team", "red", "--message", "WATCH_MATCH"]);
    const text = await waitFor(watch.output, "WATCH_MATCH");
    assert.doesNotMatch(text, /WATCH_UNRELATED/);
    assert.equal(text.split("WATCH_MATCH").length - 1, 1, text);
  } finally {
    await stop(watch.child);
  }

  console.log("PASS log and watch --agent filter sender or recipient");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
