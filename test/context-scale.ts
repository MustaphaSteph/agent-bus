import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const tmp = mkdtempSync(join(tmpdir(), "agent-bus-context-scale-"));
process.env.AGENT_BUS_DIR = tmp;
const { register, writeKnowledge, searchKnowledge, projectContext, knowledgeChanges } = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
try {
  register({ name: "scale-fixture", project: "scale-fixture", team: "core", capabilities: [] });
  const scope = { project: "scale-fixture", team: "core", repo_id: "repo" };
  const commit = (i: number) => i.toString(16).padStart(40, "0");
  let storedChars = 0;
  for (let i = 0; i < 1000; i++) {
    const content = `Module ${i} change evidence\n` + "fixture body deliberately omitted from previews ".repeat(100);
    storedChars += content.length;
    writeKnowledge({ ...scope, by_agent: "scale-fixture", key: `file:${i}`, expected_version: 0, kind: "file", status: "active", title: `Module ${i}`, summary: `module${i} revised with regression evidence`, content, paths: [`src/module${i}.ts`], evidence: [{source: "commit", ref: commit(i)}] });
  }
  const times: number[] = [], commitTimes: number[] = [];
  for (let i = 0; i < 100; i++) {
    const target = i * 7;
    const start = performance.now();
    const result = searchKnowledge({ ...scope, query: `module${target}`, path: `src/module${target}.ts`, budget_chars: 4000 });
    times.push(performance.now() - start);
    assert.equal(result.items.length, 1); assert.equal(result.items[0]!.key, `file:${target}`);
    assert(!("content" in result.items[0]!)); assert(result.used_chars <= 4000);
    const commitStart=performance.now();
    const cited=searchKnowledge({...scope, commit:commit(target), budget_chars:4000});
    commitTimes.push(performance.now()-commitStart);
    assert.deepEqual(cited.items.map(item=>item.key),[`file:${target}`]);
    assert(!("content" in cited.items[0]!) && cited.used_chars<=4000);
  }
  const brief = projectContext({ ...scope, budget_chars: 4000 });
  assert(brief.used_chars <= 4000); assert.equal(brief.truncated, true);
  let cursor = 0, retrieved = 0;
  for (;;) {
    const page = knowledgeChanges({ ...scope, after_cursor: cursor, limit: 100, budget_chars: 64000 });
    retrieved += page.items.length;
    if (!page.has_more) break;
    assert(page.next_cursor > cursor); cursor = page.next_cursor;
  }
  assert.equal(retrieved, 1000);
  times.sort((a, b) => a - b);
  commitTimes.sort((a,b)=>a-b);
  console.log(JSON.stringify({fixture_records:1000,cited_commit_lookups:commitTimes.length,cited_commit_local_p95_ms:Math.round(commitTimes[94]!*100)/100}));
  console.log(JSON.stringify({ fixture_records: 1000, stored_content_chars: storedChars, exact_retrieval_checks: 100, correct: 100, query_p95_ms: Math.round(times[94]! * 100) / 100, brief_chars: brief.used_chars, brief_budget_chars: 4000, paged_revisions: retrieved, note: "Synthetic exact-key/path retrieval, not a semantic relevance or production benchmark" }));
} finally { closeDb(); rmSync(tmp, { recursive: true, force: true }); }
