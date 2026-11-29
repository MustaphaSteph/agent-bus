import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareKnowledgeRevisions } from "../src/core/knowledge-compare.js";
import type { HistorySearchInput } from "../src/core/history-search.js";
import type { Knowledge, SearchKnowledgeOptions, WriteKnowledgeOptions } from "../src/core/project-context.js";

type Probe = { name: string; group: string; query: string; gold: string[]; expected: string[]; path?: string };
const scope = { project: "semantic-fixture", team: "core", repo_id: "editor" };
const historyScope = { project: scope.project, team: scope.team, area: "runtime" };
const oldPath = "src/player/clock.ts", newPath = "src/media/timing.ts";
const oldAlias = "src/input/parse.ts", newAlias = "src/import/reader.ts";
const tail = "DETAIL_ONLY_FIXTURE", foreign = "FOREIGN_SCOPE_FIXTURE";
const limit = 3, budget = 4000;
const pairs = [
  { key: "buffer", literal: "decoder underrun", paraphrase: "sound starvation", text: "Wait for queued samples before advancing playback." },
  { key: "lease", literal: "lease heartbeat", paraphrase: "worker liveness pulse", text: "Renew ownership while the executor is running." },
  { key: "journal", literal: "journal replay", paraphrase: "recover interrupted edits", text: "Reapply persisted operations after an unexpected shutdown." },
];
const score = (ids: string[], gold: string[]) => ({
  relevant: ids.filter(id => gold.includes(id)).length,
  irrelevant: ids.filter(id => !gold.includes(id)).length,
  omitted: gold.filter(id => !ids.includes(id)).length,
});
const sorted = (ids: string[]) => [...ids].sort();
const previous = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(), "agent-bus-semantic-gap-"));
process.env.AGENT_BUS_DIR = dir;
try {
  const { closeDb, getDb } = await import("../src/db.js");
  try {
    const bus = await import("../src/bus.js");
    const writers = new Map<string, string>();
    const writer = (project: string, team?: string, area?: string) => {
      const id = JSON.stringify([project, team ?? null, area ?? null]);
      let name = writers.get(id);
      if (!name) {
        name = `fixture-writer-${writers.size}`;
        bus.register({ name, project, team, area });
        writers.set(id, name);
      }
      return name;
    };
    const sources = new Map<number, Knowledge>();
    const put = (key: string, title: string, summary: string, extra: Partial<WriteKnowledgeOptions> = {}) => {
      const input = { ...scope, key, title, summary, content: `${summary} ${"x".repeat(220)} ${tail}`,
        kind: "lesson" as const, status: "active" as const, expected_version: 0, ...extra };
      const row = bus.writeKnowledge({ ...input, by_agent: writer(input.project, input.team) });
      sources.set(row.id, row);
      return row;
    };
    const citation = (row: Pick<Knowledge, "key" | "version">) => `${row.key}@${row.version}`;
    const probes: Probe[] = [];
    for (const pair of pairs) {
      const row = put(pair.key, pair.literal, pair.text);
      for (const [group, query, expected] of [
        ["literal", pair.literal, [citation(row)]], ["paraphrase", pair.paraphrase, []],
      ] as const) probes.push({ name: `${pair.key}-${group}`, group, query, gold: [citation(row)], expected: [...expected] });
    }
    const oldOwner = put("clock-owner", "Timing owner", "The playback team maintains the timing module.", { kind: "file", paths: [oldPath] });
    const owner = put("clock-owner", "Timing owner", "The playback team maintains the timing module.",
      { kind: "file", paths: [newPath], expected_version: 1 });
    put("parser-owner", "Parser owner", "The import team maintains the parser.", { kind: "file", paths: [oldAlias] });
    const alias = put("parser-owner", "Parser owner", `Moved from ${oldAlias} to ${newAlias}; the import team still maintains it.`,
      { kind: "file", paths: [newAlias], expected_version: 1 });
    probes.push(
      { name: "current-path", group: "rename", query: "timing owner", path: newPath, gold: [citation(owner)], expected: [citation(owner)] },
      { name: "implicit-old-name", group: "rename", query: oldPath, gold: [citation(owner)], expected: [] },
      { name: "recorded-old-name", group: "rename", query: oldAlias, gold: [citation(alias)], expected: [citation(alias)] },
      { name: "old-path-not-current", group: "negative", query: "timing owner", path: oldPath, gold: [], expected: [] },
    );
    const keep = put("retry-keep", "Retry policy", "Keep the queued samples on reconnect.",
      { evidence: [{ source: "test", ref: "fixtures/keep-samples-report" }] });
    const discard = put("retry-discard", "Retry policy", "Discard the queued samples on reconnect.",
      { pinned: true, evidence: [{ source: "test", ref: "fixtures/discard-samples-report" }] });
    // More than one rank window: duplicate reminders are not evidence for either claim.
    const reminders = Array.from({ length: 68 }, (_, i) => put(`reminder-${i}`, "Retry policy", "Schedule a discussion; no reconnect evidence."));
    const retryExpected = [keep, discard, ...reminders].map(citation);
    probes.push({ name: "contradictory-claims", group: "contradiction", query: "retry policy",
      gold: [citation(keep), citation(discard)], expected: retryExpected });
    probes.push({ name: "contradictory-evidence-narrow", group: "contradiction", query: "queued samples reconnect",
      gold: [citation(keep), citation(discard)], expected: [citation(keep), citation(discard)] });
    const rankingsBefore = (["recent", "relevance"] as const).map(order =>
      bus.searchKnowledge({ ...scope, query: "queued samples reconnect", order, limit: 100 }).items.map(citation));
    for (const [index, verdict] of (["supported", "disputed", "stale"] as const).entries()) {
      const by_agent = `fixture-reviewer-${index}`;
      bus.register({ name: by_agent, project: scope.project, team: scope.team });
      bus.assessKnowledge({ ...scope, key: discard.key, knowledge_version: discard.version, by_agent,
        request_id: randomUUID(), expected_version: 0, verdict, method: "review", observed_at: 100,
        summary: `Synthetic ${verdict} report: transport resurrection.`,
        evidence: [{ source: "document", ref: `fixtures/${verdict}-report` }] });
    }
    const reports = bus.listKnowledgeAssessments({ ...scope, key: discard.key, knowledge_version: 1 });
    assert.equal(reports.assessments.length, 3);
    assert.deepEqual(reports.assessments.map(r => r.verdict).sort(), ["disputed", "stale", "supported"]);
    assert(reports.assessments.every(r => r.knowledge_id === discard.id && r.verification === "reported_only"));
    for (const report of reports.assessments) {
      assert.equal(report.project, scope.project); assert.equal(report.team, scope.team); assert.equal(report.repo_id, scope.repo_id);
      assert.deepEqual(report.evidence, [{ source: "document", ref: `fixtures/${report.verdict}-report` }]);
    }
    assert.equal(reports.assessment_summary?.supported, 1);
    assert.equal(reports.assessment_summary?.disputed, 1);
    assert.equal(reports.assessment_summary?.stale, 1);
    for (const [index, order] of (["recent", "relevance"] as const).entries()) {
      assert.deepEqual(bus.searchKnowledge({ ...scope, query: "queued samples reconnect", order, limit: 100 }).items.map(citation), rankingsBefore[index]);
    }
    probes.push({ name: "assessment-only-vocabulary", group: "assessment", query: "transport resurrection",
      gold: [citation(discard)], expected: [] });
    put("retired", "Legacy reset", "Obsolete reset prescription.");
    put("retired", "Legacy reset", "Obsolete reset prescription.", { expected_version: 1, status: "archived" });
    put("release", "Release rule", "Skip the smoke gate.");
    put("release", "Release rule", "Require a staging replay.", { expected_version: 1 });
    probes.push(
      { name: "archived-advice", group: "negative", query: "obsolete reset", gold: [], expected: [] },
      { name: "superseded-advice", group: "negative", query: "skip the smoke", gold: [], expected: [] },
    );
    const shadowText = [...probes.map(p => p.query), "boundary probe"].join(" ");
    const foreignRows = [
      { project: "other-project" }, { team: "other-team" }, { repo_id: "other-repo" },
      { team: undefined }, { repo_id: undefined },
    ].map(extra => put("foreign-only", "Boundary probe", `${foreign} ${shadowText}`,
      { ...extra, paths: [newPath, oldPath, oldAlias, newAlias] }));
    assert.equal(bus.getKnowledge({ ...scope, key: "foreign-only" }), null);
    for (const row of foreignRows) assert.notEqual(row.id, owner.id);
    assert.deepEqual(bus.searchKnowledge({ project: scope.project, repo_id: scope.repo_id, query: "boundary probe" })
      .items.map(r => r.id), [foreignRows[3]!.id]);
    // Omitted repo is a documented all-repository search, not a NULL-repo filter.
    assert.equal(bus.getKnowledge({ project: scope.project, team: scope.team, key: "foreign-only" })?.id, foreignRows[4]!.id);

    const measurements: Array<{ engine: string; probe: string; group: string; gold: string[];
      first_page: ReturnType<typeof score>; top3: ReturnType<typeof score>; all: ReturnType<typeof score>;
      first_relevant_rank: number | null; pages: number; empty_continuations: number }> = [];
    for (const order of ["recent", "relevance"] as const) for (const probe of probes) {
      const ids: string[] = [], seen = new Set<number>(), cursors = new Set<string | number>();
      let before_cursor: number | undefined, rank_cursor: string | undefined, pages = 0;
      let first: string[] = [];
      do {
        assert(++pages <= 100, `${probe.name}: nonterminating knowledge traversal`);
        const page = bus.searchKnowledge({ ...scope, query: probe.query, path: probe.path, status: "active", order,
          limit, preview_chars: 90, budget_chars: budget, before_cursor, rank_cursor });
        assert(page.items.length <= limit && JSON.stringify(page.items).length <= budget);
        assert.equal(page.used_chars, JSON.stringify(page.items).length);
        if (order === "relevance") assert.equal(page.rank_window, 64);
        for (const hit of page.items) {
          assert(!seen.has(hit.id), "duplicate knowledge citation"); seen.add(hit.id);
          assert.equal(hit.project, scope.project); assert.equal(hit.team, scope.team); assert.equal(hit.repo_id, scope.repo_id);
          assert.equal(hit.status, "active"); assert(hit.summary.length <= 90);
          for (const field of ["content", "paths", "evidence"]) assert(!Object.hasOwn(hit, field));
          assert(!JSON.stringify(hit).includes(tail) && !JSON.stringify(hit).includes(foreign));
          const detail = bus.getKnowledge({ ...scope, key: hit.key, version: hit.version });
          assert(detail);
          const { assessment_summary, ...source } = detail;
          assert.deepEqual(source, sources.get(hit.id), "citation must expand to the seeded source");
          assert.equal(bus.getKnowledge({ ...scope, key: hit.key })?.id, hit.id, "obsolete revision returned");
          assert.deepEqual(hit.assessment_summary, assessment_summary);
          ids.push(citation(hit));
        }
        if (pages === 1) first = [...ids];
        if (!page.has_more) break;
        const cursor = order === "relevance" ? page.next_rank_cursor : page.next_cursor;
        assert(cursor !== null && cursor !== undefined && !cursors.has(cursor), "missing/repeated cursor");
        cursors.add(cursor);
        if (order === "relevance") { assert.equal(typeof cursor, "string"); rank_cursor = String(cursor); }
        else { assert.equal(typeof cursor, "number"); before_cursor = Number(cursor); }
      } while (true);
      assert.deepEqual(sorted(ids), sorted(probe.expected), `${order}/${probe.name}: deterministic baseline changed; investigate and update report`);
      const rank = ids.findIndex(id => probe.gold.includes(id));
      measurements.push({ engine: `knowledge-${order}`, probe: probe.name, group: probe.group, gold: probe.gold,
        first_page: score(first, probe.gold), top3: score(ids.slice(0, limit), probe.gold), all: score(ids, probe.gold),
        first_relevant_rank: rank < 0 ? null : rank + 1, pages, empty_continuations: 0 });
    }

    const messages = new Map<number, ReturnType<typeof bus.send>>();
    const message = (text: string, path?: string, target: { project: string; team?: string; area?: string } = historyScope) => {
      const from = writer(target.project, target.team, target.area);
      const row = bus.send({ from, to: from, content: `${text} ${"x".repeat(220)} ${tail}`,
        ...(path ? { work: { intent: "info", action_required: false, summary: "Fixture report", evidence: [{ kind: "file", ref: path, label: "Reported path" }] } } : {}) });
      messages.set(row.id, row);
      return String(row.id);
    };
    const historyProbes: Array<Probe & { file_path?: string }> = [];
    for (const pair of pairs) {
      const id = message(`${pair.literal}: ${pair.text}`);
      for (const [group, query, expected] of [
        ["literal", pair.literal, [id]], ["paraphrase", pair.paraphrase, []],
      ] as const) historyProbes.push({ name: `${pair.key}-${group}`, group, query, gold: [id], expected: [...expected] });
    }
    const oldMessage = message("Timing owner: the playback team maintains the clock.", oldPath);
    const renameMessage = message(`Parser owner: moved from ${oldAlias} to ${newAlias}.`, newAlias);
    const claims = [message("Retry policy: keep the queued samples on reconnect."), message("Retry policy: discard the queued samples on reconnect.")];
    const historyReminders = Array.from({ length: 5 }, () => message("Retry policy: schedule a discussion; no reconnect evidence."));
    historyProbes.push(
      { name: "implicit-new-path", group: "rename", query: "timing owner", file_path: newPath, gold: [oldMessage], expected: [] },
      { name: "recorded-new-path", group: "rename", query: "parser owner", file_path: newAlias, gold: [renameMessage], expected: [renameMessage] },
      { name: "contradictory-claims", group: "contradiction", query: "retry policy", gold: claims, expected: [...claims, ...historyReminders] },
      { name: "contradictory-evidence-narrow", group: "contradiction", query: "queued samples on reconnect", gold: claims, expected: claims },
    );
    for (const extra of [{ project: "other-project" }, { team: "other-team" }, { area: "other-area" },
      { team: undefined }, { area: undefined }]) {
      const target = { ...historyScope, ...extra };
      const id = message(`${foreign} ${shadowText}`, newPath, target);
      assert.throws(() => bus.getMessage({ ...historyScope, message_id: Number(id), exact_scope: true }), /No message in the requested scope/);
    }
    for (let i = 0; i < 260; i++) message(`Unrelated checkpoint ${i}.`);
    for (const probe of historyProbes) {
      const ids: string[] = [], cursors = new Set<number>();
      let before_id: number | undefined, pages = 0, empty = 0, first: string[] = [];
      do {
        assert(++pages <= 100, "nonterminating history traversal");
        const input: HistorySearchInput = { ...historyScope, kind: "message", query: probe.query, file_path: probe.file_path, limit, before_id };
        const page = bus.searchHistory(input);
        assert(page.scanned <= 256 && page.items.length <= limit);
        for (const hit of page.items) {
          assert(!ids.includes(String(hit.id)), "duplicate history citation");
          assert.equal(hit.lookup.tool, "get_message"); assert.equal(hit.lookup.arguments.exact_scope, true);
          for (const key of ["project", "team", "area"] as const) assert.equal(hit.lookup.arguments[key], historyScope[key]);
          assert.equal(hit.lookup.arguments.message_id, hit.id);
          const { message: detail } = bus.getMessage({ ...hit.lookup.arguments, message_id: hit.id });
          assert("content" in detail && detail.content.includes(hit.excerpt));
          assert.equal(detail.content, messages.get(hit.id)?.content);
          assert.deepEqual(detail.work, messages.get(hit.id)?.work);
          if (probe.file_path) assert(detail.work?.evidence?.some(e => e.kind === "file" && e.ref === probe.file_path));
          assert(hit.excerpt.length <= 180 && !JSON.stringify(hit).includes(foreign) && !JSON.stringify(hit).includes(tail));
          ids.push(String(hit.id));
        }
        if (pages === 1) first = [...ids];
        if (page.next_before_id === null) break;
        assert(!cursors.has(page.next_before_id));
        assert(before_id === undefined || page.next_before_id < before_id);
        cursors.add(page.next_before_id);
        if (!page.items.length) empty++;
        before_id = page.next_before_id;
      } while (true);
      assert(empty > 0, "fixture must exercise empty-page continuation");
      assert.deepEqual(sorted(ids), sorted(probe.expected), `history/${probe.name}: baseline changed`);
      const rank = ids.findIndex(id => probe.gold.includes(id));
      measurements.push({ engine: "history", probe: probe.name, group: probe.group, gold: probe.gold,
        first_page: score(first, probe.gold), top3: score(ids.slice(0, limit), probe.gold), all: score(ids, probe.gold),
        first_relevant_rank: rank < 0 ? null : rank + 1, pages, empty_continuations: empty });
    }

    // A cached citation stays historical; a changed candidate window must reject its cursor.
    const query: SearchKnowledgeOptions = { ...scope, query: "retry policy", order: "relevance", limit };
    const cached = bus.searchKnowledge(query), stale = cached.items[0]!;
    assert(cached.next_rank_cursor);
    const replacement = put(stale.key, "Corrected reminder", "No retry guidance.", { expected_version: stale.version });
    assert.throws(() => bus.searchKnowledge({ ...query, rank_cursor: cached.next_rank_cursor! }), /stale relevance cursor/);
    assert.equal(bus.getKnowledge({ ...scope, key: stale.key })?.id, replacement.id);
    assert.equal(bus.getKnowledge({ ...scope, key: stale.key, version: stale.version })?.id, stale.id);
    assert(!bus.searchKnowledge(query).items.some(r => r.id === stale.id));
    const corrected = put(discard.key, "Retry policy", "Keep queued samples after the reviewed correction.", { expected_version: 1 });
    const current = bus.getKnowledge({ ...scope, key: corrected.key })!;
    assert.equal(current.assessment_summary, undefined, "new revisions must not inherit reports");
    assert.equal(bus.listKnowledgeAssessments({ ...scope, key: discard.key, knowledge_version: 1 }).assessments.length, 3);
    assert.equal(bus.listKnowledgeAssessments({ ...scope, key: discard.key, knowledge_version: 2 }).assessments.length, 0);
    const diff = compareKnowledgeRevisions(bus.getKnowledge({ ...scope, key: discard.key, version: 1 })!, current);
    assert(diff.some(change => change.field === "summary" && change.before === discard.summary && change.after === corrected.summary));
    const pathDiff = compareKnowledgeRevisions(oldOwner, owner).find(change => change.field === "paths");
    assert(pathDiff); assert.deepEqual(JSON.parse(pathDiff.before), [oldPath]); assert.deepEqual(JSON.parse(pathDiff.after), [newPath]);
    assert.throws(() => compareKnowledgeRevisions(oldOwner, { ...owner, repo_id: "other-repo" }), /Cannot compare/);
    assert.equal(bus.getKnowledge({ ...scope, key: "release", version: 1 })?.summary, "Skip the smoke gate.");

    const aggregate = [...new Set(measurements.map(m => m.engine))].map(engine => {
      const rows = measurements.filter(m => m.engine === engine), positives = rows.filter(m => m.gold.length);
      return { engine, probes: rows.length, positive_probes: positives.length,
        positive_hits_at_3: positives.filter(m => m.top3.relevant > 0).length,
        positive_hits_exhaustive: positives.filter(m => m.all.relevant > 0).length,
        gold_citations: positives.reduce((sum, m) => sum + m.gold.length, 0),
        top3_relevant: positives.reduce((sum, m) => sum + m.top3.relevant, 0),
        exhaustive_relevant: positives.reduce((sum, m) => sum + m.all.relevant, 0),
        mrr_at_3: positives.reduce((sum, m) => sum + (m.first_relevant_rank && m.first_relevant_rank <= 3 ? 1 / m.first_relevant_rank : 0), 0) / positives.length };
    });
    console.log(JSON.stringify({ suite: "deterministic retrieval semantic gap", node: process.version,
      sqlite: getDb().prepare("SELECT sqlite_version()").pluck().get(), top_k: limit, knowledge_budget_chars: budget,
      aggregate, measurements, checks: { exact_source_expansion: true, scope_leaks: 0, stale_cursor_rejected: true,
        assessments_do_not_rerank: true, assessments_revision_bound: true, exact_adjacent_compare: true },
      note: "Synthetic reported evidence; expected omissions are baseline observations, not semantic support or answer verification." }));
  } finally {
    closeDb();
  }
} finally {
  if (previous === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
