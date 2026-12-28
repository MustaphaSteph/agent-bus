import { createHash } from "node:crypto";
import { join } from "node:path";

export function localWakeLocks(dir: string, agent: string, thread?: string, host = "codex") {
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(agent)) throw new Error("Invalid agent name");
  const locks = [join(dir, `local-${agent}.lock`)];
  if (thread) {
    const key = JSON.stringify([host === "codex" ? process.env.CODEX_HOME ?? "default" : host, thread]);
    locks.push(join(dir, host + "-" + createHash("sha256").update(key).digest("hex") + ".lock"));
  }
  return locks;
}
