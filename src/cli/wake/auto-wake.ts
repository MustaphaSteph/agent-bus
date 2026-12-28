import { fork } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { RegisteredAgent, RegisterOptions } from "../../bus.js";
import { busDir } from "../../util/paths.js";
import { localWakeLocks } from "./locks.js";

export type WakeHost = "codex" | "claude" | "antigravity";
export type DeviceInbox = { origin: string; workspace: string; session: string; workspaceId?: string };

export function wakeFiles(name: string, remote?: Pick<DeviceInbox,"origin"|"workspace">) {
  const dir = join(busDir(), "wake");
  const [local] = localWakeLocks(dir, name);
  const key = remote ? "device-" + createHash("sha256").update(JSON.stringify([remote.origin,remote.workspace,name])).digest("hex") : name;
  return { dir, lock: remote ? join(dir,key+".lock") : local!, file: join(dir, "queue-"+key+".json") };
}

function wakeTarget(requested?: string, conversation?: string) {
  const env = process.env;
  if (env.AGENT_BUS_RUNTIME === "hosted" || env.CLAUDE_CODE_REMOTE === "true" ||
      env.CODEX_CLOUD === "1" || env.CODEX_CLOUD === "true")
    throw new Error("Hosted session: use the configured Cloud wake route, not a device receiver.");
  const detected = [
    env.CODEX_THREAD_ID && "codex",
    env.CLAUDE_CODE_SESSION_ID && "claude",
    env.ANTIGRAVITY_LS_ADDRESS && "antigravity",
  ].filter(Boolean);
  const host = requested ?? (detected.length === 1 ? detected[0] : undefined);
  if (host !== "codex" && host !== "claude" && host !== "antigravity")
    throw new Error("Auto-wake needs an existing session. Select --wake-host codex, claude or antigravity.");
  if (conversation !== undefined && (host !== "antigravity" ||
      (env.ANTIGRAVITY_CONVERSATION_ID && env.ANTIGRAVITY_CONVERSATION_ID !== conversation)))
    throw new Error("--conversation-id can only identify the current Antigravity conversation");
  if (host === "antigravity" && !env.ANTIGRAVITY_LS_ADDRESS)
    throw new Error("Run from Antigravity with agentapi access");
  const thread = host === "codex" ? env.CODEX_THREAD_ID : host === "claude" ?
    env.CLAUDE_CODE_SESSION_ID : env.ANTIGRAVITY_CONVERSATION_ID ?? conversation;
  if (!thread || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(thread)) {
    const required = host === "codex" ? "CODEX_THREAD_ID" :
      host === "claude" ? "CLAUDE_CODE_SESSION_ID in Claude Monitor" : "the current --conversation-id";
    throw new Error("Missing or invalid " + required);
  }
  return { host, thread } as const;
}

export function autoWakeStatus(name: string, remote?: Pick<DeviceInbox,"origin"|"workspace">, stop = false) {
  const { lock, file } = wakeFiles(name, remote);
  if (!existsSync(file)) return { state: "off" };
  const status = JSON.parse(readFileSync(file, "utf8"));
  try {
    const owner = JSON.parse(readFileSync(lock!, "utf8"));
    if (owner.kind === status.host + "-queue" && owner.pid === status.pid) {
      process.kill(owner.pid, 0);
      if (stop && remote) writeFileSync(file+"."+owner.pid+".stop", "", {mode:0o600});
      return status;
    }
  } catch { /* exited or stale lock */ }
  return { ...status, state: status.state === "failed" ? "failed" : "off" };
}

export async function joinWithAutoWake(opts: RegisterOptions, peer: string, requested?: string, conversation?: string, remote?: DeviceInbox, sessionReplies = false): Promise<RegisteredAgent | null> {
  const { host, thread } = wakeTarget(requested, conversation);
  if (sessionReplies && (host === "claude" || host === "antigravity" && !process.env.ANTIGRAVITY_CONVERSATION_ID))
    throw new Error("--session-replies requires Codex or Antigravity with a host-provided conversation ID.");
  if (sessionReplies && host === "codex" && process.env.CODEX_SANDBOX)
    throw new Error("Request one-time host approval for this join command only. No receiver registered.");
  const monitor = host === "claude";
  const worker = new URL(import.meta.url.endsWith(".ts") ? "./queue-worker.ts" : "./queue-worker.js", import.meta.url);
  return new Promise((resolve, reject) => {
    // Claude Monitor consumes stdout and owns this command's lifetime.
    const child = fork(worker, [], { detached: !monitor, stdio: ["ignore", monitor ? "inherit" : "ignore", "ignore", "ipc"] });
    let joined: RegisteredAgent | undefined;
    const stop = () => child.kill("SIGTERM");
    if (monitor) {
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
    }
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Auto-wake startup timed out. Check auto-wake-status before retrying."));
    }, 15000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => {
      clearTimeout(timer);
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
      if (joined && code === 0) resolve(null);
      else reject(new Error("Auto-wake worker stopped unexpectedly"));
    });
    child.once("message", (result: { agent?: RegisteredAgent; error?: string }) => {
      clearTimeout(timer);
      if (monitor && result.agent) { joined = result.agent; return; }
      if (child.connected) child.disconnect();
      child.unref();
      if (result.agent) resolve(result.agent);
      else reject(new Error(result.error ?? "Auto-wake failed"));
    });
    child.send({ opts: { ...opts, session_id: thread }, peer, host, remote, sessionReplies });
  });
}
