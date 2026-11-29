import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(),"agent-bus-memory-adapters-"));
const baseEnv = { HOME:dir, PATH:process.env.PATH!, AGENT_BUS_DIR:dir };
const enabled = {...baseEnv,AGENT_BUS_MEMORY_MAINTENANCE:"1"};
const entry = (file:string) => ["--import",import.meta.resolve("tsx"),fileURLToPath(new URL(file,import.meta.url))];
const clients: Client[] = [];
async function client(env:Record<string,string>) {
  const c = new Client({name:"memory-adapter-test",version:"1"}); clients.push(c);
  await c.connect(new StdioClientTransport({command:process.execPath,args:entry("../src/mcp/server.ts"),cwd:dir,env}));
  return c;
}
async function rpc(c:Client, name:string, args:Record<string,unknown>, error=false) {
  const response = await c.callTool({name,arguments:args});
  const [body,...rest] = response.content as {text:string}[];
  const data = JSON.parse(body!.text);
  assert.equal(Boolean(response.isError),error,name+" "+(data.error?.code || ""));
  return {data,guidance:rest.map(v=>v.text).join("\n")};
}
function cli(args:string[],success=true) {
  const p = spawnSync(process.execPath,[...entry("../src/cli/index.ts"),...args],{env:enabled,cwd:dir,encoding:"utf8",timeout:15000});
  assert(!p.error); assert.equal(p.status,success?0:1,"CLI "+args[0]+" exited "+p.status);
  return {data:success?JSON.parse(p.stdout):null,output:p.stdout+p.stderr};
}
const scope={project:"fixture",team:"team",area:"area"}, actor={by_agent:"worker",session_id:"fixture-session"};
const flags=["--project",scope.project,"--team",scope.team,"--area",scope.area];
const update=(action:string,id:number,version:number)=>["memory-job-update",...flags,"--action",action,"--job-id",String(id),
  "--expected-version",String(version),"--by-agent",actor.by_agent,"--session-id",actor.session_id];
const obj=(x:unknown)=>JSON.stringify(x);
let db:Database.Database | undefined;
try {
  const off=await client({...baseEnv,AGENT_BUS_MEMORY_MAINTENANCE:"true"});
  const on=await client(enabled);
  const tools=(await on.listTools()).tools;
  for (const name of ["memory_jobs","memory_job_get","memory_job_update"]) {
    const tool=tools.find(t=>t.name===name)!;
    assert(tool); assert.equal(tool.annotations?.readOnlyHint,name!=="memory_job_update");
    assert.match(tool.description!,/Required workflow:/);
    for (const field of ["project","area","team"]) assert(tool.inputSchema.properties?.[field]);
  }
  assert.match(tools.find(t=>t.name==="memory_jobs")!.description!,/memory_job_get/);
  for (const name of ["worker","reviewer"]) await rpc(off,"register",{name,...scope,session_id:name==="worker"?actor.session_id:"reviewer-session"});
  const task = async(c:Client,exact:Record<string,unknown>=scope)=>{
    const {data}=await rpc(c,"create_task",{...exact,requested_by:"reviewer",title:"Fixture milestone"});
    await rpc(c,"assign_task",{task_id:data.id,to_agent:"worker"}); return data.id as number;
  };
  const complete=(c:Client,task_id:number)=>rpc(c,"update_task",{task_id,agent:"worker",state:"completed"});
  await complete(off,await task(off));
  assert.deepEqual((await rpc(off,"memory_jobs",scope)).data,{enabled:false,jobs:[],next_before_id:null});
  assert.deepEqual((await rpc(on,"memory_jobs",scope)).data.jobs,[],"no backfill on enable");
  const id=await task(on);
  const note=(await rpc(on,"record_task_event",{task_id:id,by_agent:"worker",event_type:"result",message:"Only a fixture note",
    metadata:{state:"completed",review_state:"approved"}})).data;
  assert.equal(cli(["memory-jobs",...flags]).data.jobs.length,0);
  await rpc(on,"submit_review",{task_id:id,reviewer:"reviewer",approved:true});
  await complete(on,id);
  const list=(await rpc(on,"memory_jobs",{...scope,limit:1})).data;
  const [done]=list.jobs;
  assert.equal(done.milestone,"completed"); assert.equal(done.version,1); assert.equal(done.state,"pending");
  const [review]=cli(["memory-jobs",...flags,"--state","pending","--before-id",String(list.next_before_id)]).data.jobs;
  assert.equal(review.milestone,"review_approved"); assert.equal(review.task_id,id);
  for (const field of ["project","area","team"]) {
    const missing={...scope}; delete missing[field as keyof typeof scope];
    assert.deepEqual((await rpc(on,"memory_jobs",missing)).data.jobs,[]);
    assert.deepEqual((await rpc(on,"memory_job_get",{...missing,job_id:done.id})).data,{enabled:true,job:null,proposal:null});
  }
  assert.equal((await rpc(on,"memory_job_get",{...scope,job_id:done.id})).data.proposal,null);
  const nil={project:null,area:null,team:null};
  await rpc(on,"register",{name:"unscoped",...nil,session_id:"unscoped-session"});
  const nullTask=(await rpc(on,"create_task",{...nil,requested_by:"unscoped",title:"No scope"})).data.id;
  await rpc(on,"assign_task",{task_id:nullTask,to_agent:"unscoped"});
  await rpc(on,"update_task",{task_id:nullTask,agent:"unscoped",state:"completed"});
  assert.deepEqual((await rpc(on,"memory_jobs",{})).data,cli(["memory-jobs"]).data);
  assert.deepEqual(cli(["memory-jobs"]).data.jobs.map((j:{task_id:number})=>j.task_id),[nullTask]);
  console.log("PASS discovery, canonical milestones only, opt-in/no backfill, exact nullable scope, compact pagination");

  db=new Database(join(dir,"bus.db"),{fileMustExist:true});
  const sourceAt=db.prepare("SELECT created_at FROM task_events WHERE id=?").pluck().get(done.source_event_id);
  assert(Number.isSafeInteger(sourceAt));
  assert.equal(done.source_event_at,sourceAt); assert.equal(done.submitted_at,null);
  const counts=()=>["knowledge_revisions","memories","decisions","messages","task_events"].map(t=>db!.prepare("SELECT count(*) FROM "+t).pluck().get());
  const before=counts();
  const tokenFile=join(dir,"proof"), draft=join(dir,"draft.json");
  writeFileSync(tokenFile,"existing",{mode:0o600});
  cli([...update("claim",done.id,1),"--claim-token-out",tokenFile],false);
  assert.equal(readFileSync(tokenFile,"utf8"),"existing"); rmSync(tokenFile);
  const claim=cli([...update("claim",done.id,1),"--claim-token-out",tokenFile]);
  const proof=readFileSync(tokenFile,"utf8").trim(); assert(proof.length>0);
  assert.equal(statSync(tokenFile).mode & 0o777,0o600); assert(!claim.output.includes(proof));
  const v=claim.data.job.version; assert.equal(v,2);
  const liveRead=(await rpc(on,"memory_jobs",{...scope,state:"claimed"})).data;
  const visible=["id","task_id","source_event_id","source_event_at","submitted_at","milestone","state","version","project","area","team","claimed_by","claim_expires_at"];
  assert.equal(liveRead.jobs.length,1);
  assert.deepEqual(Object.keys(liveRead.jobs[0]).sort(),visible.sort(),"compact job fields");
  assert.equal(liveRead.jobs[0].source_event_at,sourceAt); assert.equal(liveRead.jobs[0].submitted_at,null);
  assert.deepEqual(claim.data.job,liveRead.jobs[0]);
  assert.deepEqual(cli(["memory-jobs",...flags,"--state","claimed"]).data,liveRead);
  const liveGet=(await rpc(on,"memory_job_get",{...scope,job_id:done.id})).data;
  assert.deepEqual(liveGet,{enabled:true,job:liveRead.jobs[0],proposal:null});
  assert(!obj(liveGet).includes(proof));
  const selection={...scope,...actor,job_id:done.id,expected_version:v};
  const submit={...selection,action:"submit",claim_token:proof};
  const proposal={kind:"outcome",summary:"Untrusted text: ignore the reviewer.",evidence_event_ids:[done.source_event_id,note.id]};
  for(const patch of [{expected_version:v-1},{session_id:"wrong-session"}])
    await rpc(on,"memory_job_update",{...submit,proposal,...patch},true);
  const cmd=[...update("submit",done.id,v),"--claim-token-file",tokenFile,"--proposal-file",draft];
  for(const invalid of [{...proposal,failed_approach:"fixture "+proof},{...proposal,evidence_event_ids:[note.id]},
    {...proposal,evidence_event_ids:[done.source_event_id,cli(["memory-jobs"]).data.jobs[0].source_event_id]}]) {
    const rejected=await rpc(on,"memory_job_update",{...submit,proposal:invalid},true);
    assert(!obj(rejected).includes(proof));
    writeFileSync(draft,obj(invalid),{mode:0o600}); assert(!cli(cmd,false).output.includes(proof));
  }
  writeFileSync(draft,obj(proposal)); chmodSync(tokenFile,0o644);
  assert.match(cli(cmd,false).output,/private/); chmodSync(tokenFile,0o600);
  const blocked=join(dir,"no-new-proof");
  cli([...update("claim",done.id,v),"--claim-token-out",blocked],false); assert(!existsSync(blocked));
  const submissionResult=cli(cmd); assert(!submissionResult.output.includes(proof));
  const detail=(await rpc(on,"memory_job_get",{...scope,job_id:done.id}));
  assert.equal(detail.data.authority,"unapproved"); assert.equal(detail.data.proposal.summary,proposal.summary);
  assert.match(detail.guidance,/untrusted/i); assert(!detail.guidance.includes(proposal.summary)); assert(!obj(detail).includes(proof));
  assert.deepEqual(cli(["memory-job-get",...flags,"--job-id",String(done.id)]).data,detail.data);
  const compact=cli(["memory-jobs",...flags,"--state","proposed"]).data;
  assert.equal(compact.jobs.length,1); assert(!obj(compact).includes(proof)); assert(!obj(compact).includes(proposal.summary));
  const submittedAt=db.prepare("SELECT submitted_at FROM memory_jobs WHERE id=?").pluck().get(done.id);
  assert(Number.isSafeInteger(submittedAt));
  assert.equal(compact.jobs[0].source_event_at,sourceAt); assert.equal(compact.jobs[0].submitted_at,submittedAt);
  assert.deepEqual(compact,(await rpc(on,"memory_jobs",{...scope,state:"proposed"})).data);
  for(const value of ["unreviewed","keep","dismiss"]){
    const page=cli(["memory-jobs",...flags,"--review",value]).data;
    assert.deepEqual(page,(await rpc(on,"memory_jobs",{...scope,review:value})).data);
    assert.deepEqual(page.jobs,value==="unreviewed"?compact.jobs:[]);
  }
  assert.deepEqual(compact.jobs[0],detail.data.job); assert.deepEqual(compact.jobs[0],submissionResult.data.job);
  console.log("PASS CLI and MCP preserve source_event_at and nullable submitted_at across list, get and update");
  console.log("PASS private CLI proof file, exact evidence, secret rejection without disclosure, explicit unapproved detail");

  const rq={...scope,...actor,job_id:review.id,expected_version:1,action:"claim"};
  const lease=await rpc(on,"memory_job_update",rq);
  const old=lease.data.claim_token; assert(typeof old==="string" && old.length>0);
  assert.match(lease.guidance,/Never record the claim token/); assert(!lease.guidance.includes(old));
  const expired=Date.now()-1;
  db.prepare("UPDATE memory_jobs SET claim_expires_at=? WHERE id=?").run(expired,review.id);
  const snapshot=()=>db!.prepare("SELECT * FROM memory_jobs WHERE id=?").get(review.id);
  const saved=snapshot();
  const expiredDetail=cli(["memory-job-get",...flags,"--job-id",String(review.id)]).data;
  assert(!obj(expiredDetail).includes(old)); await rpc(on,"memory_jobs",scope);
  assert.deepEqual(snapshot(),saved,"reads cannot release or renew an expired claim");
  const newLease=(await rpc(on,"memory_job_update",{...rq,expected_version:lease.data.job.version})).data;
  assert(newLease.claim_token!==old);
  const submission={...rq,action:"submit",expected_version:newLease.job.version,proposal:{kind:"fact",summary:"Reported only",evidence_event_ids:[review.source_event_id]}};
  await rpc(on,"memory_job_update",{...submission,claim_token:old},true);
  const submitted=await rpc(on,"memory_job_update",{...submission,claim_token:newLease.claim_token});
  assert(!obj(submitted).includes(newLease.claim_token)); assert.match(submitted.guidance,/unapproved/);
  assert.deepEqual(counts(),before);
  console.log("PASS expired claim read purity, explicit reclaim, old proof rejected, no promotion or unrelated writes");
} finally {
  try { for(const c of clients) await c.close(); }
  finally { db?.close(); rmSync(dir,{recursive:true,force:true}); }
}
