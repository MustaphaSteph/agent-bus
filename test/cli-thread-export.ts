// thread-export writes an exact-scope Markdown transcript and refuses unsafe overwrites.
// Isolated temporary AGENT_BUS_DIR.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-thread-export-"));
process.env.AGENT_BUS_DIR = dir;
const env = { ...process.env, AGENT_BUS_DIR: dir, HOME: dir, NO_COLOR: "1" };
const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));

function run(args: string[], expectOk = true) {
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args], {
    cwd: dir, env, encoding: "utf8", timeout: 30000,
  });
  assert.ifError(result.error);
  if (expectOk) assert.equal(result.status, 0, result.stderr || result.stdout);
  else assert.notEqual(result.status, 0, result.stdout);
  return result;
}

try {
  const bus = await import("../src/bus.js");
  const scope = { project: "atlas", team: "core", area: "local" };
  for (const name of ["ann", "ben", "oth"]) bus.register({ ...scope, name });
  bus.register({ project: "other", team: "core", area: "local", name: "zed" });
  bus.register({ project: "atlas", team: "core", area: "remote", name: "rem" });

  const first = bus.send({ from: "ann", to: "ben", thread_id: "t-export", content: "Hello export", ...scope });
  bus.send({ from: "rem", to: "rem", thread_id: "t-export", content: "FOREIGN_AREA", project: "atlas", team: "core", area: "remote" });
  bus.send({
    from: "ben", to: "ann", thread_id: "t-export", content: "Reply body",
    work: { intent: "info", action_required: false, summary: "Reviewed the export path" },
    ...scope,
  });
  bus.send({ from: "zed", to: "zed", thread_id: "t-export", content: "FOREIGN_SCOPE", project: "other", team: "core", area: "local" });
  const { getDb } = await import("../src/db.js");
  getDb().prepare(`INSERT INTO messages(from_agent,to_agent,kind,content,status,created_at,thread_id,project,area,team)
    VALUES('ann','ben','msg','UNTEAMED','pending',?,'t-export','atlas',NULL,NULL)`).run(Date.now());

  const exported = run(["thread-export", "t-export", "--project", "atlas", "--team", "core", "--area", "local"]);
  const text = exported.stdout;
  assert.match(text, /t-export/);
  assert.match(text, /Hello export/);
  assert.match(text, /Reply body/);
  assert.match(text, /Reviewed the export path/);
  assert.doesNotMatch(text, /FOREIGN_SCOPE/);
  assert.doesNotMatch(text, /FOREIGN_AREA/);
  assert.doesNotMatch(text, /UNTEAMED/);
  assert.match(text, /Kind: msg/);
  assert.match(text, /Time: \d{4}-\d{2}-\d{2}T/);
  assert.match(text, /Reply to: \(none\)/);
  const unteamed = run(["thread-export", "t-export", "--project", "atlas"]).stdout;
  assert.match(unteamed, /UNTEAMED/);
  assert.doesNotMatch(unteamed, /Hello export/);
  assert.ok(text.indexOf("Hello export") < text.indexOf("Reply body"), text);
  assert.match(text, new RegExp(`#${first.id}`));
  assert.match(text, /ann/);
  assert.match(text, /ben/);

  const nested = "before ``` inner ``` after\n# Fake heading\n<div>html</div>\nkeep 🚀\u0007bell\u202e";
  bus.send({ from: "ann", to: "ben", thread_id: "t-special", content: nested, ...scope });
  const special = run(["thread-export", "t-special", "--project", "atlas", "--team", "core", "--area", "local"]).stdout;
  assert.match(special, /````/);
  assert.match(special, /# Fake heading/);
  assert.match(special, /<div>html<\/div>/);
  assert.match(special, /🚀/);
  assert.doesNotMatch(special, /\u0007/);
  assert.doesNotMatch(special, /\u202e/);
  const fence = special.split("````");
  assert.ok(fence.length >= 3, special);
  assert.match(fence[1] ?? "", /# Fake heading/);
  assert.match(fence[1] ?? "", /<div>html<\/div>/);

  const unknown = run(["thread-export", "missing-thread", "--project", "atlas", "--team", "core", "--area", "local"], false);
  assert.match(unknown.stderr, /error:/);
  const foreign = run(["thread-export", "t-export", "--project", "atlas", "--team", "other", "--area", "local"], false);
  assert.match(foreign.stderr, /error:/);
  const otherProject = run(["thread-export", "t-export", "--project", "other", "--team", "core", "--area", "local"]);
  assert.match(otherProject.stdout, /FOREIGN_SCOPE/);
  assert.doesNotMatch(otherProject.stdout, /Hello export/);

  const outFile = join(dir, "thread.md");
  writeFileSync(outFile, "keep-me");
  const blocked = run(["thread-export", "t-export", "--project", "atlas", "--team", "core", "--area", "local", "--out", outFile], false);
  assert.match(blocked.stderr, /error:/);
  assert.equal(readFileSync(outFile, "utf8"), "keep-me");
  run(["thread-export", "t-export", "--project", "atlas", "--team", "core", "--area", "local", "--out", outFile, "--force"]);
  assert.match(readFileSync(outFile, "utf8"), /Hello export/);

  const missingDir = join(dir, "no-such-dir", "thread.md");
  const missing = run(["thread-export", "t-export", "--project", "atlas", "--team", "core", "--area", "local", "--out", missingDir], false);
  assert.match(missing.stderr, /error:/);
  assert.equal(existsSync(missingDir), false);

  const unknownOut = join(dir, "should-not-exist.md");
  run(["thread-export", "missing-thread", "--project", "atlas", "--out", unknownOut], false);
  assert.equal(existsSync(unknownOut), false);

  for (let i = 0; i < 1001; i++) {
    bus.send({ from: "ann", to: "ben", thread_id: "t-long", content: `LONG_${i}`, ...scope });
  }
  const truncated = run(["thread-export", "t-long", "--project", "atlas", "--team", "core", "--area", "local"]);
  assert.match(truncated.stdout, /older/i);
  assert.match(truncated.stderr, /older/i);
  assert.match(truncated.stdout, /LONG_1000/);
  assert.match(truncated.stdout, /LONG_1\b/);
  assert.doesNotMatch(truncated.stdout, /LONG_0\b/);

  console.log("PASS thread-export writes scoped Markdown");
} finally {
  const { closeDb } = await import("../src/db.js");
  closeDb();
  rmSync(dir, { recursive: true, force: true });
}
