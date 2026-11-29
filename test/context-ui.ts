import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script, runInNewContext } from "node:vm";

const previousDir = process.env.AGENT_BUS_DIR;
const previousCwd = process.cwd();
const temp = mkdtempSync(join(tmpdir(), "agent-bus-context-ui-"));
process.env.AGENT_BUS_DIR = temp;
writeFileSync(join(temp, ".agent-bus.json"), "{}\n");
process.chdir(temp);
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const { contextClientJs, contextResponse, renderGitOverview, renderKnowledgeDetail } = await import("../src/cli/context-ui.js");
const server = createUiServer({ project: "must-not-inherit", team: "must-not-inherit" });
let checks = 0;
function check(name: string, fn: () => void) { fn(); checks++; console.log(`PASS ${name}`); }

try {
  const scope = { project: "Context-UI", team: "engineering" };
  bus.register({ name: "ui-owner", ...scope });
  bus.register({ name: "ui-other-team", project: scope.project, team: "private-team" });
  bus.register({ name: "ui-other-project", project: "Private-project", team: scope.team });
  bus.register({ name: "ui-unteamed", project: scope.project });
  const task = bus.createTask({ requested_by: "ui-owner", title: "Tracked UI task", ...scope, mode: "investigate_only" });
  bus.claimTask({ agent: "ui-owner", task_id: task.id });
  const hostile = `<img src=x onerror="globalThis.__injected=true"> & 'quoted'`;
  const entry = { ...scope, by_agent: "ui-owner", key: `plan<&"'`, repo_id: "repo-ui", kind: "plan" as const, status: "active" as const,
    title: `Project plan ${hostile}`, summary: "Searchable alpha summary", content: `BODY-ONLY ${hostile}`, paths: ["src/main.ts"],
    evidence: [{ source: "url" as const, ref: "javascript:alert(1)", label: hostile }], task_id: task.id };
  bus.writeKnowledge({ ...entry, expected_version: 0 });
  bus.writeKnowledge({ ...entry, title: "Current project plan", expected_version: 1, content: `LATEST-BODY ${hostile}` });
  bus.writeKnowledge({ ...scope, by_agent: "ui-owner", key: "project-note", expected_version: 0, kind: "lesson", status: "active", title: "Project-level lesson", summary: "Reusable lesson", content: "Project-level content" });
  for (const variant of [
    { by_agent: "ui-other-team", project: scope.project, team: "private-team", title: "PRIVATE-TEAM" },
    { by_agent: "ui-other-project", project: "Private-project", team: scope.team, title: "PRIVATE-PROJECT" },
    { by_agent: "ui-unteamed", project: scope.project, title: "UNTEAMED-ONLY" },
  ]) bus.writeKnowledge({ ...entry, ...variant, team: "team" in variant ? variant.team : undefined, task_id: undefined, expected_version: 0 });
  bus.remember({ by_agent: "ui-owner", kind: "handoff", content: `Legacy handoff ${hostile}`, pinned: true, ...scope });
  bus.recordDecision({ by_agent: "ui-owner", decision: "Legacy decision", ...scope });
  const snapshot = {
    observed_at: Date.now(), head: "a".repeat(40), branch: "feature/ui", target_ref: "origin/main", target_sha: "b".repeat(40),
    upstream: "origin/feature/ui", upstream_sha: "c".repeat(40), dirty: { staged: 1, unstaged: 2, untracked: 0, conflicted: 0 },
    changed_paths: ["src/main.ts"], ahead: 2, behind: 1, target_ancestor: false, consistent: true, errors: [],
    coverage: { files_truncated: false, ignored_files: false as const, remote: "cached" as const }, dirty_fingerprint: "f".repeat(64),
  };
  bus.recordGitObservation({ ...scope, by_agent: "ui-owner", repo_id: "repo-ui", clone_id: "clone-laptop", worktree_id: "worktree-ui", task_id: task.id, observation: snapshot });
  bus.recordGitObservation({ ...scope, by_agent: "ui-owner", repo_id: "repo-ui", clone_id: "clone-offline", worktree_id: "worktree-stale", observation: { ...snapshot, observed_at: Date.now() - 600000, dirty: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }, changed_paths: [] } });
  bus.recordGitObservation({ ...scope, by_agent: "ui-owner", repo_id: "repo-ui", clone_id: "clone-unknown", worktree_id: "worktree-unknown", observation: { ...snapshot, consistent: false, errors: [hostile], ahead: null, behind: null, target_ancestor: null } });
  bus.recordGitObservation({ project: scope.project, team: "private-team", by_agent: "ui-other-team", repo_id: "repo-ui", clone_id: "PRIVATE-CLONE", worktree_id: "PRIVATE-WORKTREE", observation: { ...snapshot, branch: "PRIVATE-BRANCH", changed_paths: ["src/main.ts", "secret.ts"] } });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const query = new URLSearchParams(scope);
  const request = async (path: string, params = query) => {
    const response = await fetch(`${base}/api/context/${path}?${params}`);
    return { status: response.status, body: await response.json() as { html: string; error?: { message: string } } };
  };
  const search = await request("knowledge");
  check("search contains current summaries, not detail bodies or other scopes", () => {
    assert.equal(search.status, 200);
    assert.match(search.body.html, /Current project plan/);
    assert.match(search.body.html, /v2/);
    assert.doesNotMatch(search.body.html, /LATEST-BODY|PRIVATE-TEAM|PRIVATE-PROJECT|UNTEAMED-ONLY/);
    assert.match(search.body.html, /data-knowledge-key="plan&lt;&amp;&quot;&#39;"/);
  });
  const detailQuery = new URLSearchParams({ ...scope, repo_id: entry.repo_id, key: entry.key });
  const detail = await request("detail", detailQuery);
  check("human publication is displayed only for a ledger-marked revision, not an actor name", () => {
    const record = bus.getKnowledge({ ...scope, key: entry.key, repo_id: entry.repo_id });
    assert(record);
    assert.doesNotMatch(renderKnowledgeDetail({ ...record, by_agent: "local_operator" }), /Published by the Local operator/);
    assert.match(renderKnowledgeDetail({ ...record, publication: { origin: "human_publication", verification: "reported_only", published_at: record.created_at } }),
      /Published by the Local operator\. Claims are reported, not independently verified/);
  });
  check("detail content, evidence and identifiers are escaped and inert", () => {
    assert.match(detail.body.html, /LATEST-BODY/);
    assert.match(detail.body.html, /&lt;img/);
    assert.match(detail.body.html, /javascript:alert\(1\)/);
    assert.doesNotMatch(detail.body.html, /<img|<script|href=|onclick=/);
    assert.match(detail.body.html, /Previous revision/);
    assert.match(detail.body.html, /caller-reported/);
  });
  detailQuery.set("version", "1");
  const revision = await request("detail", detailQuery);
  check("old revision is addressable", () => assert.match(revision.body.html, /BODY-ONLY/));
  detailQuery.set("team", "missing-team");
  const denied = await request("detail", detailQuery);
  check("detail key cannot cross team scope", () => assert.match(denied.body.html, /not found/));
  const unteamed = await request("knowledge", new URLSearchParams({ project: scope.project }));
  check("omitted team is unteamed, not wildcard", () => {
    assert.match(unteamed.body.html, /UNTEAMED-ONLY/);
    assert.doesNotMatch(unteamed.body.html, /Current project plan|PRIVATE-TEAM/);
  });
  for (const params of [new URLSearchParams(), new URLSearchParams({ project: "*" }), new URLSearchParams({ ...scope, team: "*" })]) {
    const invalid = await request("knowledge", params);
    check("project required and wildcard scopes rejected", () => assert.equal(invalid.status, 400));
  }
  const posted = await fetch(`${base}/api/context/knowledge?${query}`, { method: "POST" });
  check("context API is read-only", () => assert.equal(posted.status, 400));
  const filtered = await request("knowledge", new URLSearchParams({ ...scope, query: "does-not-exist" }));
  check("search empty state", () => assert.match(filtered.body.html, /No knowledge/));
  const pathFiltered = await request("knowledge", new URLSearchParams({ ...scope, path: "src/main.ts", kind: "plan", repo_id: "repo-ui", status: "active", query: "alpha" }));
  check("knowledge search combines repository, path, kind, status and query", () => {
    assert.match(pathFiltered.body.html, /Current project plan/);
    assert.doesNotMatch(pathFiltered.body.html, /Project-level lesson/);
  });
  const brief = await request("brief");
  check("bounded project brief includes scoped legacy memory and tasks", () => {
    assert.match(brief.body.html, /Legacy handoff &lt;img/);
    assert.match(brief.body.html, /Tracked UI task/);
    assert.doesNotMatch(brief.body.html, /PRIVATE-TEAM|PRIVATE-PROJECT/);
  });
  const changes = await request("changes");
  check("revisions view includes prior versions without bodies", () => {
    assert.match(changes.body.html, /v1/); assert.match(changes.body.html, /v2/);
    assert.doesNotMatch(changes.body.html, /BODY-ONLY|LATEST-BODY/);
  });
  const git = await request("git");
  check("Git shows exact identities, owner, refs, staleness and unknowns separately", () => {
    for (const text of ["clone-laptop", "worktree-ui", "ui-owner", "origin/main", "origin/feature/ui", "Observed dirty", "Stale / current state unknown", "Not established", "Cached refs", "&lt;img"]) assert(git.body.html.includes(text), text);
    assert.doesNotMatch(git.body.html, /PRIVATE-CLONE|PRIVATE-WORKTREE|PRIVATE-BRANCH|secret\.ts|<img/);
    assert.match(git.body.html, /cross-team overlap/);
  });
  const gitFiltered = await request("git", new URLSearchParams({ ...scope, clone_id: "clone-laptop" }));
  check("Git clone filter", () => assert.doesNotMatch(gitFiltered.body.html, /clone-offline|clone-unknown/));
  check("empty Git is unknown, not clean", () => {
    const rendered = renderGitOverview({ observations: [], conflicts: [], stale_after_ms: 300000, truncated: false, has_more: false, next_cursor: null, conflicts_truncated: false, provenance: "caller_reported" });
    assert.match(rendered, /unknown/); assert.doesNotMatch(rendered, /Observed clean/);
  });
  check("fresh observation ages into stale without reload", () => {
    const node = { dataset: { gitAge: "299999", gitThreshold: "300000", gitStatus: "clean", gitStale: "false" }, textContent: "", classList: { toggle() {} } };
    const vm = { document: { querySelectorAll: (selector: string) => selector === '[data-git-age]' ? [node] : [] }, performance: { now: () => 10 } };
    runInNewContext(contextClientJs() + "; contextUi.loadedClock=0; contextFreshness();", vm);
    assert.equal(node.textContent, "Stale / current state unknown");
  });
  check("provider evidence remains separate from integration and deployment", () => {
    const overview = bus.gitOverview(scope);
    overview.observations[0]!.observation.provider = { source: "github_api", repository: "owner/repo", observed_at: Date.now(), target_branch: "main", target_sha: "d".repeat(40), truncated: true,
      pull_requests: [{ number: 42, url: hostile, state: "closed", head_sha: "e".repeat(40), base_ref: "main", merged_at: "2026-11-04T00:00:00Z", merge_commit_sha: "f".repeat(40) }] };
    const rendered = renderGitOverview(overview);
    assert.match(rendered, /Provider merge time/); assert.match(rendered, /2026-11-04T00:00:00Z/);
    assert.match(rendered, /merge method, reversal and deployment are not inferred/);
    assert.doesNotMatch(rendered, /<img/);
  });
  const pagingScope = { project: "Paging-UI", team: "paging" };
  bus.register({ name: "ui-paging", ...pagingScope });
  for (let i = 0; i < 35; i++) bus.writeKnowledge({ ...pagingScope, by_agent: "ui-paging", key: `entry-${i}`, expected_version: 0, kind: "lesson", status: "active", title: `Page entry ${i}`, summary: "Page summary", content: "Paging detail" });
  const paging = await request("knowledge", new URLSearchParams(pagingScope));
  const next = /data-context-cursor="(\d+)"/.exec(paging.body.html)?.[1];
  check("knowledge exposes a bounded next-results cursor", () => assert(next));
  const page2 = await request("knowledge", new URLSearchParams({ ...pagingScope, before_cursor: next! }));
  check("knowledge next cursor advances without repeating the first page", () => {
    assert.match(page2.body.html, /Page entry 0/);
    assert.doesNotMatch(page2.body.html, /Page entry 34/);
  });
  const revisions1 = await request("changes", new URLSearchParams(pagingScope));
  const after = /data-context-cursor="(\d+)"/.exec(revisions1.body.html)?.[1];
  assert(after);
  const revisions2 = await request("changes", new URLSearchParams({ ...pagingScope, after_cursor: after }));
  check("revision cursor advances in the opposite direction to search", () => {
    assert.match(revisions2.body.html, /Page entry 34/);
    assert.doesNotMatch(revisions2.body.html, /Page entry 0</);
  });
  const page = await (await fetch(base)).text();
  const script = await (await fetch(`${base}/app.js`)).text();
  check("views are discoverable and full browser script parses", () => {
    assert.match(page, /data-view="knowledge"/); assert.match(page, /data-view="git"/);
    new Script(script);
    assert.match(script, /renderChat/); assert.match(script, /renderKanban/); assert.match(script, /renderPeople/);
  });
  for (const path of ["/api/scopes", "/api/state?project=Context-UI&team=engineering", "/api/metrics?project=Context-UI&team=engineering", "/api/messages?project=Context-UI&team=engineering", `/api/tasks/${task.id}`]) {
    const response = await fetch(base + path);
    check(`legacy route ${path.split("?")[0]}`, () => assert.equal(response.status, 200));
  }
  check("invalid revision and query validation", () => {
    assert.throws(() => contextResponse(new URL("http://local/api/context/detail?project=Context-UI&key=plan&version=NaN")), /version/);
    assert.throws(() => contextResponse(new URL("http://local/api/context/knowledge?project=Context-UI&kind=invalid")), /kind/);
  });
  console.log(`PASS ${checks} context UI checks; temporary AGENT_BUS_DIR only`);
  if (process.argv.includes("--serve")) {
    console.log(`ISOLATED_UI_URL=${base}/#p=Context-UI&t=engineering&v=knowledge`);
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
