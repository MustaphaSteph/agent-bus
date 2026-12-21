import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "agent-bus-operator-")));
const original = { cwd: process.cwd(), env: process.env };
const env = {
  HOME: dir, TMPDIR: dir, AGENT_BUS_DIR: join(dir, "bus"),
  PATH: dirname(process.execPath) + ":/usr/bin:/bin",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "test@example.invalid",
};
process.env = env;
process.chdir(dir);

const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const tsx = import.meta.resolve("tsx");
const cwd = join(dir, "checkout");
const config = join(dir, "recipes.json");
const marker = join(dir, "runs");
const fail = join(dir, "fail");
const hold = join(dir, "hold");
const scope = { project: "alpha", team: "red" };
const otherTeam = { project: "alpha", team: "blue" };
const otherProject = { project: "beta", team: "red" };
const unteamed = { project: "alpha" };
let serial = 0;

// Each command is a fresh Node process, including the overview after a write.
function invoke(command: "autonomy" | "autonomy-verify", input: object, expected = 0) {
  const file = join(dir, `input-${serial++}.json`);
  writeFileSync(file, JSON.stringify(input));
  return new Promise<{ stdout: string; stderr: string; status: unknown }>(resolve => {
    execFile(process.execPath, ["--import", tsx, cli, command, "--file", file],
      { env, cwd: dir, timeout: 30_000 }, (error, stdout, stderr) => {
        resolve({ stdout, stderr, status: error ? error.code : 0 });
      });
  }).then(({ stdout, stderr, status }) => {
    assert.equal(status, expected, `${command}: ${stderr} ${stdout}`);
    assert.doesNotMatch(stdout + stderr, /private-recipe-output/);
    return { stdout, stderr };
  });
}

async function operate(input: object) {
  return JSON.parse((await invoke("autonomy", input)).stdout);
}

const overview = (target: { project: string; team?: string }) => operate({ ...target, action: "overview" });
async function policy(level: number) {
  const result = await operate({ ...scope, action: "policy", level });
  assert.equal(result.level, level);
  assert.equal(result.project, scope.project);
  assert.equal(result.team, scope.team);
}

let closeDb: (() => void) | undefined;
try {
  const bus = await import("../src/bus.js");
  const db = await import("../src/db.js");
  closeDb = db.closeDb;
  const connection = db.getDb();
  assert.equal(connection.name, join(env.AGENT_BUS_DIR, "bus.db"));
  const receipts = () => connection.prepare("SELECT * FROM autonomy_receipts ORDER BY id DESC").all();
  function task({ project, team }: { project: string; team?: string }) {
    return bus.writeAsLocalHuman("tasks", {
      project, team: team ?? null, title: "Fixture", request_id: `fixture-${project}-${team ?? "none"}`,
    }).task!.id;
  }
  const task_id = task(scope);
  const outside = [otherTeam, otherProject, unteamed].map(task);
  const input = { ...scope, task_id, cwd, config, recipe: "unit" };
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env, stdio: "pipe", encoding: "utf8" }).trim();
  git("init", "-b", "main");
  writeFileSync(join(cwd, "check.cjs"), `
    const fs = require("node:fs");
    const [marker, fail, hold] = process.argv.slice(2);
    fs.appendFileSync(marker, "x");
    console.error("private-recipe-output");
    const timer = setInterval(() => {
      if (!fs.existsSync(hold)) {
        clearInterval(timer);
        process.exitCode = fs.existsSync(fail) ? 7 : 0;
      }
    }, 20);
  `);
  git("add", "check.cjs");
  git("commit", "-m", "fixture");
  const revision = git("rev-parse", "HEAD");
  writeFileSync(config, JSON.stringify({ recipes: [
    { name: "unit", argv: ["node", "check.cjs", marker, fail, hold], timeout_ms: 15000 },
  ] }), { mode: 0o600 });

  assert.throws(() => bus.autonomy({ ...scope, action: "policy", level: 5 }), /operator/);
  for (const level of [0, 1, 2]) {
    await policy(level);
    const denied = await invoke("autonomy-verify", input, 1);
    assert.match(denied.stderr, /level 3/i);
  }
  await policy(3);
  for (const id of outside) {
    const denied = await invoke("autonomy-verify", { ...input, task_id: id }, 1);
    assert.match(denied.stderr, /project and team/i);
  }
  await invoke("autonomy-verify", { ...input, passed: true }, 1);
  assert.equal(existsSync(marker), false, "denied commands must not start the recipe");
  assert.deepEqual(receipts(), []);

  const passed = JSON.parse((await invoke("autonomy-verify", input)).stdout);
  assert.equal(passed.passed, true);
  assert.equal(passed.task_id, task_id);
  assert.equal(passed.revision, revision);
  assert.equal(passed.recipe, input.recipe);
  assert.match(passed.digest, /^[a-f0-9]{64}$/);
  writeFileSync(fail, "");
  const failed = JSON.parse((await invoke("autonomy-verify", input, 1)).stdout);
  assert.equal(failed.passed, false);
  assert.equal(failed.digest, passed.digest);
  assert.equal(failed.revision, revision);
  assert.match(failed.summary, /code 7/);
  rmSync(fail);
  assert.equal(readFileSync(marker, "utf8"), "xx");

  const persisted = receipts();
  assert.equal(persisted.length, 2);
  const board = await overview(scope);
  assert.deepEqual(board.receipts.map((r: { passed: boolean }) => ({ ...r, passed: Number(r.passed) })), persisted);
  for (const [i, result] of [failed, passed].entries()) {
    const { id, created_at, ...receipt } = board.receipts[i];
    assert.ok(id > 0 && created_at > 0);
    assert.equal(receipt.project, scope.project);
    assert.equal(receipt.team, scope.team);
    assert.deepEqual(receipt, result);
  }
  assert.deepEqual(board.lessons, []);
  for (const target of [otherTeam, otherProject, unteamed]) {
    const other = await overview(target);
    assert.equal(other.level, 1);
    assert.deepEqual(other.receipts, []);
    assert.deepEqual(other.lessons, []);
    assert.ok(!other.tasks.some((t: { id: number }) => t.id === task_id));
  }
  await invoke("autonomy", { ...passed, action: "receipt" }, 1);
  assert.deepEqual(receipts(), persisted);

  // A policy change after launch must be honored when committing the receipt.
  writeFileSync(hold, "");
  const pending = invoke("autonomy-verify", input, 1);
  try {
    const deadline = Date.now() + 10000;
    while (readFileSync(marker, "utf8") !== "xxx" && Date.now() < deadline) await sleep(25);
    assert.equal(readFileSync(marker, "utf8"), "xxx");
    await policy(2);
  } finally {
    rmSync(hold);
    assert.match((await pending).stderr, /level 3/i);
  }
  assert.deepEqual(receipts(), persisted);
  console.log("PASS autonomy operator: CLI levels, exact scopes, persisted pass/failure and revocation.");
} finally {
  closeDb?.();
  process.chdir(original.cwd);
  process.env = original.env;
  rmSync(dir, { recursive: true, force: true });
}
