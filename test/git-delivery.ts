import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTask, listGitDelivery, recordGitDelivery, recordGitObservation, register } from "../src/bus.js";
import type { GitSnapshot } from "../src/core/project-context.js";
import { closeDb, getDb } from "../src/db.js";
import { BusError } from "../src/util/errors.js";

const scope={project:"delivery",team:"dev",repo_id:"repo"}, writer="writer", reviewer="reviewer";
const revision="a".repeat(40),result="b".repeat(40),other="c".repeat(40);
const snap:GitSnapshot={observed_at:100,head:revision.toUpperCase(),branch:"wip",target_ref:"main",target_sha:other,
  upstream:null,upstream_sha:null,dirty:{staged:0,unstaged:0,untracked:0,conflicted:0},changed_paths:[],
  ahead:null,behind:null,target_ancestor:null,consistent:true,errors:[],
  coverage:{files_truncated:false,ignored_files:false,remote:"unavailable"}};
const cites=[{source:"document",ref:"literal://unread\n<test>",label:"Unverified report"}];
const base=(observation_id:number)=>({...scope,by_agent:writer,request_id:randomUUID(),milestone:"tested",outcome:"succeeded",
  observation_id,expected_version:0,observed_at:110,target_ref:"main",summary:"Line one\n**literal**",evidence:cites});
const read={...scope,revision};
const deny=(fn:()=>unknown,code:string)=>assert.throws(fn,(e:unknown)=>e instanceof BusError && e.code===code);

async function race(a:unknown,b:unknown) {
  const children=[a,b].map(()=>fork(fileURLToPath(import.meta.url),["--writer"],{execArgv:["--import",import.meta.resolve("tsx")],
    env:{...process.env,AGENT_BUS_DIR:process.env.AGENT_BUS_DIR!},stdio:["ignore","ignore","inherit","ipc"]}));
  const signal=AbortSignal.timeout(15000);
  try {
    const exited=Promise.all(children.map(c=>once(c,"exit",{signal})));
    await Promise.all(children.map(c=>once(c,"message",{signal})));
    const results=Promise.all(children.map(c=>once(c,"message",{signal})));
    children[0]!.send(a as object);children[1]!.send(b as object);
    const [messages,exit]=await Promise.all([results,exited]);
    assert(exit.every(([code])=>code===0));
    return messages.map(([value])=>value).sort();
  } finally { for(const c of children) if(c.exitCode===null) c.kill(); }
}

async function suite() {
  const previous=process.env.AGENT_BUS_DIR,dir=mkdtempSync(join(tmpdir(),"bus-git-delivery-"));
  process.env.AGENT_BUS_DIR=dir;
  try {
    register({name:writer,project:"other"});register({name:reviewer,project:scope.project,team:scope.team});
    const task=createTask({requested_by:reviewer,project:scope.project,team:scope.team,title:"Track without changing task"});
    const taskBefore=getDb().prepare("SELECT * FROM tasks WHERE id=?").get(task.id);
    const observe=(patch:Partial<GitSnapshot>={},opts:Partial<typeof scope & {team?:string;task_id:number}>={})=>
      recordGitObservation({...scope,by_agent:reviewer,clone_id:"clone",worktree_id:"tree",...opts,observation:{...snap,...patch}}).id;
    const src=observe({changed_paths:["private/file"],coverage:{...snap.coverage,files_truncated:true}},{task_id:task.id});
    getDb().exec("DROP TABLE git_delivery_reports"); // upgrade a database containing pre-existing observations
    for(let i=0;i<2;i++){ closeDb();assert.deepEqual(listGitDelivery(read).items,[]); }
    const first=base(src);
    const saved=recordGitDelivery(first),v1=saved.record;
    assert.deepEqual(saved,{record:{id:v1.id,version:1,...scope,observation_id:src,revision,clone_id:"clone",worktree_id:"tree",
      source_observed_at:100,source_dirty:true,source_paths_truncated:true,task_id:task.id,milestone:"tested",outcome:"succeeded",
      target_ref:"main",environment:null,result_revision:null,integration_method:null,summary:first.summary,evidence:cites,
      by_agent:writer,observed_at:110,recorded_at:v1.recorded_at},replayed:false,provenance:"caller_reported",verified:false});
    assert(v1.recorded_at>=first.observed_at);
    const clean=observe({observed_at:120});
    const correction={...base(clean),outcome:"failed",by_agent:reviewer,expected_version:1,observed_at:130};
    const v2=recordGitDelivery(correction).record;
    assert.equal(v2.version,2);assert.equal(v2.source_observed_at,120);assert.equal(v2.source_dirty,false);assert.equal(v2.task_id,null);
    closeDb();assert.deepEqual(recordGitDelivery({...first,request_id:first.request_id.toUpperCase()}),{...saved,replayed:true});
    for(const patch of [{expected_version:1},{observation_id:clean},{outcome:"unknown"},{target_ref:"MAIN"},
      {summary:"changed"},{observed_at:111},{evidence:[{source:"url",ref:"new"}]}])
      deny(()=>recordGitDelivery({...first,...patch}),"GIT_DELIVERY_CONFLICT");
    deny(()=>recordGitDelivery({...correction,request_id:randomUUID()}),"GIT_DELIVERY_VERSION_CONFLICT");
    deny(()=>recordGitDelivery({...base(src),expected_version:2,observed_at:129}),"GIT_DELIVERY_STALE_EVIDENCE");
    const v3=recordGitDelivery({...base(clean),expected_version:2,observed_at:130,outcome:"unknown"}).record;
    assert.deepEqual(listGitDelivery({...read,revision:revision.toUpperCase()}).items,[v3]);
    assert.deepEqual(listGitDelivery({...read,before_id:v3.id}).items,[]);
    assert.deepEqual(listGitDelivery({...read,history:true}).items,[v3,v2,v1]);
    assert.deepEqual(listGitDelivery({...read,milestone:"pushed"}).items,[]);
    for (const op of ["UPDATE git_delivery_reports SET summary='mutated' WHERE id=?","DELETE FROM git_delivery_reports WHERE id=?"])
      assert.throws(()=>getDb().prepare(op).run(v1.id),/append-only/);

    // Upgrade an already-populated database that only had UPDATE/DELETE guards.
    const uncited=observe({head:other});
    getDb().exec("DROP TRIGGER IF EXISTS git_observation_no_replace");
    getDb().exec("DROP TRIGGER IF EXISTS git_delivery_no_replace");
    closeDb();
    const db=getDb();
    db.pragma("recursive_triggers=OFF");
    const stored=()=>db.prepare("SELECT * FROM git_delivery_reports ORDER BY id").all() as Record<string,string|number|null>[];
    const history=stored(),original=history[0]!;
    for(const id of [src,uncited]) {
      const source=()=>db.prepare("SELECT * FROM git_observations WHERE id=?").get(id) as Record<string,string|number|null>;
      const before=source(),fields=Object.keys(before);
      const replaceSource=db.prepare(`INSERT OR REPLACE INTO git_observations (${fields.join(",")})
        VALUES (${fields.map(k=>"@"+k).join(",")})`);
      assert.throws(()=>replaceSource.run({...before,observation:JSON.stringify({...snap,head:result})}),/git observations are append-only/);
      assert.deepEqual(source(),before);
    }
    assert.deepEqual(stored(),history);
    assert.deepEqual(recordGitDelivery(first),{...saved,replayed:true});
    const columns=Object.keys(original);
    const replace=db.prepare(`INSERT OR REPLACE INTO git_delivery_reports (${columns.join(",")})
      VALUES (${columns.map(k=>"@"+k).join(",")})`);
    for(const [reason, keys] of [
      ["row id",{id:v1.id,request_id:randomUUID(),target_ref:"other"}],
      ["request id",{id:null,request_id:first.request_id,target_ref:"other"}],
      ["stream version",{id:null,request_id:randomUUID(),target_ref:first.target_ref}],
    ] as const) {
      assert.throws(()=>replace.run({...original,...keys,summary:"replacement"}),/append-only/,reason);
      assert.deepEqual(stored(),history,reason);
    }

    for(const patch of [{milestone:"built"},{outcome:"approved"},{by_agent:"missing"},{expected_version:-1},{observed_at:Date.now()+60000},
      {observed_at:-1},{observed_at:1.5},{target_ref:" "},{target_ref:"refs/\nmain"},{environment:"prod"},
      {milestone:"deployed"},{milestone:"deployed",environment:"prod"},{milestone:"integrated",result_revision:result},
      {milestone:"integrated",integration_method:"merge"},{integration_method:"merge"},{result_revision:result.slice(1)},
      {result_revision:"f".repeat(64)},{evidence:[]},{evidence:[{source:"other",ref:" "}]},{evidence:[{source:"other",ref:"x",verified:true}]},
      {evidence:Array(11).fill(cites[0])},{evidence:Array(10).fill({source:"test",ref:'"'.repeat(1000)})},
      {summary:" "},{summary:"\uD800"},{request_id:"invalid"},{project:"*"},{verified:true}])
      deny(()=>recordGitDelivery({...base(src),...patch}),"by_agent" in patch?"UNKNOWN_AGENT":"INVALID_INPUT");
    for (const patch of [{revision:"abc"},{project:"*"},{before_id:0},{limit:101},{outcome:"succeeded"}])
      deny(()=>listGitDelivery({...read,...patch}),"INVALID_INPUT");

    const invalidSource="GIT_DELIVERY_SOURCE_INVALID";
    for(const bad of [999999,observe({head:null}),observe({head:"abcdef0"}),observe({consistent:false}),
      observe({errors:["private diagnostics"]}),observe({},{team:"other"}),observe({},{repo_id:"else"}),observe({},{project:"else"})])
      assert.throws(()=>recordGitDelivery({...base(bad)}),(e:unknown)=>e instanceof BusError && e.code===invalidSource &&
        e.message==="No usable Git observation in this exact scope.");
    const corrupt=Number(getDb().prepare(`INSERT INTO git_observations(project,team,repo_id,clone_id,worktree_id,by_agent,observed_at,recorded_at,observation)
      VALUES(?,?,?,?,?,?,0,0,?)`).run(scope.project,scope.team,scope.repo_id,"clone","tree",writer,"private malformed JSON").lastInsertRowid);
    deny(()=>recordGitDelivery(base(corrupt)),invalidSource);

    for(const milestone of ["implemented","reviewed","pushed"]) {
      assert.equal(recordGitDelivery({...base(src),milestone}).record.version,1);
    }
    for(const integration_method of ["squash","cherry_pick"]) {
      const report={...base(src),milestone:"integrated",result_revision:result.toUpperCase(),integration_method,target_ref:integration_method};
      const entry=recordGitDelivery(report).record;
      assert.equal(entry.revision,revision);assert.equal(entry.result_revision,result);assert.equal(entry.integration_method,integration_method);
      assert.deepEqual(listGitDelivery({...read,target_ref:integration_method}).items,[entry]);
      assert.equal(recordGitDelivery({...report,result_revision:result}).replayed,true);
    }
    const pre=recordGitDelivery({...base(src),milestone:"deployed",environment:"preprod",result_revision:result}).record;
    const prod=recordGitDelivery({...base(src),milestone:"deployed",environment:"prod",outcome:"unknown"}).record;
    assert.equal(pre.version,1);assert.equal(prod.version,1);
    assert.deepEqual(listGitDelivery({...read,environment:"preprod"}).items,[pre]);
    assert.deepEqual(listGitDelivery({...read,environment:"prod"}).items,[prod]);
    const different=observe({head:other});
    recordGitDelivery({...base(different),milestone:"deployed",environment:"prod",result_revision:result});
    assert.deepEqual(listGitDelivery({...read,environment:"prod"}).items,[prod]);
    assert.equal(listGitDelivery({...read,revision:other}).items.length,1);
    const long="f".repeat(64),longId=observe({head:long});
    assert.equal(recordGitDelivery({...base(longId),result_revision:"e".repeat(64)}).record.revision,long);

    const bareSrc=recordGitObservation({project:scope.project,repo_id:scope.repo_id,clone_id:"clone",worktree_id:"tree",
      by_agent:writer,observation:{...snap,dirty:{...snap.dirty,untracked:2}}}).id;
    const bare=recordGitDelivery({...first,observation_id:bareSrc,team:undefined}).record;
    assert.equal(bare.team,null);assert.equal(bare.source_dirty,true);
    assert.deepEqual(listGitDelivery({...read,team:undefined}).items,[bare]);
    deny(()=>recordGitDelivery({...base(bareSrc)}),invalidSource);
    assert.deepEqual(listGitDelivery({...read,project:"else"}).items,[]);
    assert.deepEqual(listGitDelivery({...read,repo_id:"else"}).items,[]);

    for(const history of [true,false]) {
      const all=listGitDelivery({...read,history}).items,pageIds:number[]=[];
      let cursor:number|null=null;
      do {
        const page=listGitDelivery({...read,history,limit:2,before_id:cursor??undefined});
        assert.equal(page.provenance,"caller_reported");assert.equal(page.verified,false);
        pageIds.push(...page.items.map(r=>r.id));cursor=page.next_cursor;assert.equal(page.has_more,cursor!==null);
      } while(cursor!==null);
      assert.deepEqual(pageIds,all.map(r=>r.id));
      assert.equal(new Set(all.map(r=>r.milestone)).size,6);
    }
    const racing={...base(src),target_ref:"race"};
    assert.deepEqual(await race(racing,{...racing,request_id:randomUUID(),by_agent:reviewer}),["GIT_DELIVERY_VERSION_CONFLICT","ok"]);
    assert.equal(listGitDelivery({...read,target_ref:"race",history:true}).items.length,1);
    const rollback={...base(src),target_ref:"rollback"};
    getDb().exec("CREATE TEMP TRIGGER abort_delivery AFTER INSERT ON git_delivery_reports BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
    assert.throws(()=>recordGitDelivery(rollback),/fixture rollback/);
    assert.deepEqual(listGitDelivery({...read,target_ref:"rollback",history:true}).items,[]);
    getDb().exec("DROP TRIGGER temp.abort_delivery");
    assert.equal(recordGitDelivery(rollback).replayed,false);
    assert.deepEqual(getDb().prepare("SELECT * FROM tasks WHERE id=?").get(task.id),taskBefore);
    assert.deepEqual(getDb().pragma("foreign_key_check"),[]);
    console.log("PASS isolated Git delivery streams: six stages, immutable scoped snapshots, provenance, replay, CAS race, lineage, chronology, pagination, migration and rollback");
  } finally {
    closeDb();if(previous===undefined) delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previous;
    rmSync(dir,{recursive:true,force:true});
  }
}

if(process.argv[2]==="--writer") {
  assert(process.send && process.env.AGENT_BUS_DIR);
  try {
    getDb();const ready=once(process,"message");process.send("ready");
    const [report]=await ready;
    try {recordGitDelivery(report);process.send("ok");}
    catch(e){if(!(e instanceof BusError)) throw e;process.send(e.code);}
  } finally {closeDb();process.disconnect();}
} else await suite();
