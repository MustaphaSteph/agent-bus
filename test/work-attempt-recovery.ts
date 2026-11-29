import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assignTask, createTask, recordTaskEvent, register, send } from "../src/bus.js";
import { getDb, closeDb } from "../src/db.js";
import { readWorkAttempts, updateWorkAttempt, WorkAttemptError } from "../src/core/work-attempt.js";

const dir=mkdtempSync(join(tmpdir(),"work-recovery-"));
process.env.AGENT_BUS_DIR=dir;
try {
  const db=getDb(), project="demo", team="red";
  const plan=db.prepare("EXPLAIN QUERY PLAN UPDATE execution_work_events SET state='handled' WHERE attempt_id=? AND state='claimed'").all(1);
  assert.match(JSON.stringify(plan),/SEARCH .*ix_execution_claimed_batch/);
  register({name:"pm",project,team});
  register({name:"builder",session_id:"private-session-red",project,team});
  register({name:"second",session_id:"blue-session",project,team:"blue"});
  const task_id=createTask({title:"Review",requested_by:"pm",project,team}).id;
  assignTask({task_id,to_agent:"builder"});
  const a={project,team,task_id,agent:"builder",session_id:"private-session-red"};
  const b={project,team:"blue",task_id,agent:"second",session_id:"blue-session"};
  const read=(q:string,args:(string|number|null)[])=>db.prepare(q).all(...args) as Record<string,unknown>[];
  const run=(q:string,args:(string|number|null)[])=>db.prepare(q).run(...args);
  let clock=Date.now();
  const update=(args:Record<string,unknown>)=>db.transaction(()=>updateWorkAttempt(args,read,run,clock,randomUUID,
    s=>createHash("sha256").update(s).digest("hex"))).immediate();
  const start=(who:typeof a)=>{
    const result=update({...who,action:"start",lease_s:1,plan_revision:7});
    assert(result.attempt && result.lease_token);
    return {attempt_id:result.attempt.id,lease_token:result.lease_token,ids:result.attempt.event_ids,retry:result.attempt.retry_count};
  };
  const trace=(scope=team,more={})=>readWorkAttempts({project,team:scope,task_id,...more},read,clock);
  const error=(code:string)=>(e:unknown)=>e instanceof WorkAttemptError && e.code===code;
  const note=(i:number)=>recordTaskEvent({task_id,by_agent:"pm",event_type:"note",message:"Synthetic feedback "+i});
  // Different sources, one batch; plain discussion and self progress do not enqueue work.
  for(let i=0;i<35;i++)note(i);
  const request=send({from:"pm",to:"builder",content:"Read attached",work:{intent:"request",action_required:true,
    summary:"Inspect",requested_action:"Read",task_id}});
  send({from:"pm",to:"builder",content:"Just mentioning the task"});
  recordTaskEvent({task_id,by_agent:"builder",event_type:"progress",message:"Routine progress"});
  assert.equal(trace().pending_event_count,37);
  assert.deepEqual(trace().work_events.filter(e=>e.kind==="message_request").map(e=>e.source_message_id),[request.id]);
  const before=trace(),rest=trace(team,{before_event_id:before.next_before_event_id});
  assert.equal(rest.next_before_event_id,null);
  assert.equal(new Set([...before.work_events,...rest.work_events].map(e=>e.id)).size,37);
  const first=start(a); assert.equal(first.ids.length,32); assert.equal(trace().pending_event_count,5);
  const complete=()=>db.prepare("UPDATE tasks SET state='completed' WHERE id=?").run(task_id);
  assert.throws(complete,/ATTEMPT_NOT_READY/);
  clock+=1000;
  assert.throws(()=>update({...a,action:"start"}),error("ATTEMPT_UNCERTAIN"));
  const retry={...a,action:"reconcile",attempt_id:first.attempt_id,outcome:"retry",summary:"Disposable fixture inspected; no effects."};
  assert.deepEqual(update(retry),update(retry));
  const second=start(a); assert.equal(second.retry,1); assert.deepEqual(second.ids,first.ids);
  assert.throws(()=>update({...a,action:"finish",attempt_id:first.attempt_id,lease_token:first.lease_token,outcome:"succeeded",summary:"Late"}),error("ATTEMPT_STALE"));
  clock+=1001;update({...retry,attempt_id:second.attempt_id});const third=start(a);assert.equal(third.retry,2);
  clock+=1001;assert.throws(()=>update({...retry,attempt_id:third.attempt_id}),error("ATTEMPT_RETRY_LIMIT"));
  update({...retry,attempt_id:third.attempt_id,outcome:"blocked",summary:"Red-only failure details."});
  assert.throws(complete,/ATTEMPT_NOT_READY/);
  const fresh=start(a);assert.equal(fresh.retry,0);assert.equal(fresh.ids.length,5);
  // Simulate two scope moves before anyone checks. The barrier follows the task,
  // not the previous scope's event IDs, lease token, agent, session or summary.
  const move=db.prepare("UPDATE tasks SET team=?,claimed_by=?,updated_at=? WHERE id=?");
  move.run("green","builder",++clock,task_id);move.run("blue","second",++clock,task_id);
  const moved=trace("blue");assert(moved.scope_gate_event_id);assert.equal(moved.attempts.length,0);
  assert.throws(complete,/ATTEMPT_NOT_READY/);
  assert(!/private-session-red|Red-only|builder/.test(JSON.stringify(moved)));
  assert.throws(()=>trace("green"),error("TASK_NOT_FOUND"));
  assert.throws(()=>update({...a,action:"renew",attempt_id:fresh.attempt_id,lease_token:fresh.lease_token}),error("TASK_NOT_FOUND"));
  assert.throws(()=>start(b),error("ATTEMPT_UNCERTAIN"));
  const verify={...b,action:"reconcile",scope_event_id:moved.scope_gate_event_id,outcome:"retry",summary:"Checked external outcome before retry."};
  assert.deepEqual(update(verify),update(verify));
  assert.equal(trace("blue").work_events.find(e=>e.id===moved.scope_gate_event_id)?.resolution_summary,verify.summary);
  assert.throws(()=>update({...verify,summary:"Replacement report"}),error("ATTEMPT_NOT_UNCERTAIN"));
  const blue=start(b);assert.equal(blue.ids.length,1);assert(!fresh.ids.includes(blue.ids[0]!));
  const renew={...b,action:"renew",attempt_id:blue.attempt_id,lease_token:blue.lease_token};
  const long=update({...renew,lease_s:900}).attempt!.lease_until;
  clock+=500;
  assert.equal(update(renew).attempt!.lease_until,long);
  assert.equal(update({...renew,lease_s:1}).attempt!.lease_until,long);
  assert.equal(db.prepare("SELECT state FROM tasks WHERE id=?").pluck().get(task_id),"claimed");
  assert.equal(db.prepare("SELECT status FROM messages WHERE id=?").pluck().get(request.id),"pending");
  update({...b,action:"finish",attempt_id:blue.attempt_id,lease_token:blue.lease_token,outcome:"succeeded",summary:"Current session reports success"});
  assert.equal(db.prepare("SELECT state FROM tasks WHERE id=?").pluck().get(task_id),"claimed");
  complete(); // Only testing the SQL fence; public task adapters enforce review separately.
  for(const transferred of [false,true]){
    const task=createTask({title:"Cancel before retry",requested_by:"pm",project,team});
    assignTask({task_id:task.id,to_agent:"builder"});
    const actor={...a,task_id:task.id}, attempt=start(actor);
    if(transferred)move.run("blue","second",++clock,task.id);
    db.prepare("UPDATE tasks SET state='canceled',updated_at=? WHERE id=?").run(++clock,task.id);
    const actorNow=transferred?{...b,task_id:task.id}:actor;
    const before=readWorkAttempts({project,team:actorNow.team,task_id:task.id},read,clock);
    const args={...actorNow,action:"reconcile",summary:"Checked the final external state.",...(transferred?{scope_event_id:before.scope_gate_event_id}:{attempt_id:attempt.attempt_id})};
    assert.throws(()=>update({...args,outcome:"retry"}),error("ATTEMPT_NOT_READY"));
    assert.deepEqual(readWorkAttempts({project,team:actorNow.team,task_id:task.id},read,clock),before);
    update({...args,outcome:"blocked"});
  }
  console.log("PASS bounded ordered event batches, independent retry budgets, lost responses, stale generation, two scope moves, content-free reconciliation, preserved task and inbox.");
} finally {closeDb();rmSync(dir,{recursive:true,force:true});}
