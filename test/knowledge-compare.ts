import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { compareKnowledgeRevisions as compare } from "../src/core/knowledge-compare.js";
import type { Knowledge } from "../src/core/project-context.js";

const previousDir = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(), "bus-knowledge-compare-"));
process.env.AGENT_BUS_DIR = dir;
after(() => {
  if (previousDir === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = previousDir;
  rmSync(dir, { recursive: true, force: true });
});

type Detail = Knowledge & { publication?: {
  origin: "human_publication"; published_at: number; verification: "reported_only";
} };
function revision(version: number, overrides: Partial<Detail> = {}): Detail {
  return {
    project: "project", team: "team", repo_id: "repo", key: "notes", version,
    id: 100 + version, created_at: 1000 + version, provenance: "caller_reported",
    kind: "lesson", status: "active", title: "Notes", summary: "Summary",
    content: "Unchanged", paths: [], evidence: [], pinned: false, task_id: null,
    by_agent: "writer", ...overrides,
  };
}
function reject(before: unknown, after: unknown, context: string) {
  assert.throws(() => compare(before as Detail, after as Detail), /Cannot compare/, context);
}
function without(record: Detail, field: keyof Detail) {
  const copy: Partial<Detail> = { ...record };
  delete copy[field];
  return copy;
}

test("exact adjacent versions; allocation id and timestamp are not edits", () => {
  for (const team of [null, "team"]) for (const repo_id of [null, "repo"]) {
    const scope = { team, repo_id };
    assert.deepEqual(compare(revision(1, scope), revision(2, scope)), []);
  }
  const max = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(compare(revision(max - 1), revision(max)), []);
});

test("missing records, previews and crossed identities fail closed", () => {
  const a = revision(1), b = revision(2);
  for (const absent of [null, undefined]) {
    reject(absent, b, "no previous detail");
    reject(a, absent, "no selected detail");
  }
  for (const key of ["project", "team", "repo_id", "key", "version", "kind", "status", "title", "summary",
    "content", "evidence", "paths", "pinned", "task_id", "by_agent"] as const) {
    reject(without(a, key), b, "missing before." + key);
    reject(a, without(b, key), "missing after." + key);
    reject(without(a, key), without(b, key), "both missing " + key);
  }
  for (const key of ["project", "team", "repo_id", "key"] as const) {
    reject(a, { ...b, [key]: "different" }, "crossed " + key);
    reject({ ...a, [key]: 1 }, { ...b, [key]: 1 }, "non-string " + key);
  }
  for (const key of ["team", "repo_id"] as const) {
    reject({ ...a, [key]: null }, b, key + ": null is not a wildcard");
    reject(a, { ...b, [key]: null }, key + ": selected null");
  }
});

test("versions must be positive safe integers in ascending consecutive order", () => {
  for (const [a, b] of [[0, 1], [-1, 0], [1, 1], [2, 1], [1, 3], [1.5, 2.5],
    [1, 2.5], ["1", 2], [1, "2"], [NaN, 2], [Number.MAX_SAFE_INTEGER, 2 ** 53]]) {
    reject({ ...revision(1), version: a }, { ...revision(2), version: b }, String([a, b]));
  }
});

for (const field of ["project", "team", "repo_id", "key"] as const) {
  test("rejects non-concrete " + field + " even when both records agree", () => {
    for (const invalid of field === "key" ? ["", " "] : ["", " ", "*"]) {
      reject(revision(1, { [field]: invalid }), revision(2, { [field]: invalid }), JSON.stringify(invalid));
    }
  });
}

test("all knowledge statuses are compared literally", () => {
  const statuses = ["proposed", "active", "archived"] as const;
  for (const before of statuses) for (const after of statuses) {
    assert.deepEqual(compare(revision(1, { status: before }), revision(2, { status: after })),
      before === after ? [] : [{ field: "status", label: "Status", before, after }]);
  }
});

test("metadata-only edits preserve labels, literal text and task/pin display values", () => {
  const a = revision(1), b = revision(2, { title: "None", summary: "<b>&amp;</b>", kind: "decision",
    pinned: true, task_id: 8, by_agent: "second" });
  const changes = compare(a, b);
  assert.deepEqual(Object.fromEntries(changes.map(c => [c.field, [c.label, c.before, c.after]])), {
    title: ["Title", a.title, b.title], summary: ["Summary", a.summary, b.summary],
    kind: ["Kind", "lesson", "decision"], pinned: ["Pinned", "No", "Yes"],
    task_id: ["Linked task", "None", "8"], by_agent: ["Recorded by", "writer", "second"],
  });
  assert.equal(changes.length, 6);
});

test("content is opaque, including Markdown, HTML, CRLF, line endings and spaces", () => {
  const before = "# Heading\r\n\r\n```js\r\n'<tag> &amp;'\r\n```  \r\n";
  for (const after of [before.replace(/\r/g, ""), before.trimEnd(), "", "None", "\\n"]) {
    assert.deepEqual(compare(revision(1, { content: before }), revision(2, { content: after })),
      [{ field: "content", label: "Content", before, after }]);
  }
});

type StructuredField = "evidence" | "paths" | "publication";
function structured(field: StructuredField, a: Detail, b: Detail) {
  const rows = compare(a, b);
  assert.equal(rows.length, 1, field);
  const change = rows[0]!;
  assert.equal(change.field, field);
  assert.equal(change.label, { evidence: "Evidence", paths: "Paths", publication: "Publication receipt" }[field]);
  for (const [value, serialized] of [[a[field], change.before], [b[field], change.after]] as const) {
    if (value === undefined) assert.equal(serialized, "None");
    else assert.deepEqual(JSON.parse(serialized), value);
  }
}

test("path order, boundaries and literal newlines survive display", () => {
  const a = revision(1, { paths: ["a", "b"] });
  for (const paths of [["b", "a"], ["a\nb"], [], ['"quoted"']]) structured("paths", a, revision(2, { paths }));
});

test("each evidence field and list order matter, object key order does not", () => {
  const item = { source: "test", ref: 'line\n"two"', label: "literal &amp;" } as const;
  const second = { source: "review", ref: "review-2" } as const;
  const a = revision(1, { evidence: [item, second] });
  assert.deepEqual(compare(a, revision(2, { evidence: [{ label: item.label, ref: item.ref, source: item.source }, second] })), []);
  for (const evidence of [[{ ...item, source: "document" }, second], [{ ...item, ref: "line" }, second],
    [{ ...item, label: "None" }, second], [{ source: item.source, ref: item.ref }, second],
    [second, item], [item], []] satisfies Knowledge["evidence"][]) {
    structured("evidence", a, revision(2, { evidence }));
  }
});

test("receipt appearance, disappearance and timestamp changes retain all public fields", () => {
  const marker = { origin: "human_publication", verification: "reported_only", published_at: 1001 } as const;
  const a = revision(1, { publication: marker });
  const b = revision(2, { publication: { published_at: 1002, origin: marker.origin, verification: marker.verification } });
  structured("publication", revision(1), b);
  structured("publication", a, revision(2));
  structured("publication", a, b);
  assert.deepEqual(compare(a, revision(2, { publication: { ...b.publication!, published_at: 1001 } })), []);
});

test("changing the recorded source from agent to user is a metadata edit", () => {
  const a = { ...revision(1), source: "agent" };
  const b = { ...revision(2), source: "user", by_agent: "human.reviewer" };
  assert.deepEqual(compare(a, b), [
    { field: "by_agent", label: "Recorded by", before: "writer", after: "human.reviewer" },
    { field: "source", label: "Source", before: "agent", after: "user" },
  ]);
  assert.deepEqual(compare(revision(1), { ...revision(2), source: "agent" }),
    [{ field: "source", label: "Source", before: "None", after: "agent" }]);
  assert.deepEqual(compare(a, revision(2)),
    [{ field: "source", label: "Source", before: "agent", after: "None" }]);
});

function contentChange(before: string, after: string) {
  const rows = compare(revision(1, { content: before }), revision(2, { content: after }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.field, "content");
  return rows[0]!;
}

test("two distant edits retain their entire intervening passage and both context edges", () => {
  const prefix = "P".repeat(530), suffix = "S".repeat(910);
  const bridge = "\r\n## Unchanged between edits\n".repeat(100);
  const before = "old" + bridge + "removed", after = "NEW" + bridge + "ADDED";
  assert.deepEqual(contentChange(prefix + before + suffix, prefix + after + suffix), {
    field: "content", label: "Content (identical characters omitted: 450 before, 830 after)",
    before: "P".repeat(80) + before + "S".repeat(80), after: "P".repeat(80) + after + "S".repeat(80),
  });
});

test("prefix-only and suffix-only projections count only the omitted side", () => {
  const shared = "x".repeat(1400), context = "x".repeat(80);
  assert.deepEqual(contentChange(shared, shared + "\ninsert"), {
    field: "content", label: "Content (identical characters omitted: 1320 before)",
    before: context, after: context + "\ninsert",
  });
  assert.deepEqual(contentChange("delete\n" + shared, shared), {
    field: "content", label: "Content (identical characters omitted: 1320 after)",
    before: "delete\n" + context, after: context,
  });
});

test("Unicode omission counts and slice boundaries use whole code points", () => {
  const pair = "\u{1F600}", prefix = pair.repeat(700), suffix = pair.repeat(510);
  // These differ only in the low surrogate. The edit must still include the whole character.
  const left = "\u{1F601}", right = "\u{1F602}", edge = pair.repeat(80);
  assert.deepEqual(contentChange(prefix + left + suffix, prefix + right + suffix), {
    field: "content", label: "Content (identical characters omitted: 620 before, 430 after)",
    before: edge + left + edge, after: edge + right + edge,
  });
});

test("wholly changed long content, including insertion or deletion, is never truncated", () => {
  const left = "A".repeat(4200), right = "Z".repeat(7500);
  for (const [before, after] of [[left, right], ["", right], [left, ""]] as const) {
    assert.deepEqual(contentChange(before, after), { field: "content", label: "Content", before, after });
  }
});

test("identical long edges are projected only for content, never for summary", () => {
  const edge = "a".repeat(700), before = edge + "L" + edge, after = edge + "R" + edge;
  const rows = compare(revision(1, { summary: before, content: before }), revision(2, { summary: after, content: after }));
  assert.deepEqual(rows, [
    { field: "summary", label: "Summary", before, after },
    { field: "content", label: "Content (identical characters omitted: 620 before, 620 after)",
      before: "a".repeat(80) + "L" + "a".repeat(80), after: "a".repeat(80) + "R" + "a".repeat(80) },
  ]);
});

test("nested evidence keys sort recursively without losing values or reordering arrays", () => {
  // Exercise the comparator's unknown[] input independently of either write schema.
  const original = { source: "test", ref: "run", detail: { z: "literal\n&", a: [{ z: 2, a: 1 }, null] } };
  const reordered = { detail: { a: [{ a: 1, z: 2 }, null], z: "literal\n&" }, ref: "run", source: "test" };
  const a = { ...revision(1), evidence: [original] };
  assert.deepEqual(compare(a, { ...revision(2), evidence: [reordered] }), []);
  const changed = { ...reordered, detail: { ...reordered.detail, a: [{ a: 1, z: 3 }, null] } };
  const rows = compare(a, { ...revision(2), evidence: [changed] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.field, "evidence");
  // Round-trip removes formatting while retaining serialized object-key order.
  assert.equal(JSON.stringify(JSON.parse(rows[0]!.before)), JSON.stringify([reordered]));
  assert.equal(JSON.stringify(JSON.parse(rows[0]!.after)), JSON.stringify([changed]));
  const reversed = { ...reordered, detail: { ...reordered.detail, a: [...reordered.detail.a].reverse() } };
  const orderChanges = compare(a, { ...revision(2), evidence: [reversed] });
  assert.equal(orderChanges.length, 1);
  assert.deepEqual(JSON.parse(orderChanges[0]!.after), [reversed]);
});
