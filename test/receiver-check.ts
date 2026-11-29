import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReceiverCheckStart, ReceiverCheckGet } from "../src/core/receiver-check.js";
import type { ReceiverCheck } from "../src/core/receiver-check.js";

if (process.argv[2] === "--race") {
  assert(process.env.AGENT_BUS_DIR?.includes("bus-receiver-check-"));
  Date.now = () => Number(process.env.RECEIVER_CHECK_TEST_NOW);
  const bus = await import("../src/bus.js"), { closeDb } = await import("../src/db.js");
  try { console.log(JSON.stringify({ ok: true, check: bus.receiverCheckStart(JSON.parse(process.argv[3]!)) })); }
  catch (error) { console.log(JSON.stringify({ ok: false, code: (error as {code?:string}).code, error: String(error) })); }
  finally { closeDb(); }
} else {
  const previous = process.env.AGENT_BUS_DIR, cwd = process.cwd(), clock = Date.now;
  const dir = mkdtempSync(join(tmpdir(), "bus-receiver-check-"));
  process.env.AGENT_BUS_DIR = dir; process.chdir(dir);
  let at = 1_700_000_000_000, serial = 0;
  Date.now = () => at;
  const bus = await import("../src/bus.js"), { getDb, closeDb } = await import("../src/db.js");
  const scope = { project: "checks", team: "team", area: "area" };
  const reg = (name:string, extra:Record<string,unknown>={}) => bus.register({ name, ...scope, session_id:"private-session", replace:true, ...extra });
  const input = (agent:string, extra:Record<string,unknown>={}) => ({ ...scope, by_agent:"writer", agent,
    receiving_mode:"codex-listen", request_id:randomUUID(), allow_model_turn:true, ttl_s:10, ...extra });
  const create = (extra:Record<string,unknown>={}) => { const name="target-"+ ++serial; reg(name); return bus.receiverCheckStart(input(name,extra)); };
  const read = (check:ReceiverCheck) => bus.receiverCheckGet({ ...scope, check_id:check.check_id });
  const expected = (check:ReceiverCheck) => {
    const {content} = getDb().prepare("SELECT content FROM messages WHERE id=?").get(check.message_id) as {content:string};
    assert.match(content,/Do not edit files, run commands, or call external services/);
    const token = content.match(/AGENT_BUS_CHECK_[a-f0-9-]{36}/)?.[0]; assert(token); return token;
  };
  const claim = async(check:ReceiverCheck) => {
    const item = (await bus.wakeInbox({agent:check.agent,wait_s:0},new AbortController().signal)).messages[0]!;
    assert.equal(item.id,check.message_id);
    return {agent:check.agent,message_id:item.id,claim_token:item.claim_token};
  };
  const finish = async(check:ReceiverCheck) => { const r=await claim(check); bus.wakeReply({...r,message:expected(check)}); bus.wakeAck(r); return r; };
  const snapshot = () => JSON.stringify(["messages","receiver_checks","wake_receipts","agents","wake_agent_bindings"].map(table =>
    getDb().prepare(`SELECT * FROM ${table} ORDER BY ${table==="agents"?"name":table==="wake_agent_bindings"?"agent":table==="wake_receipts"?"message_id":"id"}`).all()));
  const spawnStart = (args:unknown) => new Promise<{ok:boolean;check?:ReceiverCheck;code?:string;error?:string}>((resolve,reject) => {
    const child=spawn(process.execPath,["--import",import.meta.resolve("tsx"),fileURLToPath(import.meta.url),"--race",JSON.stringify(args)],
      {cwd:dir,env:{...process.env,RECEIVER_CHECK_TEST_NOW:String(at)},stdio:["ignore","pipe","pipe"]});
    let out="",err="";child.stdout.on("data",v=>out+=String(v));child.stderr.on("data",v=>err+=String(v));child.on("error",reject);
    child.on("exit",code=>{try{assert.equal(code,0,err);resolve(JSON.parse(out));}catch(error){reject(error);}});
  });
  try {
    reg("writer"); reg("scope-target");
    // Reopening an old database adds the table without changing a pre-existing native lease.
    const oldMessage=bus.send({from:"writer",to:"scope-target",content:"ordinary native message"});
    const oldDelivery=(await bus.wakeInbox({agent:"scope-target",wait_s:0},new AbortController().signal)).messages[0]!;
    getDb().exec("DROP TABLE receiver_checks");closeDb();getDb();
    const oldReceipt={agent:"scope-target",message_id:oldMessage.id,claim_token:oldDelivery.claim_token};
    bus.wakeReply({...oldReceipt,message:"existing flow preserved"});bus.wakeAck(oldReceipt);
    for(const patch of [{allow_model_turn:undefined},{allow_model_turn:false},{allow_model_turn:"true"},{project:undefined},
      {project:"*"},{team:null},{area:null},{project:" padded"},{agent:"bad\ud800"},{receiving_mode:"auto"},
      {ttl_s:9},{ttl_s:301},{ttl_s:1.5},{request_id:"not-uuid"},{nonce:"caller supplied"},{extra:true}])
      assert.throws(()=>bus.receiverCheckStart(input("scope-target",patch)),{code:"INVALID_INPUT"});
    assert.equal(ReceiverCheckStart.parse({...input("scope-target"),ttl_s:undefined}).ttl_s,120);
    assert(!ReceiverCheckGet.safeParse({...scope,check_id:Number.MAX_SAFE_INTEGER+1}).success);
    assert(!ReceiverCheckGet.safeParse({...scope,check_id:1,agent:"writer"}).success);
    for(const value of ["", " ", "*", "padded ", "\u0000", "bad\u202e", "bad\ud800", "x".repeat(129)])
      for(const field of ["project","team","area"])assert(!ReceiverCheckStart.safeParse(input("scope-target",{[field]:value})).success);
    const literalScope={project:"org/project",team:"engineering team",area:"packages/ui/\u{1f600}"};
    for(const name of ["literal-writer","literal-target"]){
      reg(name);getDb().prepare("UPDATE agents SET project=?,team=?,area=? WHERE name=?")
        .run(literalScope.project,literalScope.team,literalScope.area,name);
    }
    const literalCheck=bus.receiverCheckStart(input("literal-target",{...literalScope,by_agent:"literal-writer"}));
    assert.deepEqual(bus.receiverCheckGet({...literalScope,check_id:literalCheck.check_id}),literalCheck);
    assert.equal(literalCheck.area,literalScope.area);
    for(const name of ["null-writer","null-target"])reg(name,{team:null,area:null});
    const nullCheck=bus.receiverCheckStart(input("null-target",{by_agent:"null-writer",team:undefined,area:undefined}));
    assert.equal(nullCheck.team,null);assert.equal(nullCheck.area,null);
    assert.deepEqual(bus.receiverCheckGet({project:scope.project,check_id:nullCheck.check_id}),nullCheck);
    assert.throws(()=>bus.receiverCheckGet({...scope,check_id:nullCheck.check_id}),{code:"INVALID_INPUT"});
    for(const field of ["project","team","area"]){
      const before=snapshot();assert.throws(()=>bus.receiverCheckStart(input("scope-target",{[field]:"wrong"})),{code:"INVALID_INPUT"});assert.equal(snapshot(),before);
    }
    assert.throws(()=>bus.receiverCheckStart(input("scope-target",{team:undefined})),{code:"INVALID_INPUT"});
    assert.throws(()=>bus.receiverCheckStart(input("scope-target",{area:undefined})),{code:"INVALID_INPUT"});
    reg("no-session",{session_id:null});assert.throws(()=>bus.receiverCheckStart(input("no-session")),{code:"INVALID_INPUT"});
    for(const name of ["writer","scope-target"]){
      bus.setPaused(name,true);assert.throws(()=>bus.receiverCheckStart(input("scope-target")),{code:"INVALID_INPUT"});bus.setPaused(name,false);
    }
    bus.removeAgent({name:"scope-target"});assert.throws(()=>bus.receiverCheckStart(input("scope-target")),{code:"UNKNOWN_AGENT"});reg("scope-target");
    assert.throws(()=>bus.receiverCheckStart(input("scope-target",{by_agent:"missing"})),{code:"UNKNOWN_AGENT"});

    const args=input("scope-target"), check=bus.receiverCheckStart(args), body=expected(check);
    assert.equal(check.state,"queued");assert.equal(check.binding_current,true);
    assert.deepEqual(bus.receiverCheckStart({...args,request_id:args.request_id.toUpperCase()}),check);
    assert.deepEqual(bus.receiverCheckStart(args),check);
    for(const patch of [{ttl_s:11},{receiving_mode:"claude-channel"},{agent:"writer"}])
      assert.throws(()=>bus.receiverCheckStart({...args,...patch}),{code:"INVALID_INPUT"});
    assert.throws(()=>bus.receiverCheckStart(input("scope-target")),/outstanding/);
    reg("second-writer");assert.throws(()=>bus.receiverCheckStart(input("scope-target",{by_agent:"second-writer"})),/outstanding/);
    for(const patch of [{project:"wrong"},{team:undefined},{area:undefined},{check_id:999999}])
      assert.throws(()=>bus.receiverCheckGet({...scope,check_id:check.check_id,...patch}),{code:"INVALID_INPUT"});
    const beforeRead=snapshot(), total=getDb().prepare("SELECT total_changes() AS n").get();
    assert.deepEqual(read(check),check);assert.deepEqual(getDb().prepare("SELECT total_changes() AS n").get(),total);assert.equal(snapshot(),beforeRead);
    for(const secret of [body,"private-session","requester_generation","target_generation","expected_hash","claim_token","content","request_id"])
      assert(!JSON.stringify(check).includes(secret),secret);
    assert.deepEqual(Object.keys(check).sort(),["check_id","message_id","reply_id","by_agent","agent","project","team","area",
      "requested_receiving_mode","proof_kind","started_at","expires_at","replied_at","acknowledged_at","state","binding_current","reason"].sort());

    bus.inboxPreviews({agent:check.agent});assert.equal(read(check).state,"queued");
    bus.heartbeat(check.agent);bus.wakeBinding(check.agent);assert.equal(read(check).state,"queued");
    const receipt=await claim(check);assert.throws(()=>bus.wakeAck(receipt),/reply before/);assert.equal(read(check).state,"queued");
    const reply=bus.wakeReply({...receipt,message:body});assert.equal(read(check).state,"replied");
    assert.equal(read(check).reply_id,reply.id);assert.equal(read(check).acknowledged_at,null);
    const replied=read(check);at++;
    assert.equal(bus.wakeReply({...receipt,message:"lost-response retry never changes proof"}).id,reply.id);
    assert.deepEqual(read(check),replied);
    bus.wakeAck(receipt);const passed=read(check);assert.equal(passed.state,"passed");at++;
    bus.wakeAck(receipt);assert.deepEqual(read(check),passed);
    at=check.expires_at+1;assert.equal(read(check).state,"passed");
    assert.equal(bus.receiverCheckStart(args).check_id,check.check_id,"request replay must not create another model turn");

    const ordinary=create();bus.reply({from:ordinary.agent,ask_id:ordinary.message_id,answer:expected(ordinary)});
    bus.ack({agent:ordinary.agent,message_id:ordinary.message_id});assert.equal(read(ordinary).state,"queued");assert.equal(read(ordinary).reply_id,null);
    at=ordinary.expires_at+1;assert.equal(read(ordinary).state,"expired");
    const mixed=create(),mixedReceipt=await claim(mixed);bus.wakeReply({...mixedReceipt,message:expected(mixed)});
    bus.ack({agent:mixed.agent,message_id:mixed.message_id});assert.equal(read(mixed).state,"replied");assert.equal(read(mixed).acknowledged_at,null);
    bus.wakeAck(mixedReceipt);assert.equal(read(mixed).state,"passed","only explicit native ack records ack proof");

    for(const suffix of ["wrong","\n"," "]){
      const wrong=create({receiving_mode:"claude-channel"}),r=await claim(wrong);
      bus.wakeReply({...r,message:expected(wrong)+suffix});bus.wakeAck(r);
      assert.equal(read(wrong).state,"failed");assert.equal(read(wrong).reason,"reply_mismatch");
      assert.equal(bus.receiverCheckStart(input(wrong.agent)).state,"queued","failed checks do not block a new explicit request");
    }
    const late=create(),lateReceipt=await claim(late);at=late.expires_at+1;
    bus.wakeReply({...lateReceipt,message:expected(late)});bus.wakeAck(lateReceipt);
    assert.equal(read(late).state,"expired");assert(read(late).replied_at!>late.expires_at);
    const lateAck=create(),lateAckReceipt=await claim(lateAck);bus.wakeReply({...lateAckReceipt,message:expected(lateAck)});
    at=lateAck.expires_at+1;bus.wakeAck(lateAckReceipt);assert.equal(read(lateAck).state,"expired");
    const boundary=create(),boundaryReceipt=await claim(boundary);at=boundary.expires_at;
    assert.throws(()=>bus.receiverCheckStart(input(boundary.agent)),/outstanding/);
    bus.wakeReply({...boundaryReceipt,message:expected(boundary)});bus.wakeAck(boundaryReceipt);assert.equal(read(boundary).state,"passed");
    const expired=create();at=expired.expires_at+1;
    assert.equal(read(expired).state,"expired");assert.equal((getDb().prepare("SELECT status FROM messages WHERE id=?").get(expired.message_id) as {status:string}).status,"pending");
    assert.equal(bus.receiverCheckStart(input(expired.agent)).state,"queued");

    for(const field of ["session_id","project","team","area","pause","remove"]){
      const stale=create();await finish(stale);const evidence=read(stale);
      if(field==="pause"){bus.setPaused(stale.agent,true);bus.setPaused(stale.agent,false);}
      else if(field==="remove"){bus.removeAgent({name:stale.agent});reg(stale.agent);}
      else {reg(stale.agent,{[field]:"other"});reg(stale.agent);}
      const result=read(stale);assert.equal(result.state,"stale");assert.equal(result.binding_current,false);
      assert.equal(result.replied_at,evidence.replied_at);assert.equal(result.acknowledged_at,evidence.acknowledged_at);
      assert.equal(bus.receiverCheckStart(input(stale.agent)).state,"queued");
    }
    // A lost start response remains recoverable after target invalidation.
    for (const change of ["pause", "remove", "scope", "session", "delete"] as const) {
      const agent = "replay-target-" + change; reg(agent);
      const originalInput = input(agent), original = bus.receiverCheckStart(originalInput);
      if (change === "pause") bus.setPaused(agent, true);
      else if (change === "remove") bus.removeAgent({ name: agent });
      else if (change === "scope") reg(agent, { project: "other" });
      else if (change === "session") reg(agent, { session_id: null });
      else getDb().prepare("DELETE FROM agents WHERE name=?").run(agent);
      const beforeReplay = snapshot(), replay = bus.receiverCheckStart(originalInput);
      assert.equal(replay.check_id, original.check_id); assert.equal(replay.state, "stale");
      assert.equal(snapshot(), beforeReplay, "replay must not create or renew anything");
      assert.throws(() => bus.receiverCheckStart({ ...originalInput, ttl_s: 11 }), /different input/);
    }
    const oldCheck=create(),staleReceipt=await claim(oldCheck);
    reg(oldCheck.agent,{session_id:"replacement"});assert.throws(()=>bus.wakeReply({...staleReceipt,message:expected(oldCheck)}),/binding/);
    getDb().prepare("UPDATE messages SET claim_deadline=? WHERE id=?").run(at-1,oldCheck.message_id);
    await finish(oldCheck);assert.equal(read(oldCheck).state,"stale");assert.equal(read(oldCheck).reply_id,null);assert.equal(read(oldCheck).acknowledged_at,null);
    const requestBefore=input("scope-target"),oldRequest=bus.receiverCheckStart(requestBefore);await finish(oldRequest);
    reg("writer",{session_id:"new-requester-session"});
    const newRequest=bus.receiverCheckStart(requestBefore);assert.notEqual(newRequest.check_id,oldRequest.check_id);

    // A failing insert/proof hook rolls back the ordinary message/reply/ack together with the check.
    reg("atomic");const beforeFailure=snapshot();
    getDb().exec("CREATE TRIGGER receiver_check_fail BEFORE INSERT ON receiver_checks BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
    assert.throws(()=>bus.receiverCheckStart(input("atomic")),/fixture failure/);assert.equal(snapshot(),beforeFailure);
    getDb().exec("DROP TRIGGER receiver_check_fail");
    const atomic=bus.receiverCheckStart(input("atomic")),atomicReceipt=await claim(atomic),beforeReply=snapshot();
    getDb().exec("CREATE TRIGGER receiver_check_reply_fail BEFORE UPDATE OF reply_id ON receiver_checks BEGIN SELECT RAISE(ABORT,'reply failure'); END");
    assert.throws(()=>bus.wakeReply({...atomicReceipt,message:expected(atomic)}),/reply failure/);assert.equal(snapshot(),beforeReply);
    getDb().exec("DROP TRIGGER receiver_check_reply_fail");bus.wakeReply({...atomicReceipt,message:expected(atomic)});
    const beforeAck=snapshot();
    getDb().exec("CREATE TRIGGER receiver_check_ack_fail BEFORE UPDATE OF acknowledged_at ON receiver_checks BEGIN SELECT RAISE(ABORT,'ack failure'); END");
    assert.throws(()=>bus.wakeAck(atomicReceipt),/ack failure/);assert.equal(snapshot(),beforeAck);
    getDb().exec("DROP TRIGGER receiver_check_ack_fail");bus.wakeAck(atomicReceipt);assert.equal(read(atomic).state,"passed");

    reg("race-retry");const race=input("race-retry");
    const retried=await Promise.all([spawnStart(race),spawnStart(race)]);
    assert(retried.every(r=>r.ok),JSON.stringify(retried));assert.equal(retried[0]!.check!.check_id,retried[1]!.check!.check_id);
    reg("race-outstanding");
    const raced=await Promise.all([spawnStart(input("race-outstanding")),spawnStart(input("race-outstanding"))]);
    assert.equal(raced.filter(r=>r.ok).length,1,JSON.stringify(raced));assert.equal(raced.find(r=>!r.ok)!.code,"INVALID_INPUT");
    const plan=JSON.stringify(getDb().prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM receiver_checks WHERE agent=? AND target_generation=?
      AND expires_at>=? AND acknowledged_at IS NULL AND (reply_matched IS NULL OR reply_matched=1) LIMIT 1`).all("race-outstanding",1,at));
    assert(plan.includes("ix_receiver_check_outstanding"),plan);
    const stable=snapshot();closeDb();getDb();closeDb();getDb();assert.equal(snapshot(),stable);
    assert.equal(read(atomic).state,"passed");
    console.log("PASS receiver checks: strict consent/scope, atomic start and native-only proof, replay/races, expiry, ABA, redaction, pure reads and migration/restart");
  } finally {
    closeDb();Date.now=clock;process.chdir(cwd);
    if(previous===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previous;
    rmSync(dir,{recursive:true,force:true});
  }
}
