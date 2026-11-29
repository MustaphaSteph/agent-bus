import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-question-ui-"));
const previous = process.env.AGENT_BUS_DIR; process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer(); let browser: { close(): Promise<void> } | undefined;
try {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
  const form = async (params: Record<string, string>) => {
    const response = await fetch(`${origin}/api/context/question-form?${new URLSearchParams(params)}`, { headers: { "x-agent-bus-ui": "read" } });
    assert.equal(response.status, 200); return response.json();
  };
  const emptyScope = { project: "empty", team: "core" };
  const formInfo = await form(emptyScope);
  const write = async (body: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(origin + "/api/context/question-write", { method: "POST", headers: { origin, "content-type": "application/json", "x-agent-bus-ui": formInfo.write_token, ...headers }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const decisionCount = () => (getDb().prepare("SELECT COUNT(*) AS n FROM decisions").get() as { n: number }).n;
  const create = { ...emptyScope, action: "open", key: "human-first", question: "Which environment may we change?", decision_maker: "Owner" };
  for (const headers of [{ origin: "" }, { origin: "https://evil.invalid" }, { "x-agent-bus-ui": "wrong" }, { "sec-fetch-site": "cross-site" }, { "content-type": "text/plain" }]) {
    assert.equal((await write(create, headers)).status, 403);
  }
  const raw = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
    const request = httpRequest(origin + "/api/context/question-form?project=empty", { headers }, response => { response.resume(); response.on("end", () => resolve(response.statusCode!)); });
    request.on("error", reject); request.end();
  });
  assert.equal(await raw({ "x-agent-bus-ui": "read", host: "evil.invalid" }), 403);
  assert.equal(await raw({}), 403);
  assert.equal((await fetch(origin + "/api/context/question-write")).status, 405);
  for (const patch of [{ by_agent: "pm" }, { source: { kind: "local_operator" } }, { verification: "authenticated_user" }]) assert.equal((await write({ ...create, ...patch })).status, 400);
  const created = await write(create); assert.equal(created.status, 200); const id = created.data.question.id;
  assert.equal(created.data.question.requested_by, "human:local-ui");
  assert.equal(created.data.question.source.verification, "local_operator_reported");
  assert.equal(bus.directory({ project: "empty" }).length, 0);
  assert.equal((await write(create)).data.question.id, id);
  assert.throws(() => bus.register({ name: "human:local-ui", project: "empty" }), /name may only/);
  assert.throws(() => bus.recordDecision({ by_agent: "human:local-ui", decision: "Forged" }), /name may only/);
  assert.throws(() => bus.openQuestion({ ...emptyScope, by_agent: "human:local-ui", key: "forged", question: "Forged", decision_maker: "Owner" }), /name may only/);
  const exact = "  Use only staging.\nDo not deploy to production.  ";
  const answer = { ...emptyScope, action: "answer", question_id: id, expected_version: 1, expected_decision_id: null, summary: "Staging only", answer: exact };
  const before = decisionCount();
  assert.equal((await write({ ...answer, by_agent: "pm" })).status, 400);
  assert.equal((await write({ ...answer, project: "different" })).status, 400);
  assert.equal((await write({ ...answer, expected_version: 2 })).status, 409); assert.equal(decisionCount(), before);
  assert.equal((await write(answer)).status, 200);
  const get = { ...emptyScope, question_id: id };
  const answered = bus.getQuestion(get);
  assert.equal(answered.answer_current, true); assert.equal(answered.answer!.source.text, exact);
  assert.equal(answered.answer!.source.author, "Local operator"); assert.equal(answered.answer!.source.verification, "local_operator_reported");
  assert.equal(answered.answer!.by_agent, "human:local-ui"); assert.equal(answered.question.decision_maker, "Owner");
  assert.equal((await write(answer)).status, 409); assert.equal(decisionCount(), before + 1);
  assert.equal((await write({ ...get, action: "reopen", expected_version: 2, reason: "New facts" })).status, 200);
  const change = { ...answer, expected_version: 3, expected_decision_id: answered.answer!.id, answer: "Use local fixtures instead", summary: "Local only" };
  assert.equal((await write(change)).status, 200);
  const changed = bus.getQuestion(get);
  assert.equal(changed.answer!.supersedes_id, answered.answer!.id);
  assert.equal(bus.listDecisions({ ...emptyScope, status: "active" }).length, 1);
  assert.equal((await write({ ...get, action: "reopen", expected_version: 4, reason: "Atomicity fixture" })).status, 200);
  const beforeFailure = bus.getQuestion(get), beforeFailureCount = decisionCount();
  getDb().exec("CREATE TRIGGER question_answer_fixture_failure BEFORE INSERT ON owner_question_events WHEN NEW.kind='answered' BEGIN SELECT RAISE(ABORT, 'fixture answer failure'); END");
  try {
    const failed = await write({ ...change, expected_version: 5, expected_decision_id: changed.answer!.id });
    assert.equal(failed.status, 500);
    assert.equal(decisionCount(), beforeFailureCount, "A failure after recording the decision must roll it back");
    assert.deepEqual(bus.getQuestion(get), beforeFailure, "Question state, answer lineage and events must also roll back");
    assert.equal(bus.listDecisions({ ...emptyScope, status: "active" })[0]!.id, changed.answer!.id);
  } finally { getDb().exec("DROP TRIGGER question_answer_fixture_failure"); }
  const scope = { project: "atlas", area: "api", team: "core" };
  bus.register({ name: "pm", ...scope }); bus.register({ name: "reviewer", ...scope });
  const input = { ...scope, by_agent: "pm", key: "agent-question", question: "Agent-origin question", decision_maker: "Owner" };
  const q = bus.openQuestion(input).question; const qGet = { ...scope, question_id: q.id };
  bus.followQuestion({ ...qGet, by_agent: "reviewer" });
  const source = { kind: "external_quote" as const, author: "Owner", text: "Original quoted answer", reference: "fixture:owner" };
  const firstDecision = bus.recordDecision({ ...scope, by_agent: "pm", decision: "Initial choice", source });
  bus.updateQuestion({ ...qGet, by_agent: "pm", expected_version: 1, action: "answer", decision_id: firstDecision.id });
  assert.equal((await write({ ...qGet, action: "reopen", expected_version: 2, reason: "Need to revise" })).status, 200);
  const replacement = { ...scope, question_id: q.id, action: "answer", expected_version: 3, expected_decision_id: firstDecision.id, summary: "Local response", answer: "New exact wording" };
  const count = decisionCount();
  assert.equal((await write(replacement)).status, 400); assert.equal(decisionCount(), count);
  const successor = bus.recordDecision({ ...scope, by_agent: "pm", decision: "New agent report", source, supersedes_id: firstDecision.id });
  assert.equal((await write({ ...replacement, takeover: true })).status, 409); assert.equal(decisionCount(), count + 1);
  assert.equal((await write({ ...replacement, expected_decision_id: successor.id, takeover: true })).status, 200);
  const taken = bus.getQuestion(qGet);
  assert.equal(taken.answer!.source.overrides_recorder, "pm"); assert.equal(taken.events[0]!.operator_override, 1);
  assert.equal(taken.answer!.supersedes_id, successor.id);
  assert.throws(() => bus.recordDecision({ ...scope, by_agent: "pm", decision: "Overwrite operator", source, supersedes_id: taken.answer!.id }), /same named recorder/);
  const cancel = { ...qGet, action: "cancel", expected_version: 4, reason: "Cancelled explicitly" };
  assert.equal((await write(cancel)).status, 400);
  assert.equal((await write({ ...cancel, takeover: true })).status, 200);
  assert.equal(bus.getQuestion(qGet).events[0]!.operator_override, 1);
  assert.equal(bus.getQuestion(qGet).question.reason, cancel.reason);
  const notices = getDb().prepare("SELECT content FROM messages WHERE from_agent='human:local-ui' AND to_agent='reviewer'").all() as { content: string }[];
  assert(notices.length >= 3); assert(notices.every(n => !n.content.includes("New exact wording")));
  closeDb(); assert.equal(bus.getQuestion(qGet).answer!.source.verification, "local_operator_reported");
  assert.equal(bus.getQuestion(qGet).events[0]!.operator_override, 1);
  const other = createUiServer();
  try {
    await new Promise<void>(resolve => other.listen(0, "127.0.0.1", resolve));
    const otherAddress = other.address(); assert(otherAddress && typeof otherAddress === "object"); const otherOrigin = `http://127.0.0.1:${otherAddress.port}`;
    assert.equal((await fetch(otherOrigin + "/api/context/question-write", { method: "POST", headers: { origin: otherOrigin, "content-type": "application/json", "x-agent-bus-ui": formInfo.write_token }, body: JSON.stringify(create) })).status, 403);
  } finally { other.closeAllConnections(); await new Promise<void>(resolve => other.close(() => resolve())); }
  console.log("PASS Local question writes: empty project, exact operator wording/provenance, atomic answer/replacement, target and question CAS, explicit overrides, immutable history, reserved identity, scoped notices, restart and HTTP write protections");

  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const instance = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL }); browser = instance;
    const page = await instance.newPage(); const errors: string[] = []; page.on("pageerror", (err: Error) => errors.push(err.message));
    let writeRequests = 0;
    page.on("request", (request: { url(): string }) => { if (request.url().endsWith("/api/context/question-write")) writeRequests++; });
    const enter = async (project = "browser") => {
      await page.goto(origin + `/#p=${project}&t=core&v=knowledge`); await page.getByLabel("View", { exact: true }).selectOption("questions");
      await page.getByRole("button", { name: "New question", exact: true }).waitFor();
    };
    await enter(); await page.getByRole("button", { name: "New question", exact: true }).click();
    let editor = page.locator("#ctxQuestionEditor");
    await editor.getByLabel("Question", { exact: true }).fill("Which launch environment should we use?");
    await editor.getByLabel("Decision maker", { exact: true }).fill("Owner");
    await editor.getByRole("button", { name: "Create question", exact: true }).click();
    await page.getByRole("button", { name: "Answer question", exact: true }).waitFor();
    const browserQuestion = bus.listQuestions({ project: "browser", team: "core" }).items[0]!;
    await page.getByRole("button", { name: "Answer question", exact: true }).click(); editor = page.locator("#ctxQuestionEditor");
    const hostile = '<img src=x onerror="window.__unsafeQuestion=true">';
    await editor.getByLabel("Decision summary", { exact: true }).fill("Staging before launch");
    await editor.getByLabel("Your exact answer", { exact: true }).fill("Staging only. " + hostile);
    const shots = mkdtempSync(join(tmpdir(), "agent-bus-question-editor-shots-"));
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      for (const button of await page.locator(".view-head .ctx-command:visible").all()) {
        const bounds = await button.boundingBox(); assert(bounds && bounds.height < 45, "Header command labels must not split into narrow word fragments");
      }
      await page.screenshot({ path: join(shots, `answer-${width}.png`) });
    }
    await editor.getByRole("button", { name: "Answer question", exact: true }).click();
    await page.getByRole("heading", { name: "Recorded answer", exact: true }).waitFor();
    assert((await page.locator("#ctxResults").textContent()).includes(hostile)); assert.equal(await page.locator("#ctxResults img").count(), 0);
    await page.getByRole("button", { name: "Reopen question", exact: true }).click(); editor = page.locator("#ctxQuestionEditor");
    await editor.getByLabel("Reason", { exact: true }).fill("New release facts"); await editor.getByRole("button", { name: "Reopen question", exact: true }).click();
    await page.getByRole("button", { name: "Answer question", exact: true }).click(); editor = page.locator("#ctxQuestionEditor");
    await editor.getByLabel("Decision summary", { exact: true }).fill("My preserved draft"); await editor.getByLabel("Your exact answer", { exact: true }).fill("Keep this text on conflict");
    const current = bus.getQuestion({ project: "browser", team: "core", question_id: browserQuestion.id });
    bus.writeLocalQuestion({ project: "browser", team: "core", question_id: browserQuestion.id, action: "answer", expected_version: current.question.version, expected_decision_id: current.answer!.id, summary: "Concurrent answer", answer: "Other operator answered" });
    await editor.getByRole("button", { name: "Answer question", exact: true }).click();
    await editor.getByText("Question or answer changed. Your draft is preserved. Inspect the latest state.", { exact: true }).waitFor();
    assert.equal(await editor.getByLabel("Your exact answer", { exact: true }).inputValue(), "Keep this text on conflict");
    assert(await editor.getByRole("button", { name: "Answer question", exact: true }).isDisabled());
    await editor.getByRole("button", { name: "Inspect latest", exact: true }).click();
    await page.waitForFunction(() => document.getElementById("ctxQuestionLatest")?.textContent?.includes("Concurrent answer"));
    page.once("dialog", (dialog: { accept(): Promise<void> }) => dialog.accept());
    await editor.getByRole("button", { name: "Discard draft and reload", exact: true }).click();
    await page.getByText("This action no longer applies to the current question state.", { exact: true }).waitFor();
    assert(await page.locator("#ctxQuestionEditor").getByRole("button", { name: "Answer question", exact: true }).isDisabled());
    const latestQuestion = bus.getQuestion({ project: "browser", team: "core", question_id: browserQuestion.id });
    bus.writeLocalQuestion({ project: "browser", team: "core", question_id: browserQuestion.id, action: "reopen", expected_version: latestQuestion.question.version, reason: "Inspect old answer before revising" });
    await editor.getByRole("button", { name: "Discard", exact: true }).click();
    await page.getByRole("button", { name: "Which launch environment should we use?", exact: true }).click();
    await page.getByRole("button", { name: "Answer question", exact: true }).click();
    await editor.getByLabel("Decision summary", { exact: true }).fill("Valid draft, not ready to save");
    await editor.getByLabel("Your exact answer", { exact: true }).fill("Preserve while checking history");
    await editor.locator("summary").filter({ hasText: "Existing answer" }).click();
    const historyButton = editor.getByRole("button", { name: /^Supersedes #/ });
    const beforeHistoryRequests = writeRequests;
    const beforeHistory = bus.getQuestion({ project: "browser", team: "core", question_id: browserQuestion.id });
    page.once("dialog", (dialog: { dismiss(): Promise<void> }) => dialog.dismiss());
    await historyButton.click(); await page.waitForTimeout(100);
    assert.equal(writeRequests, beforeHistoryRequests, "Declining navigation must not submit a valid answer form");
    assert.deepEqual(bus.getQuestion({ project: "browser", team: "core", question_id: browserQuestion.id }), beforeHistory);
    assert.equal(await editor.getByLabel("Your exact answer", { exact: true }).inputValue(), "Preserve while checking history");
    page.once("dialog", (dialog: { accept(): Promise<void> }) => dialog.accept());
    await historyButton.click(); await editor.waitFor({ state: "detached" });
    await page.getByText("Staging before launch", { exact: true }).waitFor();
    assert.equal(writeRequests, beforeHistoryRequests, "Accepting discard must navigate, never submit");
    bus.register({ name: "browser-pm", project: "browser", team: "core" });
    const agentQuestion = bus.openQuestion({ project: "browser", team: "core", by_agent: "browser-pm", key: "cancel-ui", question: "May we cancel this request?", decision_maker: "Owner" }).question;
    await page.getByRole("button", { name: "Back to results", exact: true }).click();
    await page.getByRole("button", { name: "May we cancel this request?", exact: true }).click();
    await page.getByRole("button", { name: "Cancel question", exact: true }).click();
    await editor.getByLabel("Reason", { exact: true }).fill("No longer needed");
    const override = editor.getByRole("checkbox");
    assert.equal(await override.getAttribute("required"), "");
    await override.check(); await editor.getByRole("button", { name: "Cancel question", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    const cancelled = bus.getQuestion({ project: "browser", team: "core", question_id: agentQuestion.id });
    assert.equal(cancelled.question.state, "cancelled"); assert.equal(cancelled.events[0]!.operator_override, 1);

    const changeScope = async (project: string) => {
      await page.locator('.viewitem[data-view="git"]').click();
      await page.locator('.viewitem[data-view="knowledge"]').click();
      const filters = page.locator("#ctxForm");
      await filters.locator('[name="project"]').fill(project);
      await filters.locator('[name="team"]').fill("core");
      await filters.getByLabel("View", { exact: true }).selectOption("questions");
      await filters.getByRole("button", { name: "Apply", exact: true }).click();
    };
    const draft = async (question: string) => {
      await page.getByRole("button", { name: "New question", exact: true }).click();
      await editor.getByLabel("Question", { exact: true }).fill(question);
    };
    // Hold both successful and failed responses while a different scope opens a draft.
    for (const endpoint of ["question-form", "question-write", "questions"]) {
      for (const status of [200, 403]) {
        const oldProject = `old-${endpoint}-${status}`;
        await changeScope(oldProject);
        if (endpoint !== "question-form") await draft("Original project question");
        let started!: () => void, release!: () => void, done!: () => void;
        const waiting = new Promise<void>(resolve => { started = resolve; });
        const released = new Promise<void>(resolve => { release = resolve; });
        const finished = new Promise<void>(resolve => { done = resolve; });
        const pattern = `**/api/context/${endpoint}${endpoint === "question-write" ? "" : "?**"}`;
        let held = false;
        await page.route(pattern, async (route: { request(): { url(): string }; fetch(): Promise<{ body(): Promise<Buffer> }>; continue(): Promise<void>; fulfill(options: unknown): Promise<void> }) => {
          if (held || endpoint === "questions" && !new URL(route.request().url()).searchParams.has("id")) { await route.continue(); return; }
          held = true;
          const body = status === 200 ? await (await route.fetch()).body() : JSON.stringify({ error: { message: "STALE_QUESTION_FAILURE" } });
          started(); await released;
          await route.fulfill({ status, contentType: "application/json", body }); done();
        });
        if (endpoint === "question-form") await page.getByRole("button", { name: "New question", exact: true }).click();
        else await editor.getByRole("button", { name: "Create question", exact: true }).click();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([waiting, new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error(`No intercepted ${endpoint} ${status} response`)), 15000);
          })]);
        } finally { clearTimeout(timeout); }
        await changeScope("current-project"); await draft(`Keep draft ${endpoint} ${status}`);
        release(); await finished; await page.waitForTimeout(100);
        assert.equal(await editor.getByLabel("Question", { exact: true }).inputValue(), `Keep draft ${endpoint} ${status}`);
        assert.equal(await page.locator("#ctxQuestionNotice").textContent(), "");
        assert(!(await editor.getByRole("button", { name: "Create question", exact: true }).isDisabled()));
        assert.equal(bus.listQuestions({ project: "current-project", team: "core" }).items.length, 0);
        const saved = bus.listQuestions({ project: oldProject, team: "core" }).items;
        assert.equal(saved.length, endpoint === "questions" || endpoint === "question-write" && status === 200 ? 1 : 0);
        await page.unroute(pattern);
        console.log(`PASS question scope race: ${endpoint} ${status}`);
      }
    }
    assert.deepEqual(errors, []);
    console.log(`PASS Local question browser: create/answer/reopen, exact escaped wording, preserved CAS draft/latest inspection, delayed form/write/detail success and failure isolation, responsive forms at 320/375/768/1440. Screenshots: ${shots}`);
  }
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
