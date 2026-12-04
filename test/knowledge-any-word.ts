// knowledge_search any-word fallback: exact all-words results are unchanged; only an empty
// first page falls back to ranked any-word matches covering enough of the question.
// Isolated: a temporary AGENT_BUS_DIR, never the real bus.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-any-word-"));
const previous = process.env.AGENT_BUS_DIR;
process.env.AGENT_BUS_DIR = dir;
const { register, writeKnowledge, searchKnowledge } = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { contentWords, wordCoverage } = await import("../src/core/knowledge-match.js");

try {
  const scope = { project: "player", team: "playback" };
  register({ name: "writer", project: "player", team: "playback" });
  register({ name: "other-writer", project: "invoices", team: "billing" });
  const put = (key: string, title: string, summary: string, extra: Record<string, unknown> = {}) =>
    writeKnowledge({ ...scope, by_agent: "writer", key, expected_version: 0, kind: "lesson", status: "active", title, summary,
      content: summary, ...extra } as never);
  put("flaky-seek", "Flaky seek test on CI", "The seek integration test fails intermittently when the decoder warms up slowly; retry once.");
  put("buffer-size", "Increase HLS buffer to 30 seconds", "Short buffers stall playback on slow networks; we raised the default to 30s.");
  put("subtitle-font", "Subtitle font fallback", "Use the system font when the bundled subtitle font fails to load.");
  put("old-buffer", "Buffer advice", "Old buffer guidance replaced by buffer-size.", { status: "archived" });
  writeKnowledge({ project: "invoices", team: "billing", by_agent: "other-writer", key: "seek-invoices", expected_version: 0, kind: "lesson",
    status: "active", title: "Seek overdue invoices nightly", summary: "A nightly job seeks overdue invoices and sends reminders.", content: "x" } as never);

  // 1. An all-words match is returned exactly as before, with no fallback marker.
  const exact = searchKnowledge({ ...scope, query: "subtitle font" });
  assert.deepEqual(exact.items.map(i => i.key), ["subtitle-font"]);
  assert.equal(exact.match, undefined);

  // 2. A natural question with no all-words match falls back to ranked any-word results.
  const question = searchKnowledge({ ...scope, query: "why does the seek test keep failing on CI?" });
  assert.equal(question.match, "any_words");
  assert.equal(question.items[0]?.key, "flaky-seek");
  assert.equal(question.has_more, false); assert.equal(question.next_cursor, null);
  assert(!("match_text" in question.items[0]!), "internal ranking columns never leak");
  for (const order of ["recent", "relevance"] as const)
    assert.equal(searchKnowledge({ ...scope, query: "how big should the buffer be for slow networks", order }).items[0]?.key, "buffer-size");

  // 3. Scope, team and status filters still apply: other projects, other teams and archived records never appear.
  const keys = (q: string, extra = {}) => searchKnowledge({ ...scope, query: q, ...extra }).items.map(i => i.key);
  assert(!keys("seek overdue invoices nightly reminders").includes("seek-invoices"));
  assert.deepEqual(searchKnowledge({ project: "player", query: "flaky seek test decoder" }).items, [], "another team scope stays empty");
  assert(!keys("old buffer guidance replaced").includes("old-buffer"));
  assert(keys("old buffer guidance replaced", { status: "archived" }).includes("old-buffer"));

  // 4. Records must cover enough of the question; one shared word among many is not an answer.
  assert.deepEqual(keys("quarterly revenue forecast spreadsheet export test"), []);
  const single = searchKnowledge({ ...scope, query: "telemetry" });
  assert.deepEqual(single.items, []); assert.equal(single.match, undefined, "a one-word query never falls back");

  // 4b. A path lookup never falls back to its pieces ("src", "player", "ts").
  put("timing-owner", "Timing owner", "The playback team maintains src/media/timing.ts.", { paths: ["src/media/timing.ts"] });
  const pathQuery = searchKnowledge({ ...scope, query: "src/player/clock.ts" });
  assert.deepEqual(pathQuery.items, []); assert.equal(pathQuery.match, undefined);
  assert.equal(searchKnowledge({ ...scope, query: "who is the timing owner" }).items[0]?.key, "timing-owner");
  // A relevance-ordered fallback keeps the relevance page fields, with no next rank page.
  const ranked = searchKnowledge({ ...scope, query: "why does the seek test keep failing", order: "relevance" });
  assert.equal(ranked.match, "any_words"); assert.equal(ranked.order, "relevance");
  assert.equal(typeof ranked.rank_window, "number"); assert.equal(ranked.next_rank_cursor, null);
  // 5. Only an empty first page falls back; a cursor page keeps exact all-words semantics.
  assert.deepEqual(searchKnowledge({ ...scope, query: "why does the seek test keep failing", before_cursor: 999999 }).items, []);

  // 6. Helpers: question words drop stopwords and punctuation; coverage is a share of question words.
  assert.deepEqual(contentWords("How do we fix the flaky CI test?"), ["fix", "flaky", "ci", "test"]);
  assert.equal(wordCoverage(["seek", "test", "budget"], "Flaky seek test"), 2 / 3);
  console.log("PASS knowledge_search any-word fallback: exact results unchanged, ranked fallback, scope/status, coverage, cursors");
} finally {
  closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
