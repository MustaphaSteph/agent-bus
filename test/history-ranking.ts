import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, getDb } from "../src/db.js";
import { createTask, deleteTeam, getMessage, recordDecision, register, searchHistory, send } from "../src/bus.js";
import type { HistorySearchInput } from "../src/core/history-search.js";
import { messageWorkSchema, type MessageWorkInput } from "../src/core/message-work.js";

// This experiment creates a TEMP index only for a synthetic scope. The gold
// labels evaluate returned citations; they are never supplied to the ranker.
const dir=mkdtempSync(join(tmpdir(),"agent-bus-ranking-"));
process.env.AGENT_BUS_DIR=dir;
const scope={project:"studio",team:"engine",area:"import"};
type Probe={name:string; kind:"message"|"decision"; text:string; filters:Partial<HistorySearchInput>; gold:number[]};
const pages=(input:HistorySearchInput)=>{
  const ids=new Set<number>(); let cursor:number|null=null;
  do {
    const page=searchHistory({...input,before_id:cursor??undefined,limit:20});
    for(const row of page.items) ids.add(row.id);
    cursor=page.next_before_id;
  } while(cursor!==null);
  return ids;
};
try {
  for(const name of ["builder","reviewer"]) register({name,...scope});
  register({name:"other",...scope,team:"foreign"});
  const msg=(content:string,work?:MessageWorkInput,from="builder")=>send({from,to:"reviewer",content,work}).id;
  const report=(evidence:MessageWorkInput["evidence"],task_id?:number):MessageWorkInput=>({
    intent:"info",action_required:false,summary:"Fixture report",evidence,task_id,
  });
  const task=(title:string)=>createTask({...scope,requested_by:"builder",title}).id;
  const target=task("Repair import parser"),other=task("Repair export parser");
  const file="src/import/parser.ts",hash="e71a9bdb01";
  const fileId=msg("Line handling regression for import parser",report([{kind:"file",label:"Changed file",ref:file+":31"}]));
  const shaId=msg("That revision contains the fix but has not been deployed.",report([{kind:"commit",label:"Checked revision",ref:hash}]));
  const taskId=msg("Rollback verified on a disposable import fixture.",report([],target));
  const choice=(by_agent:string,decision:string,supersedes_id?:number)=>recordDecision({...scope,by_agent,decision,supersedes_id}).id;
  const stale=choice("builder","Allow skipping smoke gate"),active=choice("builder","Keep the smoke gate",stale);
  const a=choice("builder","Retention window proposal: keep 7 days"),b=choice("reviewer","Retention window proposal: keep 30 days");
  const decoder=msg("Pause the clock on decoder underrun.");
  // Shorter and newer hard negatives share words but do not cite the same entity.
  for(let i=0;i<12;i++){
    msg(file+" "+hash+" rollback",report([{kind:"file",label:"Different path",ref:"old/"+file},
      {kind:"commit",label:"Different SHA",ref:hash+"abc"}],other));
  }
  msg("smoke gate "+hash+" "+file,undefined,"other");
  const db=getDb();
  const damaged=msg("Legacy body remains readable");
  db.prepare("UPDATE messages SET work_json=? WHERE id=?").run("{invalid",damaged);
  const fieldProbe=msg("Structured fields", {intent:"request",action_required:true,summary:"Facet one",requested_action:"Field two"});
  const decisionProbe=recordDecision({...scope,by_agent:"builder",decision:"Stored decision",rationale:"Facet three",
    source:{kind:"external_quote",text:"Field four",reference:"fixture",author:"tester"}}).id;
  db.pragma("temp_store=MEMORY");
  db.exec("CREATE VIRTUAL TABLE temp.probe_index USING fts5(body,kind UNINDEXED,source_id UNINDEXED)");
  const bindings=[scope.project,scope.team,scope.area];
  const build=()=>{
    db.exec("DELETE FROM temp.probe_index");
    const put = db.prepare("INSERT INTO temp.probe_index VALUES(?,?,?)");
    const messages=db.prepare("SELECT id,content,work_json FROM messages WHERE project=? AND team IS ? AND area IS ?");
    for(const row of messages.all(...bindings) as {id:number;content:string;work_json:string|null}[]) {
      let raw:unknown;
      try { raw=JSON.parse(row.work_json??"null"); } catch { raw=null; }
      const work=messageWorkSchema.safeParse(raw).data;
      put.run([row.content,work?.summary,work?.requested_action,...(work?.evidence??[]).map(e=>e.ref)].filter(Boolean).join(" "),"message",row.id);
    }
    db.prepare(`INSERT INTO temp.probe_index SELECT decision || ' ' || coalesce(rationale,'') || ' ' ||
      coalesce(CASE WHEN json_valid(source_json) THEN json_extract(source_json,'$.text') END,''),'decision',id
      FROM decisions WHERE project=? AND team IS ? AND area IS ?`).run(...bindings);
  };
  db.transaction(build)();
  const lexical=(kind:string,query:string)=>(
    db.prepare("SELECT source_id FROM temp.probe_index WHERE probe_index MATCH ? AND kind=? ORDER BY rank,source_id DESC")
      .all('"'+query.replaceAll('"','""')+'"',kind) as {source_id:number}[]
  ).map(hit=>hit.source_id);
  assert.deepEqual(lexical("message","Legacy body remains readable"),[damaged]);
  for(const phrase of ["Facet one","Field two"]) assert.deepEqual(lexical("message",phrase),[fieldProbe]);
  for(const phrase of ["Facet three","Field four"]) assert.deepEqual(lexical("decision",phrase),[decisionProbe]);
  const probes:Probe[]=[
    {name:"same basename in an old tree",kind:"message",text:file,filters:{file_path:file},gold:[fileId]},
    {name:"longer SHA and plain-text mentions",kind:"message",text:hash,filters:{commit:hash},gold:[shaId]},
    {name:"same action on another task",kind:"message",text:"rollback",filters:{task_id:target},gold:[taskId]},
    {name:"active release policy",kind:"decision",text:"smoke gate",filters:{query:"smoke gate"},gold:[active]},
    {name:"competing active proposals",kind:"decision",text:"retention window",filters:{query:"retention window"},gold:[a,b]},
    {name:"paraphrase with no shared words",kind:"message",text:"audio buffer starvation",filters:{query:"audio buffer starvation"},gold:[decoder]},
  ];
  let rawRecall=0,gatedRecall=0,rawWrong=0,gatedWrong=0;
  for(const p of probes){
    const ranked=lexical(p.kind,p.text);
    const allowed=pages({...scope,kind:p.kind,...p.filters});
    const selected=ranked.filter(id=>allowed.has(id)).slice(0,3);
    const recall=(list:number[])=>p.gold.filter(id=>list.includes(id)).length/p.gold.length;
    rawRecall+=recall(ranked.slice(0,3)); gatedRecall+=recall(selected);
    rawWrong+=ranked.slice(0,3).filter(id=>!p.gold.includes(id)).length;
    gatedWrong+=selected.filter(id=>!p.gold.includes(id)).length;
    assert.deepEqual([...selected].sort((x,y)=>x-y),p.name.startsWith("paraphrase")?[]:[...p.gold].sort((x,y)=>x-y),p.name);
  }
  assert(gatedRecall>rawRecall); assert(rawWrong>0); assert.equal(gatedWrong,0);
  console.log(JSON.stringify({probes:probes.length,top_k:3,raw_macro_recall:rawRecall/probes.length,canonical_filtered_macro_recall:gatedRecall/probes.length,
    raw_irrelevant:rawWrong,filtered_irrelevant:gatedWrong,conflicting_sources_retained:2,paraphrase_misses:1}));
  // Snapshot after indexing, before a supersession, a text repair and a source
  // deletion. The last two are simulated maintenance, not public edit APIs.
  const latest=choice("builder","Replace the smoke gate with staging checks",active);
  assert(lexical("decision","smoke gate").includes(active)); assert(!lexical("decision","smoke gate").includes(latest));
  assert.deepEqual([...pages({...scope,kind:"decision",query:"smoke gate"})],[latest]);
  db.prepare("UPDATE messages SET content=? WHERE id=?").run("Fixed clock",decoder);
  assert(lexical("message","decoder underrun").includes(decoder));
  assert.equal(pages({...scope,kind:"message",query:"decoder underrun"}).size,0);
  db.prepare("DELETE FROM messages WHERE id=?").run(shaId);
  assert(lexical("message",hash).includes(shaId)); assert.equal(pages({...scope,kind:"message",commit:hash}).size,0);
  db.transaction(build)();
  assert(!lexical("message",hash).includes(shaId)); assert(!lexical("message","decoder underrun").includes(decoder));
  assert(lexical("decision","smoke gate").includes(latest));
  deleteTeam({...scope,force:true});
  assert(lexical("message",file).includes(fileId),"old scope still has indexed terms");
  assert.throws(()=>getMessage({...scope,message_id:fileId,exact_scope:true}),/No message in the requested scope/);
  assert.equal(pages({...scope,kind:"message",file_path:file}).size,0);
  db.transaction(build)(); assert.equal(lexical("message",file).length,0);
  const tempIndex = "SELECT name FROM sqlite_temp_master WHERE name='probe_index'";
  assert(db.prepare(tempIndex).get()); closeDb(); assert.equal(getDb().prepare(tempIndex).get(),undefined);
  console.log("PASS stale-index counterexamples: supersession, missing new source, repaired text, deletion, team unscoping, explicit rebuild and temporary index disposal");
} finally {closeDb();rmSync(dir,{recursive:true,force:true});}
