#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const { FIXTURE_CONTROL: control, FIXTURE_CWD: cwd, FIXTURE_THREAD: thread } = process.env;
assert.deepEqual(process.argv.slice(2), ["app-server", "--listen", "stdio://"]);
assert.equal(realpathSync(process.cwd()), realpathSync(cwd));
const methods = ["initialize", "initialized", "thread/read", "thread/resume"];
const input = createInterface({ input: process.stdin });
input.on("line", line => {
  const { method, id, params } = JSON.parse(line);
  assert.equal(method, methods.shift(), "unexpected RPC to idle host");
  if (method === "initialized") return;
  let result = {};
  if (method.startsWith("thread/")) {
    assert.equal(params.threadId, thread);
    result = { thread: { id: thread, cwd: process.cwd(), status: { type: "idle" } } };
  }
  process.stdout.write(JSON.stringify({ id, result }) + "\n");
  if (method === "thread/resume") writeFileSync(join(control, "bound"), "");
});
// The parent requests an idle host failure only after observing a live DB poll.
setInterval(() => { if (existsSync(join(control, "exit-host"))) process.exit(23); }, 20).unref();
