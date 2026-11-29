import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { exactDecisionSource, threadDigestSchema, readThreadDigestPage, type ThreadDigestInput } from "../src/core/thread-digest.js";

const cwd = process.cwd(), previous = process.env.AGENT_BUS_DIR;
const dir = mkdtempSync(join(tmpdir(),"agent-bus-digest-"));
process.env.AGENT_BUS_DIR = dir; process.chdir(dir);
const bus = await import("../src/bus.js"), { getDb, closeDb } = await import("../src/db.js");
const client = new Client({name:"digest-fixture",version:"1"});
try {
  writeFileSync(join(dir,".agent-bus.json"),JSON.stringify({project:"session-project",area:"session-area"}));
  const scope = {project:"atlas",team:"core",area:"local"}, thread_id = "t-shared";
  const input = {...scope,thread_id}, dm = {from:"author",to:"owner",thread_id};
  for (const name of ["author","owner"]) bus.register({...scope,name});
  const hidden = "NEVER_LOAD_SOURCE_QUOTE", rocket = "\u{1F680}";
  const waiting = bus.send({...dm,kind:"ask",content:"Review the summary?"});
  const answered = bus.send({...dm,kind:"ask",content:"Which environment?"});
  const report = bus.send({...dm,content:hidden,work:{intent:"review_request",action_required:true,summary:rocket.repeat(50)+"x".repeat(140),
    requested_action:"Review evidence",evidence:[{kind:"file",label:"a".repeat(120),ref:"secret/report.txt"},
      {kind:"file",label:"Second",ref:"secret/test.txt"},{kind:"run",label:"Hidden label",ref:"https://example.invalid/report"}]}});
  const reply = bus.reply({from:"owner",ask_id:answered.id,answer:"Local fixture"});
  const ignored = bus.send({...dm,thread_id:"another-thread",content:"UNRELATED"});
  const claimed = bus.send({...dm,content:rocket.repeat(10000)});
  let db = getDb();
  db.prepare("UPDATE messages SET claimed_by=?, claim_deadline=? WHERE id=?").run("owner",Date.now()+60000,claimed.id);
  const rawMessage = (project:string, team:string|null, area:string|null, thread:string, from:string, to:string, askId:number) => {
    db.prepare(`INSERT INTO messages(project,team,area,thread_id,kind,from_agent,to_agent,reply_to,content,status,created_at)
      VALUES(?,?,?,?,'reply',?,?,?,'UNRELATED','pending',0)`).run(project,team,area,thread,from,to,askId);
  };
  for(const [p,t,a,th] of [["atlas","else","local",thread_id],["atlas","core","other",thread_id],
    ["other","core","local",thread_id],["atlas",null,null,thread_id],["atlas","core","local","another-thread"]] as const)
    rawMessage(p,t,a,th,"owner","author",waiting.id);
  rawMessage("atlas","core","local",thread_id,"other","author",waiting.id);
  // Same thread and wording are not a source link.
  bus.recordDecision({...scope,by_agent:"author",decision:"UNRELATED "+thread_id});
  const decision = { ...scope, by_agent:"author", source:{kind:"message" as const,message_id:report.id,quote:hidden} };
  const older = bus.recordDecision({...decision,decision:"Initial"});
  const prior = bus.recordDecision({...decision,decision:rocket.repeat(180)});
  const newest = bus.recordDecision({...decision,decision:"Updated summary",supersedes_id:prior.id});
  const rawDecision = (project:string,team:string|null,area:string|null,json:string|null,supersedes:number|null=null) =>
    Number(db.prepare(`INSERT INTO decisions(project,team,area,source_json,decision,by_agent,created_at,updated_at,supersedes_id)
      VALUES(?,?,?,?,'UNRELATED','author',0,0,?)`).run(project,team,area,json,supersedes).lastInsertRowid);
  const src = (id:number|string,kind="message")=>JSON.stringify({kind,message_id:id,verification:"stored_message"});
  rawDecision("atlas","other","local",src(report.id),newest.id);
  rawDecision("atlas","core","local",src(String(report.id)));
  rawDecision("atlas","core","local",src(report.id,"external_quote"));
  const foreign = bus.send({...dm,thread_id:"unrelated",content:"different source"});
  db.prepare("UPDATE messages SET team='foreign' WHERE id=?").run(foreign.id);
  rawDecision("atlas","core","local",src(foreign.id));
  db.prepare("UPDATE messages SET work_json=? WHERE id=?").run("not json",claimed.id);
  db.exec("DROP INDEX idx_digest_source_v2");
  rawDecision("atlas","core","local","not json");
  db.exec("CREATE INDEX idx_digest_source ON decisions(project,team,area,id)"); // Prior checkout's index name.
  bus.register({name:"solo",project:"atlas"});
  const bareMessage = bus.send({from:"solo",to:"solo",thread_id,content:"Unteamed source"});
  const bareDecision = bus.recordDecision({by_agent:"solo",decision:"Unteamed choice",source:{kind:"message",message_id:bareMessage.id}});
  const bareScope = {project:"atlas",team:null,area:null};
  const stored = {kind:"message",verification:"stored_message",message_id:bareMessage.id,text:"LEGACY_SOURCE_SENTINEL",scope:bareScope};
  const damaged = [
    {...stored,scope:{...bareScope,project:"other"}}, {...stored,scope:{...bareScope,team:"foreign"}},
    {...stored,scope:{...bareScope,area:"foreign"}}, {...stored,scope:{project:"atlas",team:null}},
    {...stored,scope:{project:"atlas",area:null}}, {...stored,scope:null},
    {...stored,message_id:foreign.id}, {...stored,message_id:999999}, {...stored,message_id:String(bareMessage.id)},
    {...stored,kind:"external_quote",message_id:null,scope:{...bareScope,team:"foreign"}},
  ].map(source=>rawDecision("atlas",null,null,JSON.stringify(source)));
  const duplicateScope = JSON.stringify(stored).replace('"team":null','"team":null,"team":"foreign"');
  const duplicateId = JSON.stringify(stored).replace('"message_id":'+bareMessage.id,'"message_id":'+bareMessage.id+',"message_id":'+foreign.id);
  damaged.push(...[duplicateScope,duplicateId].map(json=>rawDecision("atlas",null,null,json)));
  const foreignPredecessor = rawDecision("atlas","other",null,src(bareMessage.id));
  const badChain = rawDecision("atlas",null,null,JSON.stringify(stored),foreignPredecessor);
  const foreignSuccessor = rawDecision("atlas",null,"other",src(bareMessage.id),badChain);
  const unattributed = rawDecision("atlas",null,null,null);
  const relativeMsg = bus.send({from:"solo",to:"solo",thread_id:"damaged-relative",content:"Valid source"});
  const relativeSource = {...stored,message_id:relativeMsg.id};
  const wrongSource = JSON.stringify({...relativeSource,scope:{...bareScope,area:"other"}});
  const invalidParent = rawDecision("atlas",null,null,wrongSource);
  const visibleMiddle = rawDecision("atlas",null,null,JSON.stringify(relativeSource),invalidParent);
  const invalidChild = rawDecision("atlas",null,null,wrongSource,visibleMiddle);
  const bigThread = {...input,thread_id:"size-test"};
  const bigIds = Array.from({length:21},()=>bus.send({...dm,thread_id:bigThread.thread_id,content:rocket.repeat(8192)}).id);
  const ambiguous = bus.send({...dm,thread_id:"unconfirmed-answer",kind:"ask",content:"Historical status only"});
  db.prepare("UPDATE messages SET status='answered' WHERE id=?").run(ambiguous.id);
  closeDb(); db=getDb(); closeDb(); db=getDb(); // Preexisting malformed row; create and reopen the expression index.
  const snapshots = () => JSON.stringify([db.prepare("SELECT name,last_seen,listening_until FROM agents ORDER BY name").all(),
    db.prepare("SELECT id,status,replied_at,claimed_by,claim_deadline,delivered_at FROM messages ORDER BY id").all(),
    db.prepare("SELECT * FROM wake_receipts").all()]);
  const before = snapshots(); db.pragma("query_only=ON");
  const big = bus.readThreadDigest({...bigThread,limit:20});
  assert.deepEqual(big.items.map(r=>r.message_id),bigIds.slice(0,20));assert.equal(big.next_after_message_id,bigIds[19]);
  assert(Buffer.byteLength(JSON.stringify(big))<30000);
  assert.equal(bus.readThreadDigest(bigThread).items.length,8);
  assert.equal(bus.readThreadDigest({...input,thread_id:"unconfirmed-answer"}).items[0]!.request_state,null);
  const first = bus.readThreadDigest({...input,limit:2});
  assert.deepEqual(first.items.map(r=>[r.message_id,r.request_state]),[[waiting.id,"awaiting_answer"],[answered.id,"answered"]]);
  assert.equal(first.next_after_message_id,answered.id); assert.equal(first.through_message_id,answered.id); assert(first.has_more);
  const next = bus.readThreadDigest({...input,after_message_id:first.through_message_id,limit:3});
  assert.deepEqual(next.items.map(r=>r.message_id),[report.id,reply.id,claimed.id]);assert(next.has_more);
  const item = next.items[0]!;
  assert.equal(item.excerpt,rocket.repeat(50)+"x".repeat(130));assert.equal(item.request_state,"action_requested");
  assert.deepEqual(item.evidence_labels,["a".repeat(80),"Second"]);assert.equal(item.evidence_count,3);
  assert.equal(next.items[2]!.excerpt,rocket.repeat(180));assert.equal(next.items[2]!.request_state,null);
  assert.deepEqual(item.decisions.map(d=>[d.id,d.status,d.verification]),[[newest.id,"active","stored_message"],[prior.id,"superseded","stored_message"]]);
  assert.equal(item.decisions[1]!.excerpt,rocket.repeat(120));assert(item.more_decisions);
  assert.deepEqual(bus.listDecisions(item.decision_lookup!.arguments).map(d=>d.id),[older.id]);
  assert.equal(bus.listDecisions(item.decisions[0]!.lookup.arguments)[0]!.superseded_by,null);
  assert.equal(bus.getMessage(item.lookup.arguments as {message_id:number}).message.id,report.id);
  assert.throws(()=>bus.getMessage({...item.lookup.arguments,message_id:foreign.id}),/scope/);
  assert.deepEqual(bus.listDecisions({...item.decisions[0]!.lookup.arguments,id:undefined,source_message_id:foreign.id}),[]);
  for (const bad of [{source_message_id:report.id},{project:"*",exact_scope:true,source_message_id:report.id},
    {...scope,exact_scope:true,source_message_id:0}]) assert.throws(()=>bus.listDecisions(bad));
  const last = bus.readThreadDigest({...input,after_message_id:next.through_message_id});
  assert.equal(last.items.length,1);assert(!last.has_more);assert.equal(last.next_after_message_id,null);
  const empty = bus.readThreadDigest({...input,after_message_id:last.through_message_id});
  assert.deepEqual(empty,{kind:"derived_thread_digest",items:[],through_message_id:last.through_message_id,has_more:false,next_after_message_id:null});
  const serialized=JSON.stringify(next);assert(serialized.length<7000);assert(!/NEVER_LOAD|secret\/|example\.invalid|Hidden label|UNRELATED/.test(serialized));
  assert(!next.items.some(r=>r.message_id===ignored.id));
  const bare=bus.readThreadDigest({project:"atlas",thread_id});
  const solo=bare.items.find(r=>r.message_id===bareMessage.id)!;assert.deepEqual(solo.decisions.map(d=>d.id),[badChain,bareDecision.id]);
  assert.equal(solo.more_decisions,false);
  assert.equal(solo.decisions[0]!.status,"active");
  for (const alias of ["d","decisions"] as const) {
    const valid = db.prepare(`SELECT id FROM decisions${alias==="d" ? " d" : ""} WHERE id=? AND ${exactDecisionSource(alias)}`).pluck();
    assert.equal(valid.get(bareDecision.id),bareDecision.id);
    assert.equal(valid.get(unattributed),unattributed);
    for (const id of damaged) assert.equal(valid.get(id),undefined);
  }
  for (const sourceFilter of [{},{source_message_id:bareMessage.id}]) {
    const exact={project:"atlas",exact_scope:true,status:"all" as const,...sourceFilter};
    for (const id of damaged) assert.deepEqual(bus.listDecisions({...exact,id}),[],"bad source escaped: "+id);
    const [row]=bus.listDecisions({...exact,id:badChain});
    assert(row);assert.equal(row.supersedes_id,null);assert.equal(row.superseded_by,null);assert.equal(row.status,"active");
    assert.deepEqual(bus.listDecisions({...exact,id:badChain,status:"superseded"}),[]);
  }
  const relativeDigest=bus.readThreadDigest({project:"atlas",thread_id:"damaged-relative"}).items[0]!;
  assert.deepEqual(relativeDigest.decisions.map(d=>[d.id,d.status]),[[visibleMiddle,"active"]]);
  for (const sourceFilter of [{},{source_message_id:relativeMsg.id}]) {
    const exact={project:"atlas",exact_scope:true,id:visibleMiddle,...sourceFilter};
    const [visible]=bus.listDecisions({...exact,status:"active"});
    assert(visible);assert.equal(visible.supersedes_id,null);assert.equal(visible.superseded_by,null);
    assert.deepEqual(bus.listDecisions({...exact,status:"superseded"}),[]);
  }
  const [broad]=bus.listDecisions({id:visibleMiddle,status:"all"});
  assert.equal(broad!.supersedes_id,invalidParent);assert.equal(broad!.superseded_by,invalidChild);
  const [legacy]=bus.listDecisions({id:badChain,status:"all"});
  assert.equal(bus.listDecisions({project:"atlas",exact_scope:true,id:unattributed})[0]?.source.verification,"legacy_unattributed");
  assert.equal(legacy!.supersedes_id,foreignPredecessor);assert.equal(legacy!.superseded_by,foreignSuccessor);
  assert.equal(bus.listDecisions({id:damaged[0],status:"all"})[0]?.source.text,stored.text);
  assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='idx_digest_source'").get());
  assert(!bare.items.some(r=>r.message_id===report.id));
  for(const bad of [{limit:0},{limit:21},{after_message_id:-1},{area:"*"},{team:"*"},{project:"*"},{thread_id:""},{agent:"owner"}])
    assert.throws(()=>bus.readThreadDigest({...input,...bad} as ThreadDigestInput));

  const plans:string[]=[];
  const alt=readThreadDigestPage(threadDigestSchema.parse(input),(sql,bindings)=>{
    plans.push(...(db.prepare("EXPLAIN QUERY PLAN "+sql).all(...bindings) as {detail:string}[]).map(r=>r.detail));
    return db.prepare(sql).all(...bindings) as Record<string,unknown>[];
  },"id");
  assert.equal(alt.items[0]?.lookup.arguments.id,waiting.id);
  for (const index of ["idx_digest_messages","idx_digest_replies","idx_digest_source","idx_decisions_supersedes"])
    assert(plans.some(p=>p.includes(index)),index+" "+plans);
  assert(!plans.some(p=>/TEMP B-TREE|^SCAN /.test(p)),plans.join("\n"));
  assert.equal(snapshots(),before);

  const env=Object.fromEntries(Object.entries(process.env).filter((v):v is [string,string]=>typeof v[1]==="string"));
  await client.connect(new StdioClientTransport({command:resolve(cwd,"node_modules/.bin/tsx"),args:[resolve(cwd,"src/mcp/server.ts")],cwd:dir,env}));
  const tools = (await client.listTools()).tools;
  assert.match(tools.find(t=>t.name==="thread_digest")!.description!,/older requests/i);
  assert(tools.find(t=>t.name==="list_decisions")!.inputSchema.properties!.source_message_id);
  async function call(name:string,args:Record<string,unknown>) {
    const r=await client.callTool({name,arguments:args});assert(!r.isError,JSON.stringify(r.content));
    return JSON.parse((r.content as {text:string}[])[0]!.text);
  }
  assert.deepEqual(await call("thread_digest",{...input,limit:2}),first);
  assert.equal((await call(item.lookup.tool,item.lookup.arguments)).message.content,hidden);
  assert.deepEqual((await call(item.decision_lookup!.tool,item.decision_lookup!.arguments)).map((d:{id:number})=>d.id),[older.id]);
  assert.equal((await call("list_decisions",solo.decisions[1]!.lookup.arguments))[0].id,bareDecision.id);
  assert.deepEqual(await call("list_decisions",{project:"atlas",exact_scope:true,status:"all",id:damaged[0]}),[]);
  assert((await client.callTool({name:"list_decisions",arguments:{exact_scope:true,source_message_id:report.id}})).isError);
  assert.equal(snapshots(),before);
  console.log("PASS thread digest: exact indexed read-only pages, Unicode bounds, transport replies, evidence and decision continuations, malformed legacy data, MCP sources and isolation");
} finally {
  await client.close();closeDb();process.chdir(cwd);rmSync(dir,{recursive:true,force:true});
  if(previous===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previous;
}
