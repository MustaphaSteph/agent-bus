import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runVerification } from "../src/cli/autonomy-verify.js";
import { verificationReceipt } from "../src/core/autonomy-input.js";

const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "agent-bus-recipes-")));
process.env.AGENT_BUS_DIR = join(dir, "bus");
const root = join(dir, "checkout");
const cwd = join(root, "package");
const config = join(dir, "recipes.json");
const input = { project: "example", team: "qa", task_id: 439, cwd, config, recipe: "unit" };
const git = (...args: string[]) => execFileSync("git", args, {
  cwd: root, encoding: "utf8", stdio: "pipe",
  env: {
    HOME: dir, PATH: dir + ":/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  },
}).trim();
function configure(argv: string[], timeout_ms?: number) {
  writeFileSync(config, JSON.stringify({ recipes: [{ name: "unit", argv, timeout_ms }] }), { mode: 0o600 });
}
const run = () => runVerification(input);
const previousGitDir = process.env.GIT_DIR;
const previousSecret = process.env.VERIFY_SECRET;
try {
  mkdirSync(cwd, { recursive: true });
  process.env.GIT_DIR = join(dir, "misdirected");
  const marker = join(dir, "ran");
  const launch = ["node", "-e", "require('fs').writeFileSync(process.argv[1], 'ran')", marker];
  configure(launch);
  await assert.rejects(run, /Git/);
  git("init", "-b", "main");
  await assert.rejects(run, /Git/);
  const tracked = join(root, "tracked");
  writeFileSync(tracked, "original");
  const unusual = "space \tfile\nS fake\nh fake";
  writeFileSync(join(root, unusual), "original");
  writeFileSync(join(cwd, "test.cjs"), `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    assert.equal(process.env.GIT_DIR, undefined);
    assert.equal(process.env.VERIFY_SECRET, undefined);
    assert.equal(process.env.AGENT_BUS_DIR, process.env.HOME + "/bus");
    fs.writeFileSync(process.argv[2], JSON.stringify([process.cwd(), process.argv[3], process.env.HOME]));
    fs.writeSync(1, "secret".repeat(200000));
    fs.writeSync(2, "secret".repeat(200000));
  `);
  git("add", ".");
  git("commit", "-m", "fixture");
  git("commit", "--allow-empty", "-m", "second revision");
  const revision = git("rev-parse", "HEAD");

  await assert.rejects(() => runVerification({ ...input, task_id: 0 }), /input/);
  await assert.rejects(() => runVerification({ ...input, team: "a".repeat(65) }), /input/);
  await assert.rejects(() => runVerification({ ...input, recipe: "a".repeat(101) }), /input/);
  await assert.rejects(() => runVerification({ ...input, recipe: "other" }), /Unknown/);
  await assert.rejects(() => runVerification({ ...input, ...{ argv: ["node"] } }), /input/);
  chmodSync(config, 0o622);
  await assert.rejects(run, /operator-owned/);
  chmodSync(config, 0o600);
  const alias = join(dir, "alias");
  symlinkSync(config, alias);
  await assert.rejects(() => runVerification({ ...input, config: alias }), /operator-owned/);
  linkSync(config, join(dir, "hardlink"));
  await assert.rejects(run, /operator-owned/);
  rmSync(join(dir, "hardlink"));
  const internal = join(root, ".git", "recipes.json");
  writeFileSync(internal, readFileSync(config));
  symlinkSync(join(root, ".git"), join(dir, "outside"));
  for (const file of [internal, join(dir, "outside", "recipes.json")]) {
    await assert.rejects(() => runVerification({ ...input, config: file }), /operator-owned/);
  }
  const loose = join(root, "untracked");
  git("config", "status.showUntrackedFiles", "no");
  writeFileSync(loose, "unexpected");
  await assert.rejects(run, /clean/);
  rmSync(loose);
  writeFileSync(tracked, "dirty");
  await assert.rejects(run, /clean/);
  git("add", "tracked");
  await assert.rejects(run, /clean/);
  git("restore", "--source=HEAD", "--staged", "--worktree", "tracked");
  assert.equal(existsSync(marker), false);

  // Both flags must block launch even on a currently clean file outside cwd.
  const indexPath = join(root, ".git", "index");
  for (const flag of ["assume-unchanged", "skip-worktree"]) {
    configure(launch);
    git("update-index", "--" + flag, "--", unusual);
    const flagged = readFileSync(indexPath);
    await assert.rejects(run, /visible Git index/);
    writeFileSync(join(root, unusual), "hidden edit");
    assert.equal(git("--no-optional-locks", "status", "--porcelain"), "");
    await assert.rejects(run, /visible Git index/);
    if (flag === "skip-worktree") {
      git("config", "core.sparseCheckout", "true");
      await assert.rejects(run, /visible Git index/);
      git("config", "--unset", "core.sparseCheckout");
    }
    assert.deepEqual(readFileSync(indexPath), flagged);
    assert.equal(existsSync(marker), false);
    git("update-index", "--no-" + flag, "--", unusual);
    git("restore", "--worktree", "--", unusual);

    configure(["node", "-e", `
      require("node:child_process").execFileSync("/usr/bin/git",
        ["-C", "..", "update-index", process.argv[1], "--", "tracked"]);
      require("node:fs").writeFileSync("../tracked", "hidden edit");
    `, "--", "--" + flag]);
    const hidden = await run();
    assert.equal(readFileSync(tracked, "utf8"), "hidden edit");
    assert.equal(hidden.passed, false);
    assert.equal(hidden.revision, revision);
    assert.match(hidden.summary, /could not be verified/);
    git("update-index", "--no-" + flag, "--", "tracked");
    git("restore", "--worktree", "tracked");
  }

  // Populate a real fsmonitor index extension with a monitor reporting no changes.
  const monitor = join(dir, "monitor");
  const invoked = join(dir, "monitor-called");
  // A shebang cannot contain a space in the interpreter path.
  symlinkSync(process.execPath, join(dir, "node"));
  writeFileSync(monitor, `#!/usr/bin/env node
    require("node:fs").writeFileSync(${JSON.stringify(invoked)}, "called");
    process.stdout.write("token\\0");
  `, { mode: 0o700 });
  git("config", "core.fsmonitor", monitor);
  git("config", "core.fsmonitorHookVersion", "2");
  git("update-index", "--fsmonitor");
  git("status", "--porcelain");
  git("update-index", "--fsmonitor-valid", "tracked");
  assert.equal(git("ls-files", "-f", "--", "tracked"), "h tracked");
  writeFileSync(tracked, "changed behind the monitor");
  assert.equal(git("--no-optional-locks", "status", "--porcelain"), "");
  rmSync(invoked);
  configure(launch);
  const cached = readFileSync(indexPath);
  await assert.rejects(run, /clean|visible Git index/);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(invoked), false);
  assert.deepEqual(readFileSync(indexPath), cached);
  git("config", "--unset", "core.fsmonitor");
  git("update-index", "--no-fsmonitor");
  git("restore", "--worktree", "tracked");

  const duplicate = { name: "unit", argv: ["node", "--version"] };
  writeFileSync(config, JSON.stringify({ recipes: [duplicate, duplicate] }));
  await assert.rejects(run, /Duplicate/);
  writeFileSync(config, "secret");
  await assert.rejects(run, /^Error: Invalid verification recipe configuration$/);
  configure(["./test.cjs"]);
  await assert.rejects(run, /configuration/);
  configure(["node"], 0);
  await assert.rejects(run, /configuration/);
  configure(["node", "--version"]);
  assert.equal((await run()).digest, "5007be5fc389b4a57f2fce721fdc70df7c9ae56d6356e87b158bca55f90409fa");

  const literal = "$(touch should-not-exist); \"$HOME\" *";
  const argv = ["node", "test.cjs", marker, literal];
  configure(argv);
  const index = readFileSync(indexPath);
  process.env.VERIFY_SECRET = "secret";
  const result = await run();
  assert.deepEqual(verificationReceipt.parse(result), result);
  assert.equal(result.passed, true, result.summary);
  assert.equal(result.project, input.project);
  assert.equal(result.team, input.team);
  assert.equal(result.task_id, input.task_id);
  assert.equal(result.recipe, input.recipe);
  assert.equal(result.revision, revision);
  assert.match(result.digest, /^[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(result.duration_ms) && result.duration_ms >= 0);
  assert.ok(!JSON.stringify(result).includes("secret") && result.summary.length < 128);
  const [actual, argument, home] = JSON.parse(readFileSync(marker, "utf8"));
  assert.equal(actual, cwd);
  assert.equal(argument, literal);
  assert.notEqual(home, process.env.HOME);
  assert.equal(existsSync(home), false);
  assert.deepEqual(readFileSync(indexPath), index);

  writeFileSync(config, JSON.stringify({ recipes: [
    { name: "unused", argv: ["node", "--version"] }, { timeout_ms: 120000, argv, name: "unit" },
  ] }, null, 2));
  const repeat = await runVerification({ ...input, task_id: 440, team: undefined });
  assert.equal(repeat.digest, result.digest);
  assert.equal(Object.hasOwn(repeat, "team"), false);
  configure(argv, 10000);
  assert.notEqual((await run()).digest, result.digest);
  configure(["node", "-e", "console.error('secret');process.exit(7)"]);
  const failure = await run();
  assert.deepEqual(verificationReceipt.parse(failure), failure);
  assert.equal(failure.passed, false);
  assert.equal(failure.summary, "Verification exited with code 7");
  assert.notEqual(failure.digest, result.digest);
  assert.notEqual((await runVerification({ ...input, cwd: root })).digest, failure.digest);
  configure([join(dir, "missing-secret")]);
  assert.equal((await run()).summary, "Could not start verification");

  const worker = join(dir, "worker");
  configure(["node", "-e", `
    require("node:child_process").spawn(process.execPath, ["-e", \`
      const write = value => require("node:fs").writeFileSync(process.argv[1], value);
      write("started");
      setTimeout(() => write("escaped"), 1200);
    \`, process.argv[1]]);
  `, worker], 1000);
  const timeout = await run();
  assert.equal(timeout.passed, false);
  assert.match(timeout.summary, /timed out/);
  assert.ok(timeout.duration_ms < 5000);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(readFileSync(worker, "utf8"), "started");
  configure(["node", "-e", "require('fs').writeFileSync('../untracked', 'secret')"]);
  const modified = await run();
  assert.equal(modified.passed, false);
  assert.match(modified.summary, /dirty/);
  rmSync(loose);
  configure(["/usr/bin/git", "update-ref", "HEAD", "HEAD^"]);
  const changed = await run();
  assert.equal(changed.passed, false);
  assert.match(changed.summary, /HEAD changed/);
  assert.equal(changed.revision, revision);
  assert.notEqual(git("rev-parse", "HEAD"), revision);

  // A clean superproject status is insufficient if a nested index hides edits.
  const nested = "nested checkout";
  git("init", "-b", "main", nested);
  const nestedFile = join(root, nested, "tracked");
  writeFileSync(nestedFile, "original");
  git("-C", nested, "add", "tracked");
  git("-C", nested, "commit", "-m", "nested fixture");
  git("add", "--", nested);
  git("commit", "-m", "pin nested checkout");
  configure(launch);
  assert.equal((await run()).passed, true);
  rmSync(marker);
  git("-C", nested, "update-index", "--assume-unchanged", "tracked");
  writeFileSync(nestedFile, "hidden edit");
  assert.equal(git("status", "--porcelain", "--ignore-submodules=none"), "");
  await assert.rejects(run, /visible Git index/);
  rmSync(join(root, nested), { recursive: true });
  await assert.rejects(run, /submodule/);
  assert.equal(existsSync(marker), false);
  console.log("Verification recipes passed: trust, Git pinning, hidden index flags, fsmonitor, submodules, identity and failure status.");
} finally {
  if (previousGitDir === undefined) delete process.env.GIT_DIR;
  else process.env.GIT_DIR = previousGitDir;
  if (previousSecret === undefined) delete process.env.VERIFY_SECRET;
  else process.env.VERIFY_SECRET = previousSecret;
  rmSync(dir, { recursive: true, force: true });
}
