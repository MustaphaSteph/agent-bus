import { execFileSync } from "node:child_process";
import { matchesCheckRun, submittedReviewStates, type GitProviderObservation } from "../core/project-context.js";

type PullRequest = GitProviderObservation["pull_requests"][number];
type Checks = NonNullable<PullRequest["checks"]>;
type Reviews = NonNullable<PullRequest["reviews"]>;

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
  pull_requests: PullRequest[];
  truncated: boolean;
}

function readGitHub(path: string, timeout = 20000): unknown {
  try {
    return JSON.parse(execFileSync("gh", ["api", "--hostname", "github.com", path], {
      encoding: "utf8", timeout, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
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

function checkRuns(raw: unknown, repository: string, head: string): Checks {
  const unknown: Checks = { state: "unknown", failed: [] };
  const data = raw as { total_count?: unknown; check_runs?: unknown } | null;
  const runs = data?.check_runs;
  if (!Array.isArray(runs) || runs.length > 100 || runs.length !== data?.total_count) return unknown;
  if (!runs.length) return { state: "none", failed: [] };
  let failure = false, pending = false, other = false;
  const failed: Checks["failed"] = [];
  for (const run of runs) {
    if (run?.head_sha !== head) return unknown;
    if (run.status !== "completed") {
      if (run.conclusion !== null || !["queued", "in_progress", "requested", "waiting", "pending"].includes(run.status)) return unknown;
      pending = true;
    } else if (["failure", "timed_out", "startup_failure"].includes(run.conclusion)) {
      failure = true;
      const name = typeof run.name === "string" ? run.name.trim() : "";
      if (failed.length < 5 && name && !/[\x00-\x1f\x7f]/.test(name) &&
          typeof run.html_url === "string" && matchesCheckRun(run.html_url, repository)) {
        failed.push({ name: name.slice(0, 160).trimEnd(), url: run.html_url });
      }
    } else if (["skipped", "neutral", "cancelled", "stale", "action_required"].includes(run.conclusion)) other = true;
    else if (run.conclusion !== "success") return unknown;
  }
  return { state: failure ? "failed" : pending ? "pending" : other ? "other" : "passed", failed };
}

function reviewEvents(raw: unknown, head: string): Reviews {
  const unknown: Reviews = { state: "unknown", states: [] };
  // Reviews are PR-wide, oldest first. A full page may hide later events.
  if (!Array.isArray(raw) || raw.length >= 100) return unknown;
  const states = new Set<Reviews["states"][number]>();
  for (const review of raw) {
    if (!fullSha(review?.commit_id)) return unknown;
    if (review.commit_id.toLowerCase() !== head || review.state === "PENDING") continue;
    if (!submittedReviewStates.includes(review.state)) return unknown;
    states.add(review.state);
  }
  return { state: states.size ? "observed" : "none", states: [...states] };
}

/** Opt-in read of a bounded PR window. Absence from this window never proves unmerged. */
export function collectGitHub(repository: string, targetBranch = "main", read: (path: string, timeout?: number) => unknown = readGitHub, revision?: string): GitHubObservation {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || repository.length > 128) throw new Error("Expected GitHub owner/repository");
  if (!targetBranch || targetBranch.length > 256 || /[\x00-\x20]/.test(targetBranch) ||
      targetBranch.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid GitHub target branch");
  if (revision !== undefined && !fullSha(revision)) throw new Error("Expected a full Git revision SHA");
  const requested = revision?.toLowerCase();
  const base = "repos/" + repository;
  const branchPath = targetBranch.split("/").map(encodeURIComponent).join("/");
  const observed_at = Date.now();
  const readTarget = () => read(base + "/git/ref/heads/" + branchPath) as { ref?: unknown; object?: { type?: unknown; sha?: unknown } } | null;
  const target = readTarget();
  if (target?.ref !== "refs/heads/" + targetBranch || target.object?.type !== "commit")
    throw new Error("GitHub returned an invalid target branch ref");
  const sha = target.object.sha;
  if (!fullSha(sha) || (requested !== undefined && requested.length !== sha.length))
    throw new Error("GitHub returned an invalid target revision");
  const targetSha = sha.toLowerCase();
  const readPulls = () => read(base + "/pulls?state=all&sort=updated&direction=desc&per_page=100");
  const raw = readPulls();
  if (!Array.isArray(raw) || raw.length > 100) throw new Error("Invalid GitHub pull request response");
  const pull_requests: PullRequest[] = raw.map((value: unknown) => {
    const pr = value as { number: number; html_url: string; state: "open" | "closed"; head?: { sha?: string }; base?: { ref?: string }; merged_at: string | null; merge_commit_sha: string | null };
    if (!pr || !Number.isSafeInteger(pr.number) || pr.number < 1 || !["open", "closed"].includes(pr.state)
      || !fullSha(pr.head?.sha) || !pr.base?.ref || pr.base.ref.length > 256
      || pr.html_url !== "https://github.com/" + repository + "/pull/" + pr.number
      || !(pr.merged_at === null || typeof pr.merged_at === "string" && Number.isFinite(Date.parse(pr.merged_at)))
      || !(pr.merge_commit_sha === null || /^[a-f0-9]{40,64}$/.test(pr.merge_commit_sha))) {
      throw new Error("Invalid GitHub pull request metadata");
    }
    return { number: pr.number, url: pr.html_url, state: pr.state, head_sha: pr.head.sha.toLowerCase(), base_ref: pr.base.ref, merged_at: pr.merged_at, merge_commit_sha: pr.merge_commit_sha };
  });
  const comparison = requested === undefined ? undefined : revisionComparison(
    read(base + "/compare/" + requested + "..." + targetSha), requested, targetSha);
  // Limit enrichment to six reads; one inaccessible endpoint need not erase other evidence.
  const optional = (path: string) => {
    try { return read(base + path, 5000); }
    catch { return null; }
  };
  const open = pull_requests.filter(pr => pr.state === "open");
  if (requested) open.sort((a, b) => Number(b.head_sha === requested) - Number(a.head_sha === requested));
  const enriched = open.slice(0, 3);
  for (const pr of enriched) {
    pr.checks = checkRuns(optional(`/commits/${pr.head_sha}/check-runs?filter=latest&per_page=100`), repository, pr.head_sha);
    pr.reviews = reviewEvents(optional(`/pulls/${pr.number}/reviews?per_page=100`), pr.head_sha);
  }
  // A push, retarget or merge can race the check/review reads. Recheck the
  // bounded page once per batch, not once per PR. Never publish a mixed sample.
  if (enriched.length) {
    const latest = readPulls();
    const tip = readTarget();
    if (tip?.ref !== target.ref || tip.object?.type !== "commit" || tip.object.sha !== sha ||
        !Array.isArray(latest) || latest.length > 100 || enriched.some(pr => {
          const matches = latest.filter(row => row?.number === pr.number);
          const row = matches[0];
          return matches.length !== 1 || row.state !== "open" || row.html_url !== pr.url ||
            row.base?.ref !== pr.base_ref || !fullSha(row.head?.sha) || row.head.sha.toLowerCase() !== pr.head_sha;
        })) throw new Error("GitHub PR head, state or target changed during collection; retry the snapshot.");
  }
  return { source: "github_api", repository, observed_at, target_branch: targetBranch, target_sha: targetSha,
    pull_requests, truncated: raw.length === 100, ...(comparison ? { revision_comparison: comparison } : {}) };
}
