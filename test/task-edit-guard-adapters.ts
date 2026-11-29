import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "bus-guard-adapters-"));
const env = Object.fromEntries(Object.entries({...process.env, AGENT_BUS_DIR:dir})
  .filter((e):e is [string,string]=>typeof e[1]==="string"));
const client = new Client({name:"guard-fixture",version:"1"});
const transport = new StdioClientTransport({command:resolve("node_modules/.bin/tsx"),args:["src/mcp/server.ts"],env});
async function call(name:string,args:object) {
  const result = await client.callTool({name,arguments:args as Record<string,unknown>});
  if(result.isError)throw Error(JSON.stringify(result.content));
  return JSON.parse((result.content as {text:string}[])[0]!.text);
}
const cli=(args:string[])=>JSON.parse(execFileSync(resolve("node_modules/.bin/tsx"),["src/cli/index.ts",...args],{env,encoding:"utf8",stdio:"pipe"}));
try {
  await client.connect(transport);
  const catalog=(await client.listTools()).tools;
  for(const name of ["claim_task","work_attempt_update"]){
    const tool=catalog.find(t=>t.name===name)!;
    assert(tool.inputSchema.properties?.edit_reservation,name);
    assert.match(tool.description!,/reservation/);
  }
  const scope={project:"guard",team:"core"},actor="editor",session_id="editor-session",repo_id="repo";
  await call("register",{...scope,name:actor,session_id});
  const task=await call("create_task",{...scope,requested_by:actor,title:"Guarded task",mode:"edit_files",edit_scope:["src/file.ts"]});
  const reservation=(await call("edit_reserve",{...scope,repo_id,by_agent:actor,task_id:task.id,paths:["src/"],request_id:randomUUID(),ttl_seconds:60})).reservation;
  const ref={repo_id,reservation_id:reservation.id,expected_version:reservation.version};
  const claimed=cli(["task-claim",String(task.id),"--agent",actor,"--reservation-repo",repo_id,
    "--reservation-id",String(ref.reservation_id),"--reservation-version",String(ref.expected_version)]);
  assert.equal(claimed.state,"claimed");assert.equal(claimed.edit_guard.binding.reservation_id,reservation.id);
  const key={...scope,task_id:task.id};
  const initial=await call("work_attempts",key);assert.equal(initial.edit_guard.status,"active");
  const renewed=(await call("edit_reservation_update",{...scope,repo_id,by_agent:actor,reservation_id:reservation.id,expected_version:1,action:"renew",ttl_seconds:60})).reservation;
  const started=await call("work_attempt_update",{...key,agent:actor,session_id,action:"start",lease_s:900});
  assert.equal(started.attempt.edit_reservation.reservation_id,reservation.id);
  assert(started.attempt.lease_until<=renewed.expires_at);
  assert.equal(started.edit_guard.status,"active");
  await call("edit_reservation_update",{...scope,repo_id,by_agent:actor,reservation_id:reservation.id,expected_version:2,action:"release"});
  await assert.rejects(call("work_attempt_update",{...key,agent:actor,session_id,action:"renew",attempt_id:started.attempt.id,lease_token:started.lease_token}),/EDIT_GUARD_UNAVAILABLE/);
  await call("work_attempt_update",{...key,agent:actor,session_id,action:"finish",attempt_id:started.attempt.id,lease_token:started.lease_token,outcome:"blocked",summary:"Released reservation; no edits made"});
  await assert.rejects(call("work_attempt_update",{...key,agent:actor,session_id,action:"start"}),/EDIT_GUARD_UNAVAILABLE|ATTEMPT_NO_WORK/);

  const second=await call("create_task",{...scope,requested_by:actor,title:"Start enrollment",mode:"edit_files",edit_scope:["other.ts"]});
  await call("claim_task",{agent:actor,task_id:second.id});
  const secondRef=(await call("edit_reserve",{...scope,repo_id,by_agent:actor,task_id:second.id,paths:["other.ts"],request_id:randomUUID()})).reservation;
  const token=join(dir,"attempt-token"),base=["work-attempt-update","--project",scope.project,"--team",scope.team,"--task-id",String(second.id),"--agent",actor,"--session-id",session_id];
  assert.throws(()=>cli([...base,"--action","start","--lease-token-out",token,"--reservation-id",String(secondRef.id)]));
  assert(!existsSync(token),"invalid reservation flags must not create a token file");
  const secondStart=cli([...base,"--action","start","--lease-token-out",token,"--reservation-id",String(secondRef.id),"--reservation-repo",repo_id,"--reservation-version","1"]);
  assert.equal(secondStart.edit_guard.binding.reservation_id,secondRef.id);
  assert.equal(statSync(token).mode&0o777,0o600);assert(!JSON.stringify(secondStart).includes(readFileSync(token,"utf8").trim()));
  const done=cli([...base,"--action","finish","--attempt-id",String(secondStart.attempt.id),"--lease-token-file",token,"--outcome","succeeded","--summary","Fixture only"]);
  assert.equal(done.attempt.state,"succeeded");
  const bare=await call("create_task",{...scope,requested_by:actor,title:"Unenrolled"});
  const bareClaim=await call("claim_task",{agent:actor,task_id:bare.id});assert(!Object.hasOwn(bareClaim,"edit_guard"));
  const bareStart=await call("work_attempt_update",{...scope,task_id:bare.id,agent:actor,session_id,action:"start"});
  assert(!Object.hasOwn(bareStart,"edit_guard"));
  console.log("PASS real MCP/CLI guard discovery, atomic claim, inherited renewal version, capped attempt, explicit start, private token and legacy omission");
} finally { await client.close();await transport.close();rmSync(dir,{recursive:true,force:true}); }
