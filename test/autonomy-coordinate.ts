import assert from "node:assert/strict";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir=process.env.AGENT_BUS_DIR=mkdtempSync(join(tmpdir(),"coordinate-"));
const { registerAutonomy }=await import("../src/cli/autonomy.js");
const { autonomy, createTask, getTask, register }=await import("../src/bus.js");
const { closeDb }=await import("../src/db.js");
const file=join(dir,"batch.json");
async function run(input:unknown,...flags:string[]) {
  writeFileSync(file,typeof input==="string"?input:JSON.stringify(input));
  const cli=new Command();
  registerAutonomy(cli);
  let output="";
  const log=console.log;
  try {
    console.log=(text:string)=>{output=text;};
    await cli.parseAsync(["autonomy-coordinate","--file",file,...flags],{from:"user"});
    return JSON.parse(output);
  } finally {console.log=log;}
}
try {
  const scope={project:"web",team:"qa"};
  register({...scope,name:"lead",status:"idle"});
  register({...scope,name:"worker",capabilities:["mobile"],status:"idle"});
  register({...scope,project:"elsewhere",name:"other",capabilities:["mobile","linux"],status:"idle"});
  const open=(required_capability:string)=>createTask({...scope,requested_by:"lead",title:"Verify "+required_capability,
    required_capability,state:"open"}).id;
  const mobile=open("mobile"),linux=open("linux");
  const batch={...scope,coordinator:"lead",task_ids:[mobile,linux,mobile]};
  await assert.rejects(run('{"private":"example-secret"oops}'),{message:"Invalid JSON input."});
  await assert.rejects(run(batch),/Select this coordinator/);
  const policy={...scope,action:"policy",coordinator:"lead"};
  autonomy({...policy,level:1},"operator");
  const preview=await run(batch);
  assert.equal(preview.dry_run,true);
  assert.deepEqual(preview.routes.map((r:{agent:string})=>r.agent),["worker"]);
  assert.deepEqual(preview.skipped,[linux]);
  await assert.rejects(run(batch,"--apply"),/level 2/);
  assert.equal(getTask(mobile).claimed_by,null);
  autonomy({...policy,level:2},"operator");
  await assert.rejects(run({...batch,task_ids:Array(21).fill(mobile)},"--apply"));
  assert.deepEqual((await run(batch,"--apply")).applied,[mobile]);
  assert.equal(getTask(mobile).claimed_by,"worker");
  assert.equal(getTask(linux).claimed_by,null);
  assert.deepEqual((await run(batch,"--apply")).applied,[]);
  const second=open("mobile");
  assert.deepEqual((await run({...batch,task_ids:[second]},"--apply")).applied,[second]);
  for(let i=0;i<500;i++)createTask({...scope,requested_by:"lead",title:"Backlog "+i,state:"backlog",priority:1});
  const next=createTask({...scope,requested_by:"lead",title:"High priority",state:"open",priority:2,required_capability:"mobile"});
  const large=autonomy({...scope,action:"overview"},"operator");
  assert.equal(large.tasks.length,500);
  assert.equal(large.tasks[0]?.id,next.id);
  assert(!large.routes.some(r=>r.task_id===next.id));
  console.log("Coordinator CLI: preview, scope, capability, approval, retry and redaction passed");
} finally {
  closeDb();
  rmSync(dir,{recursive:true,force:true});
}
