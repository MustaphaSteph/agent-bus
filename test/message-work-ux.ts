import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-work-ux-"));
const previous = process.env.AGENT_BUS_DIR;
const cwd = process.cwd();
process.env.AGENT_BUS_DIR = dir;
process.chdir(dir);
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer();
let browser: { close(): Promise<void> } | undefined;
try {
  const scope = { project: "work-fixture", team: "core", area: "local" };
  bus.register({ name: "author", ...scope }); bus.register({ name: "reviewer", ...scope });
  const task = bus.createTask({ ...scope, requested_by: "author", title: "Parser" });
  bus.writeLocalGoalStatus({ project: scope.project, team: scope.team, repo_id: "tools", goal_id: "parser", expected_version: 0,
    title: "Review parser", data: { objective: "Review", state: "active", summary: "Local only", next_action: "Read evidence" } });
  const hostile = '<b title="fixture">literal markup</b>';
  const url = "https://evidence.invalid/reports/" + "a".repeat(240) + "?a=1&b=2";
  const evidence = [{ kind: "run", label: hostile, ref: url }, { kind: "file", label: "Source", ref: "src/parser.ts:14" },
    { kind: "commit", label: "Revision", ref: "abcdef1234567" }];
  const work = { intent: "review_request", action_required: true, summary: hostile, requested_action: "Inspect fixture results",
    outcome: "passed", production_touched: "no", waiting_on: "reviewer", environment: "temporary storage", test_scope: "Parser fixtures",
    task_id: task.id, goal_id: "parser", repo_id: "tools", evidence };
  const file = join(dir, "work.json");
  const run = (args: string[], ok = true) => {
    const child = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../src/cli/index.ts", import.meta.url)), ...args],
      { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    if (ok) assert.equal(child.status, 0, child.stderr); else assert.notEqual(child.status, 0);
    return child.stdout;
  };
  const send = ["send", "--to", "reviewer", "--from", "author", "--team", scope.team, "--project", scope.project, "--area", scope.area];
  const legacy = Number(/#(\d+)/.exec(run([...send, "Legacy message"]))![1]);
  writeFileSync(file, "{"); run([...send, "--work-file", file, "Bad JSON"], false);
  writeFileSync(file, JSON.stringify({ ...work, action_required: false })); run([...send, "--work-file", file, "Invalid report"], false);
  writeFileSync(file, JSON.stringify(work));
  const receipt = run([...send, "--work-file", file, "Review this change"]);
  assert(receipt.includes("Reported work:") && !receipt.includes(url));
  const id = Number(/#(\d+)/.exec(receipt)![1]);
  const message = ["message", String(id)];
  assert.equal(id, legacy + 1);
  assert.deepEqual(JSON.parse(run([...message, "--json"])).message.work, work);
  const full = run(message);
  for (const value of ["Reported work:", "Test scope: Parser fixtures", "Action required: yes", "Task ID: " + task.id, "Reported evidence (run)", hostile, url, "src/parser.ts:14"]) assert(full.includes(value), value);
  assert.doesNotMatch(run(["message", String(legacy)]), /Reported work|evidence/i);
  const preview = (value: string) => {
    assert(!value.includes("evidence.invalid") && !value.includes("Parser fixtures") && !value.includes("src/parser.ts") && !value.includes("Inspect fixture results"), "detail leaked into a preview");
  };
  for (const args of [["--no-content"], ["--preview-chars", "4"]]) {
    const compact = run([...message, ...args]); preview(compact); assert(compact.includes("Reported work:"));
    const data = JSON.parse(run([...message, ...args, "--json"])).message;
    assert.equal(data.work, undefined);
    assert.deepEqual(Object.keys(data.work_preview).sort(), ["action_required", "intent", "outcome", "production_touched", "summary"]); preview(JSON.stringify(data));
  }
  for (const cmd of ["inbox-previews", "inbox-status"]) {
    const args = [cmd, "--agent", "reviewer", "--project", scope.project, "--area", scope.area, "--team", scope.team];
    const output = run(args); assert(output.includes("Reported work:"), cmd + ": " + output); preview(output); preview(run([...args, "--json"]));
  }
  console.log("PASS direct-send CLI JSON input, validation, readable detail, compact previews and legacy output");

  if (process.argv.includes("--browser")) {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert(address && typeof address === "object");
    const origin = "http://127.0.0.1:" + address.port;
    for (const path of ["/api/state", "/api/messages", "/api/messages/" + id, "/api/tasks/" + task.id, "/api/thread?root=" + id]) {
      const res = await fetch(origin + path); assert.equal(res.status, 200);
      const body = await res.text(); preview(body); assert(body.includes('"work_preview"'), path);
    }
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const instance = await chromium.launch({ channel: process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome", headless: true }); browser = instance;
    const page = await instance.newPage();
    const errors: string[] = [], outbound: string[] = [], reads: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.route("**/*", (route: { request(): { url(): string }; abort(): Promise<void>; continue(): Promise<void> }) => {
      const target = route.request().url();
      if (!target.startsWith(origin + "/")) { outbound.push(target); return route.abort(); }
      if (target.includes("full=1")) reads.push(target);
      return route.continue();
    });
    for (const width of [1280, 375, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(origin + "/#p=work-fixture&t=core&v=chat");
      const button = page.getByRole("button", { name: "View reported work" });
      await button.waitFor();
      assert.equal(await page.locator(".bub").filter({ hasText: "Legacy message" }).locator(".work-preview").count(), 0);
      assert.equal(await page.locator(".work-preview a,.work-preview b").count(), 0);
      preview(await page.locator("#mainBody").innerText());
      const geometry = await button.locator("..").evaluate((el: HTMLElement) => ({
        width: el.clientWidth, left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right,
        wrapped: el.scrollWidth <= el.clientWidth, viewport: innerWidth,
      }));
      assert(geometry.width >= 145 && geometry.left >= 0 && geometry.right <= geometry.viewport && geometry.wrapped, JSON.stringify(geometry));
      const count = reads.length;
      await button.click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "Reported evidence" }).waitFor();
      assert.equal(reads.length, count + 1);
      assert.equal(await dialog.locator("a").count(), 1);
      assert.equal(await dialog.getByRole("link", { name: url, exact: true }).getAttribute("href"), url);
      assert.equal(await dialog.locator("code").allTextContents().then((values: string[]) => values.join(",")), "src/parser.ts:14,abcdef1234567");
      assert.equal(await dialog.locator("b[title=fixture]").count(), 0);
      for (const field of ["Requested action", "Waiting on", "Outcome", "Test scope", "Environment", "Production touched", "Task ID", "Goal ID", "Repository"])
        assert((await dialog.locator("dt").allTextContents()).includes(field), field);
      assert(await dialog.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth), "detail overflow at " + width);
      await dialog.getByRole("button", { name: "Close" }).click();
      assert(await button.evaluate((el: HTMLElement) => el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0), "preview overflow at " + width);
    }
    assert.equal(reads.length, 3); assert.deepEqual(errors, []); assert.deepEqual(outbound, []);
    console.log("PASS Chrome: compact preview, explicit detail, escaped reported rows, HTTPS link only, no evidence fetch, wrapping at 320/375/1280");
  }
} finally {
  await browser?.close();
  if (server.listening) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  closeDb(); process.chdir(cwd); rmSync(dir, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
}
