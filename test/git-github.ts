import assert from "node:assert/strict";
import { collectGitHub } from "../src/git/github.js";

const sha = "a".repeat(40);
const branchRef = (name: string, tip = sha) => ({ref:"refs/heads/"+name,object:{type:"commit",sha:tip}});
const pr = { number: 42, html_url: "https://github.com/fixture/repo/pull/42", state: "closed", head: { sha }, base: { ref: "main" }, merged_at: "2026-01-01T00:00:00Z", merge_commit_sha: "b".repeat(40) };
const calls: string[] = [];
const result = collectGitHub("fixture/repo", "release/next#1", path => { calls.push(path); return path.includes("/git/ref/heads/") ? branchRef("release/next#1") : [pr]; });
assert.deepEqual(calls, ["repos/fixture/repo/git/ref/heads/release/next%231", "repos/fixture/repo/pulls?state=all&sort=updated&direction=desc&per_page=100"]);
assert(!Object.hasOwn(result,"revision_comparison"));
assert.equal(result.pull_requests[0]!.head_sha, sha);
assert.equal(result.pull_requests[0]!.merge_commit_sha, "b".repeat(40));
assert.equal(result.truncated, false);
assert.equal(collectGitHub("fixture/repo", "main", path => path.includes("/git/ref/heads/") ? branchRef("main") : Array(100).fill(pr)).truncated, true);
assert.throws(() => collectGitHub("fixture/repo?token=secret", "main", () => { throw new Error("must not run"); }), /owner\/repository/);
assert.throws(() => collectGitHub("fixture/repo", "main", () => branchRef("main","invalid")), /revision/);
assert.throws(() => collectGitHub("fixture/repo", "main", path => path.includes("/git/ref/heads/") ? branchRef("main") : [{ ...pr, html_url: "javascript:alert(1)" }]), /metadata/);
for (const bad of [null, {sha}, [branchRef("main-backup")], branchRef("main-backup"), branchRef("Main"),
  {...branchRef("main"),ref:"refs/tags/main"}, {ref:"refs/heads/main"},
  ...["tag","tree","blob",undefined].map(type=>({ref:"refs/heads/main",object:{type,sha}}))]) {
  assert.throws(()=>collectGitHub("fixture/repo","main",path=>{
    assert.equal(path,"repos/fixture/repo/git/ref/heads/main"); return bad;
  },sha), /invalid target branch ref/);
}
for (const name of ["tag-only",sha]) {
  const missing = new Error("404: exact head not found");
  const seen:string[] = [];
  assert.throws(()=>collectGitHub("fixture/repo",name,path=>{seen.push(path); throw missing;},sha), e=>e===missing);
  assert.deepEqual(seen,["repos/fixture/repo/git/ref/heads/"+name]);
}
for (const name of ["../tags/main","release/../main","/main","main/"]) {
  assert.throws(()=>collectGitHub("fixture/repo",name,()=>assert.fail("invalid ref must not read")), /Invalid GitHub target branch/);
}
const target = "b".repeat(40), fork = "c".repeat(40);
const response = (status: string, ahead_by: number, behind_by: number, merge: string, base = sha) =>
  ({ status, ahead_by, behind_by, base_commit: {sha:base}, merge_base_commit: {sha:merge} });

// Only these three paths exist in the fixture. A branch-as-head or reversed comparison fails.
function collect(targetSha: string, comparison: unknown, revision = sha, branch = "release/next") {
  const paths = ["repos/fixture/repo/git/ref/heads/" + branch, calls[1]!,
    "repos/fixture/repo/compare/" + revision.toLowerCase() + "..." + targetSha.toLowerCase()];
  const seen: string[] = [];
  const observation = collectGitHub("fixture/repo", branch, path => {
    assert.equal(path, paths[seen.length]); seen.push(path);
    if (seen.length === 1) return branchRef(branch,targetSha);
    if (seen.length === 2) return [pr];
    if (comparison instanceof Error) throw comparison;
    return comparison;
  }, revision);
  assert.deepEqual(seen, paths);
  return observation;
}

for (const [branch, tip, report, contains] of [
  ["main", sha, response("identical",0,0,sha), true],
  ["main", target, response("ahead",3,0,sha), true],
  ["older/target", fork, response("behind",0,2,fork), false],
  ["different/target", "f".repeat(40), response("diverged",1,4,fork), false],
] as const) {
  const observation = collect(tip, report, sha, branch);
  assert.equal(observation.target_sha, tip);
  assert.deepEqual(observation.revision_comparison, {revision:sha,target_sha:tip,status:report.status,
    ahead_by:report.ahead_by,behind_by:report.behind_by,target_contains_revision:contains});
}
const long = "d".repeat(64), longTarget = "e".repeat(64);
assert.deepEqual(collect(longTarget.toUpperCase(), response("ahead",1,0,long,long.toUpperCase()),long.toUpperCase()).revision_comparison,
  {revision:long,target_sha:longTarget,status:"ahead",ahead_by:1,behind_by:0,target_contains_revision:true});

for (const revision of ["", "main", sha.slice(1), sha+"0", "a".repeat(63), "a".repeat(65), "g".repeat(40), sha+"...main"]) {
  assert.throws(()=>collectGitHub("fixture/repo","main",()=>assert.fail("invalid revision must not read"),revision), /full Git revision SHA/);
}
for (const badTarget of [sha+"0", longTarget, "main"]) {
  assert.throws(()=>collectGitHub("fixture/repo","main",path=>{
    assert.equal(path,"repos/fixture/repo/git/ref/heads/main"); return branchRef("main",badTarget);
  },sha), /invalid target revision/);
}

const ahead = response("ahead",1,0,sha);
for (const bad of [null, [], {message:"Not Found"}, {...ahead,base_commit:null}, {...ahead,base_commit:{sha:target}},
  {...ahead,merge_base_commit:null}, {...ahead,merge_base_commit:{sha:"abc"}}, {...ahead,merge_base_commit:{sha:long}},
  {...ahead,status:"unknown"}, {...ahead,ahead_by:undefined}, {...ahead,ahead_by:"1"}, {...ahead,ahead_by:1.5},
  {...ahead,ahead_by:Number.MAX_SAFE_INTEGER+1}, {...ahead,behind_by:-1}, {...ahead,behind_by:null},
  response("identical",0,0,sha), response("ahead",0,0,sha), response("ahead",1,1,sha), response("ahead",1,0,fork),
  response("behind",0,1,sha), response("behind",0,1,fork), response("behind",0,0,target), response("behind",1,1,target),
  response("diverged",1,1,sha), response("diverged",1,1,target), response("diverged",0,1,fork), response("diverged",1,0,fork)]) {
  assert.throws(()=>collect(target,bad), /Invalid GitHub revision comparison/);
}
for (const bad of [response("ahead",1,0,sha), response("behind",0,1,sha), response("diverged",1,1,fork),
  response("identical",1,0,sha), response("identical",0,1,sha), response("identical",0,0,fork)]) {
  assert.throws(()=>collect(sha,bad), /Invalid GitHub revision comparison/);
}
for (const err of [new Error("404: revision unreachable"), new Error("no common ancestor"), new Error("provider timeout")]) {
  assert.throws(()=>collect(target,err), e=>e===err);
}
console.log("PASS mocked GitHub PR collection and exact revision ancestry: immutable endpoints, all four statuses, invalid responses and unreachable revisions.");

const run = { head_sha: sha, name: "Build / macOS", status: "completed", conclusion: "failure",
  html_url: "https://github.com/fixture/repo/actions/runs/12/job/34" };
const runs = (...check_runs: unknown[]) => ({ total_count: check_runs.length, check_runs });
const review = { state: "COMMENTED", commit_id: sha };
const open = { ...pr, state: "open", merged_at: null, merge_commit_sha: null };
function observe(checks: unknown, reviews: unknown) {
  const paths: string[] = [];
  const result = collectGitHub("fixture/repo", "main", path => {
    paths.push(path);
    if (path.includes("/git/ref/")) return branchRef("main", target);
    if (path.includes("/pulls?")) return [open];
    const data = paths.length === 3 ? checks : reviews;
    if (data instanceof Error) throw data;
    return data;
  });
  assert.deepEqual(paths.slice(2), [`repos/fixture/repo/commits/${sha}/check-runs?filter=latest&per_page=100`,
    "repos/fixture/repo/pulls/42/reviews?per_page=100", paths[1], paths[0]]);
  return result.pull_requests[0]!;
}
const observed = observe(runs(run, { ...run, html_url: "https://github.com/other/repo/runs/12" },
  { ...run, html_url: run.html_url + "?token=secret" }), [review, review, { state: "APPROVED", commit_id: target }]);
assert.deepEqual(observed.checks, { state: "failed", failed: [{ name: run.name, url: run.html_url }] });
assert.deepEqual(observed.reviews, { state: "observed", states: ["COMMENTED"] });
assert.equal(observe(runs(...Array(6).fill(run)), []).checks?.failed.length, 5);
assert.equal(observe(runs(), []).checks?.state, "none");
assert.equal(observe(runs(run), [{ ...review, commit_id: target }]).reviews?.state, "none");
assert.equal(observe(runs({ ...run, status: "queued", conclusion: null }), []).checks?.state, "pending");
assert.equal(observe(runs({ ...run, conclusion: "skipped" }), []).checks?.state, "other");
const limited = observe(runs({ ...run, conclusion: "success" }), new Error("403"));
assert.equal(limited.checks?.state, "passed");
assert.deepEqual(limited.reviews, { state: "unknown", states: [] });
for (const bad of [new Error("429"), { ...runs(run), total_count: 101 }, runs({ ...run, head_sha: target }),
  runs({ ...run, conclusion: "bad" }), null]) {
  const partial = observe(bad, [review]);
  assert.deepEqual(partial.checks, { state: "unknown", failed: [] });
  assert.equal(partial.reviews?.state, "observed");
}
assert.equal(observe(runs(), Array(100).fill(review)).reviews?.state, "unknown");
const boundedCalls: string[] = [];
const bounded = collectGitHub("fixture/repo", "main", path => {
  boundedCalls.push(path);
  if (path.includes("/git/ref/")) return branchRef("main", target);
  if (path.includes("/compare/")) return ahead;
  if (path.includes("/pulls?")) return Array.from({ length: 100 }, (_, i) => ({ ...open, number: i + 1,
    html_url: "https://github.com/fixture/repo/pull/" + (i + 1), head: { sha: i === 99 ? sha : fork } }));
  return [];
}, sha);
assert.equal(boundedCalls.length, 11);
assert.equal(bounded.pull_requests.filter(pr => pr.checks).length, 3);
assert.equal(bounded.pull_requests[99]?.reviews?.state, "none");
console.log("PASS bounded head check runs, safe failure links, review events and unknown coverage");

for (const latest of [[], [open,open], [pr], [{...open, head:{sha:fork}}], [{...open, base:{ref:"release"}}], [open]]) {
  let lists = 0;
  assert.throws(() => collectGitHub("fixture/repo", "main", path => {
    if (path.includes("/git/ref/")) return branchRef("main", lists && latest.length === 1 && latest[0] === open ? fork : target);
    if (path.includes("/pulls?")) return ++lists === 1 ? [open] : latest;
    return path.includes("/reviews") ? [{ ...review, state:"APPROVED" }] : runs({ ...run, conclusion:"success" });
  }), /changed during collection/);
}
console.log("PASS stale PR head, retarget, closure, ambiguous or missing PR and moving target guard");
