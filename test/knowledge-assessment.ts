import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as bus from "../src/bus.js";
import { LOCAL_GOAL_OPERATOR } from "../src/core/goal-status.js";
import { assessKnowledgeSchema, knowledgeAssessmentsSchema, knowledgeAssessmentChangesSchema } from "../src/core/knowledge-assessment.js";
import { closeDb, getDb } from "../src/db.js";
import { BusError } from "../src/util/errors.js";

const scope={project:"assessment",team:"core",repo_id:"repo"};
const target={...scope,key:"lesson",knowledge_version:1};
const write={...scope,key:target.key,by_agent:"author",expected_version:0,kind:"lesson" as const,status:"active" as const,
  title:"Replay knowledge",summary:"Source summary",content:"# Literal source\n\nTwo lines\n"};
const report=(patch:Record<string,unknown>={})=>({...target,by_agent:"checker",request_id:randomUUID(),expected_version:0,
  verdict:"supported",method:"source_inspection",summary:"**Reported** <inspection> is not approval",observed_at:100,
  evidence:[{source:"document",ref:"  literal:<source>&report  ",label:"Exact literal"}],...patch});
const deny=(fn:()=>unknown,code:string)=>assert.throws(fn,(e:unknown)=>e instanceof BusError && e.code===code);
const state=()=>Object.fromEntries(["agents","knowledge_revisions","knowledge_fts","tasks","task_events","messages","memories","decisions","memory_jobs","memory_job_adoptions"]
  .map(table=>[table,getDb().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
const count=()=> (getDb().prepare("SELECT count(*) AS n FROM knowledge_assessments").get() as {n:number}).n;

async function race(input:object) {
  const children=[0,1].map(()=>fork(fileURLToPath(import.meta.url),["--race"],{execArgv:["--import",import.meta.resolve("tsx")],
    env:{...process.env,AGENT_BUS_DIR:process.env.AGENT_BUS_DIR!},stdio:["ignore","ignore","inherit","ipc"]}));
  const signal=AbortSignal.timeout(15000);
  try {
    const exit=Promise.all(children.map(c=>once(c,"exit",{signal})));
    await Promise.all(children.map(c=>once(c,"message",{signal})));
    const result=Promise.all(children.map(c=>once(c,"message",{signal})));
    for(const child of children) child.send({...input,request_id:randomUUID()});
    const [messages,codes]=await Promise.all([result,exit]);
    assert(codes.every(([code])=>code===0));
    return messages.map(([message])=>message).sort();
  } finally {for(const child of children) if(child.exitCode===null) child.kill();}
}

async function suite() {
  const old=process.env.AGENT_BUS_DIR,dir=mkdtempSync(join(tmpdir(),"bus-knowledge-assessment-"));
  closeDb();process.env.AGENT_BUS_DIR=dir;
  try {
    for(const name of ["author","checker","peer"]) bus.register({name,project:scope.project,team:scope.team});
    const source=bus.writeKnowledge(write);
    getDb().exec("DROP TABLE knowledge_assessments");
    for(let i=0;i<2;i++){closeDb();assert.equal(bus.listKnowledgeAssessments(target).assessments.length,0);}
    const before=state(),unassessed=bus.getKnowledge({...scope,key:target.key});
    assert.equal(unassessed!.assessment_summary,undefined);
    assert.deepEqual(bus.listKnowledgeAssessments({...target,by_agent:"checker"}),{
      assessments:[],assessment_summary:null,writer_version:0,has_more:false,next_cursor:null,
      budget_chars:8000,used_chars:2,budget_unit:"chars"});
    const input=report(),first=bus.assessKnowledge(input),a=first.assessment;
    assert.equal(a.knowledge_id,source.id);assert.equal(a.assessment_version,1);
    assert.equal(a.origin,"agent_reported");assert.equal(a.verification,"reported_only");
    assert.deepEqual(a.evidence,input.evidence);assert.equal(a.summary,input.summary);
    assert.equal((a as unknown as Record<string,unknown>).request_hash,undefined);
    const b=bus.assessKnowledge(report({by_agent:"peer",verdict:"disputed"})).assessment;
    const corrected=bus.assessKnowledge(report({expected_version:1,verdict:"stale"})),c=corrected.assessment;
    assert.equal(c.assessment_version,2);
    assert.deepEqual(corrected.assessment_summary,{knowledge_version:1,current_reports:2,supported:0,disputed:1,stale:1,inconclusive:0,
      latest_at:Math.max(b.recorded_at,c.recorded_at),verification:"reported_only"});
    assert.deepEqual(bus.assessKnowledge({...input,request_id:input.request_id.toUpperCase()}).assessment,a);
    assert.deepEqual(bus.assessKnowledge(input).assessment_summary,corrected.assessment_summary);
    for(const patch of [{expected_version:1},{summary:"Changed retry"},{method:"review"},{observed_at:99},{evidence:[] ,verdict:"inconclusive"}])
      deny(()=>bus.assessKnowledge({...input,...patch}),"KNOWLEDGE_ASSESSMENT_CONFLICT");
    deny(()=>bus.assessKnowledge(report()),"KNOWLEDGE_ASSESSMENT_CONFLICT");
    assert.deepEqual(state(),before);

    const page=bus.listKnowledgeAssessments({...target,by_agent:"checker",limit:1});
    assert.deepEqual(page.assessments,[c]);assert.equal(page.writer_version,2);assert(page.has_more);
    assert.deepEqual(bus.listKnowledgeAssessments({...target,before_id:c.id}).assessments,[b]);
    assert.deepEqual(bus.listKnowledgeAssessments({...target,before_id:b.id}).assessments,[]);
    assert.deepEqual(bus.listKnowledgeAssessments({...target,history:true}).assessments,[c,b,a]);
    assert.deepEqual(bus.listKnowledgeAssessments({...target,assessment_id:a.id}).assessments,[a]);
    assert.equal(bus.listKnowledgeAssessments(target).writer_version,null);
    deny(()=>bus.listKnowledgeAssessments({...target,assessment_id:9999}),"KNOWLEDGE_ASSESSMENT_NOT_FOUND");
    const tiny=bus.listKnowledgeAssessments({...target,budget_chars:256});
    assert.deepEqual(tiny.assessments,[]);assert(tiny.required_chars!>256);assert.equal(tiny.next_cursor,null);assert(tiny.has_more);
    const sized=bus.listKnowledgeAssessments({...target,budget_chars:tiny.required_chars});
    assert.deepEqual(sized.assessments,[c]);assert.equal(sized.used_chars,JSON.stringify([c]).length);

    for(const order of ["recent","relevance"] as const) {
      const rows=bus.searchKnowledge({...scope,query:"Replay",order});
      assert.deepEqual(rows.items[0]!.assessment_summary,corrected.assessment_summary);
      assert.equal(rows.used_chars,JSON.stringify(rows.items).length);
      const limited=bus.searchKnowledge({...scope,query:"Replay",order,budget_chars:256});
      assert.deepEqual(limited.items,[]);assert(limited.required_chars!>256);
      assert.equal(bus.searchKnowledge({...scope,query:"Replay",order,budget_chars:limited.required_chars}).items.length,1);
    }
    assert.deepEqual(bus.getKnowledge({...scope,key:target.key})!.assessment_summary,corrected.assessment_summary);
    const changes=bus.knowledgeChanges(scope);
    assert.deepEqual(changes.items[0]!.assessment_summary,corrected.assessment_summary);
    assert.equal(changes.used_chars,JSON.stringify(changes.items).length);
    assert.deepEqual(bus.knowledgeChanges({...scope,after_cursor:source.id}).items,[]);
    const brief=bus.projectContext(scope);
    assert.deepEqual(brief.knowledge[0]!.assessment_summary,corrected.assessment_summary);
    const {knowledge,tasks,memories,decisions,git,owner_questions}=brief;
    assert.equal(brief.used_chars,JSON.stringify({knowledge,tasks,memories,decisions,git,owner_questions}).length);
    assert.equal(bus.projectContext({...scope,budget_chars:256}).knowledge.length,0);

    // Trusted UI writes need no registered operator, and cannot receive a forged actor field.
    const {by_agent,...operator}=report({verdict:"inconclusive",evidence:[]});
    const op=bus.assessKnowledgeAsOperator(operator).assessment;
    assert.equal(op.by_agent,LOCAL_GOAL_OPERATOR);assert.equal(op.origin,"local_operator");
    assert.equal(bus.listKnowledgeAssessments({...target,by_agent:LOCAL_GOAL_OPERATOR}).writer_version,1);
    deny(()=>bus.assessKnowledgeAsOperator({...operator,by_agent:"checker"}),"INVALID_INPUT");
    deny(()=>bus.assessKnowledge(report({by_agent:LOCAL_GOAL_OPERATOR})),"KNOWLEDGE_ASSESSMENT_FORBIDDEN");
    assert.deepEqual(state(),before);

    // Authority is checked even for an identical durable retry.
    const db=getDb();
    for(const change of ["removed_at=1","paused=1","project='other'","project='*'","team='other'","team='*'","team=NULL"]) {
      db.prepare(`UPDATE agents SET ${change} WHERE name='checker'`).run();
      deny(()=>bus.assessKnowledge(input),"KNOWLEDGE_ASSESSMENT_FORBIDDEN");
      db.prepare("UPDATE agents SET removed_at=NULL,paused=0,project=?,team=? WHERE name='checker'").run(scope.project,scope.team);
    }
    deny(()=>bus.assessKnowledge(report({by_agent:"absent"})),"KNOWLEDGE_ASSESSMENT_FORBIDDEN");
    for(const patch of [{team:"other"},{repo_id:"other"},{project:"other"},{knowledge_version:2},{key:"absent"}])
      deny(()=>bus.listKnowledgeAssessments({...target,...patch}),"KNOWLEDGE_ASSESSMENT_NOT_FOUND");
    deny(()=>bus.assessKnowledge(report({key:"absent"})),"KNOWLEDGE_ASSESSMENT_NOT_FOUND");

    const existing=count();
    for(const patch of [{unexpected:true},{expected_version:-1},{expected_version:Number.MAX_SAFE_INTEGER},{knowledge_version:0},
      {observed_at:Date.now()+60000},{observed_at:Infinity},{observed_at:1.5},{request_id:"not-uuid"},{origin:"local_operator"},
      {project:"*"},{project:" "},{team:null},{repo_id:null},{summary:" untrimmed"},{summary:"x".repeat(481)},
      {summary:"Bearer abcdefghijklmnop"},{summary:"api_key=abcdef"},{evidence:[]},
      {evidence:[{source:"document",ref:""}]},{evidence:[{source:"bad",ref:"test"}]},
      {evidence:[{source:"document",ref:"a",bad:true}]},
      {evidence:[{source:"url",ref:"https://user:pass@example.invalid"}]},
      {evidence:[{source:"document",ref:"a"},{source:"document",ref:"a",label:"not distinct"}]},
      {evidence:Array.from({length:9},(_,i)=>({source:"test",ref:String(i)}))}])
      deny(()=>bus.assessKnowledge(report({...patch,expected_version:patch.expected_version??2})),"INVALID_INPUT");
    for(const char of ["\n","\r","\0","\u007f","\u009f","\u202e","\u200b","\u2028","\u2029","\ud800","\udfff"]) {
      assert(!assessKnowledgeSchema.safeParse(report({summary:`bad${char}text`})).success);
      assert(!assessKnowledgeSchema.safeParse(report({evidence:[{source:"document",ref:`bad${char}text`}]})).success);
      assert(!assessKnowledgeSchema.safeParse(report({evidence:[{source:"document",ref:"literal",label:`bad${char}text`}]})).success);
    }
    assert(assessKnowledgeSchema.safeParse(report({summary:"Unicode \u{1f600}",evidence:[{source:"document",ref:" \u{1f600} "}]})).success);
    assert(!knowledgeAssessmentsSchema.safeParse({...target,before_id:1,assessment_id:1}).success);
    assert(!knowledgeAssessmentChangesSchema.safeParse({...scope,key:"lesson"}).success);
    assert(!knowledgeAssessmentChangesSchema.safeParse({...scope,knowledge_version:1}).success);
    assert.equal(count(),existing);

    const newer=bus.writeKnowledge({...write,expected_version:1,content:"New source revision"});
    assert.equal(bus.getKnowledge({...scope,key:target.key})!.assessment_summary,undefined);
    assert.equal(bus.listKnowledgeAssessments({...target,knowledge_version:2}).assessment_summary,null);
    assert.equal(bus.listKnowledgeAssessments({...target,knowledge_version:2,by_agent:"checker"}).writer_version,0);
    const historical=bus.assessKnowledge(report({expected_version:2,verdict:"inconclusive",evidence:[]})).assessment;
    assert.equal(historical.knowledge_id,source.id);
    const other=bus.writeKnowledge({...write,repo_id:"second"});
    const second=bus.assessKnowledge(report({repo_id:"second"})).assessment;
    assert.equal(second.knowledge_id,other.id);
    deny(()=>bus.listKnowledgeAssessments({...target,assessment_id:second.id}),"KNOWLEDGE_ASSESSMENT_NOT_FOUND");
    bus.register({name:"elsewhere",project:scope.project,team:"other"});
    bus.writeKnowledge({...write,by_agent:"elsewhere",team:"other"});
    bus.assessKnowledge(report({by_agent:"elsewhere",team:"other"}));
    assert.equal(bus.getKnowledge({...scope,key:target.key,version:1})!.assessment_summary!.current_reports,3);

    const feed=bus.knowledgeAssessmentChanges({project:scope.project,team:scope.team});
    assert.deepEqual(feed.items.map(r=>r.id),[a.id,b.id,c.id,op.id,historical.id,second.id]);
    assert(feed.items.slice(0,5).every(r=>r.historical));assert(!feed.items.at(-1)!.historical);
    assert.equal(feed.used_chars,JSON.stringify(feed.items).length);
    for(const item of feed.items) {
      assert.equal((item as unknown as Record<string,unknown>).evidence,undefined);
      assert(item.summary_preview.length<=160);assert.equal(item.verification,"reported_only");
      assert.equal(bus.listKnowledgeAssessments(item.lookup).assessments[0]!.id,item.id);
    }
    let cursor=0;const ids:number[]=[];
    do {
      const page=bus.knowledgeAssessmentChanges({...scope,after_cursor:cursor,limit:1});
      ids.push(...page.items.map(r=>r.id));cursor=page.next_cursor;
      if(!page.has_more) break;
    } while(true);
    assert.deepEqual(ids,[a.id,b.id,c.id,op.id,historical.id]);
    const empty=bus.knowledgeAssessmentChanges({...scope,after_cursor:cursor});assert.deepEqual(empty.items,[]);assert.equal(empty.next_cursor,cursor);
    const tinyFeed=bus.knowledgeAssessmentChanges({...scope,budget_chars:256});
    assert.deepEqual(tinyFeed.items,[]);assert.equal(tinyFeed.next_cursor,0);assert(tinyFeed.required_chars!>256);
    assert.equal(bus.knowledgeAssessmentChanges({...scope,budget_chars:tinyFeed.required_chars}).items[0]!.id,a.id);

    // A preview boundary may fall between UTF-16 halves, but must not emit an orphan surrogate.
    const unicode=bus.assessKnowledge(report({repo_id:"second",expected_version:1,summary:"x".repeat(159)+"\u{1f600}"+"tail"})).assessment;
    const unicodePreview=bus.knowledgeAssessmentChanges({...scope,repo_id:"second",after_cursor:second.id}).items[0]!;
    assert.equal(unicodePreview.id,unicode.id);assert.equal(unicodePreview.summary_preview,"x".repeat(159));
    assert.equal(bus.listKnowledgeAssessments({...target,repo_id:"second",assessment_id:unicode.id}).assessments[0]!.summary,unicode.summary);
    assert.equal(bus.knowledgeAssessmentChanges({...scope,key:target.key,knowledge_version:2}).items.length,0);

    // Existing knowledge identity accepts padded scopes. Do not normalize or narrow that identity here.
    const padded={project:" padded ",team:" team ",repo_id:" repo "};
    bus.writeKnowledge({...write,...padded});
    const paddedReport=bus.assessKnowledgeAsOperator({...operator,...padded,request_id:randomUUID()}).assessment;
    assert.equal(bus.listKnowledgeAssessments({...target,...padded}).assessments[0]!.id,paddedReport.id);
    const unteamed={project:"plain",repo_id:undefined,team:undefined};
    bus.register({name:"plain",project:unteamed.project});
    bus.writeKnowledge({...write,...unteamed,by_agent:"plain"});
    const plain=bus.assessKnowledge(report({...unteamed,by_agent:"plain"})).assessment;
    assert.equal(plain.team,null);assert.equal(plain.repo_id,null);
    assert.equal(bus.knowledgeAssessmentChanges({project:"plain"}).items[0]!.id,plain.id);

    // A failed append rolls back the entire operation, including the allocated row.
    const prior=count();
    db.exec("CREATE TRIGGER assessment_injected_failure AFTER INSERT ON knowledge_assessments BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
    deny(()=>bus.assessKnowledge(report({knowledge_version:2})),"INVALID_INPUT");assert.equal(count(),prior);
    db.exec("DROP TRIGGER assessment_injected_failure");
    const beforeRace=state();
    assert.deepEqual(await race(report({knowledge_version:2})),["KNOWLEDGE_ASSESSMENT_CONFLICT","ok"]);
    assert.equal(count(),prior+1);assert.deepEqual(state(),beforeRace);

    // Repeat migrations restore source protection; REPLACE cannot bypass it with recursive triggers off.
    db.exec("DROP TRIGGER knowledge_no_replace");closeDb();getDb();closeDb();
    const stable=getDb();stable.pragma("recursive_triggers=OFF");
    for(const table of ["knowledge_revisions","knowledge_assessments"]) {
      const rows=stable.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string,string|number|null>[];
      const row=rows[0]!,columns=Object.keys(row);
      const replace=stable.prepare(`INSERT OR REPLACE INTO ${table}(${columns.join(",")}) VALUES(${columns.map(k=>"@"+k).join(",")})`);
      assert.throws(()=>stable.prepare(`UPDATE ${table} SET summary='tampered' WHERE id=?`).run(row.id),/append-only/);
      assert.throws(()=>stable.prepare(`DELETE FROM ${table} WHERE id=?`).run(row.id),/append-only/);
      assert.throws(()=>replace.run({...row,summary:"tampered"}),/append-only/);
      assert.throws(()=>replace.run({...row,id:99999,summary:"changed id"}),/append-only/);
      assert.throws(()=>stable.prepare(`UPDATE OR REPLACE ${table} SET id=? WHERE id=?`).run(row.id,rows[1]!.id),/append-only/);
      if(table==="knowledge_assessments") {
        assert.throws(()=>replace.run({...row,id:99999,assessment_version:99,summary:"request collision"}),/append-only/);
        assert.throws(()=>replace.run({...row,id:99999,request_id:randomUUID(),summary:"stream collision"}),/append-only/);
      } else {
        // Collision destinations are protected even when the attempted source row has a different ID or stream.
        assert.throws(()=>replace.run({...rows[1]!,id:source.id}),/append-only/);
        assert.throws(()=>stable.prepare(`UPDATE OR REPLACE knowledge_revisions
          SET project=?,team=?,repo_id=?,key=?,version=? WHERE id=?`)
          .run(row.project,row.team,row.repo_id,row.key,row.version,rows[1]!.id),/append-only/);
        stable.prepare(`UPDATE knowledge_revisions SET ${columns.map(k=>`${k}=${k}`).join(",")} WHERE id=?`).run(source.id);
      }
      assert.deepEqual(stable.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),rows);
    }
    assert.equal(bus.getKnowledge({...scope,key:target.key})!.id,newer.id);
    const writes=()=>stable.prepare("SELECT total_changes() AS n").get();const priorReads=writes();
    bus.listKnowledgeAssessments(target);bus.knowledgeAssessmentChanges(scope);bus.getKnowledge({...scope,key:target.key});
    bus.searchKnowledge(scope);bus.projectContext(scope);bus.knowledgeChanges(scope);
    assert.deepEqual(writes(),priorReads);
    console.log("PASS knowledge assessment domain: exact sources, writer CAS/process race, replay, authority/operator, immutable ledger/source, scoped summaries/budgets and change feed");
  } finally {closeDb();if(old===undefined) delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=old;rmSync(dir,{recursive:true,force:true});}
}

if(process.argv.includes("--race")) {
  getDb();process.send!("ready");
  process.once("message",input=>{
    try {bus.assessKnowledge(input);process.send!("ok");}
    catch(error){process.send!(error instanceof BusError?error.code:String(error));}
    finally {closeDb();process.disconnect();}
  });
} else await suite();
