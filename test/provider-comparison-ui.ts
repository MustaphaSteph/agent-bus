import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitProviderObservation, GitSnapshot } from "../src/core/project-context.js";

const previousDir = process.env.AGENT_BUS_DIR;
const temp = mkdtempSync(join(tmpdir(), "agent-bus-provider-comparison-"));
process.env.AGENT_BUS_DIR = temp;
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const { renderGitOverview } = await import("../src/cli/context-ui.js");
const scope = { project: "comparison-ui", team: "engineering" };
const server = createUiServer(scope);
const head = "a".repeat(64), target = "b".repeat(64), cached = "c".repeat(64), prHead = "d".repeat(64);
const providerTime = Date.UTC(2024, 1, 1);
const hostile = '<img src=x onerror="window.badEvidence=true">';
const runUrl = "https://github.com/org/repo/actions/runs/12/job/34";
const runName = "Build / " + hostile + "x".repeat(80);
type Comparison = NonNullable<GitProviderObservation["revision_comparison"]>;
const ahead: Comparison = { revision: head, target_sha: target, status: "ahead", ahead_by: 3, behind_by: 0, target_contains_revision: true };
const behind: Comparison = { ...ahead, status: "behind", ahead_by: 0, behind_by: 4, target_contains_revision: false };

try {
  bus.register({ ...scope, name: "reporter" });
  for (const [repo, comparison] of [["contained", ahead], ["not-contained", behind], ["unknown", undefined]] as const) {
    const observation: GitSnapshot = {
      head, branch: "feature", observed_at: Date.now(), target_ref: "origin/main", target_sha: cached,
      target_ancestor: !comparison?.target_contains_revision, upstream: null, upstream_sha: null, ahead: null, behind: null,
      dirty: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }, changed_paths: [], consistent: true, errors: [],
      coverage: { files_truncated: false, ignored_files: false, remote: "cached" },
      provider: { source: "github_api", repository: "org/repo", observed_at: providerTime, target_branch: "main", target_sha: target,
        revision_comparison: comparison, truncated: false, pull_requests: [{ number: 19, url: "https://github.com/org/repo/pull/19",
          ...(repo === "contained" ? {
            checks: { state: "failed" as const, failed: [{ name: runName, url: runUrl }] },
            reviews: { state: "observed" as const, states: ["COMMENTED" as const, "CHANGES_REQUESTED" as const] },
          } : repo === "unknown" ? { checks: { state: "unknown" as const, failed: [] } } : {}),
          state: "closed", head_sha: prHead, base_ref: hostile, merged_at: new Date(providerTime).toISOString(), merge_commit_sha: target }] },
    };
    bus.recordGitObservation({ ...scope, by_agent: "reporter", repo_id: repo, clone_id: "clone", worktree_id: "tree", observation });
  }

  // Exercise the renderer boundary even though normal ingestion rejects misbound comparisons.
  const overview = bus.gitOverview({ ...scope, repo_id: "contained" });
  const row = overview.observations[0];
  assert(row?.observation.provider);
  const { gitSnapshotSchema } = await import("../src/core/project-context.js");
  const pr = row.observation.provider.pull_requests[0]!;
  for (const url of ["javascript:alert(1)", runUrl + "?token=secret", "https://github.com/org/other/runs/12"]) {
    const observation = { ...row.observation, provider: { ...row.observation.provider,
      pull_requests: [{ ...pr, checks: { state: "failed" as const, failed: [{ name: runName, url }] } }] } };
    assert(!gitSnapshotSchema.safeParse(observation).success);
    assert(!renderGitOverview({ ...overview, observations: [{ ...row, observation }] }).includes("ctx-check-run"));
  }
  for (const invalid of [{ head_sha: "abc" }, { reviews: { state: "unknown", states: ["APPROVED"] } },
    { checks: { state: "passed", failed: pr.checks!.failed } }, { checks: { state: "failed", failed: Array(6).fill(pr.checks!.failed[0]) } }]) {
    assert(!gitSnapshotSchema.safeParse({ ...row.observation, provider: { ...row.observation.provider,
      pull_requests: [{ ...pr, ...invalid }] } }).success);
  }
  for (const mismatched of [{ ...ahead, revision: prHead }, { ...ahead, target_sha: cached }, { ...ahead, revision: head.toUpperCase() }]) {
    const observation = { ...row.observation, provider: { ...row.observation.provider, revision_comparison: mismatched } };
    const html = renderGitOverview({ ...overview, observations: [{ ...row, observation }] });
    assert.match(html, /Target containment unknown/);
    assert.doesNotMatch(html, /Selected target SHA contains revision|Revision comparison/);
  }
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  for (const [repo, value] of [["contained", "Yes"], ["not-contained", "No"], ["unknown", null]] as const) {
    const response = await fetch(`${base}/api/context/git?${new URLSearchParams({ ...scope, repo_id: repo })}`);
    assert.equal(response.status, 200);
    const { html } = await response.json() as { html: string };
    assert.match(html, /&lt;img src=x onerror=&quot;/);
    assert.doesNotMatch(html, /<img/);
    assert.equal(html.includes("Head check runs"), repo !== "not-contained");
    assert.equal(html.includes("ctx-check-run"), repo === "contained");
    if (repo === "contained") {
      assert(html.includes("Commented / Changes requested"));
      assert(html.includes(`href="${runUrl}" target="_blank" rel="noopener noreferrer"`));
    }
    if (repo === "unknown") assert(html.includes("Head check runs</dt><dd>Unknown"));
    assert.match(html, /Reverted \/ deployed<\/dt><dd>Not established/);
    if (value === null) {
      assert.match(html, /Target containment unknown/);
      assert.doesNotMatch(html, /Selected target SHA contains revision/);
    } else {
      assert(html.includes(`Selected target SHA contains revision</dt><dd>${value}</dd>`));
      assert(html.includes(`Revision SHA</dt><dd>${head}</dd>`));
      assert(html.includes(`Selected target SHA</dt><dd>${target}</dd>`));
      assert(html.includes(`Provider observed at</dt><dd>${new Date(providerTime).toISOString()}</dd>`));
      const cmp = value === "Yes" ? ahead : behind;
      assert(html.includes(`Target relative to revision</dt><dd>${cmp.status}</dd>`));
      assert(html.includes(`Target ahead / behind</dt><dd>${cmp.ahead_by} / ${cmp.behind_by}</dd>`));
      assert.match(html, /Caller-reported provider observation; not independently verified by this server/);
    }
  }
  console.log("PASS Local HTTP provider comparison, exact identity guards and escaped evidence");

  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const browser = await chromium.launch({ channel: process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome" });
    try {
      for (const width of [1280, 390]) {
        const page = await browser.newPage({ viewport: { width, height: 820 } });
        await page.goto(base + "/#p=comparison-ui&t=engineering&v=git");
        for (const [repo, value] of [["contained", "Yes"], ["not-contained", "No"], ["unknown", null]] as const) {
          const card = page.locator("article.ctx-git").filter({ has: page.getByRole("heading", { name: repo, exact: true }) });
          await card.getByText("Provider PR evidence (1)", { exact: true }).click();
          assert(await card.getByText(hostile, { exact: true }).isVisible());
          assert.equal(await card.locator("img").count(), 0);
          if (repo === "contained") {
            const link = card.getByRole("link", { name: runName, exact: true });
            assert(await link.isVisible());
            assert.equal(await link.getAttribute("href"), runUrl);
            assert(await link.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1));
            assert(await card.getByText("Commented / Changes requested", { exact: true }).isVisible());
          }
          if (value === null) {
            assert(await card.getByText(/Target containment unknown/).isVisible());
            assert.equal(await card.getByRole("heading", { name: "Revision comparison" }).count(), 0);
          } else {
            const section = card.locator(".ctx-provider-comparison");
            assert(await section.getByText(head, { exact: true }).isVisible());
            assert(await section.getByText(target, { exact: true }).isVisible());
            assert(await section.getByText(value, { exact: true }).isVisible());
            assert(await section.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1));
          }
        }
        await page.close();
        console.log(`PASS Chrome provider disclosure at ${width}px`);
      }
    } finally { await browser.close(); }
  }
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  closeDb();
  if (previousDir === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previousDir;
  rmSync(temp, { recursive: true, force: true });
}
