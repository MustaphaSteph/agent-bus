import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitSnapshot, WriteKnowledgeOptions } from "../src/core/project-context.js";

const child = process.argv.includes("--cas-child");
const previousDir = process.env.AGENT_BUS_DIR;
const dir = child ? process.env.AGENT_BUS_DIR! : mkdtempSync(join(tmpdir(), "agent-bus-context-"));
assert(dir && dir.includes("agent-bus-context-"), "tests require temporary storage");
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const base: WriteKnowledgeOptions = {
  by_agent: "writer", project: "project", team: "red", repo_id: "repo", key: "plan",
  expected_version: 0, kind: "plan", status: "active", title: "Plan", summary: "Current summary",
  content: "private body alpha", paths: ["src/bus.ts"], evidence: [{ source: "agent", ref: "unverified assertion" }],
};
if (child) {
  try {
    bus.writeKnowledge({ ...base, key: "concurrent", expected_version: 1 });
    console.log("won");
  } catch (error) {
    if (error instanceof Error && error.message.includes("KNOWLEDGE_VERSION_CONFLICT")) console.log("conflict");
    else throw error;
  } finally { closeDb(); }
} else {
  let count = 0;
  const test = async (name: string, run: () => void | Promise<void>) => { await run(); count++; console.log(`PASS ${name}`); };
  const scope = { project: "project", team: "red" };
  const detail = { ...scope, repo_id: "repo", key: "plan" };
  const snapshot = (changes: Partial<GitSnapshot> = {}): GitSnapshot => ({
    observed_at: Date.now() - 1000, head: "a".repeat(40), branch: "feature", target_ref: "origin/main",
    target_sha: "b".repeat(40), upstream: "origin/feature", upstream_sha: "a".repeat(40),
    dirty: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }, changed_paths: [], ahead: 0, behind: 0,
    target_ancestor: false, consistent: true, errors: [],
    coverage: { files_truncated: false, ignored_files: false, remote: "cached" }, ...changes,
  });
  const observe = (observation: GitSnapshot, extras = {}) => bus.recordGitObservation({
    by_agent: "writer", ...scope, repo_id: "repo", clone_id: "clone", worktree_id: "tree", observation, ...extras,
  });
  try {
    bus.register({ name: "writer", ...scope });
    bus.register({ name: "other", project: "other", team: "blue" });
    await test("provider comparison is optional, exact-revision-bound and structurally consistent", () => {
      const revision="a".repeat(40),target_sha="b".repeat(40);
      const comparison={revision,target_sha,status:"ahead" as const,ahead_by:2,behind_by:0,target_contains_revision:true};
      const provider={source:"github_api" as const,repository:"fixture/repo",observed_at:Date.now(),
        target_branch:"main",target_sha,pull_requests:[],truncated:false,revision_comparison:comparison};
      assert.deepEqual(observe(snapshot({provider})).observation.provider?.revision_comparison,comparison);
      for(const target of [revision.toUpperCase(), "b".repeat(64)]) {
        assert.throws(()=>observe(snapshot({provider:{...provider,target_sha:target,
          revision_comparison:{...comparison,target_sha:target}}})),{code:"INVALID_INPUT"});
      }
      const identical={...comparison,target_sha:revision.toUpperCase(),status:"identical" as const,ahead_by:0};
      assert.deepEqual(observe(snapshot({provider:{...provider,target_sha:identical.target_sha,
        revision_comparison:identical}})).observation.provider?.revision_comparison,identical);
      for(const patch of [{revision:"c".repeat(40)},{target_sha:"d".repeat(40)},{behind_by:1},{target_contains_revision:false},{status:"identical"}]) {
        assert.throws(()=>observe(snapshot({provider:{...provider,revision_comparison:{...comparison,...patch}}} as Partial<GitSnapshot>)),{code:"INVALID_INPUT"});
      }
      const older=observe(snapshot());
      assert.equal(older.observation.provider,undefined);
    });
    await test("CAS append-only history, current search, archival changes and detail", () => {
      const first = bus.writeKnowledge(base);
      assert.equal(first.version, 1);
      assert.equal(first.provenance, "caller_reported");
      assert.throws(() => bus.writeKnowledge(base), /KNOWLEDGE_VERSION_CONFLICT/);
      const second = bus.writeKnowledge({ ...base, expected_version: 1, summary: "New summary", content: "private body beta" });
      assert.equal(second.version, 2);
      assert.equal(bus.getKnowledge({ ...detail, version: 1 })?.content, base.content);
      assert.equal(bus.getKnowledge(detail)?.version, 2);
      assert.equal(bus.searchKnowledge({ ...scope, query: "alpha" }).items.length, 0);
      assert.equal(bus.searchKnowledge({ ...scope, query: "beta" }).items.length, 1);
      const archive = bus.writeKnowledge({ ...base, expected_version: 2, status: "archived" });
      assert.equal(bus.searchKnowledge(scope).items.length, 0);
      const changes = bus.knowledgeChanges({ ...scope, after_cursor: first.id });
      assert.deepEqual(changes.items.map(item => item.id), [second.id, archive.id]);
      assert.equal(changes.items[1]?.status, "archived");
      assert.equal(changes.next_cursor, archive.id);
      assert.equal(bus.getKnowledge(detail)?.status, "archived");
      assert.throws(() => getDb().prepare("UPDATE knowledge_revisions SET title = 'bad'").run(), /append-only/);
      assert.throws(() => getDb().prepare("DELETE FROM knowledge_revisions").run(), /append-only/);
    });
    await test("commit search filters exact reported references before pagination and ignores invalid evidence", () => {
      const s = { project: "commit-fixture", team: "test", repo_id: "source" };
      const commit = "AbC123456789", ref = (value: string) => ({ source: "commit" as const, ref: value });
      const put = (key: string, extra: Partial<WriteKnowledgeOptions> = {}) =>
        bus.writeKnowledge({ ...base, ...s, key, by_agent: "commit-writer", evidence: [ref(commit)], ...extra });
      bus.register({ name: "commit-writer", project: s.project, team: s.team });
      put("old"); put("new"); put("subpath", { paths: ["elsewhere"] });
      put("archive", { status: "archived" }); put("wrong-repo", { repo_id: "other" }); put("wrong-team", { team: "other" });
      put("changed"); put("changed", { expected_version: 1, evidence: [] });
      put("text-only", { title: commit, content: commit, evidence: [{ source: "other", ref: commit }, { ...ref("deadbee"), label: commit }] });
      put("prefix", { evidence: [ref(commit+"f")] }); put("suffix", { evidence: [ref("f"+commit)] });
      put("long", { evidence: [ref("f".repeat(64))] });
      for (const [i, raw] of ["broken JSON", JSON.stringify({ item: ref(commit) }), JSON.stringify(["not JSON", null, 1, {source:"commit",ref:1234567}])].entries()) {
        getDb().prepare(`INSERT INTO knowledge_revisions(project,team,repo_id,key,version,kind,status,title,summary,content,paths,evidence,pinned,by_agent,created_at)
          VALUES(?,?,?, ?,1,'plan','active','Legacy','Legacy','Legacy',?,?,0,'commit-writer',1)`)
          .run(s.project,s.team,s.repo_id,"legacy-"+i,JSON.stringify(base.paths),raw);
      }
      const opts = { ...s, commit: commit.toLowerCase(), path: "src/bus.ts", query: "Current summary", limit: 1 };
      const first = bus.searchKnowledge(opts);
      assert.deepEqual(first.items.map(x => x.key), ["new"]); assert(first.has_more);
      const last = bus.searchKnowledge({ ...opts, before_cursor: first.next_cursor! });
      assert.deepEqual(last.items.map(x => x.key), ["old"]); assert(!last.has_more);
      const keys = (value: string) => bus.searchKnowledge({ ...s, commit: value }).items.map(x => x.key);
      assert.deepEqual(keys(commit.toUpperCase()), ["subpath","new","old"]);
      assert.deepEqual(keys(commit.slice(0,7)), []); assert.deepEqual(keys("1234567"), []);
      assert.deepEqual(keys("DEADBEE"), ["text-only"]); assert.deepEqual(keys("F".repeat(64)), ["long"]);
      assert.deepEqual(bus.searchKnowledge({ ...s, commit, status:"archived" }).items.map(x=>x.key), ["archive"]);
      for (const bad of ["", "123abc", "g".repeat(7), "a".repeat(65), " "+commit, commit+"%"])
        assert.throws(()=>bus.searchKnowledge({...s,commit:bad}),{code:"INVALID_INPUT"});
    });
    await test("relevance pages exact filtered windows without loss, budget consumption or scope crossover", () => {
      const s = { project:"rank-fixture",team:"red",repo_id:"repo" };
      bus.register({name:"rank-writer",project:s.project,team:s.team});
      const task = bus.createTask({requested_by:"rank-writer",title:"Rank fixture",project:s.project,team:s.team});
      const put = (key:string,extra:Partial<WriteKnowledgeOptions>={}) => bus.writeKnowledge({
        ...base,...s,key,title:key,by_agent:"rank-writer",task_id:task.id,kind:"lesson",content:"lantern private body",
        summary:"x".repeat(180),paths:["src/eval.ts"],evidence:[{source:"commit",ref:"abc1234"}],...extra,
      });
      const ids = new Set<number>();
      for(let i=0;i<137;i++) ids.add(put("candidate-"+i,i===100?{summary:"x".repeat(180)+" lantern"}:{}).id);
      put("superseded");put("superseded",{expected_version:1,content:"no match"});
      put("wrong-status",{status:"archived"});put("wrong-kind",{kind:"plan"});put("wrong-path",{paths:[]});
      put("wrong-team",{team:"rank-foreign",task_id:undefined});put("wrong-project",{project:"rank-foreign",task_id:undefined});
      put("wrong-task",{task_id:undefined});put("wrong-pin",{pinned:true});put("wrong-commit",{evidence:[]});
      for(let i=0;i<65;i++)put("other-repo-"+i,{repo_id:"other"});
      const filters = {...s,query:"lantern",kind:"lesson" as const,status:"active" as const,pinned:false,task_id:task.id,
        path:"src/eval.ts",commit:"ABC1234",preview_chars:1,budget_chars:64000,limit:17};
      const ranked = {...filters,order:"relevance" as const}, recent = bus.searchKnowledge(filters);
      assert.deepEqual(bus.searchKnowledge({...filters,order:"recent"}),recent);
      assert.equal(recent.items[0]?.key,"candidate-136");assert.equal(recent.next_cursor,recent.items.at(-1)?.id);
      assert(!Object.hasOwn(recent,"order") && !Object.hasOwn(recent,"next_rank_cursor"));
      const page1=bus.searchKnowledge(ranked),cursor=page1.next_rank_cursor!;
      assert.equal(page1.items[0]?.key,"candidate-100","rank the stored summary, not its one-character output");
      assert.equal(page1.items[0]!.summary,"x");assert(cursor && cursor.length<=120);
      for(const bad of [{order:"relevance" as const},{order:"relevance" as const,query:"  "},{rank_cursor:cursor},
        {order:"recent" as const,rank_cursor:cursor},{...ranked,before_cursor:1},{...ranked,before_cursor:1,rank_cursor:cursor},
        {...ranked,rank_cursor:""},{...ranked,rank_cursor:"x".repeat(121)},{...ranked,rank_cursor:"malformed"}])
        assert.throws(()=>bus.searchKnowledge({...s,...bad}),{code:"INVALID_INPUT"});
      for(const patch of [{team:undefined},{project:"rank-foreign"},{repo_id:undefined},{query:"lantern private"},
        {kind:undefined},{path:undefined},{commit:undefined},{task_id:undefined},{pinned:undefined},{status:undefined}])
        assert.throws(()=>bus.searchKnowledge({...ranked,rank_cursor:cursor,...patch}),{code:"INVALID_INPUT"});
      for(const rank_cursor of [undefined,cursor]){
        const tiny=bus.searchKnowledge({...ranked,rank_cursor,budget_chars:256});
        assert.deepEqual(tiny.items,[]);assert(tiny.has_more && tiny.truncated && tiny.required_chars!>256);
        assert.equal(tiny.next_cursor,null);assert.equal(tiny.next_rank_cursor,null);
        const retry=bus.searchKnowledge({...ranked,rank_cursor,budget_chars:tiny.required_chars});
        assert.equal(retry.items.length,1);assert.equal(retry.items[0]?.id,bus.searchKnowledge({...ranked,rank_cursor}).items[0]?.id);
      }
      put("newer-than-cursor"); // The saved window ceiling excludes new rows.
      const seen=new Set<number>();
      let page=page1;
      for(;;){
        assert.equal(page.order,"relevance");assert.equal(page.rank_window,64);assert.equal(page.next_cursor,null);
        assert.equal(page.truncated,page.has_more);assert(!JSON.stringify(page.items).includes("private body"));
        for(const row of page.items){assert(ids.has(row.id) && !seen.has(row.id));seen.add(row.id);}
        if (!page.has_more) { assert.equal(page.next_rank_cursor,null);break; }
        assert(page.items.length && page.next_rank_cursor);
        page=bus.searchKnowledge({...ranked,rank_cursor:page.next_rank_cursor});
      }
      assert.deepEqual(seen,ids);
      put("candidate-100",{expected_version:1});
      assert.throws(()=>bus.searchKnowledge({...ranked,rank_cursor:cursor}),{code:"INVALID_INPUT"});
    });
    await test("project/team/repo identities and task/evidence isolation", () => {
      bus.writeKnowledge({ ...base, project: "other" });
      bus.writeKnowledge({ ...base, team: "blue" });
      bus.writeKnowledge({ ...base, team: undefined });
      bus.writeKnowledge({ ...base, repo_id: "repo-other" });
      bus.writeKnowledge({ ...base, repo_id: undefined });
      assert.equal(bus.searchKnowledge({ project: "project" }).items.length, 1);
      assert.equal(bus.getKnowledge({ ...detail, team: undefined })?.version, 1);
      assert.equal(bus.getKnowledge({ ...detail, repo_id: undefined })?.version, 1);
      assert.equal(bus.getKnowledge({ ...detail, project: "missing" }), null);
      assert.equal(bus.knowledgeChanges({ project: "other", team: "red" }).items.length, 1);
      const task = bus.createTask({ requested_by: "writer", title: "Scoped task", ...scope });
      const foreign = bus.createTask({ requested_by: "other", title: "Private task", project: "other", team: "blue" });
      bus.writeKnowledge({ ...base, key: "task-bound", task_id: task.id, evidence: [{ source: "task", ref: String(task.id) }] });
      assert.throws(() => bus.writeKnowledge({ ...base, key: "foreign-task", task_id: foreign.id }), /exact project\/team/);
      assert.throws(() => bus.writeKnowledge({ ...base, key: "foreign-evidence", evidence: [{ source: "task", ref: String(foreign.id) }] }), /exact project\/team/);
      assert.throws(() => observe(snapshot(), { task_id: foreign.id }), /exact project\/team/);
      assert.throws(() => bus.writeKnowledge({ ...base, key: "unknown-writer", by_agent: "missing" }), /not registered/);
      assert.throws(() => observe(snapshot(), { by_agent: "missing" }), /not registered/);
    });
    await test("exact repo/path filters and literal FTS terms, never full bodies", () => {
      bus.writeKnowledge({ ...base, key: "searchable", content: "needle secret-body-must-not-escape", summary: "A compact synopsis" });
      bus.writeKnowledge({ ...base, key: "prefix", paths: ["src/bus.tsx"], content: "needle" });
      const found = bus.searchKnowledge({ ...scope, repo_id: "repo", path: "src/bus.ts", query: "NEEDLE" });
      assert.deepEqual(found.items.map(item => item.key), ["searchable"]);
      assert(!JSON.stringify(found).includes("secret-body-must-not-escape"));
      assert(!("content" in found.items[0]!));
      assert(!("evidence" in found.items[0]!));
      assert.equal(bus.searchKnowledge({ ...scope, repo_id: "rep", query: "needle" }).items.length, 0);
      for (const query of ["%", "_", "*", '"', "NEAR(needle)", "needle OR absent", "' OR 1=1 --", "title:needle", "needle NOT absent"]) {
        assert.doesNotThrow(() => bus.searchKnowledge({ ...scope, query }));
      }
      // "OR" is never FTS grammar: no record holds both literal words, so the only possible answers
      // come from the marked word-match fallback, which quotes each word itself.
      const orQuery = bus.searchKnowledge({ ...scope, query: "needle OR absent" });
      assert.equal(orQuery.match, "any_words");
      assert(orQuery.items.every(item => ["searchable", "prefix"].includes(item.key)));
      assert.equal(bus.searchKnowledge({ ...scope, query: "needle absent" }).match, "any_words", "same answer as the plain words");
      for (const query of ['needle" OR "x', "needle) OR (1", "{needle} NEAR absent", "needle* -absent ^x"])
        assert.doesNotThrow(() => bus.searchKnowledge({ ...scope, query }));
      assert.equal(bus.searchKnowledge({ ...scope, query: "*" }).items.length, 0);
      assert.equal(bus.searchKnowledge({ ...scope, query: "\" OR 1=1 --" }).items.length, 0);
    });
    await test("size, arrays, wildcards, canonical paths and unknown fields rejected", () => {
      for (const changes of [
        { project: "*" }, { team: "*" }, { repo_id: "*" }, { project: "" }, { key: "" },
        { content: "x".repeat(64001) }, { title: "x".repeat(201) }, { summary: "x".repeat(2001) },
        { content: "hidden\0suffix" },
        { expected_version: -1 }, { expected_version: 0.5 }, { pinned: "false" }, { verified: true },
        { paths: ["../secret"] }, { paths: ["/private"] }, { paths: ["./src"] }, { paths: ["a", "a"] },
        { paths: Array.from({ length: 501 }, (_, i) => `p${i}`) },
        { evidence: Array.from({ length: 51 }, () => ({ source: "agent", ref: "claim" })) },
        { evidence: [{ source: "verified", ref: "claim" }] },
        { evidence: [{ source: "test", ref: "claim", verified: true }] },
      ]) assert.throws(() => bus.writeKnowledge({ ...base, key: "invalid", ...changes } as WriteKnowledgeOptions));
      for (const changes of [{ project: undefined }, { project: "*" }, { team: "*" }, { limit: NaN }, { limit: 101 }, { budget_chars: 255 }, { before_cursor: -1 }]) {
        assert.throws(() => bus.searchKnowledge({ ...scope, ...changes } as Parameters<typeof bus.searchKnowledge>[0]));
      }
    });
    await test("character budgets, required first-item budget and complete id-cursor pagination", () => {
      for (let i = 0; i < 105; i++) bus.writeKnowledge({ ...base, project: "pages", key: `p${i}`, pinned: i % 2 === 0 });
      const ids: number[] = [];
      let before: number | undefined;
      for (;;) {
        const page = bus.searchKnowledge({ project: "pages", team: "red", before_cursor: before, limit: 17, budget_chars: 64000 });
        assert(page.used_chars <= page.budget_chars);
        assert.equal(page.used_chars, JSON.stringify(page.items).length);
        ids.push(...page.items.map(item => item.id));
        if (!page.has_more) break;
        assert(page.next_cursor !== null);
        before = page.next_cursor;
      }
      assert.equal(ids.length, 105);
      assert.equal(new Set(ids).size, 105);
      assert.deepEqual(ids, [...ids].sort((a, b) => b - a));
      const tiny = bus.searchKnowledge({ project: "pages", team: "red", budget_chars: 256 });
      assert.equal(tiny.items.length, 0);
      assert(tiny.required_chars! > 256);
      const retry = bus.searchKnowledge({ project: "pages", team: "red", budget_chars: tiny.required_chars });
      assert.equal(retry.items.length, 1);
      const changes = bus.knowledgeChanges({ project: "pages", team: "red", budget_chars: 256 });
      assert.equal(changes.next_cursor, 0);
      assert(changes.has_more && changes.required_chars! > 256);
      const retryChanges = bus.knowledgeChanges({ project: "pages", team: "red", budget_chars: changes.required_chars });
      assert(retryChanges.next_cursor > 0);
    });
    await test("latest snapshots honor observed time, ties, identities and stale unknown state", () => {
      const newest = observe(snapshot({ observed_at: Date.now() - 100, dirty: { staged: 1, unstaged: 0, untracked: 0, conflicted: 0 }, changed_paths: ["src/bus.ts"] }));
      observe(snapshot({ observed_at: newest.observation.observed_at - 10000 }));
      assert.equal(bus.gitOverview(scope).observations[0]?.id, newest.id);
      assert.equal(bus.gitOverview(scope).observations[0]?.status, "dirty");
      const tie = observe(snapshot({ observed_at: newest.observation.observed_at }));
      assert.equal(bus.gitOverview(scope).observations[0]?.id, tie.id);
      observe(snapshot({ observed_at: Date.now() - 400000 }), { worktree_id: "stale" });
      observe(snapshot({ consistent: false }), { worktree_id: "inconsistent" });
      observe(snapshot({ errors: ["status failed"] }), { worktree_id: "error" });
      observe(snapshot({ coverage: { files_truncated: true, ignored_files: false, remote: "cached" } }), { worktree_id: "partial" });
      for (const worktree_id of ["stale", "inconsistent", "error", "partial"]) {
        const row = bus.gitOverview({ ...scope, worktree_id }).observations[0]!;
        assert.equal(row.status, "unknown");
      }
      assert.equal(bus.gitOverview(scope).stale_after_ms, 300000);
      assert.equal(bus.gitOverview({ project: "project" }).observations.length, 0);
      assert.equal(bus.gitOverview({ project: "other", team: "red" }).observations.length, 0);
      assert.throws(() => getDb().prepare("DELETE FROM git_observations").run(), /append-only/);
      assert.throws(() => getDb().prepare("UPDATE git_observations SET observed_at = 0").run(), /append-only/);
    });
    await test("Git validators, fingerprint and provider evidence remain bounded caller reports", () => {
      const provider: NonNullable<GitSnapshot["provider"]> = { source: "github_api", repository: "owner/repo", observed_at: Date.now() - 1000,
        target_branch: "main", target_sha: "c".repeat(40), truncated: false,
        pull_requests: [{ number: 42, url: "https://github.com/owner/repo/pull/42", state: "closed", head_sha: "a".repeat(40), base_ref: "main", merged_at: "2026-01-01T00:00:00Z", merge_commit_sha: "c".repeat(40) }] };
      const record = observe(snapshot({ provider, dirty_fingerprint: "A".repeat(64) }), { worktree_id: "provider" });
      const view = bus.gitOverview({ ...scope, worktree_id: "provider" }).observations[0]!;
      assert.deepEqual(view.observation.provider, provider);
      assert.equal(view.provenance, "caller_reported");
      assert.equal(view.observation.target_ancestor, false);
      assert.equal(view.observation.target_sha, "b".repeat(40));
      assert(!("merged" in view) && !("deployed" in view));
      assert.equal(record.observation.dirty_fingerprint, "A".repeat(64));
      for (const changes of [
        { observed_at: Date.now() + 120000 }, { observed_at: NaN }, { dirty_fingerprint: "bad" },
        { dirty: { staged: -1, unstaged: 0, untracked: 0, conflicted: 0 } },
        { ahead: -1 }, { behind: 0.5 }, { consistent: "true" }, { merged: true },
        { changed_paths: ["../secret"] }, { errors: ["e".repeat(1001)] },
        { coverage: { files_truncated: false, ignored_files: true, remote: "cached" } },
        { provider: { ...provider, pull_requests: Array(101).fill(provider.pull_requests[0]) } },
        { provider: { ...provider, verified: true } },
        { provider: { ...provider, pull_requests: [{ ...provider.pull_requests[0], url: "javascript:alert(1)" }] } },
      ]) assert.throws(() => observe(snapshot(changes as Partial<GitSnapshot>)));
      assert.throws(() => observe(snapshot({ provider: { ...provider, pull_requests: [{ ...provider.pull_requests[0]!, url: "not a URL" }] } })),
        (error: unknown) => error instanceof Error && "code" in error && error.code === "INVALID_INPUT");
    });
    await test("conflicts use current repo/path across teams without leaking private snapshot fields", () => {
      const visible = observe(snapshot({ changed_paths: ["src/shared.ts"] }), { worktree_id: "visible" });
      observe(snapshot({ changed_paths: ["src/shared.ts", "private-secret-path"], branch: "secret-branch", errors: ["private-error"] }), { team: "blue", worktree_id: "private-worktree" });
      observe(snapshot({ changed_paths: ["src/shared.ts"] }), { project: "other", worktree_id: "other-project" });
      observe(snapshot({ changed_paths: ["src/shared.ts"] }), { repo_id: "other-repo", worktree_id: "other-repo" });
      const overview = bus.gitOverview({ ...scope, worktree_id: "visible" });
      assert.deepEqual(overview.conflicts, [{ repo_id: "repo", path: "src/shared.ts", observation_ids: [visible.id], cross_team: true }]);
      assert(!/private-|secret-branch/.test(JSON.stringify(overview)));
      observe(snapshot({ observed_at: Date.now(), changed_paths: [] }), { team: "blue", worktree_id: "private-worktree" });
      assert.equal(bus.gitOverview({ ...scope, worktree_id: "visible" }).conflicts.length, 0);
    });
    await test("supersession requires exact memory scope; a historical foreign link cannot hide the source", () => {
      const s={project:"memory-lineage",team:"red",area:null};
      const args={...s,by_agent:"writer",kind:"lesson" as const,content:"Old result"};
      const old=bus.remember(args);
      const replace={...args,supersedes_id:old.id,content:"Corrected result"};
      for(const override of [{project:"other"},{team:null},{area:"web"},{supersedes_id:999999}])
        assert.throws(()=>bus.remember({...replace,...override}),/No memory to supersede/);
      const historical=bus.remember({...args,area:"web"});
      getDb().prepare("UPDATE memories SET supersedes_id=? WHERE id=?").run(old.id,historical.id);
      const latest=()=>bus.projectContext({project:s.project,team:s.team}).memories.map(m=>m.id);
      assert(latest().includes(old.id));
      const fixed=bus.remember(replace);
      assert(!latest().includes(old.id)); assert(latest().includes(fixed.id));
    });
    await test("brief bounds all sources including Git, excludes foreign/global legacy records", () => {
      bus.remember({ by_agent: "writer", ...scope, kind: "lesson", content: "scoped legacy lesson" });
      bus.remember({ by_agent: "writer", project: null, team: "red", kind: "lesson", content: "global-secret" });
      bus.remember({ by_agent: "writer", project: "project", team: "blue", kind: "lesson", content: "team-secret" });
      bus.recordDecision({ by_agent: "writer", ...scope, decision: "scoped decision" });
      bus.recordDecision({ by_agent: "writer", project: "other", team: "red", decision: "foreign-secret" });
      const q = bus.openQuestion({ ...scope, by_agent: "writer", key: "brief-question", question: "Which fixture?", decision_maker: "Owner" }).question;
      bus.openQuestion({ project: "other", team: "blue", by_agent: "other", key: "private", question: "foreign-secret", decision_maker: "Owner" });
      const brief = bus.projectContext({ ...scope, budget_chars: 64000 });
      assert.equal(bus.getQuestion(brief.owner_questions[0]!.lookup).question.id, q.id);
      assert(brief.knowledge.length && brief.tasks.length && brief.memories.length && brief.decisions.length && brief.git.length);
      assert(!/global-secret|team-secret|foreign-secret/.test(JSON.stringify(brief)));
      assert(!JSON.stringify(brief.git).includes("changed_paths"));
      assert(!JSON.stringify(brief.git).includes("pull_requests"));
      assert(brief.git.some(item => item.status === "unknown"));
      for (const budget_chars of [256, 1000, 2000, 64000]) {
        const value = bus.projectContext({ ...scope, budget_chars });
        const { knowledge, tasks, memories, decisions, git, owner_questions } = value;
        assert.equal(value.used_chars, JSON.stringify({ knowledge, tasks, memories, decisions, git, owner_questions }).length);
        assert(value.used_chars <= budget_chars);
      }
      const repoBrief = bus.projectContext({ ...scope, repo_id: "repo" });
      assert.equal(repoBrief.owner_questions.length, 0);
      assert.equal(repoBrief.memories.length, 0);
      assert.equal(repoBrief.tasks.length, 0);
      assert(repoBrief.knowledge.every(item => item.repo_id === "repo"));
      assert(repoBrief.git.every(item => item.repo_id === "repo"));
      assert(bus.listMemories(scope).some(item => item.content === "global-secret"), "legacy behavior changed");
    });
    await test("migration is repeatable and preserves FTS history and legacy rows", () => {
      const before = bus.knowledgeChanges({ ...scope, limit: 100, budget_chars: 64000 });
      for (let i = 0; i < 3; i++) {
        closeDb();
        assert.deepEqual(bus.knowledgeChanges({ ...scope, limit: 100, budget_chars: 64000 }), before);
        assert(bus.searchKnowledge({ ...scope, query: "needle" }).items.length > 0);
        assert.equal((getDb().pragma("foreign_key_check") as unknown[]).length, 0);
      }
      // Simulate installing FTS over an existing append-only knowledge database.
      getDb().exec("DROP TRIGGER knowledge_fts_insert; DROP TABLE knowledge_fts;");
      closeDb();
      assert(bus.searchKnowledge({ ...scope, query: "needle" }).items.length > 0);
    });
    await test("cross-process CAS admits exactly one writer", async () => {
      bus.writeKnowledge({ ...base, key: "concurrent" });
      const run = () => new Promise<string>((resolve, reject) => {
        const worker = spawn(process.execPath, ["--import", "tsx", "test/project-context.ts", "--cas-child"], { env: { ...process.env, AGENT_BUS_DIR: dir } });
        let output = ""; let errors = "";
        worker.stdout.on("data", data => { output += String(data); });
        worker.stderr.on("data", data => { errors += String(data); });
        worker.on("error", reject);
        worker.on("close", code => code === 0 ? resolve(output.trim()) : reject(new Error(errors)));
      });
      const results = await Promise.all([run(), run(), run(), run()]);
      assert.equal(results.filter(result => result === "won").length, 1);
      assert.equal(results.filter(result => result === "conflict").length, 3);
      assert.equal(bus.getKnowledge({ ...detail, key: "concurrent" })?.version, 2);
    });
    console.log(`${count} project-context scenarios passed`);
  } finally {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
    if (previousDir === undefined) delete process.env.AGENT_BUS_DIR;
    else process.env.AGENT_BUS_DIR = previousDir;
  }
}
