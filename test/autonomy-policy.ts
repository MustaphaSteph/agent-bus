import assert from "node:assert/strict";
import { canAct, evaluateGate, recommendRoutes } from "../src/core/autonomy-policy.js";

type Task = Parameters<typeof recommendRoutes>[0][number];
type Agent = Parameters<typeof recommendRoutes>[1][number];
const now = 1_000_000;
const task = (id: number, patch: Partial<Task> = {}): Task =>
  ({ id, state: "open", owner: null, blocker: null, ...patch });
const agent = (name: string, patch: Partial<Agent> = {}): Agent =>
  ({ name, status: "idle", paused: false, last_seen: now, capabilities: [], ...patch });

const unavailable = [
  agent("stale", { last_seen: now - 300_000 }),
  agent("future", { last_seen: now + 1 }),
  agent("paused", { paused: true }),
  ...["blocked", "sleeping", "waiting_review", "unknown"].map(status => agent(status, { status })),
];
assert.deepEqual(recommendRoutes([task(1)], unavailable, now), []);
assert.equal(recommendRoutes([task(1)], [agent("fresh", { last_seen: now - 299_999 })], now).length, 1);
assert.deepEqual(recommendRoutes([
  task(1, { owner: "reserved" }),
  task(2, { blocker: "dependency" }),
  task(3, { required_capability: "TS" }),
  ...["backlog", "claimed", "working", "blocked", "completed", "canceled", "failed"].map(
    (state, i) => task(i + 4, { state })),
], [agent("worker", { capabilities: ["ts"] })], now), []);

const tasks = [task(4), task(2), task(1), task(3, { required_capability: "ts" }), task(5)];
const agents = [agent("beta"), agent("alpha", { capabilities: ["ts"] })];
const before = JSON.stringify({ tasks, agents });
const routes = recommendRoutes(tasks, agents, now);
assert.deepEqual(routes.map(r => [r.task_id, r.agent]), [[3, "alpha"], [1, "beta"], [2, "alpha"], [4, "beta"]]);
assert.match(routes[0]!.reason, /ts/);
assert.ok(routes.every(r => r.reason.length > 0));
assert.equal(JSON.stringify({ tasks, agents }), before);
assert.deepEqual(recommendRoutes([...tasks].reverse(), [...agents].reverse(), now), routes);

const loaded = recommendRoutes([
  task(1, { owner: "full", state: "working" }),
  task(2, { owner: "full", state: "claimed" }),
  task(3, { owner: "blocked", state: "blocked" }),
  task(4, { owner: "free", state: "completed" }),
  task(5, { owner: "busy", state: "working" }),
  task(6), task(7), task(8), task(9),
], [agent("full"), agent("blocked"), agent("free"), agent("busy", { status: "working" })], now);
assert.deepEqual(loaded.map(r => r.agent), ["free", "busy", "free"]);
assert.equal(recommendRoutes(tasks, [agent("external", { status: "working" })], now).length, 1);

const thresholds = {
  overview: 0, gate: 0, policy: 0, decide: 0, receipt: 0, signal: 1, promote: 1,
  route: 2, verify: 3, deliver: 4, merge: 5,
};
for (const [action, min] of Object.entries(thresholds)) {
  for (let level = 0; level <= 5; level++) assert.equal(canAct(level, action), level >= min, action);
  for (const invalid of [-1, 1.5, 6, Infinity, NaN]) assert.equal(canAct(invalid, action), false);
}
for (const unknown of ["", "lesson", "toString", "__proto__", "MERGE", "merge "])
  assert.equal(canAct(5, unknown), false);

type Gate = Parameters<typeof evaluateGate>[0];
const head = "a".repeat(40);
const other = "b".repeat(40);
const lint = { recipe: "lint", revision: head, passed: true };
const smoke = { ...lint, recipe: "smoke" };
const failed = { ...lint, passed: false };
const gate: Gate = {
  level: 5, revision: head, head, reviewed: true, approved: true,
  files: ["README.md", "docs/guide/getting-started.md"],
  required: ["lint", "smoke"], checks: [lint, smoke],
};
const pass = { allowed: true, reasons: [] };
assert.deepEqual(evaluateGate(gate), pass);
assert.deepEqual(evaluateGate({ ...gate, checks: [failed, smoke, lint] }), pass);

function deny(patch: Partial<Gate>) {
  const result = evaluateGate({ ...gate, ...patch });
  assert.equal(result.allowed, false, JSON.stringify(patch));
  assert.ok(result.reasons.length);
}
for (const level of [0, 1, 2, 3, 4, 5.1, 6]) deny({ level });
deny({ approved: false });
deny({ reviewed: false });
deny({ approved: "false" as unknown as boolean });
deny({ head: other });
deny({ revision: head.toUpperCase() });
for (const revision of ["", " ", head + "\n"]) {
  deny({ revision, head: revision, checks: gate.checks.map(check => ({ ...check, revision })) });
}
deny({ files: [] });
for (const path of [
  "index.md", "src/x.md", "docs/code.ts", "docs/code.mdx", "docs/../src/a.md", "docs//a.md",
  "docs/./a.md", "docs/.hidden/a.md", "docs/%2e%2e/a.md", "docs/a.md\n", "docs/a.md.exe",
  "/docs/a.md", "docs\\a.md", "docs/guide/AGENTS.md", "docs/SKILL.md", ".github/workflows/a.md",
]) deny({ files: ["README.md", path] });
deny({ required: [] });
deny({ required: ["lint", " "] });
deny({ checks: [] });
deny({ checks: [lint, lint] });
deny({ checks: [lint, smoke, failed] });
deny({ checks: [lint, smoke, { ...failed, recipe: "lint " }] });
deny({ checks: [lint, smoke, null as unknown as typeof lint] });
deny({ checks: [lint, smoke, { ...lint, revision: other }] });
deny({ checks: [lint, smoke, { ...lint, passed: 1 as unknown as boolean }] });
assert.deepEqual(evaluateGate(gate), pass);
console.log("PASS autonomy policy: scoped routing, level thresholds and docs-only merge evidence");
