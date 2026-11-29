import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { wakeMessageWork } from "../src/core/message-work.js";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-message-work-"));
const env = Object.fromEntries(Object.entries({ ...process.env, AGENT_BUS_DIR: dir }).filter((e): e is [string, string] => typeof e[1] === "string"));
const open = async () => {
  const client = new Client({ name: "work-fixture", version: "1" });
  await client.connect(new StdioClientTransport({ command: resolve("node_modules/.bin/tsx"), args: ["src/mcp/server.ts"], env }));
  return client;
};
let client = await open();
const raw = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
const call = async (name: string, args: Record<string, unknown>) => {
  const res = await raw(name, args);
  const text = (res.content as {text:string}[])[0]!.text;
  if (res.isError) throw new Error(text);
  return JSON.parse(text);
};
const scope = { project: "fixture", team: "dev", area: "ui" };
const dm = { from: "owner", to: "reviewer", message: "Please inspect the result." };
const info = { intent: "info", action_required: false, summary: "Design updated" };
try {
  for (const name of ["owner", "reviewer", "outside"]) await call("register", { ...scope, name, ...(name === "outside" ? { area:"docs" } : {}) });
  const legacy = await call("send", dm);
  await client.close();
  const db = new Database(join(dir, "bus.db"));
  try {
    // This fixture predates structured sends and their work-event trigger.
    db.exec("DROP TRIGGER execution_message_request; ALTER TABLE messages DROP COLUMN work_json");
  } finally { db.close(); }
  client = await open();
  const secondReader = await open();
  try {
    const reads = await Promise.all([client,secondReader].map(c => c.callTool({name:"get_message",arguments:{message_id:legacy.id}})));
    for (const res of reads) {
      assert.ok(!res.isError);
      assert.deepEqual(JSON.parse((res.content as {text:string}[])[0]!.text).message,legacy);
    }
  } finally { await secondReader.close(); }
  const schema = (await client.listTools()).tools.find(t => t.name === "send")!.inputSchema.properties!.work as {required:string[]};
  assert.deepEqual(schema.required, ["intent","action_required","summary"]);
  const task = await call("create_task", { ...scope, requested_by: "owner", title: "Fixture review" });
  const before = await call("get_task", {task_id:task.id});
  await call("goal_status_write", { project:scope.project, team:scope.team, repo_id:"sample", by_agent:"owner", goal_id:"release", expected_version:0, title:"Release",
    data:{ owner:"owner", objective:"Review", summary:"Waiting", state:"review", next_action:"Inspect results" } });
  const work = { intent:"review_request", action_required:true, summary:"Two fixture checks passed", requested_action:"Review the diff",
    outcome:"passed", production_touched:"no", test_scope:"Local fixtures only", task_id:task.id, goal_id:"release", repo_id:"sample",
    evidence:[{kind:"file",label:"Regression test",ref:"test/sample.ts:12"}, {kind:"run",label:"Fixture run",ref:"https://example.invalid/runs/23"}] };
  const sent = await call("send", {...dm,work});
  assert.deepEqual(sent.work,work); assert.equal(sent.thread_id,task.thread_id);
  await client.close(); client = await open();
  const id = {message_id:sent.id};
  const res = await raw("get_message",id);
  const blocks = res.content as {text:string}[];
  assert.deepEqual(JSON.parse(blocks[0]!.text).message.work,work);
  assert.match(blocks[1]!.text,/independent review/i);
  assert.ok(!blocks[1]!.text.includes(work.requested_action));
  const compact = {intent:work.intent, action_required:true, summary:work.summary, outcome:"passed", production_touched:"no"};
  assert.deepEqual(wakeMessageWork(work),{...compact,requested_action:work.requested_action});
  assert.equal(wakeMessageWork({...work,evidence:[],outcome:"passed"}),undefined);
  const inbox = {agent:"reviewer", thread_id:sent.thread_id};
  for (const row of [(await call("get_message",{...id,include_content:false})).message,
    (await call("inbox_previews",inbox))[0],(await call("inbox_status",inbox)).last_message]) {
    assert.deepEqual(row.work_preview,compact); assert.equal(row.work,undefined);
  }
  assert.deepEqual((await call("thread",{thread_id:sent.thread_id})).find((m:{id:number})=>m.id===sent.id).work,work);
  assert.deepEqual((await call("inbox",{...inbox,claim_s:10}))[0].work,work);
  assert.deepEqual((await call("inbox_status",inbox)).in_flight[0].work_preview,compact);
  await call("ack",{...id,agent:"reviewer"});
  assert.deepEqual((await call("inbox_status",inbox)).delivered_recent[0].work_preview,compact);
  for (const intent of ["info","request","owner_decision_request"]) {
    const w = intent==="info" ? info : {intent, summary:"Choose next action", action_required:true, requested_action:"Check the decision log"};
    const item=await call("send",{...dm, message:"Mentioning task #"+task.id, work:w});
    assert.equal(item.work.outcome,"unknown"); assert.equal(item.work.production_touched,"unknown");
    assert.notEqual(item.thread_id,task.thread_id);
  }
  await call("send",{...dm,from:"outside",thread_id:"mixed"});
  await call("send",{...dm,thread_id:"mixed"});
  const foreign = await call("create_task",{...scope,area:"docs",requested_by:"outside",title:"Different work"});
  assert.deepEqual(await call("thread",{thread_id:foreign.thread_id}),[]);
  const status=()=>call("inbox_status",{agent:"reviewer"});
  const last=(await status()).last_message.id;
  for (const bad of [null,{...info,unknown:1},{...info,action_required:true},{...info,summary:"bad\x1b"},
    {...info,requested_action:"Unwanted"},{...info,summary:"two\u2028lines"},{...work,requested_action:undefined},{...work,test_scope:undefined},
    {...work,evidence:[]},{...work,evidence:Array(9).fill(work.evidence[0])},{...info,repo_id:"sample"},
    {...info,task_id:99999},{...info,goal_id:"absent"},{...work,repo_id:"other"},
    ...["../other.ts","/var/run/file","javascript:alert(1)","https:///example.invalid","https://@example.invalid","https://user:pass@example.invalid/x"].map(ref=>({...work,evidence:[{kind:"file",label:"Unsafe",ref}]}))])
    await assert.rejects(call("send",{...dm,work:bad}));
  await assert.rejects(call("send",{...dm,to:"outside",work}),/scope|shared project/i);
  await assert.rejects(call("send",{...dm,work,thread_id:"different"}),/thread/i);
  for (const thread_id of ["","  "]) await assert.rejects(call("send",{...dm,thread_id,work:{...info,goal_id:"release",repo_id:"sample"}}),/nonblank thread/i);
  await assert.rejects(call("send",{...dm,work:{...info,goal_id:"release",repo_id:"sample"},thread_id:"mixed"}),/thread/i);
  await assert.rejects(call("send",{...dm,work:{...info,goal_id:"release",repo_id:"sample"},thread_id:foreign.thread_id}),/scope/i);
  assert.deepEqual(await call("thread",{thread_id:foreign.thread_id}),[]);
  await assert.rejects(call("reply_thread",{...dm,work,thread_id:sent.thread_id}),/direct send only/i);
  for (const field of ["work_json","work_preview"]) await assert.rejects(call("send",{...dm,[field]:work}),/not send inputs/);
  assert.equal((await status()).last_message.id,last);
  assert.deepEqual(await call("get_task",{task_id:task.id}),before);
  console.log("PASS migrated legacy message; MCP discovery, restart, four intents, bounded projections, explicit ack, evidence, scope and unchanged task");
} finally { await client.close(); rmSync(dir,{recursive:true,force:true}); }
