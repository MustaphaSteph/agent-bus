import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectSignals } from "../src/cli/autonomy-intake.js";

const root = mkdtempSync(join(tmpdir(), "agent-bus-intake-"));
const env = process.env;
const calls = join(root, "calls");
const secret = "synthetic-secret";
const project = "client.app";
const team = "release-1";
const row = { external_id: "task:17", title: "Fix rendering", url: "https://tracker.example.com/tasks/17" };
const feed = { project, team, source: "tracker", items: [row] };
const github = { project, source: "github", live: true, repository: "Example/Repo", limit: 2 };
const issue = { number: 24, title: "A bug", html_url: "https://github.com/Example/Repo/issues/24" };

async function reject(input: unknown, pattern = /Invalid/) {
  await assert.rejects(collectSignals(input), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, pattern);
    assert.ok(!String(error.stack).includes(secret));
    assert.equal(error.cause, undefined);
    return true;
  });
}

try {
  // Only the fixture and Node are on PATH. Never inherit gh credentials or settings.
  process.env = { AGENT_BUS_DIR: root, HOME: root, PATH: root, CALLS: calls };
  symlinkSync(process.execPath, join(root, "node"));
  writeFileSync(join(root, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.CALLS, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.env.GH_PROMPT_DISABLED !== "1") process.exit(3);
if (process.env.FAIL) { console.error("${secret}"); process.exit(2); }
process.stdout.write(process.env.LARGE ? " ".repeat(4194304) + "[]" : process.env.REPLY);
`, { mode: 0o700 });

  assert.deepEqual(await collectSignals({ ...feed, items: [row, row] }),
    Array(2).fill({ project, team, source: "tracker", ...row }));
  assert.deepEqual(await collectSignals({ ...feed, items: [] }), []);
  const boundary = { external_id: "x".repeat(150), title: "t".repeat(200) };
  assert.equal((await collectSignals({ ...feed, source: "s".repeat(50), items: Array(100).fill(boundary) })).length, 100);
  const permalink = "https://monitor.example.com/issues/42/".padEnd(1024, "a");
  assert.deepEqual(await collectSignals({ project, source: "sentry", items: [
    { id: "42", title: "  Crash\nwhile loading ", permalink, metadata: { token: secret }, project: "other" },
    { id: 777, title: "timeout" },
  ] }), [
    { project, source: "sentry", external_id: "42", title: "Crash while loading", url: permalink },
    { project, source: "sentry", external_id: "777", title: "timeout" },
  ]);
  const slack = { project, team, source: "slack", channel: "C123", items: [
    { ts: "1750000000.000123", text: "a".repeat(199) + "\u{1F600}more", blocks: [secret] },
  ] };
  assert.deepEqual(await collectSignals(slack), [
    { project, team, source: "slack", external_id: "C123:1750000000.000123", title: "a".repeat(199) },
  ]);

  for (const input of [
    null, [], "bad", {}, { ...feed, project: undefined }, { ...feed, team: null },
    { ...feed, project: "*" }, { ...feed, team: "two teams" }, { ...feed, project: "x".repeat(65) },
    { ...feed, items: Array(101).fill(row) }, { ...feed, items: {} }, { ...feed, source: "" },
    { ...feed, source: "x".repeat(51) }, { ...feed, source: "sentry" }, { ...feed, source: "github" },
    { ...slack, channel: undefined }, { ...slack, items: [{ text: "msg", ts: 123.45 }] },
    { ...github, project: "" }, { ...github, live: false }, { ...github, live: undefined },
    { ...github, items: [] }, { ...github, host: secret }, { ...github, token: secret },
  ]) await reject(input);
  for (const item of [
    null, {}, { ...row, project: "other" }, { ...row, title: " " }, { ...row, title: 42 },
    { ...row, title: "t".repeat(201) }, { ...row, title: "a\x1b[0m" }, { ...row, title: "\uD800" },
    { ...row, external_id: "" }, { ...row, external_id: "x".repeat(151) }, { ...row, external_id: 9 },
  ]) await reject({ ...feed, items: [row, item] }, /item 2/);
  for (const url of [
    "http://example.com", "https://", "https:///example.com", "https://example.com:99999",
    "https://user:pass@example.com/", "https://@example.com/", "https://example.com/?token=synthetic",
    "https://example.com?", "https://example.com/#secret", "https://example.com#",
    "https://127.0.0.1", "https://[::1]", "https://localhost", "https://host.local",
    "https://host.invalid", "https://bad..example.com", "https://-bad.example.com",
    "https://example.com/%xy", "https://example.com/\\path", "https://example.com/\npath",
    "https://example.com/".padEnd(1025,"x"), "javascript:alert(1)",
    `https://example.com/?token=${secret}`,
  ]) await reject({ ...feed, items: [{ ...row, url }] });
  await reject({ ...slack, items: [{ ...slack.items[0], permalink: "https://example.com/?token=" + secret }] });
  await reject({ project, source: "sentry", items: [{ id: 42, title: "Crash", permalink: permalink + "a" }] });
  for (const repository of ["--help", "a/..", "../repo", "a/b/c", "a/b;echo", "a/b?token=" + secret, "a/b\n"])
    await reject({ ...github, repository });
  for (const limit of [0, 101, 1.5, "2"]) await reject({ ...github, limit });
  assert.equal(existsSync(calls), false);

  process.env.REPLY = JSON.stringify([{ pull_request: {} }, { ...issue, body: secret }]);
  assert.deepEqual(await collectSignals(github), [
    { project, source: "github", external_id: "example/repo#24", title: issue.title, url: issue.html_url },
  ]);
  assert.deepEqual(JSON.parse(readFileSync(calls, "utf8")), [
    "api", "--hostname", "github.com", "--method", "GET",
    "repos/Example/Repo/issues?state=open&sort=updated&direction=desc&per_page=2",
  ]);
  for (const page of [
    {}, [issue, issue, issue], [null], [{ ...issue, number: 1.5 }], [{ ...issue, title: "" }],
    [{ ...issue, html_url: "https://github.com/other/repo/issues/24" }],
    [{ ...issue, html_url: issue.html_url + "?token=" + secret }],
  ]) {
    process.env.REPLY = JSON.stringify(page);
    await reject(github);
  }
  process.env.REPLY = secret;
  await reject(github, /GitHub intake failed/);
  process.env.LARGE = "1";
  await reject(github, /GitHub intake failed/);
  process.env.FAIL = "1";
  await reject(github, /GitHub intake failed/);
  console.log("autonomy intake passed");
} finally {
  process.env = env;
  rmSync(root, { recursive: true, force: true });
}
