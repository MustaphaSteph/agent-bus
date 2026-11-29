import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {execFileSync} from "node:child_process";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";

const dir=mkdtempSync(join(tmpdir(),"knowledge-assessment-adapters-"));
const env=Object.fromEntries(Object.entries({...process.env,AGENT_BUS_DIR:dir}).filter((x):x is [string,string]=>typeof x[1]==="string"));
const client=new Client({name:"assessment-fixture",version:"1"});
const transport=new StdioClientTransport({command:resolve("node_modules/.bin/tsx"),args:["src/mcp/server.ts"],env});
async function call(name:string,args:object){
  const result=await client.callTool({name,arguments:args as Record<string,unknown>});
  if(result.isError)throw Error(JSON.stringify(result.content));
  return JSON.parse((result.content as Array<{text:string}>)[0]!.text);
}
function cli(command:string,args:object){
  const file=join(dir,"args.json");writeFileSync(file,JSON.stringify(args));
  return JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"),["src/cli/index.ts",command,"--file",file],{env,encoding:"utf8",stdio:"pipe"}));
}
try{
  await client.connect(transport);
  const tools=(await client.listTools()).tools;
  for(const name of ["knowledge_assess","knowledge_assessments","knowledge_assessment_changes"]){
    const tool=tools.find(t=>t.name===name);assert(tool,name);assert.match(tool.description!,/Required/);assert.match(tool.description!,/Next/);
    if(name!=="knowledge_assess")assert.equal(tool.annotations?.readOnlyHint,true);
  }
  const scope={project:"fixture",team:"core",repo_id:"repo"},target={...scope,key:"lesson",knowledge_version:1};
  for(const name of ["author","checker","peer"])await call("register",{name,project:scope.project,team:scope.team});
  const write={...scope,key:target.key,by_agent:"author",expected_version:0,kind:"lesson",status:"active",
    title:"Replay safety",summary:"Use stable request IDs",content:"Detailed source fixture",evidence:[]};
  const source=await call("knowledge_write",write);
  assert.equal((await call("knowledge_get",{...scope,key:target.key})).assessment_summary,undefined);
  const input={...target,by_agent:"checker",request_id:randomUUID(),expected_version:0,verdict:"supported",method:"test_execution",
    summary:"A fixture replay check passed; this is a reported result",observed_at:Date.now()-1000,evidence:[{source:"test",ref:"fixture:test-1"}]};
  const first=await call("knowledge_assess",input);
  assert.equal(first.assessment.assessment_version,1);assert.equal(first.assessment.knowledge_id,source.id);
  assert.equal(first.assessment.verification,"reported_only");assert.equal(first.assessment.origin,"agent_reported");
  assert.deepEqual(cli("knowledge-assess",input).assessment,first.assessment);
  const read=cli("knowledge-assessments",{...target,by_agent:"checker"});
  assert.equal(read.writer_version,1);assert.equal(read.assessment_summary.supported,1);
  const peer=await call("knowledge_assess",{...input,by_agent:"peer",request_id:randomUUID(),verdict:"disputed",summary:"A different fixture contradicts the claim"});
  const corrected=cli("knowledge-assess",{...input,expected_version:1,request_id:randomUUID(),verdict:"inconclusive",evidence:[],summary:"Original test did not cover reconnect"});
  assert.equal(corrected.assessment.assessment_version,2);
  const current=await call("knowledge_assessments",target);
  assert.equal(current.assessments.length,2);assert.equal(current.assessment_summary.supported,0);
  assert.equal(current.assessment_summary.disputed,1);assert.equal(current.assessment_summary.inconclusive,1);
  assert.deepEqual((await call("knowledge_assess",input)).assessment,first.assessment);
  const historical=await call("knowledge_assessments",{...target,assessment_id:first.assessment.id});
  assert.deepEqual(historical.assessments,[first.assessment]);
  const history=await call("knowledge_assessments",{...target,history:true});assert.equal(history.assessments.length,3);
  await assert.rejects(call("knowledge_assess",{...input,summary:"Changed retry"}),/CONFLICT/);
  await assert.rejects(call("knowledge_assess",{...input,request_id:randomUUID()}),/CONFLICT/);
  await assert.rejects(call("knowledge_assess",{...input,request_id:randomUUID(),expected_version:2,evidence:[]}));
  await assert.rejects(call("knowledge_assess",{...input,request_id:randomUUID(),expected_version:2,observed_at:Date.now()+60000}));
  await assert.rejects(call("knowledge_assess",{...input,source:"user"}));
  await assert.rejects(call("knowledge_assessments",{...target,team:"elsewhere"}),/NOT_FOUND/);
  const lookup={...scope,key:target.key};
  assert.equal((await call("knowledge_get",lookup)).assessment_summary.disputed,1);
  for(const order of ["recent","relevance"]){
    const page=await call("knowledge_search",{...scope,query:"Replay",order,budget_chars:2000});
    assert.equal(page.items[0].assessment_summary.disputed,1);
    assert.equal(page.used_chars,JSON.stringify(page.items).length);assert(page.used_chars<=2000);
  }
  const brief=await call("project_context",{...scope,budget_chars:4000});assert.equal(brief.knowledge[0].assessment_summary.disputed,1);
  let cursor=0;const ids:number[]=[];
  while(true){
    const page=cli("knowledge-assessment-changes",{...scope,after_cursor:cursor,limit:1,budget_chars:2000});
    const entries=page.items;
    assert(Array.isArray(entries));
    for(const item of entries){assert.equal(item.evidence,undefined);ids.push(item.id);}
    assert.equal(page.used_chars,JSON.stringify(entries).length);
    cursor=page.next_cursor;if(!page.has_more)break;
  }
  assert.deepEqual(ids,[first.assessment.id,peer.assessment.id,corrected.assessment.id]);
  const tiny=await call("knowledge_assessments",{...target,budget_chars:256});
  assert.equal(tiny.assessments.length,0);assert(tiny.required_chars>256);assert.equal(tiny.next_cursor,null);
  await call("knowledge_write",{...write,expected_version:1,summary:"Updated replay rule"});
  assert.equal((await call("knowledge_get",lookup)).assessment_summary,undefined);
  assert.equal((await call("knowledge_get",{...lookup,version:1})).assessment_summary.disputed,1);
  console.log("PASS real stdio/CLI assessments: exact revisions, independent writers, correction/replay, compact warnings, strict budgets, incremental headers and no inheritance");
}finally{await client.close();await transport.close();rmSync(dir,{recursive:true,force:true});}
