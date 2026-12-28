import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { autoWakeStatus } from "../src/cli/wake/auto-wake.js";

const dir = mkdtempSync(join(tmpdir(), "bus-existing-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const bin = join(dir, "codex");
copyFileSync(new URL("./fixtures/codex-queue.mjs", import.meta.url), bin);
chmodSync(bin, 0o700);
const thread = randomUUID();
const scope = { project: "shop", team: "web" };
const agent = "lead";
const env = { ...process.env, HOME: dir, CODEX_APP_RUNTIME_CLI_PATH: bin };
for (const key of Object.keys(env)) {
  if (key.startsWith("ANTIGRAVITY_") || key === "CLAUDE_CODE_SESSION_ID" || key === "CODEX_THREAD_ID")
    delete (env as NodeJS.ProcessEnv)[key];
}
const args = ["--import", "tsx", "src/cli/index.ts", "register", "--replace",
  "--project", scope.project, "--team", scope.team, "--auto-wake-from", "peer"];
function joinCli(name = agent, id = thread) {
  return execFileSync(process.execPath, [...args, "--name", name], {
    env: { ...env, CODEX_THREAD_ID: id },
    timeout: 10000, encoding: "utf8", stdio: ["ignore","pipe","pipe"],
  });
}
const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line));
async function until(check: () => boolean) {
  for (let n = 0; n < 120; n++) { if (check()) return; await delay(50); }
  assert.fail("Timeout: " + JSON.stringify(autoWakeStatus(agent)));
}
const send = (from = "peer") => bus.send({ from, to: agent, content: "DO NOT LEAK: --resume --evil" });
const unlocked = () => !existsSync(join(dir, "wake", "local-lead.lock"));
try {
  for (const name of ["peer", "other", agent]) bus.register({ name, ...scope });
  const old = send();
  assert.throws(() => joinCli(agent, "not-a-thread"), /CODEX_THREAD_ID/);
  assert.match(joinCli(), /Auto-wake armed/);
  assert.throws(() => joinCli("other"), /already bound/);
  assert.throws(() => joinCli(agent, randomUUID()), /already bound/);
  send("other");
  for (const changed of [{ area: "elsewhere" }, { team: "other" }, { project: "other" }]) {
    bus.register({ name: "peer", replace: true, ...scope, ...changed });
    send();
  }
  bus.register({ name: "peer", replace: true, ...scope });
  const first = send(), second = send();
  await until(() => autoWakeStatus(agent).state === "queued");
  await delay(700);
  assert.equal(calls().length, 1);
  assert.deepEqual(calls()[0].slice(0,4), ["queue","--thread",thread,"--message"]);
  assert.match(calls()[0][4], new RegExp("#" + first.id + " "));
  assert.doesNotMatch(calls()[0][4], /LEAK|evil|resume/);
  assert.equal(bus.getMessage({message_id: old.id}).message.status, "pending");
  for (const msg of [first, second]) {
    await until(() => autoWakeStatus(agent).messageId === msg.id && autoWakeStatus(agent).state === "queued");
    const [claimed] = await bus.inbox({ agent, ...scope, since_id: msg.id - 1, limit: 1, claim_s: 30 });
    assert.equal(claimed?.id, msg.id);
    assert.ok(claimed.claim_token);
    bus.ack({ agent, message_id: msg.id, claim_token: claimed.claim_token });
  }
  await until(() => autoWakeStatus(agent).state === "armed");
  assert.equal(calls().length, 2);
  bus.register({ name: agent, ...scope, replace: true, session_id: randomUUID() });
  await until(unlocked);
  joinCli();
  bus.setPaused(agent, true);
  await until(unlocked);
  assert.equal(autoWakeStatus(agent).state, "off");
  joinCli();
  writeFileSync(join(dir, "reject"), "");
  const rejected = send();
  await until(unlocked);
  assert.equal(autoWakeStatus(agent).state, "failed");
  assert.equal(calls().length, 3);
  assert.equal(bus.getMessage({message_id: rejected.id}).message.status, "pending");
  console.log("PASS existing thread: exact peer/scope, no backlog or prompt leak, exclusive joins, two deliveries, pause, rebind and queue failure");

  const run = (vars: NodeJS.ProcessEnv, flags: string[] = []) => execFileSync(process.execPath,
    [...args, "--name", agent, ...flags], { env: { ...env, ...vars }, timeout: 10000, encoding: "utf8", stdio: "pipe" });
  assert.throws(() => run({}), /existing session/);
  assert.throws(() => run({ CODEX_THREAD_ID: thread, AGENT_BUS_RUNTIME: "hosted" }), /Hosted session/);
  assert.throws(() => run({ CODEX_THREAD_ID: thread, CLAUDE_CODE_SESSION_ID: thread }), /Select --wake-host/);
  assert.throws(() => run({ CODEX_THREAD_ID: thread }, ["--wake-host","other"]), /Select --wake-host/);
  assert.throws(() => run({ CODEX_THREAD_ID: thread }, ["--conversation-id", thread]), /only identify/);
  const cliDir = join(dir, ".gemini", "antigravity", "bin");
  mkdirSync(cliDir, { recursive: true });
  const api = join(cliDir, "agentapi");
  copyFileSync(new URL("./fixtures/antigravity-agentapi.mjs", import.meta.url), api);
  chmodSync(api, 0o700);
  const antigravity = { ANTIGRAVITY_LS_ADDRESS: "fixture", ANTIGRAVITY_CONVERSATION_ID: thread };
  assert.throws(() => run(antigravity, ["--conversation-id", randomUUID()]), /only identify/);
  assert.throws(() => run({ ...antigravity, REJECT_METADATA: "1" }), /Cannot verify/);
  assert.match(run(antigravity), /Auto-wake armed/);
  const ping = send();
  await until(() => autoWakeStatus(agent).state === "notified");
  assert.equal(autoWakeStatus(agent).host, "antigravity");
  const sent = JSON.parse(readFileSync(join(dir, "agentapi-call"), "utf8"));
  assert.deepEqual(sent.slice(0,2), ["send-message",thread]);
  assert.equal(sent.length, 3);
  assert.match(sent[2], new RegExp("#" + ping.id + " "));
  assert.doesNotMatch(sent[2], /LEAK|evil|--as-user/);
  assert.equal(bus.getMessage({message_id:ping.id}).message.status,"pending");
  bus.setPaused(agent, true);
  await until(unlocked);
  console.log("PASS Antigravity fixture: metadata preflight, exact conversation, no impersonation, no implicit ack");

  const monitor = spawn(process.execPath, [...args, "--name",agent], {
    env: { ...env, CLAUDE_CODE_SESSION_ID: thread }, stdio: ["ignore","pipe","pipe"],
  });
  const done = once(monitor, "exit");
  let lines = "";
  monitor.stdout.on("data", chunk => { lines += chunk; });
  try {
    await until(() => autoWakeStatus(agent).state === "armed");
    assert.equal(autoWakeStatus(agent).host, "claude");
    assert.equal(lines, "");
    for (let index = 1; index <= 2; index++) {
      const message = send();
      await until(() => lines.split("\n").length === index + 1);
      assert.match(lines, new RegExp("#" + message.id + " "));
      assert.doesNotMatch(lines, /LEAK|evil|registered|Auto-wake armed/);
      const [claim] = await bus.inbox({ agent, ...scope, limit: 1, since_id: message.id - 1, claim_s: 30 });
      assert.equal(claim?.id, message.id);
      assert.ok(claim.claim_token);
      bus.ack({ agent, message_id: message.id, claim_token: claim.claim_token });
      await until(() => autoWakeStatus(agent).state === "armed");
    }
  } finally {
    monitor.kill("SIGTERM");
    const timeout = setTimeout(() => monitor.kill("SIGKILL"), 5000);
    try { assert.deepEqual(await done, [0, null], "Monitor must exit cleanly"); }
    finally { clearTimeout(timeout); }
  }
  await until(unlocked);
  assert.equal(autoWakeStatus(agent).state, "off");
  assert.equal(lines.split("\n").length, 3);
  console.log("PASS Claude Monitor transport: silent startup, one event per line, manual handling, clean cancellation");

  rmSync(join(dir,"reject"), {force:true});
  delete (env as NodeJS.ProcessEnv).CODEX_SANDBOX;
  const action = (notice:string, vars:NodeJS.ProcessEnv, ...commands:string[]) => {
    const match = /node '([^']+)' ([a-f0-9-]{36}) read/.exec(notice);
    assert.ok(match);
    return promisify(execFile)(process.execPath, ["--import","tsx",match[1]!,match[2]!,...commands],
      {env:{...env,...vars}, timeout:6000});
  };
  const scoped = ["--session-replies"];
  assert.throws(() => run({CLAUDE_CODE_SESSION_ID:thread}, scoped), /requires Codex/);
  assert.throws(() => run({CODEX_THREAD_ID:thread,CODEX_SANDBOX:"seatbelt"},scoped), /one-time/);
  for (const vars of [{CODEX_THREAD_ID:thread}, antigravity]) {
    assert.match(run(vars,scoped), /Auto-wake armed/);
    const unrelated = send("other");
    const messages = [send(),send()];
    for (const [index, msg] of messages.entries()) {
      await until(() => autoWakeStatus(agent).messageId === msg.id && ["queued","notified"].includes(autoWakeStatus(agent).state));
      const notice = vars === antigravity ? JSON.parse(readFileSync(join(dir,"agentapi-call"),"utf8"))[2] : calls().at(-1)[4];
      assert.doesNotMatch(notice,/LEAK|evil/);
      await assert.rejects(action(notice,{CODEX_THREAD_ID:randomUUID()},"read"),/Wrong session/);
      await assert.rejects(action(notice,vars,"reply","early"),/Read the notification first/);
      assert.equal(bus.getMessage({message_id:msg.id}).message.claimed_at,null);
      const read = await action(notice,vars,"read");
      assert.equal(JSON.parse(read.stdout).id,msg.id);
      assert.doesNotMatch(read.stdout,/claim_token/);
      assert.equal(bus.getMessage({message_id:msg.id}).message.status,"pending");
      const result = await action(notice,vars,...(index ? ["handled"] : ["reply","test answer"]));
      assert.match(result.stdout,/acknowledged/i);
      await until(()=>autoWakeStatus(agent).messageId !== msg.id);
      await assert.rejects(action(notice,vars,"reply","duplicate"),/expired/);
      assert.ok(bus.getMessage({message_id:msg.id}).message.delivered_at);
    }
    assert.equal(bus.getMessage({message_id:unrelated.id}).message.claimed_at,null);
    assert.equal(autoWakeStatus(agent).state,"armed");
    const unanswered = send();
    await until(()=>autoWakeStatus(agent).messageId === unanswered.id);
    bus.setPaused(agent,true);
    await until(unlocked);
    assert.equal(bus.getMessage({message_id:unanswered.id}).message.claimed_at,null);
  }
  console.log("PASS session replies: wrong thread, no early ack, scoped claim, reply, handled, replay and rearm");

  // Drive real CLI children against a loopback Cloud endpoint, never a real workspace.
  const token = randomUUID();
  let polls = 0, closed = false, registrations = 0;
  let sessionMode = false, replies = 0, acks = 0, claims = 0;
  const receipt = randomUUID();
  const server = createServer(async (req,res) => {
    assert.equal(req.headers.authorization,"Bearer " + token);
    let body="";
    for await (const data of req) body += data;
    assert(!body.includes(thread), "host thread must stay on this computer");
    const {tool,input,action}=JSON.parse(body);
    const sendJson=(value:unknown)=>res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(value));
    if (action === "close") { closed=true; return sendJson({}); }
    if (action === "open") return sendJson({lease_token:"fixture",server_time:0,expires_at:90000});
    if (tool === "cloud_workspace") return sendJson({workspace:"demo",workspace_id:"one",role:"agent",
      delivery:{device_watch_version:1,receiver_presence_version:1,native_wake_receipt_version:1}});
    if (tool === "register") {
      registrations++;
      assert.equal(input.device_receiver,true);
      return sendJson({...input,device_after:17});
    }
    if (sessionMode && tool === "reply") {
      assert.deepEqual(input,{from:agent,message_id:18,claim_token:receipt,message:"resolved",idempotency_key:"wake:"+agent+":18"});
      if (++replies === 1) return res.writeHead(503).end();
      return sendJson({id:19,reply_to:18});
    }
    if (sessionMode && tool === "ack") {
      assert.equal(replies,2);
      assert.deepEqual(input,{agent,message_id:18,claim_token:receipt});
      if (++acks === 1) return res.writeHead(503).end();
      return sendJson({message_id:18});
    }
    assert.equal(tool,"inbox");
    assert(req.url?.includes("stream=1"));
    if (sessionMode && input.include_wake_context) {
      assert.deepEqual(input,{agent,...scope,area:null,message_id:18,limit:1,wait_s:0,claim_s:300,include_wake_context:true,receiver_token:"fixture"});
      claims++;
      return sendJson({messages:[{id:18,from_agent:"peer",to_agent:agent,...scope,area:null,channel:null,
        thread_id:"test",content:"question",claim_token:receipt,wake_receipt_version:1,wake_handled:false}]});
    }
    assert.equal(input.mark_delivered,false);
    assert.equal(input.device_watch_from,"peer");
    assert.equal(input.receiver_token,"fixture");
    assert.equal(input.since_id,polls < 3 ? 17 : 18);
    polls++;
    if (polls === 1) return sendJson({device_watch_version:1,message_id:18});
    if (polls < 4) assert.equal(input.waiting_for,18);
    if (polls === 2) return res.writeHead(503).end();
    if (polls === 3) return sendJson({device_watch_version:1,settled:18});
    assert.equal(input.waiting_for,undefined);
    // Hold this poll open through device-status --stop.
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  assert(address && typeof address !== "string");
  const remote={origin:"http://127.0.0.1:"+address.port,workspace:"demo"};
  const device=(vars:NodeJS.ProcessEnv,id="one")=>promisify(execFile)(process.execPath,
    [...args.slice(0,3),"cloud","--host",remote.origin,"join-device","demo","--workspace-id",id,
      "--name",agent,"--project","shop","--team","web","--auto-wake-from","peer",...(sessionMode?scoped:[])],
    {env:{...env,...vars,AGENT_BUS_CLOUD_TOKEN:token},timeout:10000});
  try {
    const codex={CODEX_THREAD_ID:thread};
    await assert.rejects(device({...codex,CODEX_CLOUD:"1"}),/Hosted session/);
    await assert.rejects(device({CLAUDE_CODE_SESSION_ID:thread}),/Monitor tool/);
    await assert.rejects(device(codex,"wrong"),/Verify Cloud workspace/);
    assert.equal(registrations,0);
    for (const vars of [codex,antigravity]) {
      closed=false; polls=0;
      const before=calls().length;
      assert.match((await device(vars)).stdout,/Device auto-wake armed/);
      await until(()=>polls===4);
      assert.equal(autoWakeStatus(agent,remote).state,"armed");
      const notification=vars===codex ? calls().at(-1)[4] : JSON.parse(readFileSync(join(dir,"agentapi-call"),"utf8"))[2];
      assert.match(notification,/Cloud workspace demo notification #18/);
      assert(!notification.includes(token));
      assert.equal(calls().length,before+Number(vars===codex));
      autoWakeStatus(agent,remote,true);
      await until(()=>closed && autoWakeStatus(agent,remote).state==="off");
    }
    assert.equal(registrations,2);
    sessionMode=true; closed=false; polls=0;
    const count=calls().length;
    await device(codex);
    await until(()=>calls().length===count+1);
    const notice=calls().at(-1)[4];
    assert.equal(claims,0);
    assert(!notice.includes(token) && !notice.includes(receipt));
    const read=await action(notice,codex,"read");
    assert.equal(JSON.parse(read.stdout).content,"question");
    assert(!read.stdout.includes(receipt));
    assert.equal(acks,0);
    await action(notice,codex,"reply","resolved");
    await until(()=>polls===4);
    assert.deepEqual([claims,replies,acks,calls().length],[1,2,2,count+1]);
    assert.equal(autoWakeStatus(agent,remote).state,"armed");
    autoWakeStatus(agent,remote,true);
    await until(()=>closed && autoWakeStatus(agent,remote).state==="off");
    console.log("PASS Cloud session replies: explicit read, fenced receipt, retry same reply and ack without a second turn");
    console.log("PASS Cloud devices: hosted and workspace guards, Codex and Antigravity fixtures, reconnect, cursor and shutdown");
  } finally {
    autoWakeStatus(agent,remote,true);
    server.close();
    server.closeAllConnections();
  }
} finally {
  if (!unlocked()) { bus.setPaused(agent, true); await until(unlocked); }
  closeDb();
  rmSync(dir, { recursive: true, force: true });
}
