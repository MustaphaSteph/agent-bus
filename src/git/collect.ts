import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import type { GitSnapshot } from "../core/project-context.js";

export interface CollectedWorktree {
  clone_id: string;
  worktree_id: string;
  observation: GitSnapshot;
}

function git(cwd: string, args: string[]): string {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  // A session may itself run under Git tooling. Never let its repository override cwd.
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[key as keyof typeof env];
  return execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false", "-C", cwd, ...args], {
    encoding: "utf8", timeout: 15000, maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
}

export interface CommitRecord {
  sha: string;
  committed_at: number;
  subject: string;
  paths: string[];
  paths_truncated: boolean;
}

/** Only metadata for commits reachable from the selected checkout, never diff contents. */
export function collectGitHistory(cwd: string, limit = 50): CommitRecord[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("history limit must be 1..100");
  const root = realpathSync(git(resolve(cwd), ["rev-parse", "--show-toplevel"]).trim());
  let head: string;
  try { head = git(root, ["rev-parse", "--verify", "HEAD^{commit}"]).trim(); }
  catch { return []; }
  const shas = git(root, ["log", "--format=%H", "-n", String(limit), head, "--"]).trim().split("\n").filter(Boolean);
  return shas.map(sha => {
    const [seconds, subject] = git(root, ["show", "-s", "--format=%ct%x00%s", sha, "--"]).trim().split("\0");
    const paths = [...new Set(git(root, ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-m", "-z", sha, "--"]).split("\0").filter(Boolean))];
    const selected: string[] = [];
    let pathChars = 2;
    for (const path of paths) {
      const size = JSON.stringify(path).length + 1;
      if (selected.length >= 500 || pathChars + size > 16000) break;
      selected.push(path);
      pathChars += size;
    }
    return { sha, committed_at: Number(seconds) * 1000, subject: (subject ?? "Untitled change").slice(0, 1000), paths: selected, paths_truncated: paths.length > selected.length };
  });
}

function id(kind: string, path: string): string {
  return kind + "_" + createHash("sha256").update(hostname() + "\0" + path).digest("hex").slice(0, 32);
}

function fingerprint(root: string, paths: string[]): string {
  const hash = createHash("sha256");
  let total = 0;
  if (paths.length > 500) throw new Error("Too many changed paths to fingerprint");
  for (const path of paths) {
    hash.update(path + "\0");
    try {
      const file = resolve(root, path);
      const stat = lstatSync(file);
      hash.update(JSON.stringify([stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs]));
      if (stat.isSymbolicLink()) hash.update(readlinkSync(file));
      else if (stat.isFile()) {
        total += stat.size;
        if (total > 16 * 1024 * 1024) throw new Error("Changed file fingerprint budget exceeded");
        hash.update(readFileSync(file));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") hash.update("deleted");
      else throw error;
    }
  }
  return hash.digest("hex");
}

export function parseWorktrees(raw: string): string[] {
  return raw.split("\0").filter(part => part.startsWith("worktree ")).map(part => part.slice(9));
}

/** Check the batch in one read after slower worktree or provider inspections. */
export function assertCurrentGitHeads(cwd: string, snapshots: readonly CollectedWorktree[]): void {
  const changed = "Worktree HEAD changed or became unavailable during collection; retry the snapshot.";
  if (snapshots.length === 1) {
    const expected = snapshots[0]!.observation.head;
    if (expected && git(resolve(cwd), ["rev-parse", "--verify", "HEAD^{commit}"]).trim() !== expected) {
      throw new Error(changed);
    }
    return;
  }
  const heads = new Map<string, string>();
  const listing = git(resolve(cwd), ["worktree", "list", "--porcelain", "-z"]);
  for (const entry of listing.split("\0\0")) {
    const [path, ...fields] = entry.split("\0");
    const head = fields.find(field => field.startsWith("HEAD "))?.slice(5);
    if (path?.startsWith("worktree ") && head) heads.set(id("worktree", resolve(path.slice(9))), head);
  }
  for (const { worktree_id, observation } of snapshots) {
    if (observation.head && heads.get(worktree_id) !== observation.head) {
      throw new Error(changed);
    }
  }
}

export function assertGitHubRepository(cwd: string, repository: string): void {
  const remote = git(resolve(cwd), ["remote", "get-url", "origin"]).trim();
  let identity: string | null = null;
  const ssh = remote.match(/^(?:[^@/]+@)?github\.com:([^?#]+)$/i);
  if (ssh) identity = ssh[1] ?? null;
  else {
    try {
      const url = new URL(remote);
      if (url.hostname.toLowerCase() === "github.com" && ["https:", "ssh:"].includes(url.protocol)) identity = url.pathname.replace(/^\//, "");
    } catch { /* Unrecognized hosts and SSH aliases require an explicit matching origin. */ }
  }
  if (identity?.replace(/\.git$/, "").toLowerCase() !== repository.toLowerCase()) {
    throw new Error("Requested GitHub repository does not match this checkout's origin; observation not sent.");
  }
}

export function parseStatus(raw: string): { dirty: GitSnapshot["dirty"]; paths: string[] } {
  const dirty = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 };
  const paths = new Set<string>();
  const records = raw.split("\0");
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    if (record.length < 4 || record[2] !== " ") throw new Error("Invalid Git status record");
    const status = record.slice(0, 2);
    paths.add(record.slice(3));
    if (status === "??") dirty.untracked++;
    else if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(status)) dirty.conflicted++;
    else {
      if (status[0] !== " ") dirty.staged++;
      if (status[1] !== " ") dirty.unstaged++;
      if (/[RC]/.test(status)) {
        const original = records[++i];
        if (!original) throw new Error("Missing Git rename source");
        paths.add(original);
      }
    }
  }
  return { dirty, paths: [...paths].sort() };
}

/** An explicitly requested snapshot. Never fetches or changes the index/worktree. */
export function collectGit(cwd: string, targetRef = "refs/remotes/origin/main", allWorktrees = false): CollectedWorktree[] {
  if (!targetRef || targetRef.startsWith("-") || targetRef.length > 256 || /[\x00-\x20]/.test(targetRef)) {
    throw new Error("target must be an explicit Git ref without whitespace or option prefixes");
  }
  const root = realpathSync(git(resolve(cwd), ["rev-parse", "--show-toplevel"]).trim());
  const common = realpathSync(resolve(root, git(root, ["rev-parse", "--git-common-dir"]).trim()));
  const clone_id = id("clone", common);
  const paths = allWorktrees ? parseWorktrees(git(root, ["worktree", "list", "--porcelain", "-z"])) : [root];
  const snapshots = paths.map((path): CollectedWorktree => {
    const errors: string[] = [];
    const read = (args: string[], required: boolean): string | null => {
      try { return git(path, args).trim(); }
      catch { if (required) errors.push("Unable to read " + args[0]); return null; }
    };
    const revision = (ref: string) => read(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"], false);
    const head = revision("HEAD");
    const branch = read(["symbolic-ref", "--quiet", "--short", "HEAD"], false);
    const target_sha = revision(targetRef);
    const upstream = read(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], false);
    const upstream_sha = revision("@{upstream}");
    let ahead: number | null = null;
    let behind: number | null = null;
    let target_ancestor: boolean | null = null;
    if (head && upstream_sha) {
      const counts = read(["rev-list", "--left-right", "--count", head + "..." + upstream_sha], true)?.split(/\s+/).map(Number);
      if (counts?.length === 2) [ahead, behind] = counts as [number, number];
    }
    if (head && target_sha) {
      try { git(path, ["merge-base", "--is-ancestor", head, target_sha]); target_ancestor = true; }
      catch (error) {
        if ((error as { status?: number }).status === 1) target_ancestor = false;
        else errors.push("Unable to compare target ancestry");
      }
    }
    let status = "";
    let dirty_fingerprint: string | undefined;
    let parsed = { dirty: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }, paths: [] as string[] };
    try {
      status = git(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]);
      parsed = parseStatus(status);
      dirty_fingerprint = fingerprint(path, parsed.paths);
    } catch { errors.push("Unable to read working tree; dirty state is unknown"); }
    // Compare again so a concurrent writer is not presented as a stable snapshot.
    let consistent = false;
    try {
      const after = git(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]);
      consistent = status === after && dirty_fingerprint === fingerprint(path, parsed.paths) && head === revision("HEAD") && target_sha === revision(targetRef)
        && upstream_sha === revision("@{upstream}") && branch === read(["symbolic-ref", "--quiet", "--short", "HEAD"], false) && errors.length === 0;
      if (!consistent && errors.length === 0) errors.push("Repository changed during collection; retry snapshot");
    } catch { errors.push("Unable to verify snapshot consistency"); }
    return {
      clone_id, worktree_id: id("worktree", resolve(path)),
      observation: {
        observed_at: Date.now(), head, branch, target_ref: targetRef, target_sha, upstream, upstream_sha,
        dirty: parsed.dirty, dirty_fingerprint, changed_paths: parsed.paths.slice(0, 500), ahead, behind, target_ancestor,
        consistent, errors, coverage: { files_truncated: parsed.paths.length > 500, ignored_files: false, remote: target_sha || upstream_sha ? "cached" : "unavailable" },
      },
    };
  });
  if (snapshots.length > 1) assertCurrentGitHeads(root, snapshots);
  return snapshots;
}
