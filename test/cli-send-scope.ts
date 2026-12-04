// `agent-bus send` without scope flags reaches the recipient's own project/team, and a mismatched
// explicit scope prints a warning instead of waiting unseen. Isolated temporary AGENT_BUS_DIR.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-send-scope-"));
const elsewhere = mkdtempSync(join(tmpdir(), "agent-bus-other-folder-"));
const env = { ...process.env, AGENT_BUS_DIR: dir };
const cli = [resolve("node_modules/.bin/tsx"), resolve("src/cli/index.ts")];
const run = (...args: string[]) => spawnSync(cli[0]!, [cli[1]!, ...args], { cwd: elsewhere, env, encoding: "utf8" });
try {
  assert.equal(run("register", "--name", "listener", "--project", "demo", "--team", "demo").status, 0);
  const plain = run("send", "--from", "owner", "--to", "listener", "--message", "from another folder");
  assert.equal(plain.status, 0, plain.stderr); assert(!plain.stderr.includes("warning"), plain.stderr);
  const mismatch = run("send", "--from", "owner", "--to", "listener", "--project", "other", "--message", "explicit other project");
  assert.equal(mismatch.status, 0); assert.match(mismatch.stderr, /listener is in project demo, team demo; this message is in project other/);
  assert.match(mismatch.stderr, /Re-send with --project demo --team demo/);
  const unscoped = run("register", "--name", "loose", "--project", "all");
  assert.equal(unscoped.status, 0, unscoped.stderr);
  assert(!run("send", "--from", "owner", "--to", "loose", "--message", "no scope to match").stderr.includes("warning"));
  const rows = execFileSync("sqlite3", [join(dir, "bus.db"), "SELECT to_agent||'|'||coalesce(project,'-')||'|'||coalesce(team,'-') FROM messages ORDER BY id"], { encoding: "utf8" }).trim().split("\n");
  assert.equal(rows[0], "listener|demo|demo", "the recipient's scope is used when none is given");
  assert.equal(rows[1], "listener|other|-", "explicit flags still win");
  console.log("PASS send scope: recipient's project/team by default, explicit flags win, mismatch warns");
} finally {
  rmSync(dir, { recursive: true, force: true }); rmSync(elsewhere, { recursive: true, force: true });
}
