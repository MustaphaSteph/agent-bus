import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { closeDb, getDb } from "../src/db.js";
import { createTask, getMessage, listDecisions, recordDecision, register, searchHistory, send, writeGoalStatus } from "../src/bus.js";
import { HISTORY_SCAN, readHistoryPage } from "../src/core/history-search.js";

const dir = mkdtempSync(join(tmpdir(),"bus-history-search-"));
process.env.AGENT_BUS_DIR=dir;
const scope = {project:"release", team:"core", area:"editor"};
const messages = {...scope,kind:"message" as const};
const decisions = {...scope,kind:"decision" as const};
const client = new Client({name:"history-fixture",version:"1"});
try {
  for (const name of ["builder","tester"]) register({...scope,name});
  for (const [name,patch] of [["outsider",{team:"elsewhere"}],["docs",{area:"docs"}],["orphan",{team:undefined,area:undefined}],["foreign",{project:"other"}]] as const) {
    register({...scope,...patch,name});
    send({from:name,to:"tester",content:"Needle PRIVATE_OUT_OF_SCOPE"});
    recordDecision({...scope,...patch,by_agent:name,decision:"Needle PRIVATE_OUT_OF_SCOPE"});
  }
  const dm = {from:"builder",to:"tester"};
  const literal = "N_e%d'l";
  const old = send({...dm,content:"x".repeat(1900)+literal+"y".repeat(1900),thread_id:"old-thread"});
  const db=getDb();
  db.transaction(() => {
    const insert=db.prepare("INSERT INTO messages(from_agent,to_agent,kind,content,status,created_at,thread_id,project,team,area) VALUES('builder','tester','msg',?,'pending',?,?,?,?,?)");
    for(let i=0;i<HISTORY_SCAN+31;i++) insert.run("filler "+i,old.created_at,"filler",scope.project,scope.team,scope.area);
  })();
  const task=createTask({...scope,requested_by:"builder",title:"Verify the budget"});
  writeGoalStatus({project:scope.project,team:scope.team,goal_id:"rollout",by_agent:"builder",expected_version:0,title:"Ship",
    data:{owner:"builder",objective:"Test",summary:"In review",state:"review",next_action:"Read the evidence"}});
  const report=send({...dm,content:"See attached report, not other/parser.ts", work:{intent:"review_request",action_required:true,summary:"Latency budget exhausted",requested_action:"Inspect the accumulator",task_id:task.id,goal_id:"rollout",
    evidence:[{kind:"file",label:"Fix",ref:"src/parser.ts:14:3"},{kind:"commit",label:"Tested revision",ref:"abcdef123456"},{kind:"file",label:"Viewer",ref:"https://example.invalid/file"}]}});
  const huge=send({...dm,content:"oversize thread fixture",thread_id:"x".repeat(10000)});
  const replaced=recordDecision({...scope,by_agent:"tester",decision:"Keep prior transport",rationale:"Use bounded retries",task_id:task.id,goal_id:"rollout"});
  const current=recordDecision({...scope,by_agent:"tester",decision:"Change delivery",supersedes_id:replaced.id,task_id:task.id,goal_id:"rollout",
    source:{kind:"external_quote",author:"operator",text:"The delivery constraint is Egress Ω",reference:"fixture:requirements"}});
  const metadata=()=>db.prepare("SELECT name,last_seen,listening_until FROM agents ORDER BY name").all();
  db.prepare("UPDATE messages SET work_json=? WHERE content=?").run("{broken","filler 100");
  db.prepare("UPDATE messages SET work_json=? WHERE content=?").run('{"evidence":["not an object",null]}',"filler 101");
  const damaged = db.prepare("UPDATE messages SET work_json=? WHERE content=?");
  for (const [i, ref] of ["src/parser.ts:nope","src/parser.ts:0","src/parser.ts:12:","src/parser.ts:1:2:3","src/parser.ts:1:0"].entries())
    damaged.run(JSON.stringify({evidence:[{kind:"file",ref}]}),"filler "+(102+i));
  damaged.run(JSON.stringify({evidence:{fake:{kind:"file",ref:"src/parser.ts"}}}),"filler 107");
  damaged.run(JSON.stringify({evidence:Array(9).fill({kind:"file",ref:"src/parser.ts"})}),"filler 108");
  for (const [i,ref] of ["src/parser.ts:1\0junk","src/parser.ts:"+"9".repeat(1100)].entries())
    damaged.run(JSON.stringify({evidence:[{kind:"file",ref}]}),"filler "+(109+i));
  db.prepare("INSERT INTO decisions(project,team,area,by_agent,decision,source_json,supersedes_id,created_at,updated_at) VALUES(?,?,?,'builder','damaged source',?,?,1,1)")
    .run(scope.project,scope.team,scope.area,JSON.stringify({scope:{...scope,team:"other"},text:"SCOPE_LEAK"}),current.id);
  const before=metadata();
  // Searches and citation expansion must also work on a write-disabled initialized store.
  db.pragma("query_only = ON");
  assert.equal(searchHistory({...messages,query:"filler 100"}).items.length,1);
  assert.deepEqual(searchHistory({...decisions,query:"SCOPE_LEAK"}).items,[]);
  const first=searchHistory({...messages,query:literal});
  assert.deepEqual(first.items,[]); assert.equal(first.scanned,HISTORY_SCAN); assert(first.next_before_id);
  const second=searchHistory({...messages,query:literal.toLowerCase(),before_id:first.next_before_id});
  assert.equal(second.items[0]?.id,old.id); assert(second.items[0]?.excerpt.includes(literal)); assert(second.items[0]!.excerpt.length<=180);
  assert.equal(second.next_before_id,null); assert.equal(JSON.stringify(second).includes("x".repeat(181)),false);
  assert.equal(getMessage(second.items[0]!.lookup.arguments as { message_id:number }).message.id,old.id);
  const unscoped=searchHistory({project:scope.project,kind:"message",query:"PRIVATE_OUT_OF_SCOPE"}).items[0]!;
  assert.throws(()=>getMessage({...unscoped.lookup.arguments,message_id:old.id}),/No message in the requested scope/);
  assert.throws(()=>getMessage({message_id:old.id,exact_scope:true,project:"*"}),/concrete project/);
  for (const [query,field] of [["Latency","summary"],["ACCUMULATOR","requested_action"]]) {
    const result=searchHistory({...messages,query}); assert.equal(result.items[0]?.id,report.id); assert.equal(result.items[0]?.matched_field,field);
  }
  assert.equal(searchHistory({...messages,query:"oversize"}).items[0]?.thread_id,undefined);
  for(const [filters,field,excerpt] of [
    [{file_path:"src/parser.ts"},"file_ref","src/parser.ts:14:3"],
    [{commit:"ABCDEF123456"},"commit_ref","abcdef123456"],
    [{file_path:"src/parser.ts",commit:"abcdef123456",query:"Latency"},"summary","Latency budget exhausted"],
  ] as const) {
    const r=searchHistory({...messages,...filters}).items;
    assert.deepEqual(r.map(x=>[x.id,x.matched_field,x.excerpt]),[[report.id,field,excerpt]]);
  }
  for(const filters of [{file_path:"other/parser.ts"},{file_path:"parser.ts"},{file_path:"src/Parser.ts"},{file_path:"https"},
    {commit:"abcdef1"},{file_path:"src/parser.ts",commit:"7654321"}]) assert.deepEqual(searchHistory({...messages,...filters}).items,[]);
  for(const filters of [{...decisions,commit:"abcdef1"},{...messages,file_path:"../parser.ts"},{...messages,file_path:"src/parser.ts:14"},
    {...messages,file_path:"https://example.invalid/file"},{...messages,commit:"main"}]) assert.throws(()=>searchHistory(filters));
  let cursor: number|undefined; const ids:number[]=[];
  do {
    const page=searchHistory({...messages,agent:"tester",limit:17,before_id:cursor});
    ids.push(...page.items.map(i=>i.id)); cursor=page.next_before_id ?? undefined;
  } while(cursor!==undefined);
  assert.equal(ids.length,HISTORY_SCAN+34); assert.deepEqual(ids,[...new Set(ids)].sort((a,b)=>b-a));
  assert.equal(searchHistory({...messages,thread_id:"old-thread",before_id:old.id+1}).items[0]?.id,old.id);
  assert.equal(searchHistory({...messages,query:"fixture",since_ms:huge.created_at,until_ms:huge.created_at+1}).items[0]?.id,huge.id);
  assert.equal(searchHistory({...messages,query:"fixture",until_ms:huge.created_at}).items.length,0);
  for(const kind of ["message","decision"] as const){
    const expected=kind==="message"?report.id:current.id;
    assert.deepEqual(searchHistory({...scope,kind,task_id:task.id,goal_id:"rollout"}).items.map(h=>h.id),[expected]);
    assert.deepEqual(searchHistory({...scope,kind,task_id:task.id,goal_id:"different"}).items,[]);
    assert.deepEqual(searchHistory({...scope,kind,query:"PRIVATE_OUT_OF_SCOPE"}).items,[]);
    assert.equal(searchHistory({project:scope.project,kind,query:"PRIVATE_OUT_OF_SCOPE"}).items.length,1);
  }
  const d=searchHistory({...decisions,query:"egress"}).items[0]!;
  assert.equal(d.id,current.id); assert.equal(d.matched_field,"source_text"); assert.equal(d.verification,"unverified_external_quote");
  assert.equal(listDecisions(d.lookup.arguments)[0]?.id,current.id);
  assert.deepEqual(searchHistory({...decisions,query:"retries"}).items,[]);
  assert.equal(searchHistory({...decisions,query:"retries",status:"superseded"}).items[0]?.status,"superseded");
  for(const bad of [{...messages},{...messages,query:" "},{...messages,project:"*",agent:"a"},{...messages,query:"x",status:"all"},
    {...decisions,thread_id:"t"},{...messages,since_ms:5,until_ms:5},{...messages,task_id:0},{...messages,query:"x",limit:21}])
    assert.throws(()=>searchHistory(bad as Parameters<typeof searchHistory>[0]));
  for (const s of [messages,decisions,{...messages,thread_id:"old-thread"},{...decisions,task_id:task.id}]) {
    readHistoryPage({...s,query:"fixture"},(sql,args)=>{
      const plan=db.prepare("EXPLAIN QUERY PLAN "+sql).all(...args) as {detail:string}[];
      assert(plan.some(r=>r.detail.includes("idx_"+(s.kind==="message"?"messages":"decisions")+"_history_scope")),JSON.stringify(plan));
      return db.prepare(sql).all(...args) as Record<string,unknown>[];
    });
  }
  closeDb();
  const env=Object.fromEntries(Object.entries({...process.env,AGENT_BUS_DIR:dir}).filter((v):v is [string,string]=>typeof v[1]==="string"));
  await client.connect(new StdioClientTransport({command:resolve("node_modules/.bin/tsx"),args:["src/mcp/server.ts"],env}));
  const tools=(await client.listTools()).tools;
  const tool=tools.find(t=>t.name==="history_search")!;
  assert.match(tool.description!,/When:.*\nRequired workflow:.*\nNext:/);
  const projectSchema=tool.inputSchema.properties!.project as {pattern:string};
  assert(!new RegExp(projectSchema.pattern).test("*"));
  const call=async (name:string,args:Record<string,unknown>)=>{
    const r=await client.callTool({name,arguments:args}); assert(!r.isError,JSON.stringify(r.content)); return JSON.parse((r.content as {text:string}[])[0]!.text);
  };
  const hits=await call("history_search",{...decisions,query:"egress"});
  assert.deepEqual(hits.items[0],d);
  const sparse=await client.callTool({name:"history_search",arguments:{...messages,query:literal}});
  assert.match((sparse.content as {text:string}[])[1]!.text,/older candidates/);
  assert.equal((await call(d.lookup.tool,d.lookup.arguments))[0].source.verification,"unverified_external_quote");
  assert((await client.callTool({name:"history_search",arguments:{...messages,query:"fixture",area:"*"}})).isError);
  assert.deepEqual(getDb().prepare("SELECT name,last_seen,listening_until FROM agents ORDER BY name").all(),before);
  assert.equal(getMessage({message_id:old.id}).message.status,"pending");
  console.log("PASS bounded exact-scope history search: literal excerpts, linked sources, supersession, sparse/dense pagination, indexed reads, real MCP, no delivery/presence side effects");
} finally { await client.close(); closeDb(); rmSync(dir,{recursive:true,force:true}); }
