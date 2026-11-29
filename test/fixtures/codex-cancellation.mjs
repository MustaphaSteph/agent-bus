import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";

const [mode, log] = process.argv.slice(2);
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
const event = (threadId, id, status) => send({ method: "turn/completed", params: { threadId, turn: { id, status } } });
createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  appendFileSync(log, method + "\n");
  if (method === "initialize") return send({ id, result: {} });
  if (method === "thread/read" || method === "thread/resume") return send({ id, result: {
    thread: { id: params.threadId, cwd: process.cwd(), status: { type: "idle" } },
  } });
  if (method === "turn/start") {
    if (mode === "lost-start") return;
    return send({ id, result: { turn: { id: "owned-turn", status: "inProgress" } } });
  }
  if (method !== "turn/interrupt") return;
  if (mode === "disconnect") return process.exit(0);
  if (mode === "confirmed-before-result") {
    event(params.threadId, params.turnId, "interrupted");
    return send({ id, result: {} });
  }
  if (mode === "confirmed-lost-result") return event(params.threadId, params.turnId, "interrupted");
  if (mode === "confirmed-after-result") {
    send({ id, result: {} });
    return setTimeout(() => event(params.threadId, params.turnId, "interrupted"), 30);
  }
  if (mode === "completed-race") {
    send({ method: "item/completed", params: { threadId: params.threadId, turnId: params.turnId,
      item: { type: "agentMessage", text: "Late reply is not permission to acknowledge." } } });
    event(params.threadId, params.turnId, "completed");
  }
  if (mode === "unrelated") {
    event("another-thread", params.turnId, "interrupted");
    event(params.threadId, "another-turn", "interrupted");
  }
  send({ id, result: {} });
});
