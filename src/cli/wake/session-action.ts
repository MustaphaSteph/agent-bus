import { existsSync } from "node:fs";
import { join } from "node:path";
import { binding, mailbox, put, take } from "./session-files.js";

// The sandboxed half needs neither network access nor the user's bus directory.
async function main() {
  const [id, action, ...args] = process.argv.slice(2);
  if (!id || !action || !["read", "reply", "handled"].includes(action) ||
      (action === "reply" ? args.length !== 1 || !args[0]?.trim() : args.length !== 0))
    throw new Error("Use read, reply 'text', or handled");
  const dir = mailbox(id);
  const file = (name: string) => join(dir, name);
  const signal = AbortSignal.timeout(45000);
  if (!existsSync(file("owner"))) throw new Error("Notification expired");
  const owner = await take(file("owner"), signal);
  const codex = process.env.CODEX_THREAD_ID;
  const agy = process.env.ANTIGRAVITY_CONVERSATION_ID;
  if (!(codex && binding(id, "codex", codex) === owner || agy && binding(id, "antigravity", agy) === owner))
    throw new Error("Wrong session");
  if (action === "read") {
    if (!existsSync(file("read"))) put(file("read"), owner);
    const message = await take(file("message"), signal);
    console.log(JSON.stringify(message));
    if (message.already_replied) put(file("seen"), true);
    return;
  }
  if (!existsSync(file("message"))) throw new Error("Read the notification first");
  put(file("result"), { owner, action, text: args[0] });
  console.log(await take(file("done"), signal));
  put(file("seen"), true);
}
main().catch(error => {
  console.error("Agent Bus:", error.message);
  process.exitCode = 1;
});
