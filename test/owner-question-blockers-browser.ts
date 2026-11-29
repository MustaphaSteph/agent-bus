import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const previous = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(), "agent-bus-question-blockers-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer();
let browser: { close(): Promise<void> } | undefined;
try {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert(address && typeof address === "object");
  const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
  const instance = await chromium.launch({ headless: true, channel: process.env.AGENT_BUS_BROWSER_CHANNEL });
  browser = instance;
  for (const width of [1280, 320]) {
    const scope = { project: `blockers-${width}`, team: "core" };
    const requested_by = `requester-${width}`;
    bus.register({ ...scope, name: requested_by });
    const task = (title: string) => bus.createTask({ ...scope, requested_by, title }).id;
    const info = task("Informational reference");
    const ids = Array.from({ length: 32 }, (_, i) => task(`Dependent work ${i}`));
    const page = await instance.newPage({ viewport: { width, height: 800 }, isMobile: width === 320, hasTouch: width === 320 });
    const writes: Record<string, unknown>[] = [], errors: string[] = [];
    page.on("pageerror", (err: Error) => errors.push(err.message));
    page.on("request", (req: { url(): string; postDataJSON(): Record<string, unknown> }) => {
      if (req.url().endsWith("/api/context/question-write")) writes.push(req.postDataJSON());
    });
    await page.goto(`http://127.0.0.1:${address.port}/#p=${scope.project}&t=core&v=knowledge`);
    await page.getByLabel("View", { exact: true }).selectOption("questions");
    const editor = page.locator("#ctxQuestionEditor");
    const blockers = editor.getByLabel("Task IDs requiring an answer (optional)", { exact: true });
    const save = editor.getByRole("button", { name: "Create question" });
    const start = async (title: string) => {
      await page.getByRole("button", { name: "New question", exact: true }).click();
      await editor.getByLabel("Question", { exact: true }).fill(title);
      await editor.getByText("Links", { exact: true }).click();
      await editor.getByLabel("Informational task ID (optional)", { exact: true }).fill(String(info));
    };
    const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const title = "Which path should the dependent tasks take?";
    await start(title); await fits();
    for (const [value, message] of [
      ["0", /positive/], ["-1", /positive/], ["1.5", /positive/], ["1e2", /positive/],
      ["text", /positive/], ["1,,2", /positive/], ["1,", /positive/], ["9007199254740992", /positive/],
      ["1, 01", /only once/], [[...ids, info].join(","), /32/],
    ] as const) {
      await blockers.fill(value); await save.click();
      assert.match(await blockers.evaluate((el: HTMLInputElement) => el.validationMessage), message);
      assert.equal(await blockers.inputValue(), value);
      assert.equal(writes.length, 0);
    }
    // A well-formed but nonexistent ID is rejected by the real server; the draft is retryable.
    await blockers.fill("9007199254740991"); await save.click();
    await editor.getByRole("alert").waitFor();
    assert.equal(bus.listQuestions(scope).items.length, 0);
    assert.equal(await editor.getByLabel("Question", { exact: true }).inputValue(), title);
    await blockers.fill(ids.join(", ")); await save.click();
    const detail = page.locator("#ctxResults .ctx-detail");
    await detail.getByRole("heading", { name: title, exact: true }).waitFor();
    const verifyLinks = async (selector: string, expected: string) => {
      const section = page.locator(selector);
      assert.equal(await section.locator("dt", { hasText: "Informational task" }).locator("+ dd").textContent(), `#${info}`);
      assert.equal(await section.locator("dt", { hasText: "Tasks requiring an answer" }).locator("+ dd").textContent(), expected);
    };
    const expected = ids.map(id => `#${id}`).join(", ");
    await verifyLinks("#ctxResults .ctx-detail", expected); await fits();
    assert.deepEqual(writes[1]?.blocking_task_ids, ids);
    assert.equal(writes[1]?.task_id, info);
    const saved = bus.listQuestions(scope).items[0]!;
    assert.deepEqual(bus.getQuestion({ ...scope, question_id: saved.id }).question.blocking_task_ids, ids);
    await page.getByRole("button", { name: "Back to results", exact: true }).click();
    await page.getByRole("button", { name: title, exact: true }).waitFor();
    await verifyLinks("#ctxResults .ctx-entry", expected);
    const referenceOnly = "Context only";
    await start(referenceOnly); await blockers.fill("   "); await save.click();
    await detail.getByRole("heading", { name: referenceOnly, exact: true }).waitFor();
    await verifyLinks("#ctxResults .ctx-detail", "None");
    assert.equal(writes.length, 3); assert(!Object.hasOwn(writes[2]!, "blocking_task_ids"));
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS ${width}px: validation, retry, 32 blockers, informational-only link, persisted list/detail`);
  }
} finally {
  await browser?.close();
  server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
