import { execFileSync } from "node:child_process";

interface RevisionComparison {
  revision: string;
  target_sha: string;
  status: "identical" | "ahead" | "behind" | "diverged";
  ahead_by: number;
  behind_by: number;
  target_contains_revision: boolean;
}

export interface GitHubObservation {
  source: "github_api";
  repository: string;
  observed_at: number;
  target_branch: string;
  target_sha: string | null;
  revision_comparison?: RevisionComparison;
  pull_requests: Array<{ number: number; url: string; state: "open" | "closed"; head_sha: string; base_ref: string; merged_at: string | null; merge_commit_sha: string | null }>;
  truncated: boolean;
}

function readGitHub(path: string): unknown {
  try {
    return JSON.parse(execFileSync("gh", ["api", "--hostname", "github.com", path], {
      encoding: "utf8", timeout: 20000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    }));
  } catch { throw new Error("GitHub observation failed; verify gh authentication and repository access. No Git state was changed."); }
}

function fullSha(value: unknown): value is string {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function revisionComparison(raw: unknown, revision: string, target: string): RevisionComparison {
  const data = raw as {base_commit?: {sha?: unknown}; merge_base_commit?: {sha?: unknown};
    status?: unknown; ahead_by?: unknown; behind_by?: unknown} | null;
  const base = data?.base_commit?.sha, mergeBase = data?.merge_base_commit?.sha;
  const status = data?.status, ahead = data?.ahead_by, behind = data?.behind_by;
  const invalid = "Invalid GitHub revision comparison";
  if (!fullSha(base) || base.toLowerCase() !== revision || !fullSha(mergeBase) || mergeBase.length !== revision.length ||
      !count(ahead) || !count(behind)) throw new Error(invalid);

  // GitHub counts the head (the observed target) relative to the base (the requested revision).
  const ancestor = mergeBase.toLowerCase();
  if (status === "identical") {
    if (revision !== target || ancestor !== revision || ahead !== 0 || behind !== 0) throw new Error(invalid);
  } else if (status === "ahead") {
    if (revision === target || ancestor !== revision || ahead === 0 || behind !== 0) throw new Error(invalid);
  } else if (status === "behind") {
    if (revision === target || ancestor !== target || ahead !== 0 || behind === 0) throw new Error(invalid);
  } else if (status === "diverged") {
    if (revision === target || ancestor === revision || ancestor === target || ahead === 0 || behind === 0) throw new Error(invalid);
  } else throw new Error(invalid);
  return { revision, target_sha: target, status, ahead_by: ahead, behind_by: behind,
    target_contains_revision: status === "identical" || status === "ahead" };
}

/** Opt-in read of a bounded PR window. Absence from this window never proves unmerged. */
export function collectGitHub(repository: string, targetBranch = "main", read: (path: string) => unknown = readGitHub, revision?: string): GitHubObservation {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || repository.length > 128) throw new Error("Expected GitHub owner/repository");
  if (!targetBranch || targetBranch.length > 256 || /[\x00-\x20]/.test(targetBranch) ||
      targetBranch.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid GitHub target branch");
  if (revision !== undefined && !fullSha(revision)) throw new Error("Expected a full Git revision SHA");
  const requested = revision?.toLowerCase();
  const base = "repos/" + repository;
  const branchPath = targetBranch.split("/").map(encodeURIComponent).join("/");
  const target = read(base + "/git/ref/heads/" + branchPath) as { ref?: unknown; object?: { type?: unknown; sha?: unknown } } | null;
  if (target?.ref !== "refs/heads/" + targetBranch || target.object?.type !== "commit")
    throw new Error("GitHub returned an invalid target branch ref");
  const sha = target.object.sha;
  if (!fullSha(sha) || (requested !== undefined && requested.length !== sha.length))
    throw new Error("GitHub returned an invalid target revision");
  const targetSha = sha.toLowerCase();
  const raw = read(base + "/pulls?state=all&sort=updated&direction=desc&per_page=100") as unknown;
  if (!Array.isArray(raw) || raw.length > 100) throw new Error("Invalid GitHub pull request response");
  const pull_requests = raw.map((value: unknown) => {
    const pr = value as { number: number; html_url: string; state: "open" | "closed"; head?: { sha?: string }; base?: { ref?: string }; merged_at: string | null; merge_commit_sha: string | null };
    if (!pr || !Number.isSafeInteger(pr.number) || pr.number < 1 || !["open", "closed"].includes(pr.state)
      || !/^[a-f0-9]{40,64}$/.test(pr.head?.sha ?? "") || !pr.base?.ref || pr.base.ref.length > 256
      || pr.html_url !== "https://github.com/" + repository + "/pull/" + pr.number
      || !(pr.merged_at === null || typeof pr.merged_at === "string" && Number.isFinite(Date.parse(pr.merged_at)))
      || !(pr.merge_commit_sha === null || /^[a-f0-9]{40,64}$/.test(pr.merge_commit_sha))) {
      throw new Error("Invalid GitHub pull request metadata");
    }
    return { number: pr.number, url: pr.html_url, state: pr.state, head_sha: pr.head!.sha!, base_ref: pr.base.ref, merged_at: pr.merged_at, merge_commit_sha: pr.merge_commit_sha };
  });
  const comparison = requested === undefined ? undefined : revisionComparison(
    read(base + "/compare/" + requested + "..." + targetSha), requested, targetSha);
  return { source: "github_api", repository, observed_at: Date.now(), target_branch: targetBranch, target_sha: targetSha,
    pull_requests, truncated: raw.length === 100, ...(comparison ? { revision_comparison: comparison } : {}) };
}
