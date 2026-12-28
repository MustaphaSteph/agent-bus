import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, linkSync, openSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// One short-lived mailbox per notification. No credentials or editable routing
// information in the mailbox. A shared OS user is still a single trust boundary.
export function mailbox(id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid notification");
  return join(process.platform === "win32" ? tmpdir() : "/tmp", "agent-bus-" + id);
}

export function binding(id: string, host: string, thread: string) {
  return createHash("sha256").update(JSON.stringify([id, host, thread])).digest("hex");
}

export function put(path: string, value: unknown) {
  const temp = path + "." + randomUUID();
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  // Atomic publication with no overwrites, even for two simultaneous replies.
  try { linkSync(temp, path); } finally { unlinkSync(temp); }
}

export async function take(path: string, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    let fd: number;
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!existsSync(dirname(path))) throw new Error("Notification closed; check receiver status");
      await delay(100, undefined, { signal });
      continue;
    }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("Invalid session file");
      const bytes = Buffer.alloc(stat.size);
      if (readSync(fd, bytes) !== bytes.length) throw new Error("Incomplete session file");
      return JSON.parse(bytes.toString("utf8"));
    } finally { closeSync(fd); }
  }
}
