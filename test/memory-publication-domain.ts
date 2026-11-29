import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const dir=mkdtempSync(join(tmpdir(),"bus-publication-")), cwd=process.cwd();
const prev=process.env.AGENT_BUS_DIR, flag=process.env.AGENT_BUS_MEMORY_MAINTENANCE;
process.env.AGENT_BUS_DIR=dir; process.env.AGENT_BUS_MEMORY_MAINTENANCE="1"; process.chdir(dir);
const bus=await import("../src/bus.js");
const {getDb,closeDb}=await import("../src/db.js");
const {buildMemoryLesson}=await import("../src/core/memory-publication.js");
const sc={project:"publication",area:"source",team:"engine"};
type Scope={project:string|null;area:string|null;team:string|null};
const destination={project:sc.project,team:sc.team}, key="adopted:release";
const fail=(fn:()=>unknown,code:string)=>assert.throws(fn,{code});
const actor="reporter", session_id="fixture-session";
const publish=bus.publishLocalMemoryJob;
const match=bus.lookupLocalMemoryJobDuplicate;
try {
  let db=getDb();
  db.exec("DROP TABLE memory_job_adoptions");
  db.prepare(`INSERT INTO knowledge_revisions(project,team,repo_id,key,version,kind,status,title,summary,content,paths,evidence,pinned,by_agent,created_at)
    VALUES (?,?,'','adopted:legacy',1,'lesson','active','Old','Old','Old','[]','[]',0,'human:local-ui',1)`).run(sc.project,sc.team);
  closeDb();db=getDb(); // an existing ordinary revision is not adopted by migration
  assert.equal(db.prepare("SELECT COUNT(*) FROM memory_job_adoptions").pluck().get(),0);
  const make=(summary:string,scope:Scope=sc,decision:"keep"|"dismiss"|null="keep")=>{
    bus.register({...scope,name:actor,session_id,replace:true});
    const task=bus.createTask({...scope,requested_by:actor,title:"Fixture"});
    bus.submitReview({task_id:task.id,reviewer:actor,approved:true});
    const j=bus.listMemoryJobs({...scope,limit:1}).jobs[0]!;
    const addr={...scope,job_id:j.id}, args={...addr,key,share_area:scope.area!==null,expected_knowledge_version:0};
    fail(()=>publish({...args,expected_version:j.version}),"MEMORY_JOB_FORBIDDEN");
    const claim={...addr,by_agent:actor,session_id};
    const held=bus.updateMemoryJob({...claim,action:"claim",expected_version:j.version});
    const draft={kind:"outcome" as const,summary,evidence_event_ids:[j.source_event_id],successful_approach:"Inspect the result",file_path:"src/check.ts"};
    const submitted=bus.updateMemoryJob({...claim,action:"submit",proposal:draft,claim_token:held.claim_token,expected_version:held.job.version});
    const job=decision===null?submitted.job:bus.reviewLocalMemoryJob({...addr,decision,expected_version:submitted.job.version}).job;
    return {job,draft,addr,input:{...args,expected_version:job.version}};
  };
  const first=make("Distinctive rollout report"), counts=()=>["knowledge_revisions","knowledge_fts_data","memory_job_adoptions","decisions","agents"]
    .map(t=>db.prepare("SELECT * FROM "+t+" ORDER BY rowid").all());
  const lookup=(candidate:ReturnType<typeof make>)=>({...candidate.addr,expected_version:candidate.job.version});
  const changes=()=>db.prepare("SELECT total_changes()").pluck().get();
  const startReads=changes();
  assert.equal(match(lookup(first)),null);
  fail(()=>match({...lookup(first),expected_version:first.job.version-1}),"MEMORY_JOB_CONFLICT");
  for(const dim of ["project","area","team"])fail(()=>match({...lookup(first),[dim]:"elsewhere"}),"MEMORY_JOB_NOT_FOUND");
  for(const extra of [{key},{fingerprint:"supplied"},{area:undefined},{team:undefined},{project:null}])
    fail(()=>match({...lookup(first),...extra}),"INVALID_INPUT");
  assert.equal(changes(),startReads);
  const before=counts(),detail=bus.getMemoryJob(first.addr);
  assert(!Object.hasOwn(detail,"adoption"));assert.deepEqual(detail.proposal,first.draft);
  for(const extra of [{by_agent:"owner"},{repo_id:"repo"},{source_event_id:42},{actor:"local_operator"},{share_area:"true"},
    {key:"adopted:UPPER"},{key:"adopted:-bad"},{key:"ordinary"},{key:"adopted:"+"a".repeat(57)},{expected_knowledge_version:-1}])
    fail(()=>publish({...first.input,...extra}),"INVALID_INPUT");
  for(const dim of ["project","area","team"])fail(()=>publish({...first.input,[dim]:null}),"MEMORY_JOB_NOT_FOUND");
  fail(()=>publish({...first.input,expected_version:first.job.version-1}),"MEMORY_JOB_CONFLICT");
  fail(()=>publish({...first.input,expected_knowledge_version:1}),"MEMORY_JOB_CONFLICT");
  fail(()=>publish({...first.input,share_area:false}),"INVALID_INPUT");
  delete process.env.AGENT_BUS_MEMORY_MAINTENANCE;
  fail(()=>match(lookup(first)),"MEMORY_JOB_DISABLED");
  fail(()=>publish(first.input),"MEMORY_JOB_DISABLED");process.env.AGENT_BUS_MEMORY_MAINTENANCE="1";
  const generic={...destination,by_agent:actor,expected_version:0,kind:"lesson" as const,status:"active" as const,
    key,title:"Legacy",summary:"Legacy",content:"Legacy"};
  fail(()=>bus.writeKnowledge(generic),"MEMORY_JOB_FORBIDDEN");
  fail(()=>bus.writeKnowledge({...generic,repo_id:"repo"}),"MEMORY_JOB_FORBIDDEN");
  db.exec("CREATE TEMP TRIGGER fail_adoption BEFORE INSERT ON memory_job_adoptions BEGIN SELECT RAISE(ABORT,'fixture adoption failure'); END");
  assert.throws(()=>publish(first.input),/fixture adoption failure/);
  db.exec("DROP TRIGGER temp.fail_adoption");assert.deepEqual(counts(),before);
  assert.deepEqual(bus.getMemoryJob(first.addr),detail);
  const workers=await Promise.all([true,true,false].map(isPublish=>promisify(execFile)(process.execPath,["--import",import.meta.resolve("tsx"),"--input-type=module","-e",
    `import {publishLocalMemoryJob,writeKnowledge} from ${JSON.stringify(new URL("../src/bus.ts",import.meta.url).href)};
     try {console.log(JSON.stringify(${isPublish?"publishLocalMemoryJob":"writeKnowledge"}(${JSON.stringify(isPublish?first.input:generic)})));} catch(e){console.log(e.code);}`],
    {cwd:dir,env:{PATH:process.env.PATH,HOME:dir,AGENT_BUS_DIR:dir,AGENT_BUS_MEMORY_MAINTENANCE:"1"},timeout:15000})));
  const outputs=workers.map(w=>w.stdout.trim());assert.equal(outputs.filter(v=>v==="MEMORY_JOB_CONFLICT").length,1);
  assert.equal(outputs[2],"MEMORY_JOB_FORBIDDEN");
  const saved=JSON.parse(outputs.find(v=>v.startsWith("{"))!);
  assert.deepEqual(Object.keys(saved),["adoption"]);assert.deepEqual(Object.keys(saved.adoption).sort(),["key","published_at","revision_id","version"]);
  assert.deepEqual(bus.getMemoryJob(first.addr),{...detail,adoption:saved.adoption});
  assert.deepEqual(bus.listMemoryJobs(sc).jobs,[first.job]);
  const k=bus.getKnowledge({...destination,key});assert(k);
  assert.deepEqual(k.publication,{origin:"human_publication",verification:"reported_only",published_at:saved.adoption.published_at});
  const expected=buildMemoryLesson(first.draft,first.job);
  assert.deepEqual([k.id,k.version,k.status,k.kind,k.team,k.repo_id,k.by_agent,k.task_id,k.provenance],
    [saved.adoption.revision_id,1,"active","lesson",sc.team,null,"human:local-ui",first.job.task_id,"caller_reported"]);
  for(const field of ["title","summary","content","paths","evidence"] as const)assert.deepEqual(k[field],expected[field]);
  assert.equal(bus.searchKnowledge({...destination,query:"Distinctive"}).items[0]?.id,k.id);
  assert(bus.knowledgeChanges(destination).items.some(item=>item.id===k.id));
  assert.equal(bus.getKnowledge({project:sc.project,key}),null);
  const audit=db.prepare("SELECT * FROM memory_job_adoptions").get() as Record<string,unknown>;
  assert.equal(audit.job_version,first.job.version);assert.equal(audit.review_version,first.job.review!.source_version);
  assert.equal(audit.reviewed_at,first.job.review!.reviewed_at);assert.equal(audit.actor,"local_operator");
  assert(!JSON.stringify(audit).includes(first.draft.summary));assert(!JSON.stringify(detail).includes(String(audit.fingerprint)));
  assert.throws(()=>db.exec("UPDATE memory_job_adoptions SET version=7"),/immutable/);
  assert.throws(()=>db.exec("DELETE FROM memory_job_adoptions"),/immutable/);
  assert.throws(()=>db.exec("INSERT OR REPLACE INTO memory_job_adoptions SELECT * FROM memory_job_adoptions"),/already exists/);
  db.exec("SAVEPOINT bad_ledger");
  try {
    db.exec("DROP TRIGGER memory_adoption_no_update; UPDATE memory_job_adoptions SET version=9");
    assert(!Object.hasOwn(bus.getKnowledge({...destination,key})!,"publication"),"revision ID alone does not establish publication");
  } finally {db.exec("ROLLBACK TO bad_ledger; RELEASE bad_ledger");}
  assert.equal(db.prepare("SELECT count(*) FROM agents WHERE name='human:local-ui'").pluck().get(),0);
  fail(()=>publish({...first.input,key:"adopted:new"}),"MEMORY_JOB_CONFLICT");
  fail(()=>bus.writeKnowledge({...generic,expected_version:1}),"MEMORY_JOB_FORBIDDEN");
  const dupe=make(first.draft.summary,{...sc,area:"another"}), unchanged=counts();
  const exactMatch={...destination,key,version:1,title:k.title,summary:k.summary,published_at:saved.adoption.published_at};
  const beforePositive=changes();
  assert.deepEqual(match(lookup(dupe)),exactMatch);
  fail(()=>match(lookup(first)),"MEMORY_JOB_CONFLICT");
  assert.equal(changes(),beforePositive);
  db.exec("SAVEPOINT damaged_match");
  try {
    db.exec("DROP TRIGGER memory_adoption_no_update; UPDATE memory_job_adoptions SET version=9");
    fail(()=>match(lookup(dupe)),"MEMORY_JOB_CONFLICT");
    fail(()=>publish({...dupe.input,key:"adopted:alias"}),"MEMORY_JOB_CONFLICT");
  } finally {db.exec("ROLLBACK TO damaged_match; RELEASE damaged_match");}
  const fixture=(legacy:boolean,check:()=>void)=>{
    db.exec("SAVEPOINT historical_proof");
    try {
      db.exec("DROP TRIGGER memory_adoption_no_update");
      if(legacy)db.prepare("UPDATE memory_job_adoptions SET revision_binding=NULL WHERE job_id=?").run(first.job.id);
      check();
    } finally {db.exec("ROLLBACK TO historical_proof; RELEASE historical_proof");}
  };
  const refusesMatch=()=>{
    const before=changes();
    fail(()=>match(lookup(dupe)),"MEMORY_JOB_CONFLICT");
    fail(()=>publish({...dupe.input,key:"adopted:alias"}),"MEMORY_JOB_CONFLICT");
    assert(!Object.hasOwn(bus.getKnowledge({...destination,key,version:1})!,"publication"));
    assert.equal(changes(),before);
  };
  for(const legacyProof of [false,true]){
    fixture(legacyProof,()=>{
      assert.deepEqual(match(lookup(dupe)),exactMatch);
      db.exec("DROP TRIGGER knowledge_no_update");
      const wrong=k.evidence.map(ref=>ref.ref.startsWith("task-event:")?{...ref,ref:"task-event:"+dupe.job.source_event_id}:ref);
      assert.notDeepEqual(wrong,k.evidence);
      db.prepare("UPDATE knowledge_revisions SET evidence=? WHERE id=?").run(JSON.stringify(wrong),k.id);
      refusesMatch();
    });
    fixture(legacyProof,()=>{
      db.prepare("UPDATE memory_job_adoptions SET review_binding=? WHERE job_id=?").run("f".repeat(64),first.job.id);
      refusesMatch();
    });
    fixture(legacyProof,()=>{
      db.prepare("UPDATE memory_job_adoptions SET job_id=? WHERE job_id=?").run(dupe.job.id+1000,first.job.id);
      refusesMatch();
    });
    fixture(legacyProof,()=>{
      db.prepare("UPDATE tasks SET project='moved',team=NULL,area=NULL,claimed_by=? WHERE id=?").run(actor,first.job.task_id);
      db.prepare("UPDATE task_events SET team=NULL WHERE task_id=?").run(first.job.task_id);
      db.prepare("UPDATE agents SET paused=1 WHERE name=?").run(actor);
      assert.equal(bus.getMemoryJob(first.addr).job,null,"original job is no longer accessible through its live scope");
      assert.deepEqual(match(lookup(dupe)),exactMatch);
      assert.deepEqual(bus.getKnowledge({...destination,key,version:1}),k);
    });
    fixture(legacyProof,()=>{
      db.prepare("DELETE FROM memory_jobs WHERE id=?").run(first.job.id);
      if(legacyProof)refusesMatch();
      else {
        assert.deepEqual(match(lookup(dupe)),exactMatch);
        assert.deepEqual(bus.getKnowledge({...destination,key,version:1}),k);
      }
    });
  }
  fail(()=>publish({...dupe.input,key:"adopted:alias"}),"MEMORY_JOB_CONFLICT");assert.deepEqual(counts(),unchanged);
  const changed=make("A second report",{...sc,area:null});
  fail(()=>publish({...changed.input,share_area:true}),"INVALID_INPUT");
  fail(()=>publish(changed.input),"MEMORY_JOB_CONFLICT");
  const next=publish({...changed.input,expected_knowledge_version:1});assert.equal(next.adoption.version,2);
  for(const missing of ["revision","receipt"]){
    // Simulate damaged storage, not a supported deletion API. Retain both v1 rows.
    db.pragma("foreign_keys=OFF");db.exec("SAVEPOINT broken_heads");
    try {
      if(missing==="revision"){
        db.exec("DROP TRIGGER knowledge_no_delete");
        db.prepare("DELETE FROM knowledge_revisions WHERE id=?").run(next.adoption.revision_id);
      }else{
        db.exec("DROP TRIGGER memory_adoption_no_delete");
        db.prepare("DELETE FROM memory_job_adoptions WHERE revision_id=?").run(next.adoption.revision_id);
      }
      const at=changes(),actual=missing==="revision"?1:2;
      fail(()=>match(lookup(dupe)),"MEMORY_JOB_CONFLICT");
      fail(()=>publish({...dupe.input,key:"adopted:alias"}),"MEMORY_JOB_CONFLICT");
      fail(()=>publish({...dupe.input,expected_knowledge_version:actual}),"MEMORY_JOB_CONFLICT");
      assert(!Object.hasOwn(bus.getKnowledge({...destination,key})!,"publication"),"mismatched latest rows cannot advertise a current publication");
      assert.deepEqual(bus.getKnowledge({...destination,key,version:1}),k,"v1 is authentic historical knowledge, not a safe head");
      assert.equal(changes(),at);
    } finally {db.exec("ROLLBACK TO broken_heads; RELEASE broken_heads");db.pragma("foreign_keys=ON");}
  }
  assert.equal(match(lookup(dupe)),null,"superseded fingerprint is not a current match");
  assert.deepEqual(bus.getKnowledge({...destination,key,version:1}),k);
  assert.deepEqual(bus.getKnowledge({...destination,key})?.publication,
    {origin:"human_publication",verification:"reported_only",published_at:next.adoption.published_at});
  assert.deepEqual(bus.getMemoryJob(first.addr).adoption,saved.adoption);
  fail(()=>publish({...first.input,expected_knowledge_version:2}),"MEMORY_JOB_CONFLICT");
  assert.equal(publish({...dupe.input,key:"adopted:alias"}).adoption.version,1,"historical duplicates are not current publications");
  for(const decision of [null,"dismiss"] as const){
    const notKept=make(first.draft.summary,sc,decision);
    fail(()=>publish(notKept.input),"MEMORY_JOB_FORBIDDEN");fail(()=>match(lookup(notKept)),"MEMORY_JOB_FORBIDDEN");
  }
  fail(()=>publish(make("No project",{...sc,project:null}).input),"INVALID_INPUT");
  const another=make(first.draft.summary,{...sc,team:null});assert.equal(match(lookup(another)),null);
  const unteamed=publish(another.input).adoption;assert.equal(unteamed.version,1);
  const unteamedDupe=make(first.draft.summary,{...sc,team:null,area:null});
  assert.deepEqual(match(lookup(unteamedDupe)),{...destination,team:null,key,version:1,title:k.title,summary:k.summary,published_at:unteamed.published_at});
  const foreignProject=make(first.draft.summary,{...sc,project:"another"});assert.equal(match(lookup(foreignProject)),null);
  assert.equal(bus.getKnowledge({project:sc.project,key})?.task_id,another.job.task_id);
  const legacy=make("Legacy collision");
  const ordinary=bus.getKnowledge({...destination,key:"adopted:legacy"})!;
  assert.equal(ordinary.by_agent,"human:local-ui");assert(!Object.hasOwn(ordinary,"publication"));
  fail(()=>publish({...legacy.input,key:"adopted:legacy",expected_knowledge_version:1}),"MEMORY_JOB_CONFLICT");
  const v2=bus.writeKnowledge({...generic,key:"adopted:legacy",expected_version:1,summary:"Edited ordinary knowledge"});
  assert.equal(v2.version,2);assert(!Object.hasOwn(bus.getKnowledge({...destination,key:"adopted:legacy"})!,"publication"));
  fail(()=>publish({...legacy.input,key:"adopted:legacy",expected_knowledge_version:2}),"MEMORY_JOB_CONFLICT");
  for(const ordinaryKey of ["adopted:free text","adopted:","adopted:UPPER","free-text"]){
    bus.writeKnowledge({...generic,key:ordinaryKey});assert(!Object.hasOwn(bus.getKnowledge({...destination,key:ordinaryKey})!,"publication"));
  }
  db.prepare("UPDATE task_events SET area=NULL WHERE id=?").run(legacy.job.source_event_id);
  fail(()=>match(lookup(legacy)),"MEMORY_JOB_NOT_FOUND");
  fail(()=>publish({...legacy.input,key:"adopted:unavailable"}),"MEMORY_JOB_NOT_FOUND");
  closeDb();assert.deepEqual(bus.getMemoryJob(first.addr).adoption,saved.adoption);
  getDb().exec("ALTER TABLE memory_job_adoptions DROP COLUMN revision_binding");
  for(let i=0;i<2;i++){
    closeDb();assert.deepEqual(bus.getKnowledge({...destination,key,version:1}),k);
    assert.equal(getDb().prepare("SELECT count(*) FROM memory_job_adoptions WHERE revision_binding IS NOT NULL").pluck().get(),0);
  }
  console.log("PASS Local operator adoption: scope/area, exact published evidence and receipt, legacy proofs, task moves, duplicate/latest CAS, cross-process race, history/FTS and rollback");
} finally {
  closeDb();process.chdir(cwd);rmSync(dir,{recursive:true,force:true});
  if(prev===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=prev;
  if(flag===undefined)delete process.env.AGENT_BUS_MEMORY_MAINTENANCE;else process.env.AGENT_BUS_MEMORY_MAINTENANCE=flag;
}
