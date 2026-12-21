import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const oldDir = process.env.AGENT_BUS_DIR, cwd = process.cwd();
const dir = mkdtempSync(join(tmpdir(),"bus-human-api-"));
process.env.AGENT_BUS_DIR = dir;
process.chdir(dir);
let server: Server | undefined, close: (() => void) | undefined;
try {
  const bus = await import("../src/bus.js");
  const {getDb,closeDb} = await import("../src/db.js");
  close = closeDb;
  const {createUiServer} = await import("../src/cli/ui.js");
  const scope = {project:"project",team:"team"}, human = "human:local-ui";
  for (const name of ["one","two.dev","three"]) bus.register({...scope,name});
  bus.register({name:"other",project:"else",team:"team"});
  bus.register({name:"solo",project:scope.project});
  bus.register({name:"wrong-team",project:scope.project,team:"else"});
  assert.throws(() => bus.register({name:human}),/name/);
  server = createUiServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const get = (path:string) => fetch(origin + path,{headers:{"x-agent-bus-ui":"read"}});
  assert.equal((await fetch(origin + "/api/human/form")).status,403);
  const form = await (await get("/api/human/form")).json();
  const token: string = form.write_token;
  assert.match(token,/^[a-f0-9]{64}$/);
  assert.deepEqual(form,{human,write_token:token,max_attachments:4,max_attachment_bytes:5*1024*1024});
  assert.equal((await fetch(origin + "/api/human/send", {
    method:"POST",headers:{origin:"http://invalid.test","x-agent-bus-ui":token,"content-type":"application/json"},
    body:JSON.stringify({...scope,content:"@one",request_id:randomUUID()}),
  })).status,403);
  const post = async (action:string, input:object, status = 200, key:string = token) => {
    const response = await fetch(origin + "/api/human/" + action,{
      method:"POST",headers:{origin,"content-type":"application/json","x-agent-bus-ui":key},
      body:JSON.stringify({...scope,request_id:randomUUID(),...input}),
    });
    const result = await response.json();
    assert.equal(response.status,status,JSON.stringify(result).slice(0,500));
    if (status >= 400) assert(result.error.message);
    return result;
  };
  await post("send",{content:"@one"},403,"wrong");
  for (const invalid of [
    {from:"one"}, {project:"*"}, {team:"*"}, {to:["one","solo"]}, {to:["other"]},
    {content:"@one @wrong-team"}, {content:"a@one"}, {content:"@missing"}, {content:" "},
  ]) await post("send",{content:"@one",...invalid},400);
  assert.equal(bus.messagePage().messages.length,0);

  const bytes = Buffer.from("<script>alert(1)</script>");
  const file = {name:"untrusted.html",data_base64:bytes.toString("base64")};
  const send = {request_id:randomUUID(),content:"@one and @two.dev.",to:["one"],attachments:[file]};
  getDb().exec(`CREATE TEMP TRIGGER reject_last BEFORE INSERT ON messages WHEN NEW.to_agent='two.dev'
    BEGIN SELECT RAISE(ABORT,'test transaction rollback'); END`);
  await post("send",send,500);
  getDb().exec("DROP TRIGGER temp.reject_last");
  assert.equal(bus.messagePage().messages.length,0);
  assert.deepEqual(getDb().prepare("SELECT COUNT(*) AS n FROM local_attachments").get(),{n:0});
  const {messages} = await post("send",send);
  assert.deepEqual(messages.map((m:{to_agent:string})=>m.to_agent),["one","two.dev"]);
  assert.equal(messages[0].thread_id,messages[1].thread_id);
  assert.equal(messages[0].from_agent,human);
  assert.deepEqual(messages[0].attachments,messages[1].attachments);
  const attachment = messages[0].attachments[0];
  assert.equal(attachment.name,file.name);
  assert.equal(attachment.size,bytes.length);
  assert.equal(bus.readMessageFile(attachment.id).content_base64,file.data_base64);
  assert.throws(()=>bus.send({from:"one",to:"wrong-team",content:"report",attachments:[file]}),/exact shared/);
  assert.throws(()=>bus.send({from:"one",to:"three",content:"report",attachments:[file,{...file,data_base64:"!!!"}]}),/base64/);
  assert.throws(()=>bus.send({from:"one",to:"three",content:"report",attachments:[{...file,data_base64:Buffer.alloc(262145).toString("base64")}]}),/limit/);
  assert(!JSON.stringify(messages).includes(file.data_base64));
  closeDb();
  assert.deepEqual((await post("send",send)).messages,messages);
  await post("send",{...send,content:"changed"},400);
  assert.equal(bus.messagePage().messages.length,2);
  assert.deepEqual(bus.messagePage().messages[0]!.attachments,[attachment]);
  assert.deepEqual(bus.getMessage({message_id:messages[0].id}).message.attachments,[attachment]);
  assert.equal((await fetch(origin + attachment.url)).status,403);
  const download = await get(attachment.url);
  assert.equal(download.headers.get("content-type"),"application/octet-stream");
  assert.equal(download.headers.get("x-content-type-options"),"nosniff");
  assert.match(download.headers.get("content-disposition")!,/^attachment;/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  for (const attachments of [
    [{...file,name:"../secret"}], [{...file,name:"bad\r\nheader"}], [{...file,data_base64:"!!"}],
    [file,file,file,file,file], [file,{...file,data_base64:Buffer.alloc(form.max_attachment_bytes).toString("base64")}],
  ]) await post("send",{content:"",to:["one"],attachments},400);
  await post("send",{content:"x".repeat(8*1024*1024)},413);
  assert.deepEqual(getDb().prepare("SELECT COUNT(*) AS n FROM local_attachments").get(),{n:1});
  assert.equal(bus.messagePage().messages.length,2);
  const reply = bus.reply({from:"one",ask_id:messages[0].id,answer:"received"});
  assert.equal(reply.to_agent,human);
  assert.equal(reply.thread_id,messages[0].thread_id);
  const response = (await post("send",{reply_to:reply.id,content:"thanks"})).messages[0];
  assert.equal(response.to_agent,"one");
  assert.equal(response.reply_to,reply.id);
  assert.equal(response.thread_id,reply.thread_id);
  const ask = bus.send({from:"one",to:"three",kind:"ask",content:"Ready?"});
  const comment = (await post("send",{content:"I will check",reply_to:ask.id})).messages[0];
  assert.equal(comment.thread_id,ask.thread_id);
  assert.equal(comment.reply_to,ask.id);
  assert.notEqual(comment.kind,"reply");
  await post("send",{reply_to:reply.id,team:null,to:["solo"],content:"wrong scope"},400);
  const broadcast = await post("send",{broadcast:true,content:"hi @one"});
  assert.deepEqual(broadcast.messages.map((m:{to_agent:string})=>m.to_agent).sort(),["one","three","two.dev"]);
  const solo = await post("send",{broadcast:true,team:null,content:"",attachments:[file]});
  assert.equal(solo.messages.length,1);
  assert.equal(solo.messages[0].to_agent,"solo");
  console.log("PASS chat, scope, mentions, retries after reopen, attachments and replies");

  const create = {request_id:randomUUID(),title:"Read",description:"Details",priority:9,assignee:"one"};
  await post("tasks",{...create,requested_by:"three"},400);
  await post("tasks",{...create,assignee:"solo"},400);
  await post("tasks",{...create,state:"backlog"},400);
  assert.equal(bus.listTasks().length,0);
  const {task} = await post("tasks",create);
  assert.equal(task.requested_by,human);
  assert.equal(task.claimed_by,"one");
  assert.equal(task.priority,9);
  assert.equal(task.description,"Details");
  assert.equal((await post("tasks",create)).task.id,task.id);
  assert.equal(bus.taskResult(task.id).messages.length,1);
  assert.equal(bus.taskResult(task.id).messages[0]!.from_agent,human);
  bus.acknowledgeTask({agent:"one",task_id:task.id,response:"claimed"});
  bus.updateTask({task_id:task.id,agent:"one",state:"working"});
  assert.equal(bus.taskResult(task.id).messages.at(-1)!.to_agent,human);
  assert.throws(()=>bus.send({from:human,to:"one",content:"fake"}));
  assert(!bus.whois().some(a=>a.name===human));
  const existing = bus.createTask({requested_by:"three",title:"Existing",state:"backlog"});
  await post("promote",{task_id:existing.id,team:null},400);
  const promote = {request_id:randomUUID(),task_id:existing.id};
  assert.equal((await post("promote",promote)).task.state,"open");
  assert.equal((await post("promote",promote)).task.state,"open");
  await post("promote",{task_id:existing.id},409);
  const assign = {task_id:existing.id,assignee:"two.dev",request_id:randomUUID()};
  await post("assign",{...assign,assignee:"wrong-team"},400);
  assert.equal((await post("assign",assign)).task.requested_by,"three");
  assert.equal((await post("assign",assign)).task.claimed_by,"two.dev");
  await post("assign",{...assign,request_id:randomUUID()},409);
  const result = bus.taskResult(existing.id);
  assert.equal(result.messages.length,1);
  assert.equal(result.messages[0]!.from_agent,human);
  assert.deepEqual(bus.listTaskEvents({task_id:existing.id}).map(e=>e.by_agent),[human,human]);
  const backlog = (await post("tasks",{state:"backlog",title:"Backlog"})).task;
  assert.equal(backlog.state,"backlog");
  assert.equal(backlog.claimed_by,null);
  const open = (await post("promote",{task_id:backlog.id})).task;
  assert.equal(open.state,"open");
  assert.equal(bus.claimTask({agent:"one", task_id:open.id}).claimed_by,"one");
  console.log("PASS task creation, promotion, assignment, attribution and agent follow-up");
  const large=Buffer.alloc(262150,5);
  const chunked=(await post("send",{content:"",to:["one"],attachments:[{...file,data_base64:large.toString("base64")}]})).messages[0].attachments[0];
  const first=bus.readMessageFile(chunked.id);
  assert.equal(first.next_offset,262144);
  const last=bus.readMessageFile(chunked.id,first.next_offset!);
  assert.equal(last.next_offset,null);
  assert.deepEqual(Buffer.concat([first,last].map(page=>Buffer.from(page.content_base64,"base64"))),large);
  const captured = (await post("tasks",{title:"Follow up",source_message_id:messages[0].id})).task;
  assert.equal(captured.thread_id, messages[0].thread_id);
  await post("tasks",{title:"Not in this team",team:null,source_message_id:messages[0].id},400);

  const longHistory = {project:"long-history",team:"core"};
  bus.register({...longHistory,name:"historian"});
  for(let i=0;i<121;i++){
    const old = bus.createTask({...longHistory,title:"Old task "+i,requested_by:"historian"});
    bus.cancelTask({task_id:old.id,agent:"historian"});
  }
  const newest = bus.createTask({...longHistory,title:"Fresh",requested_by:"historian"});
  const future = bus.createTask({...longHistory,title:"Later",requested_by:"historian",state:"backlog"});
  const visible = bus.dashboardTasks(longHistory);
  assert.deepEqual(visible.slice(0,2).map(t=>t.id),[newest.id,future.id]);
  assert.equal(visible.filter(t=>t.state==="canceled").length,120);
  assert(visible.every(t=>t.project===longHistory.project && t.team===longHistory.team));

  const pickup = {project:"pickup",team:"dev"};
  for (const name of ["pm","worker"]) bus.register({...pickup,name});
  const createOpen = (priority:number) => bus.createTask({requested_by:"pm",title:"Task",priority});
  const dependency = bus.createTask({requested_by:"pm",title:"Dependency",state:"backlog"});
  const dependent = bus.createTask({requested_by:"pm",title:"Dependent",priority:10,blocked_on_task_id:dependency.id});
  const reserved = createOpen(9);
  bus.assignTask({task_id:reserved.id,to_agent:"future",allow_pending_agent:true});
  const edits = createOpen(8);
  bus.reserveEdits({...pickup,by_agent:"pm",repo_id:"repo",task_id:edits.id,paths:["src/"],request_id:randomUUID()});
  const blocked = createOpen(7);
  bus.openQuestion({...pickup,by_agent:"pm",key:"approval",question:"Proceed?",decision_maker:"Owner",blocking_task_ids:[blocked.id]});
  const runnable = createOpen(1);
  assert.deepEqual([...bus.readyTaskIds([dependent, reserved, edits, blocked, runnable])], [runnable.id]);
  assert.equal(bus.claimBestTask({agent:"worker"})?.id,runnable.id);
  assert.equal(bus.claimBestTask({agent:"worker"}),null);
  assert.equal(bus.claimTask({agent:"worker",task_id:blocked.id}).id,blocked.id);
  bus.updateTask({agent:"pm",task_id:dependency.id,state:"open"});
  bus.claimTask({agent:"worker",task_id:dependency.id});
  bus.updateTask({agent:"worker",task_id:dependency.id,state:"working"});
  bus.updateTask({agent:"worker",task_id:dependency.id,state:"completed"});
  assert(bus.readyTaskIds([dependent]).has(dependent.id));
  assert.equal(bus.claimBestTask({agent:"worker",project:"*",team:"dev"})?.id,dependent.id);
  console.log("PASS automatic pickup skips blockers and reservations, manual claim unchanged");
} finally {
  server?.close();
  server?.closeAllConnections();
  close?.();
  process.chdir(cwd);
  if (oldDir === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = oldDir;
  rmSync(dir,{recursive:true,force:true});
}
