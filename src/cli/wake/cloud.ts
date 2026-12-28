import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { autoWakeStatus, joinWithAutoWake, type DeviceInbox } from "./auto-wake.js";
import type { RegisterOptions, RegisteredAgent } from "../../bus.js";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, openSync, closeSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { busDir } from "../../util/paths.js";
import { CloudRequestError, listenCloud, type CloudDelivery } from "../cloud-listen.js";
import { createClaudeChannel } from "./channel.js";
import { CodexWake, CodexTurnFailure } from "./codex.js";
import { ReceiverPresence } from "./receiver-presence.js";
import type { SessionReceipt } from "./session-replies.js";

type Options = { agent: string; team?: string; project?: string; thread?: string; cwd?: string; sandbox?: "read-only" | "workspace-write"; presenceSession?: string };
type Call = (host: string, workspace: string, token: string, tool: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;

function transient(error: unknown) {
  return error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError") ||
    (error instanceof CloudRequestError && (error.status >= 500 || [408,429].includes(error.status)));
}

// Watching never claims. Only an explicitly opted-in session read invokes claim.
export async function watchDeviceInbox(remote: DeviceInbox, opts: RegisterOptions, peer: string,
  controller: AbortController, call: Call, ready: (a:RegisteredAgent)=>void,
  notify: (id:number, claim:()=>Promise<SessionReceipt>)=>Promise<void>, handled: ()=>void, retrying: (offline:boolean)=>void, sessionReplies = false) {
  const { origin, workspace, session } = remote;
  const bearer = process.env.AGENT_BUS_CLOUD_TOKEN!;
  const { signal } = controller;
  const invoke = (op:string, input:unknown, ms=5000) => call(origin, workspace, bearer, op, input,
    AbortSignal.any([signal,AbortSignal.timeout(ms)]));
  const connection = await invoke("cloud_workspace",{expected_workspace:workspace}) as {
    workspace:string;workspace_id:string;role:string;delivery?:{device_watch_version:number;receiver_presence_version:number;native_wake_receipt_version?:number}
  };
  if (connection?.workspace !== workspace || (remote.workspaceId !== undefined && remote.workspaceId !== connection.workspace_id) ||
      !["owner","manager","agent"].includes(connection.role) || connection.delivery?.device_watch_version !== 1 ||
      connection.delivery.receiver_presence_version !== 1 || sessionReplies && connection.delivery.native_wake_receipt_version !== 1)
    throw new Error("Verify Cloud workspace, role and device watch support. No fallback to Local.");
  const scope = { project:opts.project, team:opts.team, area:opts.area ?? null };
  const agent = opts.name;
  const reg = await invoke("register",{...opts,...scope,session_id:session,device_receiver:true}) as RegisteredAgent & {device_after:number};
  if (reg?.name !== agent || reg.session_id !== session || reg.project !== scope.project || reg.team !== scope.team ||
      reg.area !== scope.area || !Number.isSafeInteger(reg.device_after) || reg.device_after < 0)
    throw new Error("Cloud registration not confirmed. Inspect the workspace before retrying.");
  let lost:Error | undefined;
  const presence = new ReceiverPresence({host:origin,workspace,bearer,agent,session,signal,
    lost:error=>{lost=error;controller.abort();}});
  let cursor=reg.device_after, pending:number|undefined, retry=0;
  // Only replay idempotent writes with the original receipt. Never start
  // another host turn, change the reply, or renew a claim behind the agent.
  const write = async (op: "reply" | "ack", input: unknown) => {
    for (let attempt = 0; ; attempt++) {
      presence.current();
      try { return await invoke(op, input, 6000); }
      catch (error) {
        if (signal.aborted || !transient(error) || attempt >= 2) throw error;
        await delay(300 * 2 ** attempt, undefined, {signal});
      }
    }
  };
  const claim = async (id: number): Promise<SessionReceipt> => {
    if (!sessionReplies || pending !== id) throw new Error("Session read not authorized");
    const { messages } = await invoke("inbox", { agent, ...scope, message_id:id, wait_s:0, limit:1, claim_s:300,
      include_wake_context:true, receiver_token:presence.current() }, 15000) as {messages:(CloudDelivery & Omit<SessionReceipt,"complete">)[]};
    const m = messages?.[0];
    if (!m || messages.length !== 1 || m.wake_receipt_version !== 1 || !m.claim_token || m.id !== id)
      throw new Error("Exact session claim unavailable");
    const receipt = { message_id:id, claim_token:m.claim_token };
    return { ...m, complete: async text => {
      if (text !== undefined) {
        const reply = await write("reply",{...receipt, from:agent, message:text, idempotency_key:"wake:"+agent+":"+id}) as { reply_to:number };
        if (reply?.reply_to !== id) throw new Error("Unconfirmed session reply");
      }
      const ack = await write("ack",{...receipt,agent}) as { message_id:number };
      if (ack?.message_id !== id) throw new Error("Unconfirmed session acknowledgement");
    }};
  };
  try {
    await presence.open();
    ready(reg);
    while (!signal.aborted) {
      let result;
      try {
        result = await invoke("inbox",{agent,...scope,device_watch_from:peer,receiver_token:presence.current(),
          limit:1,mark_delivered:false,since_id:cursor,waiting_for:pending,wait_s:25},35000) as
          {device_watch_version:number;message_id?:number;settled?:number};
      } catch (err) {
        if (signal.aborted) break;
        if (!transient(err)) throw err;
        retrying(true);
        retry = Math.min(8000, retry ? retry*2 : 500);
        await delay(retry,undefined,{signal});
        continue;
      }
      presence.current();
      if (result?.device_watch_version !== 1) throw new Error("Unexpected device watch response");
      if (retry) { retrying(false); retry=0; }
      if (result.settled !== undefined) {
        if (pending !== result.settled || result.message_id !== undefined) throw new Error("Wrong device cursor");
        cursor=pending; pending=undefined; handled();
      } else if (result.message_id !== undefined) {
        if (pending !== undefined || !Number.isSafeInteger(result.message_id) || result.message_id <= cursor)
          throw new Error("Invalid notification ID");
        pending=result.message_id;
        const id = pending;
        await notify(id, () => claim(id));
      }
    }
  } finally {
    await presence.close();
    if (lost) throw lost;
  }
}

// Cloud native wake bridges: `agent-bus cloud claude-channel|codex-listen <workspace>`.
// They wake sessions the user already runs; Agent Bus never starts agents itself.
export function registerCloudWakeCommands(cloud: Command, host: () => string, call: Call): void {
  const target = (workspace: string) => {
    const origin = cloud.getOptionValueSource("host") === "default" ? process.env.AGENT_BUS_CLOUD_HOST : host();
    if (!origin) throw new Error("Use cloud --host URL for the verified workspace.");
    const url = new URL(origin);
    if (url.origin !== origin.replace(/\/$/,"") || (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname))))
      throw new Error("Provide an HTTPS origin or local test server.");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(workspace)) throw new Error("Invalid workspace");
    return { origin:url.origin, workspace };
  };
  cloud.command("join-device <workspace>")
    .description("Join Cloud from this computer and notify this session on new direct messages")
    .requiredOption("--name <name>").requiredOption("--project <name>").requiredOption("--team <name>")
    .requiredOption("--auto-wake-from <sender>", "one approved sender; may use model turns")
    .option("--session-replies", "Allow this Codex or Antigravity session to handle and reply to that sender via the receiver")
    .option("--area <name>").option("--role <role>").option("--capabilities <tags>")
    .option("--wake-host <host>", "codex, claude (Monitor), or antigravity")
    .option("--monitor", "Claude Code only: confirm this command is running in the Monitor tool")
    .option("--conversation-id <uuid>", "current Antigravity conversation only")
    .option("--workspace-id <id>", "expected workspace identity from the invitation")
    .option("--session <uuid>", "Cloud invitation ID, not the host thread ID")
    .option("--replace", "renew only the same invitation and credential")
    .action(async (workspace, opts) => {
      const remote = target(workspace);
      if ((opts.wakeHost === "claude" || (!opts.wakeHost && process.env.CLAUDE_CODE_SESSION_ID)) && !opts.monitor)
        throw new Error("Claude Code: do NOT use Bash or run_in_background. Run this command in the Monitor tool with --monitor appended. Nothing registered.");
      if (opts.monitor && (!process.env.CLAUDE_CODE_SESSION_ID || (opts.wakeHost && opts.wakeHost !== "claude")))
        throw new Error("--monitor requires this Claude Code session.");
      if (!process.env.AGENT_BUS_CLOUD_TOKEN) throw new Error("Device wake needs AGENT_BUS_CLOUD_TOKEN in this shell, not in chat or arguments.");
      if ([opts.name,opts.project,opts.team,opts.autoWakeFrom,...(opts.area === undefined ? [] : [opts.area])]
        .some(v => !/^[a-zA-Z0-9_.-]{1,64}$/.test(v)) || opts.autoWakeFrom === opts.name ||
          (opts.replace && !opts.session) || (opts.session !== undefined && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(opts.session)))
        throw new Error("Use exact scope, a different trusted sender, and the original invitation UUID for --replace.");
      const result = await joinWithAutoWake({ name:opts.name, project:opts.project, team:opts.team, area:opts.area,
        capabilities:opts.capabilities?.split(",").map((v:string)=>v.trim()).filter(Boolean), role:opts.role, replace:opts.replace },
        opts.autoWakeFrom, opts.monitor ? "claude" : opts.wakeHost, opts.conversationId,
        { ...remote, session:opts.session ?? randomUUID(), workspaceId:opts.workspaceId }, opts.sessionReplies);
      if (result) console.log("Device auto-wake armed for "+workspace+" / "+opts.name+". Check with cloud device-status.");
    });
  cloud.command("device-status <workspace>").requiredOption("--name <name>")
    .description("Inspect or stop only this computer's Cloud receiver")
    .option("--stop", "request shutdown without pausing the workspace agent")
    .action((workspace,opts) => { console.log(JSON.stringify(autoWakeStatus(opts.name,target(workspace),opts.stop))); });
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
