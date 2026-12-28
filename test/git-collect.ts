import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectGit, collectGitHistory, assertCurrentGitHeads, assertGitHubRepository, parseStatus, parseWorktrees } from "../src/git/collect.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-git-"));
process.env.AGENT_BUS_DIR = join(dir, "bus");
const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
try {
  git("init", "-b", "main");
  git("config", "user.email", "fixture@example.invalid"); git("config", "user.name", "Fixture");
  assert.equal(collectGit(dir, "refs/heads/main")[0]!.observation.head, null);
  assert.deepEqual(collectGitHistory(dir), []);
  writeFileSync(join(dir, "file.txt"), "first\n"); git("add", "file.txt"); git("commit", "-m", "initial");
  const originalHead = git("rev-parse", "HEAD");
  assert.equal(collectGitHistory(dir)[0]!.sha, originalHead);
  assert.deepEqual(collectGitHistory(dir)[0]!.paths, ["file.txt"]);
  assert.throws(() => collectGitHistory(dir, 101));
  const originalIndex = readFileSync(join(dir, ".git", "index"));
  const initial = collectGit(dir, "refs/heads/main")[0]!;
  assertCurrentGitHeads(dir, [initial]);
  assert.equal(initial.observation.target_ancestor, true);
  assert.equal(initial.observation.ahead, null);
  assert.equal(initial.observation.consistent, true);
  assert.deepEqual(readFileSync(join(dir, ".git", "index")), originalIndex, "collector never refreshes index");
  git("mv", "file.txt", "renamed\nfile.txt");
  writeFileSync(join(dir, "new file.md"), "not committed");
  const dirty = collectGit(dir, "refs/heads/main")[0]!;
  assert.equal(dirty.observation.dirty.staged, 1);
  assert.equal(dirty.observation.dirty.untracked, 1);
  assert(dirty.observation.changed_paths.includes("renamed\nfile.txt"));
  assert(dirty.observation.changed_paths.includes("file.txt"));
  assert.equal(dirty.clone_id, initial.clone_id);
  assert.equal(dirty.worktree_id, initial.worktree_id);
  writeFileSync(join(dir, "new file.md"), "a later edit");
  assert.notEqual(collectGit(dir, "refs/heads/main")[0]!.observation.dirty_fingerprint, dirty.observation.dirty_fingerprint);
  assert.equal(git("rev-parse", "HEAD"), originalHead);
  const worktree = join(dir, "../", dir.split("/").pop() + "-linked");
  try {
    git("worktree", "add", "-b", "topic", worktree);
    const collected = collectGit(dir, "refs/heads/main", true);
    assert.equal(collected.length, 2);
    assert.equal(new Set(collected.map(item => item.clone_id)).size, 1);
    assert.equal(new Set(collected.map(item => item.worktree_id)).size, 2);
    assertCurrentGitHeads(dir, collected);
    assert.throws(() => assertCurrentGitHeads(dir, collected.map((row,i) => i === 0 ? row :
      {...row, observation:{...row.observation, head:"f".repeat(40)}})), /Worktree HEAD changed/);
    execFileSync("git", ["-C", worktree, "checkout", "--detach"], { stdio: "pipe" });
    assert.equal(collectGit(worktree, "refs/heads/main")[0]!.observation.branch, null);
  } finally { rmSync(worktree, { recursive: true, force: true }); }
  assert.equal(collectGit(dir)[0]!.observation.target_sha, null);
  assert.equal(collectGit(dir)[0]!.observation.target_ancestor, null);
  git("remote", "add", "origin", "git@github.com:fixture/repo.git");
  assertGitHubRepository(dir, "fixture/repo");
  assert.throws(() => assertGitHubRepository(dir, "other/repo"), /does not match/);
  const oldDir = process.env.GIT_DIR;
  try { process.env.GIT_DIR = "/not-this-repository"; assert.equal(collectGit(dir)[0]!.observation.head, originalHead); }
  finally { if (oldDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = oldDir; }
  assert.throws(() => collectGit(dir, "--help"));
  assert.deepEqual(parseWorktrees("worktree /a b\0HEAD a\0\0worktree /x\ny\0\0"), ["/a b", "/x\ny"]);
  assert.equal(parseStatus("UU conflict.txt\0").dirty.conflicted, 1);
  for (let i = 0; i < 200; i++) writeFileSync(join(dir, `long-${i}-${"x".repeat(190)}.txt`), "fixture");
  git("add", "--all"); git("commit", "-m", "bounded large file list");
  const large = collectGitHistory(dir, 1)[0]!;
  assert.throws(() => assertCurrentGitHeads(dir, [initial]), /Worktree HEAD changed/);
  assert.equal(large.paths_truncated, true);
  assert(large.paths.length > 0 && large.paths.length < 200);
  assert(JSON.stringify(large.paths).length <= 16000);
  assert(JSON.stringify(large).length < 20000);
  console.log("Git collector passed: isolated repositories, read-only index/HEAD, unborn/detached HEAD, renames, dirty files, worktrees, missing remote and parsing.");
} finally { rmSync(dir, { recursive: true, force: true }); }
