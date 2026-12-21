import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir=mkdtempSync(join(tmpdir(),"autonomy-recovery-"));
const before=process.env.AGENT_BUS_DIR;
process.env.AGENT_BUS_DIR=dir;
// Both contenders load the same fixture before either issues the operator write.
async function race(input:object) {
  const source=`
    import { autonomy } from "${new URL("../src/bus.ts",import.meta.url).href}";
    import { getDb, closeDb } from "${new URL("../src/db.ts",import.meta.url).href}";
    getDb();
    process.once("message", input => {
      try { autonomy(input,"operator"); }
      catch(e) { if(e.code!=="TASK_NOT_CLAIMABLE")throw e; process.exitCode=2; }
      finally { closeDb(); process.disconnect(); }
    });
    process.send("ready");`;
  const writers=[0,1].map(()=>spawn(process.execPath,["--import","tsx","--input-type=module","-e",source],
    {env:{...process.env,AGENT_BUS_DIR:dir},stdio:["ignore","ignore","inherit","ipc"],timeout:15000}));
  const exits=writers.map(w=>once(w,"exit"));
  await Promise.all(writers.map((w,i)=>Promise.race([once(w,"message"),exits[i]!.then(()=>{throw Error("Early exit");})])));
  for(const w of writers)w.send(input);
  return (await Promise.all(exits)).map(([code])=>code).sort();
}
const {closeDb,getDb}=await import("../src/db.js");
try {
  const {register,createTask,assignTask,autonomy,getTask,acknowledgeTask,getQuestion,reserveEdits,writeLocalQuestion}=
    await import("../src/bus.js");
  const scope={project:"editor",team:"qa"}, area="web", db=getDb();
  const owner=(input:object)=>autonomy({...scope,...input},"operator");
  const attention=(id:number)=>owner({action:"overview"}).attention.find(t=>t.task_id===id);
  const past=Date.now()-31*60_000;
  for(const name of ["lead","old","fresh","busy","wrong-area","wrong-team"])
    register({...scope,name,team:name==="wrong-team"?"other":scope.team,area:name==="wrong-area"?"app":area,
      status:name==="busy"?"working":"idle",capabilities:name==="lead"?[]:["test"]});
  function claimed(paths:string[]=[]){
    const task=createTask({...scope,area,requested_by:"lead",title:"Check",required_capability:"test",
      edit_scope:paths,allow_conflicts:true,ack_required:true});
    assignTask({task_id:task.id,to_agent:"old",allow_conflicts:true});
    acknowledgeTask({agent:"old",task_id:task.id,response:"claimed"});
    db.prepare("UPDATE tasks SET updated_at=?,claimed_at=?,acknowledged_at=? WHERE id=?").run(past,past,past,task.id);
    db.prepare("UPDATE agents SET last_seen=? WHERE name='old'").run(past);
    return task.id;
  }
  const task_id=claimed();
  const recover={action:"recover",task_id,expected_owner:"old",expected_updated_at:past,agent:"fresh"};
  assert.equal(attention(task_id)?.agent,"fresh");
  assert.throws(()=>autonomy({...scope,...recover}));
  assert.throws(()=>owner(recover));
  owner({action:"policy",level:2});
  for(const change of [{team:"other"},{project:"elsewhere"},{expected_owner:"lead"},
    {expected_updated_at:past-1},{agent:"wrong-area"},{agent:"busy"},{agent:"lead"}])
    assert.throws(()=>owner({...recover,...change}));
  db.prepare("UPDATE agents SET last_seen=? WHERE name='old'").run(Date.now());
  assert.throws(()=>owner(recover));
  db.prepare("UPDATE agents SET last_seen=? WHERE name='old'").run(past);
  db.prepare("UPDATE agents SET paused=1 WHERE name='fresh'").run();
  assert.equal(attention(task_id)?.agent,null);
  assert.throws(()=>owner(recover));
  db.prepare("UPDATE agents SET paused=0 WHERE name='fresh'").run();
  db.prepare("UPDATE tasks SET state='working',updated_at=? WHERE id=?").run(Date.now(),task_id);
  assert.equal(attention(task_id),undefined);
  db.prepare("UPDATE tasks SET updated_at=? WHERE id=?").run(past,task_id);
  assert.deepEqual(await race({...scope,...recover}),[0,2]);
  assert.throws(()=>owner(recover));
  const result=getTask(task_id);
  assert.equal(result.claimed_by,"fresh");
  assert.equal(result.acknowledged_at,null);
  assert.equal(result.acknowledged_by,null);
  assert.equal(result.state,"claimed");
  assert.deepEqual(db.prepare("SELECT to_agent FROM messages WHERE thread_id=? ORDER BY id DESC LIMIT 2")
    .pluck().all(result.thread_id),["fresh","old"]);
  assert.equal(db.prepare("SELECT count(*) FROM task_events WHERE task_id=? AND json_extract(metadata,'$.action')='recover'")
    .pluck().get(task_id),1);
  const first=claimed(["src/"]), second=claimed(["src/test.ts"]);
  assert.equal(attention(first)?.kind,"conflict");
  assert.equal(attention(second)?.kind,"conflict");
  assert.throws(()=>owner({...recover,task_id:first}));
  const blocked=claimed();
  db.prepare("UPDATE tasks SET state='blocked',blocked_reason='waiting' WHERE id=?").run(blocked);
  assert.equal(attention(blocked)?.kind,"blocked");
  const escalate={action:"escalate",task_id:blocked,expected_updated_at:past};
  assert.throws(()=>autonomy({...scope,...escalate}));
  owner({action:"policy",level:0});
  assert.throws(()=>owner(escalate));
  owner({action:"policy",level:1});
  assert.throws(()=>owner({...escalate,expected_updated_at:past-1}));
  assert.deepEqual(await race({...scope,...escalate}),[0,0]);
  owner(escalate);
  const question_id=attention(blocked)?.question_id;
  assert.ok(question_id);
  assert.equal(getQuestion({...scope,area,question_id}).question.task_id,blocked);
  assert.equal(db.prepare("SELECT count(*) FROM owner_questions WHERE task_id=?").pluck().get(blocked),1);
  assert.equal(db.prepare("SELECT count(*) FROM task_events WHERE task_id=? AND json_extract(metadata,'$.action')='escalate'")
    .pluck().get(blocked),1);
  owner({action:"policy",level:2});
  const guarded=claimed();
  assert.equal(attention(guarded)?.agent,null); // fresh is already occupied
  register({...scope,area,name:"spare",capabilities:["test"],status:"idle"});
  assert.equal(attention(guarded)?.agent,"spare");
  reserveEdits({...scope,repo_id:"repo",task_id:guarded,by_agent:"old",request_id:crypto.randomUUID(),
    paths:["file.ts"],ttl_seconds:600});
  db.prepare("UPDATE agents SET last_seen=? WHERE name='old'").run(past);
  assert.equal(attention(guarded)?.agent,null);
  assert.throws(()=>owner({...recover,task_id:guarded,agent:"spare"}));
  assert.throws(()=>owner({...recover,task_id:blocked,agent:"spare"}));
  const pending=createTask({...scope,area,requested_by:"lead",title:"Reserved"});
  assignTask({task_id:pending.id,to_agent:"pending",allow_pending_agent:true});
  db.prepare("UPDATE tasks SET updated_at=? WHERE id=?").run(past,pending.id);
  assert.throws(()=>owner({...recover,task_id:pending.id,expected_owner:"pending",agent:"spare"}));
  const waiting=claimed();
  writeLocalQuestion({...scope,area,action:"open",task_id:waiting,key:"hold",question:"Proceed?",
    decision_maker:"Owner",blocking_task_ids:[waiting]});
  assert.equal(attention(waiting)?.kind,"blocked");
  assert.throws(()=>owner({...recover,task_id:waiting,agent:"spare"}));
  console.log("PASS autonomy recovery, scope, stale writes, edit conflicts, guards and owner escalation");
} finally {
  closeDb();
  if(before===undefined)delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR=before;
  rmSync(dir,{recursive:true,force:true});
}
