import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, openSync, closeSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { busDir } from "../../util/paths.js";
import { listenCloud, type CloudDelivery } from "../cloud-listen.js";
import { createClaudeChannel } from "./channel.js";
import { CodexWake, CodexTurnFailure } from "./codex.js";
import { ReceiverPresence } from "./receiver-presence.js";

type Options = { agent: string; team?: string; project?: string; thread?: string; cwd?: string; sandbox?: "read-only" | "workspace-write"; presenceSession?: string };
type Call = (host: string, workspace: string, token: string, tool: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;

// Cloud native wake bridges: `agent-bus cloud claude-channel|codex-listen <workspace>`.
// They wake sessions the user already runs; Agent Bus never starts agents itself.
export function registerCloudWakeCommands(cloud: Command, host: () => string, call: Call): void {
  for (const kind of ["claude-channel", "codex-listen"] as const) {
    const command = cloud.command(`${kind} <workspace>`)
      .description(kind === "claude-channel" ? "Claude Code stdio channel bridge; complete deliveries explicitly" : "Run deliveries on a dedicated, explicitly bound Codex App Server thread")
      .requiredOption("--agent <name>", "registered Cloud agent")
      .option("--team <name>", "team filter").option("--project <name>", "project filter");
    command.option("--presence-session <registered-session-id>", "bind Cloud receiver presence to this already registered session");
    if (kind === "codex-listen") command.requiredOption("--thread <id>", "dedicated stopped Codex thread ID")
      .requiredOption("--cwd <path>", "bound project directory")
      .option("--sandbox <mode>", "read-only or workspace-write; interactive requests are refused", "read-only");
    const run = async (workspace: string, opts: Options) => {
      const origin = host();
      const url = new URL(origin);
      if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("Use HTTPS for Cloud connections");
      const token = process.env.AGENT_BUS_CLOUD_TOKEN;
      if (!token) throw new Error("Set AGENT_BUS_CLOUD_TOKEN in the environment, not arguments");
      if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(opts.agent)) throw new Error("Invalid agent name");
      if (kind === "codex-listen" && !["read-only", "workspace-write"].includes(opts.sandbox!)) throw new Error("Invalid sandbox mode");
      const controller = new AbortController();
      const stop = () => controller.abort();
      if (opts.presenceSession!==undefined && (!opts.presenceSession.trim() || opts.presenceSession.length>128 || opts.presenceSession.includes("\0")))
        throw new Error("Provide a nonblank registered presence session ID (maximum 128 characters).");
      const invoke = (tool: string, input: unknown, signal = controller.signal) => call(origin, workspace, token!, tool, input, signal);
      const handshake = await invoke("cloud_workspace", { expected_workspace: workspace }, AbortSignal.timeout(5000));
      const connection = handshake as { workspace?: unknown; role?: unknown } | null;
      if (connection?.workspace !== workspace) throw new Error("Cloud workspace mismatch or missing workspace confirmation; no host started.");
      if (!["owner", "manager", "agent"].includes(String(connection.role))) throw new Error("Cloud connection does not have a writable role; no host started.");
      const delivery = handshake && typeof handshake === "object" && "delivery" in handshake ? handshake.delivery : null;
      const nativeWakeV1 = delivery !== null && typeof delivery === "object" &&
        "native_wake_receipt_version" in delivery && delivery.native_wake_receipt_version === 1;
      if (opts.presenceSession!==undefined && !(nativeWakeV1 && "receiver_presence_version" in delivery && delivery.receiver_presence_version===1))
        throw new Error("--presence-session requires Cloud receiver_presence_version=1 and native_wake_receipt_version=1.");
      const usesFencedReceipt = (message: CloudDelivery) => nativeWakeV1 && message.wake_receipt_version === 1;
      const dir = join(busDir(), "wake"); mkdirSync(dir, { recursive: true, mode: 0o700 });
      const identity = JSON.stringify([origin, workspace, opts.agent, opts.project ?? null, opts.team ?? null]);
      const path = join(dir, createHash("sha256").update(identity).digest("hex"));
      const checkpoint = path + ".json";
      const journal = existsSync(checkpoint) ? JSON.parse(readFileSync(checkpoint, "utf8")) as { cursor: number; handled: number[] } : { cursor: 0, handled: [] as number[] };
      if (!Number.isSafeInteger(journal.cursor) || journal.cursor < 0 || !Array.isArray(journal.handled) || journal.handled.some(id => !Number.isSafeInteger(id) || id < 1)) throw new Error("Invalid wake checkpoint");
      // Fail closed on stale locks: never guess that another process no longer
      // owns a thread. An operator must inspect/remove a stale lock explicitly.
      const locks = [path + ".lock"];
      if (opts.thread) locks.push(join(dir, "codex-" + createHash("sha256").update(JSON.stringify([process.env.CODEX_HOME ?? "default", opts.thread])).digest("hex") + ".lock"));
      const acquired: string[] = [];
      let presence: ReceiverPresence | undefined;
      const save = () => { writeFileSync(checkpoint + ".tmp", JSON.stringify(journal), { mode: 0o600 }); renameSync(checkpoint + ".tmp", checkpoint); };
      const reply = async (message: CloudDelivery, text: string) => {
        presence?.current();
        // Durable server-side idempotency makes a lost reply response safe to retry.
        const fenced = usesFencedReceipt(message);
        await invoke("reply", { from: opts.agent, message_id: message.id, message: text, ...(fenced ? { claim_token: message.claim_token } : {}), idempotency_key: `wake:${opts.agent}:${message.id}` }, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
      };
      let channel: Awaited<ReturnType<typeof createClaudeChannel>> | undefined;
      let codex: CodexWake | undefined;
      let fatal: unknown;
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
      if (kind === "claude-channel") process.stdin.once("end", stop);
      try {
        for (const lock of locks) { const fd = openSync(lock, "wx", 0o600); writeFileSync(fd, JSON.stringify({ pid: process.pid, kind, agent: opts.agent })); closeSync(fd); acquired.push(lock); }
        if (kind === "claude-channel") {
          channel = await createClaudeChannel({ agent: opts.agent, workspace, local: false, signal: controller.signal, reply });
          await Promise.race([channel.ready, new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("Channel closed before initialization")), { once: true }))]);
        } else {
          codex = new CodexWake({ thread: opts.thread!, cwd: resolve(opts.cwd!), sandbox: opts.sandbox!, cloudWorkspace: workspace, onDisconnect: error => {
            if (!controller.signal.aborted) { fatal = error; controller.abort(); }
          } });
          await codex.start();
        }
        if (opts.presenceSession!==undefined) {
          presence=new ReceiverPresence({host:origin,workspace,bearer:token!,agent:opts.agent,session:opts.presenceSession,signal:controller.signal,
            lost:error=>{ fatal??=error;controller.abort(); }});
          await presence.open();
        }
        await listenCloud({ agent: opts.agent, scope: { project: opts.project, team: opts.team }, cursor: journal.cursor, signal: controller.signal, includeWakeContext: nativeWakeV1,
          call: (tool, input, signal) => {
            const receiver=presence?.current();
            return invoke(tool, tool==="inbox" && receiver ? {...input,receiver_token:receiver} : input, signal);
          },
          status: value => console.error(`${new Date().toISOString()} ${value}`),
          saveCursor: id => { journal.cursor = id; journal.handled = []; save(); },
          handle: async (message, signal) => {
            presence?.current();
            // Only a negotiated receipt can attest to a durable reply after a lost response or crash.
            if (journal.handled.includes(message.id) || (usesFencedReceipt(message) && message.wake_handled === true)) return;
            try {
              const hostMessage = nativeWakeV1 ? message : { ...message, wake_context: undefined };
              if (channel) await channel.handle(hostMessage, signal);
              else await reply(message, await codex!.handle(hostMessage, signal));
              journal.handled.push(message.id); save();
            } catch (error) {
              // A failed host turn needs explicit inspection, not an endless
              // series of new billable turns or silent permission bypasses.
              // Keep the lease failure and the host's cancellation evidence.
              fatal = presence && fatal instanceof Error && error instanceof CodexTurnFailure
                ? new Error(`${fatal.message}; ${error.message}`) : presence ? fatal ?? error : error;
              controller.abort(); throw error;
            }
          },
        });
        if (fatal) throw fatal;
      } finally {
        controller.abort(); await presence?.close(); await channel?.close(); await codex?.close();
        process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); process.stdin.removeListener("end", stop);
        for (const lock of acquired) unlinkSync(lock);
      }
    };
    command.action(run);
  }
}
