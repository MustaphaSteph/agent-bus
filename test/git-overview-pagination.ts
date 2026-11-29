import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import type { GitOverviewResult, GitSnapshot } from "../src/core/project-context.js";

const previousDir = process.env.AGENT_BUS_DIR;
const previousCwd = process.cwd();
const temp = mkdtempSync(join(tmpdir(), "agent-bus-git-pages-"));
process.env.AGENT_BUS_DIR = temp;
writeFileSync(join(temp, ".agent-bus.json"), "{}\n");
process.chdir(temp);
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const { dispatchProjectContext, projectContextTools } = await import("../src/mcp/project-context.js");
const { registerProjectContextCommands } = await import("../src/cli/project-context.js");
const server = createUiServer();
const scope = { project: "Git-pages", team: "core", repo_id: "repo-pages", clone_id: "clone-pages" };
const at = Date.now() - 1000;
const snapshot = (dirty = false, observed_at = at): GitSnapshot => ({
  observed_at, head: "a".repeat(40), branch: "work", target_ref: "origin/main", target_sha: null,
  upstream: null, upstream_sha: null, dirty: { staged: dirty ? 1 : 0, unstaged: 0, untracked: 0, conflicted: 0 },
  changed_paths: dirty ? ["src/old-dirty.ts"] : [], ahead: null, behind: null, target_ancestor: null,
  consistent: true, errors: [], coverage: { files_truncated: false, ignored_files: false, remote: "cached" },
});
let checks = 0;
function check(name: string, run: () => void) { run(); checks++; console.log(`PASS ${name}`); }

try {
  bus.register({ name: "pages-writer", project: scope.project, team: scope.team });
  const ids: number[] = [];
  for (let i = 0; i < 105; i++) {
    ids.push(bus.recordGitObservation({ ...scope, by_agent: "pages-writer", worktree_id: `tree-${i}`, observation: snapshot(i === 0) }).id);
  }
  // A later insert with an older observation time must never become a current row.
  const history = bus.recordGitObservation({ ...scope, by_agent: "pages-writer", worktree_id: "tree-100", observation: snapshot(false, at - 1000) });
  check("105 equal-timestamp worktrees page completely at default and maximum limits", () => {
    for (const limit of [17, 50, 100]) {
      const found: number[] = [];
      let cursor: string | undefined;
      for (let n = 0; n < 20; n++) {
        const page = bus.gitOverview({ ...scope, limit, before_cursor: cursor });
        assert.equal(page.has_more, page.truncated);
        found.push(...page.observations.map(row => row.id));
        if (!page.has_more) { assert.equal(page.next_cursor, null); break; }
        const last = page.observations.at(-1)!;
        assert.equal(page.next_cursor, `${last.observation.observed_at}:${last.id}`);
        assert.notEqual(page.next_cursor, cursor);
        cursor = page.next_cursor!;
      }
      assert.deepEqual(found, [...ids].reverse());
      assert.equal(new Set(found).size, 105);
      assert(!found.includes(history.id));
    }
  });
  const first = bus.gitOverview({ ...scope, limit: 100 });
  const last = bus.gitOverview({ ...scope, limit: 100, before_cursor: first.next_cursor! });
  check("oldest dirty worktree remains reachable beyond 100 results", () => {
    assert.equal(first.observations.length, 100);
    assert.equal(last.observations.length, 5);
    assert.equal(last.observations.at(-1)?.worktree_id, "tree-0");
    assert.equal(last.observations.at(-1)?.status, "dirty");
  });
  const older = bus.recordGitObservation({ ...scope, by_agent: "pages-writer", worktree_id: "older-time", observation: snapshot(true, at - 2000) });
  check("observation time takes precedence over insertion ID", () => {
    const result = bus.gitOverview({ ...scope, before_cursor: `${at}:${ids[0]}` });
    assert.deepEqual(result.observations.map(row => row.id), [older.id]);
    assert.equal(result.next_cursor, null);
    assert.equal(result.has_more, false);
  });
  check("strict cursor parsing rejects malformed or unsafe pairs", () => {
    for (const cursor of ["", "1", "-1:2", "1:0", "1:2:3", "01:2", "1:02", "1e3:2", "1.5:2", "1:2 ", "9007199254740992:1", "1:9007199254740992", 12, { observed_at: at, id: 1 }]) {
      assert.throws(() => bus.gitOverview({ ...scope, before_cursor: cursor as string }), /before_cursor/);
    }
    assert.equal(bus.gitOverview({ ...scope, before_cursor: "0:1" }).observations.length, 0);
  });
  check("scope and identity filters remain exact on continued pages", () => {
    assert.equal(bus.gitOverview({ ...scope, team: undefined, before_cursor: first.next_cursor! }).observations.length, 0);
    assert.equal(bus.gitOverview({ ...scope, project: "missing", before_cursor: first.next_cursor! }).observations.length, 0);
    assert.equal(bus.gitOverview({ ...scope, repo_id: "missing", before_cursor: first.next_cursor! }).observations.length, 0);
    assert.equal(bus.gitOverview({ ...scope, clone_id: "missing", before_cursor: first.next_cursor! }).observations.length, 0);
    assert.deepEqual(bus.gitOverview({ ...scope, worktree_id: "tree-0", before_cursor: first.next_cursor! }).observations.map(row => row.worktree_id), ["tree-0"]);
  });
  check("MCP discovery and dispatch expose opaque continuation", () => {
    const metadata = projectContextTools.find(tool => tool.name === "git_overview")!;
    assert.deepEqual((metadata.inputSchema.properties.before_cursor as { type: string }).type, "string");
    const result = dispatchProjectContext("git_overview", { ...scope, limit: 100, before_cursor: first.next_cursor }) as GitOverviewResult;
    assert(result.observations.some(row => row.worktree_id === "tree-0"));
    assert.equal(result.next_cursor, null);
    assert.throws(() => dispatchProjectContext("git_overview", { ...scope, before_cursor: "bad" }), /before_cursor/);
  });
  const cli = new Command().exitOverride();
  registerProjectContextCommands(cli);
  const originalLog = console.log;
  let output = "";
  try {
    console.log = value => { output += String(value); };
    await cli.parseAsync(["git-overview", "--project", scope.project, "--team", scope.team, "--repo", scope.repo_id,
      "--clone", scope.clone_id, "--limit", "100", "--before", first.next_cursor!], { from: "user" });
  } finally { console.log = originalLog; }
  check("CLI --before passes token unchanged through validation", () => {
    const result = JSON.parse(output) as GitOverviewResult;
    assert.equal(result.observations.length, 6);
    assert(result.observations.some(row => row.worktree_id === "tree-0"));
    assert.equal(result.has_more, false);
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const query = new URLSearchParams(scope);
  const pages: string[] = [];
  for (let n = 0; n < 5; n++) {
    const response = await fetch(`${base}/api/context/git?${query}`);
    assert.equal(response.status, 200);
    const { html } = await response.json() as { html: string };
    pages.push(html);
    const cursor = /data-git-cursor="([0-9]+:[0-9]+)"/.exec(html)?.[1];
    if (!cursor) break;
    query.set("before_cursor", cursor);
  }
  check("HTTP UI pages expose Load more and reach every worktree", () => {
    assert.equal(pages.length, 3);
    assert.deepEqual(pages.map(page => (page.match(/class="ctx-entry ctx-git"/g) ?? []).length), [50, 50, 6]);
    assert.match(pages[0]!, />Load more</);
    assert.match(pages[2]!, />tree-0</);
    assert.match(pages[2]!, /Observed dirty/);
    assert.doesNotMatch(pages[2]!, /data-git-cursor/);
  });
  const bad = await fetch(`${base}/api/context/git?project=Git-pages&before_cursor=bad`);
  check("HTTP rejects malformed cursor without dropping it", () => assert.equal(bad.status, 400));
  const liveFirst = bus.gitOverview({ ...scope, limit: 50 });
  const moved = bus.recordGitObservation({ ...scope, by_agent: "pages-writer", worktree_id: "tree-3", observation: snapshot(false, at + 1) });
  check("new reports appear on refresh, and superseded history cannot resurface behind cursor", () => {
    const continued = bus.gitOverview({ ...scope, limit: 100, before_cursor: liveFirst.next_cursor! });
    assert(!continued.observations.some(row => row.worktree_id === "tree-3"));
    assert.equal(bus.gitOverview({ ...scope, limit: 1 }).observations[0]?.id, moved.id);
  });
  console.log(`PASS ${checks} Git pagination checks; temporary AGENT_BUS_DIR only`);
  if (process.argv.includes("--serve")) {
    console.log(`ISOLATED_UI_URL=${base}/#p=Git-pages&t=core&v=git`);
    await new Promise<void>(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  }
} finally {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  closeDb();
  process.chdir(previousCwd);
  rmSync(temp, { recursive: true, force: true });
  if (previousDir === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = previousDir;
}
