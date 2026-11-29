import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assignTask, changeWorkAttempt, claimTask, claimBestTask, createTask, listWorkAttempts,
  recordTaskEvent, register, removeAgent, reserveEdits, updateEditReservation } from "../src/bus.js";
import { EditReservationRef, editReservationRefJson } from "../src/core/edit-reservations.js";
import { WorkAttemptUpdate, workAttemptUpdateJson } from "../src/core/work-attempt.js";
import { closeDb, getDb } from "../src/db.js";
import { BusError } from "../src/util/errors.js";

const scope={project:"guard",team:"core",area:"edit"},actor={agent:"worker",session_id:"session"};
const deny=(f:()=>unknown,code:string)=>assert.throws(f,(e:unknown)=>e instanceof BusError && e.code===code);
async function suite() {
  const dir=mkdtempSync(join(tmpdir(),"task-edit-guard-")),prev=process.env.AGENT_BUS_DIR,real=Date.now;
  process.env.AGENT_BUS_DIR=dir;let at=real();Date.now=()=>at;
  try {
    for(const name of ["owner","worker","other"]) register({...scope,name,session_id:name==="worker"?actor.session_id:name+"-session"});
    const task=(paths:string[],extra:object={})=>createTask({...scope,requested_by:"owner",title:"Guard "+randomUUID(),edit_scope:paths,allow_conflicts:true,...extra});
    const key=(id:number)=>({...scope,task_id:id});
    const reserve=(id:number,paths:string[],extra:object={})=>reserveEdits({
      project:scope.project,team:scope.team,repo_id:"repo",by_agent:actor.agent,task_id:id,paths,request_id:randomUUID(),...extra}).reservation;
    const ref=(r:ReturnType<typeof reserve>)=>({repo_id:r.repo_id,reservation_id:r.id,expected_version:r.version});
    const claim=(id:number,edit_reservation?:EditReservationRef)=>claimTask({agent:actor.agent,task_id:id,edit_reservation,allow_conflicts:true});
    const start=(id:number,extra:object={})=>changeWorkAttempt({...key(id),...actor,action:"start",...extra});
    const credentials=(s:ReturnType<typeof start>)=>{
      assert(s.attempt && s.lease_token);return {attempt_id:s.attempt.id,lease_token:s.lease_token};
    };
    const finish=(id:number,s:ReturnType<typeof start>)=>changeWorkAttempt({
      ...key(id),...actor,...credentials(s),action:"finish",outcome:"succeeded",summary:"Reported complete"});
    const renew=(id:number,s:ReturnType<typeof start>,lease_s=900)=>changeWorkAttempt({
      ...key(id),...actor,...credentials(s),action:"renew",lease_s});
    const reserveUpdate=(r:ReturnType<typeof reserve>,action:"renew"|"release",extra:object={})=>updateEditReservation({
      project:scope.project,team:scope.team,repo_id:r.repo_id,by_agent:r.by_agent,reservation_id:r.id,expected_version:r.version,action,...extra}).reservation;
    const count=()=>getDb().prepare("SELECT count(*) FROM task_edit_bindings").pluck().get();
    const state=()=>JSON.stringify(["tasks","task_edit_bindings","execution_attempts","execution_work_events","agents","messages"].map(t=>
      getDb().prepare("SELECT * FROM "+t+" ORDER BY rowid").all()));

    const legacy=task(["legacy/*.ts"]);
    assert(!("edit_guard" in claim(legacy.id)));assert(!("edit_guard" in listWorkAttempts(key(legacy.id))));
    const ls=start(legacy.id);assert(!ls.edit_guard && !ls.attempt!.edit_reservation);finish(legacy.id,ls);
    register({...scope,name:"retired-requester"});
    const orphan=task(["orphan/file"],{requested_by:"retired-requester"});
    const orphanLegacy=task(["orphan-legacy/*.ts"],{requested_by:"retired-requester"});
    const orphanReservation=reserve(orphan.id,["orphan/"]);
    removeAgent({name:"retired-requester"});
    const orphanClaim=claim(orphan.id,ref(orphanReservation));
    assert.equal(orphanClaim.state,"claimed");assert.equal(orphanClaim.edit_guard!.status,"active");
    assert.equal(claim(orphanLegacy.id).state,"claimed");
    closeDb();
    const orphanPage=listWorkAttempts(key(orphan.id));
    assert.equal(orphanPage.edit_guard!.binding!.reservation_id,orphanReservation.id);
    assert.equal(orphanPage.work_events.filter(e=>e.kind==="assigned").length,1);
    assert.equal(orphanPage.pending_event_count,1);
    assert.equal(getDb().prepare("SELECT claimed_by FROM tasks WHERE id=?").pluck().get(orphan.id),actor.agent);
    assert.equal(getDb().prepare("SELECT count(*) FROM messages WHERE to_agent=?").pluck().get("retired-requester"),0);
    const orphanAttempt=start(orphan.id);finish(orphan.id,orphanAttempt);
    assert.equal(editReservationRefJson.additionalProperties,false);
    assert.deepEqual(workAttemptUpdateJson.properties.edit_reservation,editReservationRefJson);
    for(const bad of [null,{}, {repo_id:"*",reservation_id:1,expected_version:1},
      {repo_id:"repo",reservation_id:1,expected_version:1,unknown:true}]) assert(!EditReservationRef.safeParse(bad).success);
    assert(!WorkAttemptUpdate.safeParse({...key(legacy.id),...actor,action:"renew",...credentials(ls),edit_reservation:{repo_id:"repo",reservation_id:1,expected_version:1}}).success);

    const t=task(["src/guard/a.ts","src/guard/sub/"]),r=reserve(t.id,["src/guard/","extra/"],{ttl_seconds:120});
    const claimed=claim(t.id,ref(r));assert.equal(claimed.edit_guard!.status,"active");
    assert.deepEqual(claimed.edit_guard!.binding!.paths,t.edit_scope);
    assert.equal(listWorkAttempts(key(t.id)).attempts.length,0);
    assert.deepEqual(listWorkAttempts(key(t.id)).edit_guard,claimed.edit_guard);
    closeDb();assert.equal(listWorkAttempts(key(t.id)).edit_guard!.binding!.reservation_id,r.id);
    at+=1000;
    const r2=reserveUpdate(r,"renew",{ttl_seconds:180});
    deny(()=>start(t.id,{edit_reservation:ref(r)}),"EDIT_GUARD_STALE");
    const s=start(t.id,{lease_s:900}),pin=s.attempt!.edit_reservation!;
    assert.equal(pin.accepted_version,1);assert.equal(s.attempt!.lease_until,r2.expires_at);
    assert.deepEqual(pin,claimed.edit_guard!.binding);assert.equal(pin.bound_by,actor.agent);
    for(let reopen=0;reopen<2;reopen++) {
      closeDb();
      const beforePin=listWorkAttempts(key(t.id)).attempts[0]!.edit_reservation;
      assert.throws(()=>getDb().prepare("UPDATE execution_attempts SET edit_reservation=NULL WHERE id=?").run(s.attempt!.id),/immutable/);
      assert.throws(()=>getDb().prepare("UPDATE execution_attempts SET edit_reservation=? WHERE id=?")
        .run(JSON.stringify({...pin,reservation_id:999}),s.attempt!.id),/immutable/);
      assert.throws(()=>getDb().prepare("UPDATE execution_attempts SET edit_guard_epoch=999 WHERE id=?").run(s.attempt!.id),/immutable/);
      assert.deepEqual(listWorkAttempts(key(t.id)).attempts[0]!.edit_reservation,beforePin);
    }
    const r3=reserveUpdate(r2,"renew",{ttl_seconds:60});
    assert.equal(renew(t.id,s).attempt!.lease_until,r3.expires_at);
    const r4=reserveUpdate(r3,"renew",{ttl_seconds:3600});
    assert.equal(listWorkAttempts(key(t.id)).attempts[0]!.lease_until,r3.expires_at);
    assert.equal(renew(t.id,s).attempt!.lease_until,at+900000);
    reserveUpdate(r4,"release");
    deny(()=>claim(t.id,ref(r)),"TASK_NOT_CLAIMABLE");
    deny(()=>claim(t.id),"TASK_NOT_CLAIMABLE");
    deny(()=>renew(t.id,s),"EDIT_GUARD_UNAVAILABLE");
    assert.equal(finish(t.id,s).attempt!.state,"succeeded");
    assert.equal(listWorkAttempts(key(t.id)).edit_guard!.status,"released");
    recordTaskEvent({task_id:t.id,by_agent:"owner",message:"next batch"});
    deny(()=>start(t.id),"EDIT_GUARD_UNAVAILABLE");
    const fresh=reserve(t.id,["src/guard/"]);
    const next=start(t.id,{edit_reservation:ref(fresh)});
    assert.equal(next.attempt!.edit_reservation!.reservation_id,fresh.id);
    assert.deepEqual(listWorkAttempts(key(t.id)).attempts.find(a=>a.id===s.attempt!.id)!.edit_reservation,pin);
    finish(t.id,next);

    const badTask=task(["bad/*.ts"]),badRes=reserve(badTask.id,["bad/"]);
    const n=count();
    deny(()=>claim(badTask.id,ref(badRes)),"EDIT_GUARD_INVALID");assert.equal(count(),n);
    for(const [paths,mode] of [[[],"edit_files"],[["valid"],"test_only"],[["a//b"],"edit_files"]] as const) {
      const bt=task([...paths],{mode}),br=reserve(bt.id,["bt/"+bt.id]);
      deny(()=>claim(bt.id,ref(br)),"EDIT_GUARD_INVALID");
    }
    const edge=task(["prefix2/file"]),er=reserve(edge.id,["prefix/"]);
    deny(()=>claim(edge.id,ref(er)),"EDIT_GUARD_INVALID");
    const wrong=task(["wrong/file"]),wr=reserve(wrong.id,["wrong/"],{by_agent:"other"});
    deny(()=>claim(wrong.id,ref(wr)),"EDIT_GUARD_UNAVAILABLE");
    deny(()=>claim(wrong.id,{...ref(wr),reservation_id:999999}),"EDIT_GUARD_UNAVAILABLE");
    deny(()=>claim(wrong.id,ref(fresh)),"EDIT_GUARD_UNAVAILABLE");

    const drift=task(["drift/file"]),dr=reserve(drift.id,["drift/"]);
    claim(drift.id,ref(dr));
    getDb().prepare("UPDATE tasks SET edit_scope=? WHERE id=?").run(JSON.stringify(["drift/expanded"]),drift.id);
    assert.equal(listWorkAttempts(key(drift.id)).edit_guard!.status,"stale");
    deny(()=>start(drift.id),"EDIT_GUARD_STALE");
    const refresh=start(drift.id,{edit_reservation:ref(dr)});
    assert.deepEqual(refresh.attempt!.edit_reservation!.paths,["drift/expanded"]);
    finish(drift.id,refresh);
    getDb().prepare("UPDATE tasks SET team=? WHERE id=?").run("elsewhere",drift.id);
    const moved=listWorkAttempts({...key(drift.id),team:"elsewhere"});
    assert.equal(moved.edit_guard!.status,"stale");assert.equal(moved.edit_guard!.binding,null);
    assert.equal(moved.edit_guard!.expires_at,null);assert.deepEqual(moved.edit_guard!.conflicts,[]);
    assert.deepEqual(moved.attempts,[]);

    const holder=task(["holder/file"]),hr=reserve(holder.id,["holder/"]);
    claim(holder.id,ref(hr));
    getDb().prepare("UPDATE tasks SET claimed_by=? WHERE id=?").run("other",holder.id);
    assert.equal(listWorkAttempts(key(holder.id)).edit_guard!.binding,null);
    deny(()=>changeWorkAttempt({...key(holder.id),agent:"other",session_id:"other-session",action:"start"}),"EDIT_GUARD_STALE");
    const owned=reserve(holder.id,["holder/"],{by_agent:"other",allow_conflicts:true});
    const os=changeWorkAttempt({...key(holder.id),agent:"other",session_id:"other-session",action:"start",edit_reservation:ref(owned)});
    assert.equal(os.attempt!.edit_reservation!.bound_by,"other");

    const timed=task(["timed/file"]),tr=reserve(timed.id,["timed/"],{ttl_seconds:60});
    claim(timed.id,ref(tr));const ts=start(timed.id,{lease_s:900});at=tr.expires_at;
    assert.equal(listWorkAttempts(key(timed.id)).edit_guard!.status,"expired");
    deny(()=>renew(timed.id,ts),"ATTEMPT_STALE");
    deny(()=>finish(timed.id,ts),"ATTEMPT_STALE");
    assert.equal(changeWorkAttempt({...key(timed.id),...actor,attempt_id:ts.attempt!.id,action:"reconcile",outcome:"retry",summary:"Inspected"}).attempt!.state,"retried");
    deny(()=>start(timed.id),"EDIT_GUARD_UNAVAILABLE");
    const replacement=reserve(timed.id,["timed/"]);
    const replaced=start(timed.id,{edit_reservation:ref(replacement)});
    // A newer task binding must never replace the citation used by renewal.
    getDb().prepare("UPDATE task_edit_bindings SET reservation_id=? WHERE task_id=?").run(tr.id,timed.id);
    assert.equal(renew(timed.id,replaced).attempt!.edit_reservation!.reservation_id,replacement.id);
    finish(timed.id,replaced);

    const collisions=task(["collisions/file"]),cr=reserve(collisions.id,["collisions/"]);
    claim(collisions.id,ref(cr));
    reserveEdits({project:scope.project,team:"hidden",repo_id:"repo",by_agent:"other",request_id:randomUUID(),paths:["collisions/file","private"],allow_conflicts:true});
    assert.deepEqual(listWorkAttempts(key(collisions.id)).edit_guard!.conflicts,[{cross_team:true,paths:["collisions/file"]}]);
    deny(()=>start(collisions.id),"EDIT_RESERVATION_CONFLICT");
    const over=reserve(collisions.id,["collisions/"],{allow_conflicts:true});
    const overrides=start(collisions.id,{edit_reservation:ref(over)});
    assert.equal(overrides.edit_guard!.status,"override");
    assert(overrides.edit_guard!.conflicts.some(c=>"cross_team" in c));
    finish(collisions.id,overrides);

    const assigned=task(["assigned/file"]),ar=reserve(assigned.id,["assigned/"]);
    assignTask({task_id:assigned.id,to_agent:actor.agent,allow_conflicts:true});
    const assignedStart=start(assigned.id,{edit_reservation:ref(ar)});
    assert(assignedStart.edit_guard);finish(assigned.id,assignedStart);
    const alternate=reserve(assigned.id,["assigned/"],{repo_id:"different"});
    recordTaskEvent({task_id:assigned.id,by_agent:"owner",message:"next"});
    deny(()=>start(assigned.id,{edit_reservation:ref(alternate)}),"EDIT_GUARD_STALE");

    const roll=task(["roll/file"]),rr=reserve(roll.id,["roll/"]);
    getDb().exec("CREATE TEMP TRIGGER abort_bound_claim AFTER UPDATE OF claimed_by ON tasks BEGIN SELECT RAISE(ABORT,'claim rollback'); END");
    const before=state();assert.throws(()=>claim(roll.id,ref(rr)),/claim rollback/);assert.equal(state(),before);
    getDb().exec("DROP TRIGGER temp.abort_bound_claim");
    getDb().exec("CREATE TEMP TRIGGER abort_binding AFTER INSERT ON task_edit_bindings BEGIN SELECT RAISE(ABORT,'binding rollback'); END");
    const beforeBinding=state();assert.throws(()=>claim(roll.id,ref(rr)),/binding rollback/);assert.equal(state(),beforeBinding);
    getDb().exec("DROP TRIGGER temp.abort_binding");
    assignTask({task_id:roll.id,to_agent:actor.agent,allow_conflicts:true});
    getDb().exec("CREATE TEMP TRIGGER abort_bound_start AFTER INSERT ON execution_attempts BEGIN SELECT RAISE(ABORT,'start rollback'); END");
    const beforeStart=state();assert.throws(()=>start(roll.id,{edit_reservation:ref(rr)}),/start rollback/);assert.equal(state(),beforeStart);
    getDb().exec("DROP TRIGGER temp.abort_bound_start");
    assert(start(roll.id,{edit_reservation:ref(rr)}).attempt!.edit_reservation);

    const bestScope={project:"best",team:"core",area:"edit"};
    register({...bestScope,name:"best-owner"});register({...bestScope,name:"best-worker",session_id:"best-session"});
    const best=createTask({...bestScope,requested_by:"best-owner",title:"Only candidate",edit_scope:["best/file"]});
    const br=reserveEdits({project:"best",team:"core",repo_id:"repo",by_agent:"best-worker",task_id:best.id,paths:["best/"],request_id:randomUUID()}).reservation;
    claimTask({agent:"best-worker",task_id:best.id,edit_reservation:ref(br)});
    getDb().prepare("UPDATE tasks SET state='open',claimed_by=NULL WHERE id=?").run(best.id);
    updateEditReservation({project:"best",team:"core",repo_id:"repo",by_agent:"best-worker",reservation_id:br.id,expected_version:1,action:"release"});
    deny(()=>claimBestTask({agent:"best-worker"}),"EDIT_GUARD_STALE");

    for(const [field,away,back] of [
      ["project","elsewhere",scope.project],["team","elsewhere",scope.team],["area","elsewhere",scope.area],
      ["claimed_by","other",actor.agent],["mode","investigate_only","edit_files"],
    ] as const) {
      const aba=task(["aba/"+field]),reservation=reserve(aba.id,aba.edit_scope);
      claim(aba.id,ref(reservation));
      for(const value of [away,back]) getDb().prepare("UPDATE tasks SET "+field+"=? WHERE id=?").run(value,aba.id);
      closeDb();
      const staleGuard=listWorkAttempts(key(aba.id)).edit_guard!;
      assert.equal(staleGuard.status,"stale",field);assert.equal(staleGuard.binding,null,field);
      deny(()=>start(aba.id),"EDIT_GUARD_STALE");
      const refreshed=start(aba.id,{edit_reservation:ref(reservation)});
      assert.equal(refreshed.edit_guard!.status,"active");finish(aba.id,refreshed);
    }
    const pathAba=task(["path-aba/a","path-aba/b"]),pathReservation=reserve(pathAba.id,["path-aba/"]);
    claim(pathAba.id,ref(pathReservation));const pathAttempt=start(pathAba.id);
    getDb().prepare("UPDATE tasks SET edit_scope=? WHERE id=?").run(JSON.stringify([...pathAba.edit_scope].reverse()),pathAba.id);
    assert.equal(renew(pathAba.id,pathAttempt).edit_guard!.status,"active","Reordering the canonical set is not a change");
    for(const paths of [["path-aba/other"],pathAba.edit_scope])
      getDb().prepare("UPDATE tasks SET edit_scope=? WHERE id=?").run(JSON.stringify(paths),pathAba.id);
    closeDb();deny(()=>renew(pathAba.id,pathAttempt),"EDIT_GUARD_STALE");
    // Even a refreshed task's validity flag must not reset an older attempt's generation.
    getDb().prepare("UPDATE task_edit_bindings SET invalidated=0 WHERE task_id=?").run(pathAba.id);
    deny(()=>renew(pathAba.id,pathAttempt),"EDIT_GUARD_STALE");
    getDb().prepare("UPDATE task_edit_bindings SET invalidated=1 WHERE task_id=?").run(pathAba.id);
    assert.equal(finish(pathAba.id,pathAttempt).attempt!.state,"succeeded");
    recordTaskEvent({task_id:pathAba.id,by_agent:"owner",message:"post ABA"});
    deny(()=>start(pathAba.id),"EDIT_GUARD_STALE");
    const pathFresh=start(pathAba.id,{edit_reservation:ref(pathReservation)});
    assert.equal(pathFresh.edit_guard!.status,"active");
    assert.equal(listWorkAttempts(key(pathAba.id)).attempts.find(a=>a.id===pathAttempt.attempt!.id)!.edit_reservation!.bound_at,
      pathAttempt.attempt!.edit_reservation!.bound_at);
    finish(pathAba.id,pathFresh);
    const reclaim=task(["reclaim/file"]),reclaimReservation=reserve(reclaim.id,reclaim.edit_scope);
    claim(reclaim.id,ref(reclaimReservation));
    getDb().prepare("UPDATE tasks SET state='open',claimed_by=NULL WHERE id=?").run(reclaim.id);
    deny(()=>claim(reclaim.id),"EDIT_GUARD_STALE");
    assert.equal(claim(reclaim.id,ref(reclaimReservation)).edit_guard!.status,"active");

    Date.now=real;
    const rt=task(["race/file"]),reservations=["worker","other"].map(by_agent=>reserve(rt.id,["race/"],{by_agent,allow_conflicts:true}));
    const children=reservations.map(()=>fork(fileURLToPath(import.meta.url),["--claim"],{
      execArgv:["--import",import.meta.resolve("tsx")],env:{...process.env,AGENT_BUS_DIR:dir},stdio:["ignore","ignore","inherit","ipc"]}));
    try {
      const signal=AbortSignal.timeout(15000),exits=children.map(c=>once(c,"exit",{signal}));
      await Promise.all(children.map(c=>once(c,"message",{signal})));
      const replies=children.map(c=>once(c,"message",{signal}));
      children.forEach((c,i)=>c.send({task_id:rt.id,agent:reservations[i]!.by_agent,edit_reservation:ref(reservations[i]!),allow_conflicts:true}));
      const results=(await Promise.all(replies)).map(([r])=>r).sort();
      assert.deepEqual(results,["TASK_NOT_CLAIMABLE","ok"]);
      assert((await Promise.all(exits)).every(([code])=>code===0));
    } finally {for(const c of children)if(c.exitCode===null)c.kill();}
    const row=getDb().prepare("SELECT holder FROM task_edit_bindings WHERE task_id=?").get(rt.id) as {holder:string};
    assert.equal(row.holder,(getDb().prepare("SELECT claimed_by FROM tasks WHERE id=?").get(rt.id) as {claimed_by:string}).claimed_by);
    console.log("PASS task edit guards: legacy omission, atomic claim/start, scoped projections, pinned renewal/caps, expiry/release, conflicts, refresh, rollback and competing claims");
  } finally {closeDb();Date.now=real;if(prev===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=prev;rmSync(dir,{recursive:true,force:true});}
}
if(process.argv[2]==="--claim") {
  assert(process.send && process.env.AGENT_BUS_DIR);
  try {
    getDb();const input=once(process,"message");process.send("ready");const [args]=await input;
    try {claimTask(args as Parameters<typeof claimTask>[0]);process.send("ok");}
    catch(e){if(!(e instanceof BusError))throw e;process.send(e.code);}
  } finally {closeDb();process.disconnect();}
} else await suite();
