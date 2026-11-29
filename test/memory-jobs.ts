import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BusError } from "../src/util/errors.js";

const cwd=process.cwd(), previous=process.env.AGENT_BUS_DIR, flag=process.env.AGENT_BUS_MEMORY_MAINTENANCE;
const dir=mkdtempSync(join(tmpdir(),"bus-memory-jobs-"));
process.env.AGENT_BUS_DIR=dir;process.chdir(dir);
const {listMemoryJobs:list,getMemoryJob:get,updateMemoryJob:update,reviewLocalMemoryJob:disposition,createTask,assignTask,updateTask,submitReview,register,recordTaskEvent,deleteTeam}=await import("../src/bus.js");
const {getDb,closeDb}=await import("../src/db.js");
const fail=(fn:()=>unknown,code:string)=>assert.throws(fn,(e:unknown)=>e instanceof BusError && e.code===code);
const scope={project:"fixture",team:"core",area:"desk"}, actor={by_agent:"analyst",session_id:"session-A"};
const realNow=Date.now;
try {
  const db=getDb();
  const sqlCount=(table:string)=>Number(db.prepare("SELECT count(*) FROM "+table).pluck().get());
  for(const [name,session_id] of [["owner","owner-session"],["analyst",actor.session_id],["second","session-B"]] as const)
    register({...scope,name,session_id});
  const task=()=>{
    const t=createTask({...scope,title:"Private task detail",requested_by:"owner"});
    return assignTask({task_id:t.id,to_agent:"analyst"});
  };
  const complete=(id:number)=>updateTask({task_id:id,agent:"analyst",state:"completed"});
  const approve=(id:number)=>submitReview({task_id:id,reviewer:"owner",approved:true,notes:"Private review notes"});
  const other=task();
  const foreignEvent=recordTaskEvent({task_id:other.id,by_agent:"owner",message:"Another task's evidence"});
  process.env.AGENT_BUS_MEMORY_MAINTENANCE="true"; // Only literal "1" opts in.
  const old=task();const beforeOff=sqlCount("task_events");
  approve(old.id);complete(old.id);
  assert.equal(sqlCount("task_events"),beforeOff);assert.equal(sqlCount("memory_jobs"),0);
  assert.deepEqual(list(scope),{enabled:false,jobs:[],next_before_id:null});
  assert.deepEqual(get({...scope,job_id:1}),{enabled:false,job:null,proposal:null});
  fail(()=>update({}),"MEMORY_JOB_DISABLED");
  process.env.AGENT_BUS_MEMORY_MAINTENANCE="1";approve(old.id);assert.deepEqual(list(scope).jobs,[]);
  const main=task();
  const evidence=recordTaskEvent({task_id:main.id,by_agent:"analyst",event_type:"result",message:"Task completed.",
    metadata:{milestone:"completed",state:"completed",review_approved:true}});
  updateTask({task_id:other.id,agent:"owner",manager_reviewed:true,review_state:"approved"});
  assert.equal(sqlCount("memory_jobs"),0,"neither arbitrary events nor generic review fields are approvals");
  approve(main.id);approve(main.id);complete(main.id);
  const [done,review]=list(scope).jobs;
  assert(done && review);assert.deepEqual([done.milestone,review.milestone],["completed","review_approved"]);
  assert.equal(sqlCount("memory_jobs"),2);assert.equal(done.version,1);assert.equal(done.state,"pending");
  assert.equal(done.source_event_at,db.prepare("SELECT created_at FROM task_events WHERE id=?").pluck().get(done.source_event_id));
  assert.equal(done.submitted_at,null);
  assert(!Object.hasOwn(done,"claimed_by") && !Object.hasOwn(done,"claim_expires_at"));
  assert.deepEqual(list({...scope,limit:1}),{enabled:true,jobs:[done],next_before_id:done.id});
  assert.deepEqual(list({...scope,before_id:done.id,limit:1}).jobs,[review]);
  const key={...scope,job_id:done.id}, claim={...key,...actor,expected_version:1,action:"claim"};
  for(const patch of [{project:null},{area:null},{team:null},{area:"other"},{project:"other"},{team:"other"}]){
    assert.deepEqual(list({...scope,...patch}).jobs,[]);assert.equal(get({...key,...patch}).job,null);
    fail(()=>update({...claim,...patch}),"MEMORY_JOB_NOT_FOUND");
  }
  for(const args of [{limit:21},{limit:0},{area:"*"},{before_id:1.5},{team:"*"}])fail(()=>list({...scope,...args}),"INVALID_INPUT");
  fail(()=>update({...claim,claim_token:"unsolicited"}),"INVALID_INPUT");
  fail(()=>update({...claim,session_id:"stale"}),"MEMORY_JOB_FORBIDDEN");
  db.prepare("UPDATE agents SET area=NULL WHERE name='analyst'").run();
  fail(()=>update(claim),"MEMORY_JOB_FORBIDDEN");
  db.prepare("UPDATE agents SET area=? WHERE name='analyst'").run(scope.area);
  const unaffected=()=>["tasks","task_events","messages","agents","memories","decisions","knowledge_revisions"].map(table=>db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());
  const ts=realNow();Date.now=()=>ts;
  const held=update(claim);assert(held.claim_token);assert.equal(held.job.version,2);assert.equal(held.job.claim_expires_at,ts+300000);
  const stored=db.prepare("SELECT * FROM memory_jobs WHERE id=?").get(done.id);assert(!JSON.stringify(stored).includes(held.claim_token));
  fail(()=>update(claim),"MEMORY_JOB_CONFLICT");
  fail(()=>update({...claim,expected_version:2,by_agent:"second",session_id:"session-B"}),"MEMORY_JOB_CONFLICT");
  const proposal={kind:"outcome",summary:"Unapproved report",successful_approach:"Inspect the stored event",failed_approach:"Blind retries",
    evidence_event_ids:[done.source_event_id,evidence.id],file_path:"src/demo.ts",commit:"ab".repeat(20)};
  const submit={...claim,action:"submit",claim_token:held.claim_token,expected_version:2,proposal};
  fail(()=>update({...submit,expected_version:1}),"MEMORY_JOB_CONFLICT");
  fail(()=>update({...submit,session_id:"session-B",by_agent:"second"}),"MEMORY_JOB_FORBIDDEN");
  const binding={...scope,name:"binder",session_id:"first-session",replace:true};
  register(binding);
  const reviewKey={...scope,job_id:review.id}, bindingRequest={...reviewKey,by_agent:binding.name,session_id:binding.session_id};
  for(const change of [{session_id:"other-session"},{area:"other"},{team:null},{project:"other"},{paused:1},{removed_at:1}]){
    const previous=get(reviewKey).job!;
    const lease=update({...bindingRequest,action:"claim",expected_version:previous.version});
    register(binding);assert.deepEqual(get(reviewKey).job,lease.job,"same binding refresh retains its claim");
    if ("paused" in change || "removed_at" in change) {
      const col="paused" in change?"paused":"removed_at";
      db.prepare("UPDATE agents SET "+col+"=1 WHERE name=?").run(binding.name);
    } else register({...binding,...change});
    register(binding); // restore the identical session and scope
    const revoked=get(reviewKey).job!;
    assert.equal(revoked.state,"pending");assert.equal(revoked.version,lease.job.version+1);
    const stale={...bindingRequest,action:"submit",claim_token:lease.claim_token,proposal:{kind:"fact",summary:"Stale binding",evidence_event_ids:[review.source_event_id]}};
    fail(()=>update({...stale,expected_version:lease.job.version}),"MEMORY_JOB_CONFLICT");
    fail(()=>update({...stale,expected_version:revoked.version}),"MEMORY_JOB_FORBIDDEN");
  }
  for(const evidence_event_ids of [[done.source_event_id,foreignEvent.id],[done.source_event_id,999999],[evidence.id]]){
    fail(()=>update({...submit,proposal:{...proposal,evidence_event_ids}}),"INVALID_INPUT");
  }
  db.prepare("UPDATE task_events SET team=NULL WHERE id=?").run(evidence.id);
  fail(()=>update(submit),"INVALID_INPUT");
  db.prepare("UPDATE task_events SET team=? WHERE id=?").run(scope.team,evidence.id);
  for(const field of ["summary","successful_approach","failed_approach","file_path"]){
    fail(()=>update({...submit,proposal:{...proposal,[field]:"leak/"+held.claim_token}}),"INVALID_INPUT");
  }
  assert.equal(get(key).job?.version,2);assert.equal(get(key).proposal,null);
  Date.now=()=>ts+300000;const changes=db.prepare("SELECT total_changes()").pluck(),n=changes.get();
  assert.deepEqual(list({...scope,state:"claimed"}).jobs,[held.job]);assert.equal(get(key).job?.state,"claimed");assert.equal(changes.get(),n);
  fail(()=>update(submit),"MEMORY_JOB_FORBIDDEN");
  const before=unaffected();
  const next=update({...claim,by_agent:"second",session_id:"session-B",expected_version:2});assert(next.claim_token);assert.notEqual(next.claim_token,held.claim_token);
  assert.equal(next.job.version,3);
  const finish={...submit,by_agent:"second",session_id:"session-B",expected_version:3};
  fail(()=>update(finish),"MEMORY_JOB_FORBIDDEN"); // Old proof with new version/holder.
  db.exec("CREATE TEMP TRIGGER fail_proposal AFTER UPDATE OF proposal_json ON memory_jobs BEGIN SELECT RAISE(ABORT,'fixture submit failure'); END");
  assert.throws(()=>update({...finish,claim_token:next.claim_token}),/fixture submit failure/);assert.deepEqual(get(key).job,next.job);
  db.exec("DROP TRIGGER temp.fail_proposal");
  const result=update({...finish,claim_token:next.claim_token});assert.deepEqual(Object.keys(result),["job"]);
  assert.equal(result.job.state,"proposed");assert.equal(result.job.version,4);
  assert.equal(result.job.submitted_at,ts+300000);assert.equal(get(key).job?.submitted_at,result.job.submitted_at);
  assert.equal(get(key).authority,"unapproved");assert.deepEqual(get(key).proposal,{...proposal,evidence_event_ids:[evidence.id,done.source_event_id]});
  assert.deepEqual(list({...scope,state:"proposed"}).jobs,[result.job]);
  const compact=JSON.stringify(list(scope));assert(!compact.includes(proposal.summary));assert(!compact.includes("Private"));
  for(const response of [compact,JSON.stringify(get(key)),JSON.stringify(result)])for(const value of [held.claim_token,next.claim_token,"claim_hash","claimed_session","claim_token","proposal_json"])
    assert(!response.includes(value));
  assert.deepEqual(unaffected(),before,"claim, submission and reads must not publish, notify, heartbeat or update tasks");
  fail(()=>update({...finish,claim_token:next.claim_token}),"MEMORY_JOB_CONFLICT");
  fail(()=>update({...claim,expected_version:4}),"MEMORY_JOB_CONFLICT");
  db.prepare("UPDATE task_events SET area=NULL WHERE id=?").run(evidence.id);fail(()=>get(key),"INVALID_INPUT");
  db.prepare("UPDATE task_events SET area=? WHERE id=?").run(scope.area,evidence.id);
  db.prepare("UPDATE tasks SET project='moved' WHERE id=?").run(main.id);assert.equal(get(key).job,null);assert.deepEqual(list(scope).jobs,[]);
  Date.now=realNow;

  const rollback=task();
  for(const perform of [approve,complete]){
    const snapshot=()=>[sqlCount("memory_jobs"),sqlCount("task_events"),sqlCount("task_review_approvals"),db.prepare("SELECT * FROM tasks WHERE id=?").get(rollback.id)];
    const before=snapshot();
    db.exec("CREATE TEMP TRIGGER reject_job AFTER INSERT ON memory_jobs BEGIN SELECT RAISE(ABORT,'fixture enqueue failure'); END");
    assert.throws(()=>perform(rollback.id),/fixture enqueue failure/);assert.deepEqual(snapshot(),before);
    db.exec("DROP TRIGGER temp.reject_job");
  }
  const jobsFor=(id:number)=>db.prepare("SELECT milestone FROM memory_jobs WHERE task_id=? ORDER BY id").pluck().all(id);
  approve(rollback.id);complete(rollback.id);
  assert.deepEqual(jobsFor(rollback.id),["review_approved","completed"],"failed enqueue cannot poison a later retry");

  for(const enabled of [false,true]){
    process.env.AGENT_BUS_MEMORY_MAINTENANCE=enabled?"1":"0";
    const t=task(), args={task_id:t.id,agent:"analyst"}, owner={...args,agent:"owner"};
    updateTask({...owner,review_required:true,independent_review:true});
    const stored=()=>db.prepare("SELECT * FROM tasks WHERE id=?").get(t.id);
    const initial=stored();
    for(const patch of [{review_state:"approved" as const},{review_state:"changes_requested" as const},{manager_reviewed:true},
      {manager_reviewed:false},{reviewed_by:"owner"},{reviewed_by:null},{review_notes:"not a review"},
      {independent_review:false},{review_required:false},{review_required:false,state:"completed" as const},
      {independent_review:false,review_state:"approved" as const,reviewed_by:"owner"}]){
      fail(()=>updateTask({...args,...patch}),"TASK_FORBIDDEN");
      assert.deepEqual(stored(),initial);
    }
    fail(()=>updateTask({...owner,independent_review:false,review_state:"approved"}),"TASK_FORBIDDEN");
    fail(()=>submitReview({task_id:t.id,reviewer:"analyst",approved:true}),"REVIEW_SELF_FORBIDDEN");
    fail(()=>complete(t.id),"TASK_REVIEW_REQUIRED");
    updateTask({...owner,independent_review:false,review_required:false});
    // Legacy solo aliases are still supported, but never represent a canonical review.
    updateTask({...args,manager_reviewed:true,review_state:"approved"});
    fail(()=>updateTask({...args,reviewed_by:"owner"}),"TASK_FORBIDDEN");
    recordTaskEvent({task_id:t.id,by_agent:"analyst",event_type:"result",message:"Task review approved.",
      metadata:{milestone:"review_approved",reviewer:"owner",approved:true}});
    const soloReview=()=>submitReview({task_id:t.id,reviewer:"analyst",approved:true});
    assert.deepEqual(jobsFor(t.id),[]);
    soloReview();assert.deepEqual(jobsFor(t.id),enabled?["review_approved"]:[]);
    fail(()=>updateTask({...owner,reviewed_by:"owner"}),"TASK_FORBIDDEN");
    fail(()=>updateTask({...owner,review_notes:"incorrect attribution"}),"TASK_FORBIDDEN");
    updateTask({...args,review_state:"pending",manager_reviewed:false});
    updateTask({...owner,review_required:false});updateTask({...owner,review_required:true});
    soloReview();assert.deepEqual(jobsFor(t.id),enabled?["review_approved"]:[],"generic edits cannot rearm approval");
    const tightened=updateTask({...owner,independent_review:true});
    assert.equal(tightened.review_state,"pending");assert.equal(tightened.reviewed_by,null);assert.equal(tightened.manager_reviewed,false);
    fail(()=>complete(t.id),"TASK_REVIEW_REQUIRED");
    submitReview({task_id:t.id,reviewer:"second",approved:false});
    approve(t.id);complete(t.id);
    assert.deepEqual(jobsFor(t.id),enabled?["review_approved","review_approved","completed"]:[]);

    for(const column of ["project","area","team"]){
      const wild=task();
      db.prepare("UPDATE tasks SET "+column+"='*' WHERE id=?").run(wild.id);
      const count=sqlCount("task_events");
      assert.equal(approve(wild.id).review_state,"approved");assert.equal(complete(wild.id).state,"completed");
      assert.deepEqual(jobsFor(wild.id),[]);assert.equal(sqlCount("task_events"),count,"no orphan wildcard source event");
    }
  }
  register({name:"bare",session_id:"null-scope"});
  const bare=createTask({requested_by:"bare",title:"Bare scope"});
  approve(bare.id);const page=list({});assert.equal(page.jobs.length,1);assert.equal(page.jobs[0]!.project,null);
  assert.deepEqual(list({project:null,area:null,team:null}),page);
  const request={action:"claim",expected_version:1,job_id:page.jobs[0]!.id,by_agent:"bare",session_id:"null-scope"};
  const race=await Promise.all([1,2].map(()=>promisify(execFile)(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",
    `import {updateMemoryJob} from ${JSON.stringify(new URL("../src/bus.ts",import.meta.url).href)};
     try { console.log(updateMemoryJob(${JSON.stringify(request)}).job.state); } catch(e) { console.log(e.code); }`],
    {cwd:dir,env:{...process.env,AGENT_BUS_DIR:dir,HOME:dir},timeout:15000})));
  assert.deepEqual(race.map(r=>r.stdout.trim()).sort(),["MEMORY_JOB_CONFLICT","claimed"]);
  const claimed=get({job_id:request.job_id}).job!;
  closeDb();assert.deepEqual(list({}).jobs,[claimed],"idempotent migration and durable lease");
  // Reopen an actual pre-timestamp, pre-binding-fence table with data.
  const oldDb=getDb();oldDb.prepare("UPDATE tasks SET project=? WHERE id=?").run(scope.project,main.id);
  const legacy=task();
  oldDb.prepare("UPDATE tasks SET independent_review=1,review_required=1,review_state='approved',reviewed_by='owner',manager_reviewed=1 WHERE id=?").run(legacy.id);
  recordTaskEvent({task_id:legacy.id,by_agent:"owner",event_type:"result",message:"Task review approved.",metadata:{milestone:"review_approved"}});
  oldDb.exec("DROP TRIGGER memory_job_review_guard; DROP TABLE memory_job_reviews; DROP TABLE task_review_approvals; DROP TRIGGER memory_job_binding_changed; DROP TRIGGER memory_job_binding_deleted; ALTER TABLE memory_jobs DROP COLUMN submitted_at");
  closeDb();const migrated=get(key);
  assert.equal(getDb().prepare("SELECT count(*) FROM task_review_approvals").pluck().get(),0);
  fail(()=>complete(legacy.id),"TASK_REVIEW_REQUIRED");
  const legacyJobs=()=>getDb().prepare("SELECT milestone FROM memory_jobs WHERE task_id=? ORDER BY id").pluck().all(legacy.id);
  assert.deepEqual(legacyJobs(),[]);approve(legacy.id);complete(legacy.id);
  assert.deepEqual(legacyJobs(),["review_approved","completed"]);
  assert.equal(migrated.job?.submitted_at,null);assert.equal(migrated.job?.source_event_at,done.source_event_at);
  assert.equal(migrated.proposal?.summary,proposal.summary);assert.equal(migrated.authority,"unapproved");
  const migratedClaim=get({job_id:claimed.id}).job!;
  assert.equal(migratedClaim.state,"pending");assert.equal(migratedClaim.version,claimed.version+1);
  closeDb();assert.deepEqual(get({job_id:claimed.id}).job,migratedClaim);
  const d=getDb(), current=migrated.job!;
  const op={...key,expected_version:current.version,decision:"keep"};
  assert(!Object.hasOwn(current,"review"),"migration must not infer disposition");
  assert.equal(d.prepare("SELECT count(*) FROM memory_job_reviews").pluck().get(),0);
  assert.equal(list({...scope,review:"unreviewed"}).jobs[0]?.id,current.id);
  for(const extra of [{actor:"owner"},{by_agent:"owner"},{session_id:"session-A"},{reviewed_at:1},{source_version:1},
    {decision:"approve"},{expected_version:0},{area:"*"}])fail(()=>disposition({...op,...extra}),"INVALID_INPUT");
  for(const field of ["team","area","project"])fail(()=>disposition({...op,[field]:null}),"MEMORY_JOB_NOT_FOUND");
  fail(()=>disposition({...op,expected_version:current.version-1}),"MEMORY_JOB_CONFLICT");
  fail(()=>disposition({job_id:claimed.id,decision:"dismiss",expected_version:migratedClaim.version}),"MEMORY_JOB_CONFLICT");
  for(const [table,id] of [["tasks",main.id],["task_events",current.source_event_id],["task_events",evidence.id]] as const){
    d.prepare("UPDATE "+table+" SET area=NULL WHERE id=?").run(id);
    fail(()=>disposition(op),id===evidence.id && table==="task_events"?"INVALID_INPUT":"MEMORY_JOB_NOT_FOUND");
    d.prepare("UPDATE "+table+" SET area=? WHERE id=?").run(scope.area,id);
  }
  const raw=d.prepare("SELECT proposal_json FROM memory_jobs WHERE id=?").pluck().get(current.id);
  for(const invalid of ["{",JSON.stringify({...proposal,evidence_event_ids:[current.source_event_id,foreignEvent.id]})]){
    d.prepare("UPDATE memory_jobs SET proposal_json=? WHERE id=?").run(invalid,current.id);
    fail(()=>disposition(op),"INVALID_INPUT");
  }
  d.prepare("UPDATE memory_jobs SET proposal_json=? WHERE id=?").run(raw,current.id);
  d.exec("CREATE TEMP TRIGGER reject_disposition_version AFTER UPDATE OF version ON memory_jobs BEGIN SELECT RAISE(ABORT,'fixture version failure'); END");
  assert.throws(()=>disposition(op),/fixture version failure/);d.exec("DROP TRIGGER temp.reject_disposition_version");
  d.exec("CREATE TEMP TRIGGER reject_receipt BEFORE INSERT ON memory_job_reviews BEGIN SELECT RAISE(ABORT,'fixture receipt failure'); END");
  assert.throws(()=>disposition(op),/fixture receipt failure/);d.exec("DROP TRIGGER temp.reject_receipt");
  assert.deepEqual(get(key),migrated);
  const unrelated=()=>["tasks","agents","task_events","messages","memories","knowledge_revisions","knowledge_fts","decisions"]
    .map(table=>d.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());
  const prior=unrelated(), start=realNow();
  const reviews=await Promise.all(["keep","dismiss"].map(decision=>promisify(execFile)(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",
    `import {reviewLocalMemoryJob} from ${JSON.stringify(new URL("../src/bus.ts",import.meta.url).href)};
     try {console.log(reviewLocalMemoryJob(${JSON.stringify({...op,decision})}).job.review.decision);} catch(e){console.log(e.code);}`],
    {cwd:dir,env:{...process.env,AGENT_BUS_DIR:dir,HOME:dir},timeout:15000})));
  const outcomes=reviews.map(r=>r.stdout.trim());
  assert.equal(outcomes.filter(v=>v==="MEMORY_JOB_CONFLICT").length,1);
  const winner=outcomes[0]==="keep"?"keep":"dismiss";
  assert(outcomes.includes(winner));
  const detail=get(key), reviewed=detail.job!;
  assert(reviewed.review && reviewed.review.reviewed_at>=start && reviewed.review.reviewed_at<=realNow());
  assert.deepEqual(reviewed,{...current,version:current.version+1,review:{decision:winner,reviewed_at:reviewed.review.reviewed_at,source_version:current.version}});
  assert.deepEqual(detail.proposal,migrated.proposal);assert.equal(detail.authority,"unapproved");
  for(const decision of ["keep","dismiss"])fail(()=>disposition({...op,expected_version:reviewed.version,decision}),"MEMORY_JOB_CONFLICT");
  assert.deepEqual(list({...scope,review:winner}).jobs,[reviewed]);
  const audit=d.prepare("SELECT * FROM memory_job_reviews").get() as {binding:string};
  const {binding:receiptBinding,...publicAndActor}=audit;
  assert.match(receiptBinding,/^[a-f0-9]{64}$/);
  assert.deepEqual(publicAndActor,{job_id:current.id,actor:"local_operator",...reviewed.review});
  assert(!JSON.stringify([detail,list(scope)]).includes(receiptBinding));
  assert.throws(()=>d.prepare("DELETE FROM memory_job_reviews WHERE job_id=?").run(current.id),/immutable/);
  assert.throws(()=>d.prepare("UPDATE memory_job_reviews SET source_version=1 WHERE job_id=?").run(current.id),/immutable/);
  assert.throws(()=>d.exec("INSERT OR REPLACE INTO memory_job_reviews SELECT * FROM memory_job_reviews"),/already reviewed/);
  assert.deepEqual(unrelated(),prior);

  // Roll back each injected fault, including the trigger drop, to exercise read defenses independently.
  const sandbox=(fn:()=>void)=>{
    d.exec("SAVEPOINT integrity_fixture");
    try { fn(); } finally { d.exec("ROLLBACK TO integrity_fixture; RELEASE integrity_fixture"); }
  };
  const hidden=()=>{
    assert.deepEqual(get(key),{enabled:true,job:null,proposal:null});
    for(const review of [undefined,"keep","dismiss","unreviewed"])
      assert(!list({...scope,review}).jobs.some(j=>j.id===current.id));
    fail(()=>disposition({...op,expected_version:reviewed.version}),"MEMORY_JOB_NOT_FOUND");
  };
  for(const [col,value] of [["proposal_json",JSON.stringify({...detail.proposal,summary:"Valid but never reviewed"})],
    ["proposal_json",String(raw)+" "],["proposal_json","{"],["source_event_id",evidence.id],
    ["version",reviewed.version+1],["milestone","review_approved"],["task_id",other.id]] as const){
    const corrupt=()=>d.prepare("UPDATE memory_jobs SET "+col+"=? WHERE id=?").run(value,current.id);
    assert.throws(corrupt,/Reviewed memory job is immutable/);
    sandbox(()=>{d.exec("DROP TRIGGER memory_job_review_guard");corrupt();hidden();});
  }
  sandbox(()=>{d.prepare("UPDATE task_events SET created_at=created_at+1 WHERE id=?").run(current.source_event_id);hidden();});
  sandbox(()=>{d.prepare("UPDATE task_events SET team=NULL WHERE id=?").run(evidence.id);hidden();});
  sandbox(()=>{
    d.prepare("UPDATE tasks SET title='Renamed task' WHERE id=?").run(main.id);
    assert.deepEqual(get(key),detail);
    deleteTeam({...scope,force:true});hidden();
    assert.equal(get({...key,team:null}).job,null);
  });
  sandbox(()=>{
    d.prepare("DELETE FROM memory_jobs WHERE id=?").run(current.id);
    assert.equal(d.prepare("SELECT count(*) FROM memory_job_reviews WHERE job_id=?").pluck().get(current.id),0);
  });
  assert.deepEqual(get(key),detail);

  const ids:{keep:number[];dismiss:number[];unreviewed:number[]}={keep:[],dismiss:[],unreviewed:[]};
  for(const label of ["keep","dismiss","unreviewed","keep","dismiss","unreviewed"] as const){
    const fresh=createTask({requested_by:"bare",title:"Filter fixture"});
    approve(fresh.id);
    const pending=list({state:"pending",limit:1}).jobs[0]!;
    const held=update({...request,job_id:pending.id});
    fail(()=>disposition({job_id:pending.id,decision:"keep",expected_version:held.job.version}),"MEMORY_JOB_CONFLICT");
    const draft={kind:"fact",summary:"Untrusted filter fixture text",evidence_event_ids:[pending.source_event_id]};
    const proposed=update({...request,action:"submit",job_id:pending.id,expected_version:held.job.version,claim_token:held.claim_token,proposal:draft});
    if(label!=="unreviewed"){
      const response=disposition({job_id:pending.id,expected_version:proposed.job.version,decision:label});
      assert.deepEqual(Object.keys(response),["job"]);assert.equal(response.job.state,"proposed");
      assert.equal(response.job.review?.decision,label);assert.equal(get({job_id:pending.id}).authority,"unapproved");
    }
    ids[label].unshift(pending.id);
  }
  for(const label of ["keep","dismiss","unreviewed"] as const){
    const options={project:null,area:null,team:null,review:label,limit:1}, first=list(options);
    assert.deepEqual(first.jobs.map(j=>j.id),ids[label].slice(0,1));assert.equal(first.next_before_id,first.jobs[0]!.id);
    const last=list({...options,state:"proposed",before_id:first.next_before_id});
    assert.deepEqual(last.jobs.map(j=>j.id),ids[label].slice(1));assert.equal(last.next_before_id,null);
    assert(!JSON.stringify([...first.jobs,...last.jobs]).match(/Untrusted|proposal_json|summary|evidence_event_ids|claim_token|local_operator/));
    for(const j of [...first.jobs,...last.jobs])assert.equal(j.review?.decision,label==="unreviewed"?undefined:label);
    assert.deepEqual(list({...options,state:"pending"}).jobs,[]);assert.deepEqual(list({...options,state:"claimed"}).jobs,[]);
  }
  fail(()=>list({review:"all"}),"INVALID_INPUT");
  assert.equal(list({}).jobs.length,7,"unfiltered list still includes pending and all proposed dispositions");
  closeDb();assert.deepEqual(get(key),detail,"disposition survives repeated migration");
  // Legacy receipts have no content binding. Reopening must not attest to the current body.
  getDb().exec("DROP TRIGGER memory_job_review_guard; ALTER TABLE memory_job_reviews DROP COLUMN binding");
  for(let reopen=0;reopen<2;reopen++){
    closeDb();hidden();
    assert.equal(getDb().prepare("SELECT binding FROM memory_job_reviews WHERE job_id=?").pluck().get(current.id),null);
    assert.equal(list({review:"unreviewed"}).jobs.length,2,"legacy receipts do not return to the unreviewed queue");
  }
  delete process.env.AGENT_BUS_MEMORY_MAINTENANCE;
  fail(()=>disposition({...op,expected_version:reviewed.version}),"MEMORY_JOB_DISABLED");
  assert.deepEqual(list({}).jobs,[]);assert.equal(get({job_id:claimed.id}).job,null);
  console.log("PASS Local milestone jobs: opt-in/no backfill, canonical transitions, exact nullable scope, fenced claims, immutable human disposition, cross-process races, filtered paging, no publication and rollback");
} finally {
  Date.now=realNow;closeDb();process.chdir(cwd);rmSync(dir,{recursive:true,force:true});
  if(previous===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previous;
  if(flag===undefined)delete process.env.AGENT_BUS_MEMORY_MAINTENANCE;else process.env.AGENT_BUS_MEMORY_MAINTENANCE=flag;
}
