import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-questions-"));
const previous = process.env.AGENT_BUS_DIR; process.env.AGENT_BUS_DIR = dir;
const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: dir }).filter((e): e is [string, string] => typeof e[1] === "string"));
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const transport = new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env });
const client = new Client({ name: "question-fixture", version: "1" });
const scope = { project: "atlas", area: "api", team: "core" };
const source = { kind: "external_quote" as const, author: "Owner", text: "Local fixture only. Do not deploy. " + "Evidence matters. ".repeat(60), reference: "fixture:owner-choice", occurred_at: 1000 };
const cliScope = ["--project", scope.project, "--area", scope.area, "--team", scope.team];
let fileNumber = 0;
let server: ReturnType<typeof createUiServer> | undefined;
let browser: { close(): Promise<void> } | undefined;
function payloadFile(value: unknown) { const path = join(dir, `input-${++fileNumber}.json`); writeFileSync(path, JSON.stringify(value)); return path; }
const cli = (...args: string[]) => JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", ...args], { env, encoding: "utf8" }));
try {
  for (const name of ["pm", "peer", "moved", "worker"]) bus.register({ name, ...scope });
  bus.register({ name: "foreign", project: "other", team: "core" });
  const task = bus.createTask({ ...scope, requested_by: "pm", title: "Question dependency" });
  bus.claimTask({ agent: "worker", task_id: task.id });
  const input = { ...scope, by_agent: "pm", key: "release-target", question: "Which environment may we change?", decision_maker: "Owner", task_id: task.id };
  const opened = bus.openQuestion(input); const id = opened.question.id; const get = { ...scope, question_id: id };
  assert.equal(opened.reused, false); assert.equal(opened.question.state, "open");
  const eventCount = bus.getQuestion(get).events.length;
  assert.equal(bus.openQuestion(input).question.id, id);
  assert.equal(bus.getQuestion(get).events.length, eventCount);
  assert.throws(() => bus.openQuestion({ ...input, question: "Different question" }), /different wording/);
  assert.throws(() => bus.openQuestion({ ...input, decision_maker: "Someone else" }), /decision maker/);
  assert.throws(() => bus.openQuestion({ ...input, by_agent: "foreign" }), /exact project/);
  assert.throws(() => bus.openQuestion({ ...input, project: "*" }), /wildcards/);
  assert.throws(() => bus.getQuestion({ ...get, team: "other" }), /not found/);
  assert.throws(() => bus.getQuestion({ project: scope.project, question_id: id }), /not found/);
  assert.throws(() => bus.getQuestion({ ...get, repo_id: "other" }), /not found/);
  assert.throws(() => bus.openQuestion({ ...input, key: "bad-duplicate", duplicate_of: id + 100 }), /not found/);
  assert.throws(() => bus.openQuestion({ ...input, key: "oversize", question: "x".repeat(4001) }), /4000/);
  assert.throws(() => bus.openQuestion({ ...input, key: "spoof", source: { ...source, verification: "authenticated_human" } as never }), /verification/);
  const questionMessage = bus.send({ from: "peer", to: "pm", content: "Which staging target should we use?" });
  assert.throws(() => bus.openQuestion({ ...input, key: "bad-quote", source: { kind: "message", message_id: questionMessage.id, quote: "Not present" } }), /match stored/);
  const foreignMessage = bus.send({ from: "foreign", to: "pm", content: "Wrong scope" });
  assert.throws(() => bus.openQuestion({ ...input, key: "bad-scope", source: { kind: "message", message_id: foreignMessage.id } }), /exact scope/);
  const duplicate = bus.openQuestion({ ...input, by_agent: "peer", key: "stage-target", question: questionMessage.content,
    duplicate_of: id, source: { kind: "message", message_id: questionMessage.id } });
  assert.equal(duplicate.question.id, id); assert.equal(duplicate.reused, true);
  assert.throws(() => bus.openQuestion({ ...input, by_agent: "peer", key: "stage-target", question: questionMessage.content,
    duplicate_of: id, source: { ...source, text: "Different source" } }), /different source evidence/);
  assert.throws(() => bus.openQuestion({ ...input, key: "stage-target", question: questionMessage.content, duplicate_of: id,
    source: { kind: "message", message_id: foreignMessage.id } }), /exact scope/);
  assert.deepEqual(bus.listQuestions({ ...scope, query: "staging target" }).items.map(q => q.id), [id]);
  assert.equal(bus.listQuestions({ ...scope, query: "%' OR 1=1 --" }).items.length, 0);
  const duplicateEvent = bus.getQuestion(get).events.find(e => e.kind === "duplicate_linked")!;
  assert.equal(duplicateEvent.linked_source!.text, questionMessage.content);
  bus.followQuestion({ ...get, by_agent: "moved" });
  const followers = bus.getQuestion(get).follower_count;
  bus.followQuestion({ ...get, by_agent: "moved" }); assert.equal(bus.getQuestion(get).follower_count, followers);
  const answerInput = { ...scope, by_agent: "pm", decision: "Use fixture only", task_id: task.id, source };
  const decision = bus.recordDecision(answerInput);
  const update = { ...get, by_agent: "pm", expected_version: 1, action: "answer" as const, decision_id: decision.id };
  const noSource = bus.recordDecision({ ...scope, by_agent: "pm", decision: "Unsourced", task_id: task.id });
  assert.throws(() => bus.updateQuestion({ ...update, decision_id: noSource.id }), /sourced wording/);
  const wrongAuthor = bus.recordDecision({ ...answerInput, source: { ...source, author: "Different owner" } });
  assert.throws(() => bus.updateQuestion({ ...update, decision_id: wrongAuthor.id }), /intended decision maker/);
  const wrongLink = bus.recordDecision({ ...answerInput, task_id: undefined });
  assert.throws(() => bus.updateQuestion({ ...update, decision_id: wrongLink.id }), /exact scope/);
  assert.throws(() => bus.updateQuestion({ ...update, by_agent: "worker" }), /Follow/);
  const version2 = bus.updateQuestion(update).question;
  assert.equal(version2.version, 2); assert.equal(bus.getQuestion(get).answer_current, true);
  assert.equal(bus.getQuestion(get).answer!.source.verification, "unverified_external_quote");
  assert.equal(bus.getQuestion(get).answer!.source.text_truncated, true);
  assert.equal(bus.getQuestion({ ...get, source_preview_chars: 16000 }).answer!.source.text, source.text);
  assert.throws(() => bus.updateQuestion(update), /revision changed/);
  assert.equal(bus.listQuestions(scope).items.length, 0);
  assert.equal(bus.listQuestions({ ...scope, state: "answered" }).items.length, 1);
  const queued = () => getDb().prepare("SELECT to_agent,content FROM messages WHERE thread_id=? ORDER BY id").all(`owner-question-${id}`) as { to_agent: string; content: string }[];
  assert.deepEqual(queued().map(m => m.to_agent).sort(), ["moved", "peer", "worker"]);
  assert(queued().every(m => !m.content.includes(source.text)));
  for (const notice of queued()) assert.equal(bus.getQuestion(JSON.parse(notice.content.split("\nquestion_get ")[1]!)).question.id, id);
  bus.register({ name: "moved", project: "other", team: "core", replace: true });
  const next = bus.recordDecision({ ...answerInput, decision: "Revised answer", supersedes_id: decision.id });
  assert.equal(bus.getQuestion(get).question.state, "open"); assert.equal(bus.getQuestion(get).question.version, 3);
  assert.equal(bus.getQuestion(get).answer_current, false); assert.equal(bus.getQuestion(get).answer!.superseded_by, next.id);
  assert.equal(queued().filter(m => m.to_agent === "moved").length, 1);
  assert.equal(queued().filter(m => m.to_agent === "peer").length, 2);
  assert.throws(() => bus.updateQuestion({ ...update, expected_version: 3 }), /active decision/);
  assert.throws(() => bus.updateQuestion({ ...get, by_agent: "peer", expected_version: 3, action: "cancel", reason: "Not requester" }), /Only the named requester/);
  assert.throws(() => bus.updateQuestion({ ...get, by_agent: "pm", expected_version: 3, action: "cancel" }), /reason/);
  bus.updateQuestion({ ...get, by_agent: "pm", expected_version: 3, action: "cancel", reason: "No longer needed" });
  assert.throws(() => bus.updateQuestion({ ...update, expected_version: 4, decision_id: next.id }), /Invalid question transition/);
  bus.updateQuestion({ ...get, by_agent: "peer", expected_version: 4, action: "reopen", reason: "New facts require this choice" });
  assert.equal(bus.getQuestion(get).question.version, 5);
  let tip = next;
  for (let i = 0; i < 105; i++) tip = bus.recordDecision({ ...answerInput, decision: "Updated evidence " + i, supersedes_id: tip.id });
  assert.equal(bus.getLocalQuestionAnswerTarget(get)?.id, tip.id);
  for (const table of ["owner_question_keys", "owner_question_events", "owner_questions"]) assert.throws(() => getDb().prepare(`DELETE FROM ${table}`).run(), /append-only/);
  assert.throws(() => getDb().prepare("UPDATE owner_questions SET question='rewritten' WHERE id=?").run(id), /append-only/);
  closeDb(); assert.equal(bus.getQuestion(get).question.version, 5);
  closeDb(); assert.equal(bus.getQuestion(get).follower_count, followers);
  const retiredScope = { project: "retired", team: "old" };
  bus.register({ name: "retired-pm", ...retiredScope });
  const retiredTask = bus.createTask({ ...retiredScope, requested_by: "retired-pm", title: "Historical dependency" });
  const retiredQuestion = bus.openQuestion({ ...retiredScope, by_agent: "retired-pm", key: "retired-question", question: "Historical choice?", decision_maker: "Owner", task_id: retiredTask.id }).question;
  const retiredDecision = bus.recordDecision({ ...retiredScope, by_agent: "retired-pm", decision: "Historical answer", task_id: retiredTask.id, source });
  const retiredGet = { ...retiredScope, question_id: retiredQuestion.id };
  bus.updateQuestion({ ...retiredGet, by_agent: "retired-pm", expected_version: 1, action: "answer", decision_id: retiredDecision.id });
  assert.equal(bus.getQuestion(retiredGet).answer_current, true);
  getDb().prepare("UPDATE tasks SET team='elsewhere' WHERE id=?").run(retiredTask.id);
  assert.equal(bus.getQuestion(retiredGet).answer_current, false);
  assert.equal(bus.listQuestions({ ...retiredScope, state: "answered" }).items[0]!.answer_current, false);
  bus.updateQuestion({ ...retiredGet, by_agent: "retired-pm", expected_version: 2, action: "reopen", reason: "Task moved" });
  const beforeRejected = bus.getQuestion(retiredGet);
  assert.throws(() => bus.updateQuestion({ ...retiredGet, by_agent: "retired-pm", expected_version: 3, action: "answer", decision_id: retiredDecision.id }), /task no longer/);
  assert.deepEqual(bus.getQuestion(retiredGet), beforeRejected);
  getDb().prepare("UPDATE tasks SET team=? WHERE id=?").run(retiredScope.team, retiredTask.id);
  bus.updateQuestion({ ...retiredGet, by_agent: "retired-pm", expected_version: 3, action: "answer", decision_id: retiredDecision.id });
  bus.deleteTeam({ ...retiredScope, force: true });
  const retired = bus.getQuestion(retiredGet);
  assert.equal(retired.question.team, "old"); assert.equal(retired.answer!.team, null);
  assert.equal(retired.answer_current, false); assert.equal(retired.warnings.length, 1);
  assert.equal(bus.listQuestions({ ...retiredScope, state: "answered" }).items[0]!.answer_current, false);
  assert.equal(bus.listQuestions({ project: retiredScope.project }).items.length, 0);
  bus.register({ name: "retired-pm", project: retiredScope.project, replace: true });
  bus.recordDecision({ by_agent: "retired-pm", decision: "New unteamed choice", task_id: retiredTask.id, source, supersedes_id: retiredDecision.id });
  assert.equal(bus.getQuestion(retiredGet).question.state, "answered");
  assert.equal(bus.getQuestion(retiredGet).answer_current, false);
  let cursor: number | undefined; const eventIds: unknown[] = [];
  do { const page = bus.getQuestion({ ...get, limit: 2, before_event_id: cursor }); eventIds.push(...page.events.map(e => e.id)); cursor = page.next_event_cursor ?? undefined; } while (cursor);
  assert.equal(eventIds.length, new Set(eventIds).size); assert(eventIds.length > 8);
  for (let n = 0; n < 5; n++) bus.openQuestion({ ...input, key: `page-${n}` });
  const firstPage = bus.listQuestions({ ...scope, limit: 2 });
  const secondPage = bus.listQuestions({ ...scope, limit: 2, before_id: firstPage.next_cursor! });
  assert(firstPage.has_more); assert(firstPage.items.every(a => secondPage.items.every(b => a.id !== b.id)));
  console.log("PASS questions domain: retry/dedup, exact scope and links, source integrity, transitions, immutable history, bounded pagination, restart, supersession and scoped notices");

  const result = cli("question", "open", ...cliScope, "--by", "pm", "--file", payloadFile({ key: "cli", question: "CLI owner question", decision_maker: "Owner" }));
  assert.equal(cli("question", "get", String(result.question.id), ...cliScope).question.key, "cli");
  assert.equal(cli("question", "list", ...cliScope, "--query", "CLI owner").items[0].id, result.question.id);
  cli("question", "follow", String(result.question.id), ...cliScope, "--by", "peer");
  const exec = promisify(execFile);
  const raceFile = payloadFile({ question_id: id, expected_version: 5, action: "answer", decision_id: tip.id });
  const outcomes = await Promise.all(["pm", "peer"].map(async by => {
    try { await exec(resolve("node_modules/.bin/tsx"), ["src/cli/index.ts", "question", "update", ...cliScope, "--by", by, "--file", raceFile], { env }); return "written"; }
    catch (error) { assert.match(String((error as { stderr: string }).stderr), /revision changed/); return "rejected"; }
  }));
  assert.deepEqual(outcomes.sort(), ["rejected", "written"]); assert.equal(bus.getQuestion(get).question.version, 6);
  await client.connect(transport);
  const tools = (await client.listTools()).tools.filter(t => t.name.startsWith("question_")); assert.equal(tools.length, 5);
  assert(tools.every(t => t.description!.includes("Required workflow:")));
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await client.callTool({ name, arguments: args }); const blocks = response.content as { text: string }[];
    if (response.isError) throw new Error(blocks[0]!.text); return JSON.parse(blocks[0]!.text);
  };
  const mcp = await call("question_open", { ...scope, by_agent: "pm", key: "mcp", question: "MCP owner question", decision_maker: "Owner" });
  const gated = await call("question_open", { ...scope, by_agent: "pm", key: "mcp-gate", question: "Ready?", decision_maker: "Owner", blocking_task_ids: [task.id] });
  assert.deepEqual(gated.question.blocking_task_ids, [task.id]);
  assert.equal((await call("question_get", { ...scope, question_id: mcp.question.id })).question.key, "mcp");
  await assert.rejects(call("question_update", { ...get, by_agent: "pm", expected_version: 6, action: "reopen", reason: "Need review", approval: "human" }), /approval/);
  console.log("PASS questions adapters: real CLI and no-skill stdio MCP, strict schema, cross-process answer race accepts one revision");
  const unsafe = '<img src=x onerror="window.__questionUnsafe=true">';
  const uiQuestion = bus.openQuestion({ ...input, key: "ui-safety", question: unsafe, source: { ...source, text: unsafe } }).question;
  server = createUiServer(); await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
  const query = new URLSearchParams({ ...scope, id: String(uiQuestion.id) });
  const html = (await (await fetch(origin + "/api/context/questions?" + query)).json() as { html: string }).html;
  assert(html.includes("&lt;img")); assert(!html.includes("<img"));
  query.set("team", "other"); assert.notEqual((await fetch(origin + "/api/context/questions?" + query)).status, 200);
  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const instance = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL }); browser = instance;
    const page = await instance.newPage(); const errors: string[] = []; page.on("pageerror", (err: Error) => errors.push(err.message));
    await page.goto(origin); await page.locator('[data-view="knowledge"]').click();
    const form = page.locator("#ctxForm");
    await form.getByLabel("Project", { exact: true }).fill(scope.project); await form.getByLabel("Team", { exact: true }).fill(scope.team);
    await form.getByLabel("View", { exact: true }).selectOption("brief");
    await page.locator(`[data-brief-question="${uiQuestion.id}"]`).click();
    await page.getByRole("button", { name: "Back to results", exact: true }).waitFor();
    assert((await page.locator("#ctxResults").textContent()).includes(unsafe));
    assert.equal(await page.locator("#ctxResults img").count(), 0);
    const shots = mkdtempSync(join(tmpdir(), "agent-bus-question-shots-"));
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: join(shots, `question-${width}.png`) });
    }
    await page.getByRole("button", { name: "Back to results", exact: true }).click();
    assert.equal(await form.getByLabel("Area", { exact: true }).inputValue(), scope.area);
    await form.getByLabel("Question state", { exact: true }).selectOption("answered"); await form.getByRole("button", { name: "Apply", exact: true }).click();
    await page.locator(`[data-question-id="${id}"]`).click();
    await page.getByText("Recorded answer", { exact: true }).waitFor();
    assert((await page.locator("#ctxResults").textContent()).includes("External quote (unverified)"));
    await page.getByRole("button", { name: "Back to results", exact: true }).click();
    let fail!: () => Promise<void>; let seen!: () => void;
    const delayed = new Promise<void>(resolve => { seen = resolve; });
    await page.route("**/api/context/questions?**", async (route: { request(): { url(): string }; fulfill(v: unknown): Promise<void>; continue(): Promise<void> }) => {
      if (new URL(route.request().url()).searchParams.get("project") === "atlas") {
        fail = () => route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { message: "Old scope denied" } }) }); seen();
      } else await route.continue();
    });
    await form.getByRole("button", { name: "Apply", exact: true }).click(); await delayed;
    await form.getByLabel("Project", { exact: true }).fill("other"); await form.getByRole("button", { name: "Apply", exact: true }).click();
    await page.getByText("No owner questions match this scope and search.", { exact: true }).waitFor();
    await fail(); await page.waitForTimeout(100);
    assert(!(await page.locator("#ctxResults").textContent()).includes("Old scope denied"));
    assert.equal(await page.evaluate(() => Boolean((window as unknown as Record<string, unknown>).__questionUnsafe)), false);
    assert.deepEqual(errors, []);
    console.log(`PASS questions browser: list/detail/state navigation, exact scope, escaped source, delayed 403 guard, no overflow at 320/375/768/1440. Screenshots: ${shots}`);
  }
  if (process.argv.includes("--serve")) {
    const previewScope = { project: "question-demo", team: "core" };
    bus.register({ name: "preview-pm", ...previewScope });
    const preview = bus.openQuestion({ ...previewScope, by_agent: "preview-pm", key: "release-environment",
      question: "Which environment should the release candidate target?", decision_maker: "Demo owner" }).question;
    const answer = bus.recordDecision({ ...previewScope, by_agent: "preview-pm", decision: "Verify in staging first",
      source: { kind: "external_quote", author: "Demo owner", text: "Use staging for this test. Production remains unchanged.", reference: "fixture:demo-not-real-authorization" } });
    bus.updateQuestion({ ...previewScope, by_agent: "preview-pm", question_id: preview.id, expected_version: 1, action: "answer", decision_id: answer.id });
    bus.openQuestion({ ...previewScope, by_agent: "preview-pm", key: "retention-window", question: "How long should this demo retain handled messages?", decision_maker: "Demo owner" });
    console.log(`PREVIEW ${origin}/#p=question-demo&t=core&v=knowledge (select Owner questions; synthetic isolated data)`);
    await new Promise<void>(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  }
} finally {
  await browser?.close(); if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
  await client.close(); await transport.close(); closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
