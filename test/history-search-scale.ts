import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { arch, platform } from "node:process";
import { join } from "node:path";
import { closeDb, getDb } from "../src/db.js";
import { getMessage, listDecisions, recordDecision, register, searchHistory, send } from "../src/bus.js";
import type { HistoryHit, HistorySearchInput } from "../src/core/history-search.js";
import type { MessageWorkInput } from "../src/core/message-work.js";

const target={project:"editor",team:"release",area:"app"}, unset={project:target.project};
const file="src/import/parser.ts", hash="a91f0b8", privateTail="DETAIL_ONLY_FIXTURE";
type Probe={name:string;input:HistorySearchInput;gold:number[];irrelevant?:number[];miss?:boolean;lexical?:boolean};
const ascending=(ids:number[])=>[...ids].sort((a,b)=>a-b);
const score=(ids:number[],gold:number[])=>({relevant:ids.filter(id=>gold.includes(id)).length,
  irrelevant:ids.filter(id=>!gold.includes(id)).length,omitted:gold.filter(id=>!ids.includes(id)).length});
type Metric={probe:string;first:ReturnType<typeof score>;three_pages:ReturnType<typeof score>;all:ReturnType<typeof score>;
  pages:number;empty_continuations:number;total_bytes:number;max_page_bytes:number};
const clock=()=>performance.now();
const ms=(n:number)=>Number(n.toFixed(3));
const percentile=(values:number[],p:number)=>ms([...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1]!);
const dirBefore=process.env.AGENT_BUS_DIR, cwd=process.cwd();

function seed(records:number){
  const db=getDb();
  for(const name of ["builder","lead"]) register({...target,name});
  const message=(content:string,work?:MessageWorkInput)=>send({from:"builder",to:"lead",thread_id:"fixture",content,work}).id;
  const decision=(text:string,rationale:string)=>recordDecision({...target,by_agent:"lead",decision:text,rationale}).id;
  const original=decision("Deploy before smoke","Temporary release exception.");
  const rule=recordDecision({...target,by_agent:"lead",decision:"Require smoke before deploy",supersedes_id:original}).id;
  const fix=message("Pause on decoder underrun rather than advancing the audio clock. "+"大".repeat(210)+" "+privateTail);
  const owner=message("Riley maintains src/parser.ts; Jo reviews format changes.");
  const rename=message("Rename src/frame.ts to src/timeline/frame.ts without changing decoder behavior.");
  const rejected=decision("Keep the journal","Rejected snapshot-only persistence: it loses interrupted edits.");
  const revision=message("Revision a91f0b8 changed only the import path; deployment not verified.");
  const work=(path:string,sha:string):MessageWorkInput=>({intent:"info",action_required:false,summary:"Fixture report",
    evidence:[{kind:"file",ref:path,label:"Reported path"},{kind:"commit",ref:sha,label:"Reported revision"}]});
  const report=message(privateTail,work(file+":31:2",hash.toUpperCase()));
  message("Reference-shaped noise",work("old/"+file,hash));message("Prefix only",work(file,hash+"abc"));
  const mention=message(file+" "+hash+" mentioned only in body; not structured evidence.");
  const quote="Verified the persisted edit sequence";
  const source=message(quote+" "+"大".repeat(210)+" "+privateTail);
  const sourced=recordDecision({...target,by_agent:"lead",decision:"Keep sequence checks",source:{kind:"message",message_id:source,quote}}).id;
  const handoff=message("Artifact handoff: reviewed import report.");
  const decoys=Array.from({length:9},(_,i)=>message("Artifact handoff reminder "+i+"; no reviewed report."));
  const m=db.prepare("INSERT INTO messages(from_agent,to_agent,kind,content,status,created_at,project,area,team,work_json) VALUES('builder','lead','msg',?,'pending',?,?,?,?,?)");
  const d=db.prepare("INSERT INTO decisions(by_agent,decision,project,area,team,created_at,updated_at) VALUES('lead',?,?,?,?,?,?)");
  const count=()=>Number(db.prepare("SELECT (SELECT count(*) FROM messages)+(SELECT count(*) FROM decisions)").pluck().get());
  const canary="boundary probe", sides=[
    ["foreign",target.area,target.team],[target.project,"other",target.team],[target.project,target.area,"other"],
    [target.project,null,target.team],[target.project,target.area,null],[target.project,null,null],
  ] as const;
  const sentinel="WRONG_SCOPE_FIXTURE", shadow=" decoder underrun a91f0b8 src/parser.ts deploy "+canary;
  const boundaries=sides.map(([project,area,team])=>{
    const label=area===null && team===null?"NULL-scope fixture":sentinel;
    return {project,area,team,msg:Number(m.run(label+shadow,42,project,area,team,JSON.stringify(work(file,hash))).lastInsertRowid),
      dec:Number(d.run(label+shadow,project,area,team,42,42).lastInsertRowid)};
  });
  const n=count();
  db.transaction(()=>{
    for(let i=n;i<records;i++){
      const team=i%7===0?"foreign":target.team;
      if(i%4===0)d.run(team==="foreign"?sentinel+shadow:"Track fixture "+i,target.project,target.area,team,i,i);
      else m.run(team==="foreign"?sentinel+shadow:"Checkpoint "+i,i,target.project,target.area,team,null);
    }
  })();
  assert.equal(count(),records);
  for(const other of boundaries){
    assert.throws(()=>getMessage({...target,message_id:other.msg,exact_scope:true}),/No message in the requested scope/);
    assert.deepEqual(listDecisions({...target,id:other.dec,status:"all",exact_scope:true}),[]);
  }
  const probes:Probe[]=[];
  function phrase(name:string,kind:HistoryHit["kind"],query:string,gold:number,more:Partial<HistorySearchInput>={}){
    probes.push({name,input:{...target,kind,query,...more},gold:[gold],lexical:true});
  }
  phrase("prior fix","message","decoder underrun",fix);
  phrase("file responsibility","message","src/parser.ts",owner);
  phrase("rename","message","src/timeline/frame.ts",rename);
  phrase("rejected approach","decision","snapshot-only",rejected);
  phrase("release rule","decision","deploy",rule);
  phrase("historical exception","decision","temporary release exception",original,{status:"superseded"});
  probes.push({name:"reported revision",input:{...target,kind:"message",query:hash},gold:[revision],irrelevant:[mention],lexical:true},
    {name:"paraphrase",input:{...target,kind:"message",query:"sound buffer starvation"},gold:[fix],miss:true,lexical:true},
    {name:"reported file AND commit",input:{...target,kind:"message",file_path:file,commit:hash},gold:[report]},
    {name:"stored source quote",input:{...target,kind:"decision",query:quote},gold:[sourced]},
    {name:"ambiguous handoff",input:{...target,kind:"message",query:"artifact handoff"},gold:[handoff],irrelevant:decoys},
    ...(["message","decision"] as const).map(kind=>({name:"NULL-scope "+kind,input:{...unset,kind,query:canary},
      gold:[kind==="message"?boundaries.at(-1)!.msg:boundaries.at(-1)!.dec]})));
  return {probes,source,quote};
}

// Resolve the lookup emitted by the public read, rather than reconstructing a
// permissive ID-only detail query. Compare excerpts to the actual matched field.
function checkDetail(hit:HistoryHit,input:HistorySearchInput,source:number,quote:string){
  const args=hit.lookup.arguments, idKey=hit.kind==="message"?"message_id":"id";
  assert.equal(hit.kind,input.kind);assert.equal(args[idKey],hit.id);assert.equal(args.exact_scope,true);
  for(const key of ["project","area","team"] as const) assert.equal(args[key],input[key]);
  assert(Array.from(hit.excerpt).length<=180 && hit.excerpt.length>0);assert(!hit.excerpt.includes(privateTail));
  const detail=hit.kind==="message"?(()=>{
    assert.equal(hit.lookup.tool,"get_message");
    assert(typeof args.message_id==="number");
    const {message:m}=getMessage({...args,message_id:args.message_id});assert("content" in m);
    if(input.file_path){
      assert.equal(hit.matched_field,"file_ref");assert.equal(hit.excerpt,file+":31:2");
      assert.deepEqual(m.work?.evidence?.map(e=>[e.kind,e.ref]),[["file",file+":31:2"],["commit",hash.toUpperCase()]]);
    }else{assert.equal(hit.matched_field,"content");assert(m.content.includes(hit.excerpt));
      if(input.query==="decoder underrun")assert.equal(Array.from(hit.excerpt).length,180);}
    assert.equal(hit.actor,m.from_agent);return m;
  })():(()=>{
    assert.equal(hit.lookup.tool,"list_decisions");const rows=listDecisions(args);assert.equal(rows.length,1);const d=rows[0]!;
    assert.equal(hit.actor,d.by_agent);assert.equal(hit.verification,d.source.verification);assert.equal(hit.status,d.status);
    assert.equal(d.status,input.status??"active");
    if(hit.matched_field==="source_text"){
      assert.equal(d.source.verification,"stored_message");assert.equal(d.source.message_id,source);assert.equal(d.source.text,quote);
      const {message:m}=getMessage({project:input.project,team:input.team,area:input.area,message_id:source,exact_scope:true});
      assert("content" in m && m.content.includes(quote));assert.equal(d.source.author,m.from_agent);
    }
    const value={decision:d.decision,rationale:d.rationale,source_text:d.source.text}[hit.matched_field as "decision"|"rationale"|"source_text"];
    assert(value?.includes(hit.excerpt));return d;
  })();
  assert.equal(detail.id,hit.id);assert.equal(detail.created_at,hit.created_at);
  for(const key of ["project","area","team"] as const)assert.equal(detail[key],input[key]??null);
}

for(const records of [1000,10000]){
  const dir=mkdtempSync(join(tmpdir(),"bus-search-scale-"));
  process.env.AGENT_BUS_DIR=dir;process.chdir(dir);
  try{
    // Fixed logical clock for source records; durations use performance.now().
    const realNow=Date.now;let ts=1700000000000;Date.now=()=>++ts;
    let fixture:ReturnType<typeof seed>;
    try{fixture=seed(records);}finally{Date.now=realNow;}
    const db=getDb(), sqlite=db.prepare("SELECT sqlite_version()").pluck().get();
    // Existing lexical control: exact-scope, fixture-only phrase search, not a runtime index.
    const started=clock();
    db.pragma("temp_store=MEMORY");
    db.exec("CREATE VIRTUAL TABLE temp.scope_lexical USING fts5(body,kind UNINDEXED,source_id UNINDEXED,state UNINDEXED)");
    db.prepare("INSERT INTO temp.scope_lexical SELECT content,'message',id,'active' FROM messages WHERE project=? AND team IS ? AND area IS ?")
      .run(target.project,target.team,target.area);
    db.prepare(`INSERT INTO temp.scope_lexical SELECT decision || ' ' || coalesce(rationale,'') || ' ' || coalesce(json_extract(source_json,'$.text'),''),
      'decision',id,CASE WHEN EXISTS(SELECT 1 FROM decisions n WHERE n.supersedes_id=d.id AND n.project=d.project AND n.team IS d.team AND n.area IS d.area) THEN 'superseded' ELSE 'active' END
      FROM decisions d WHERE project=? AND team IS ? AND area IS ?`).run(target.project,target.team,target.area);
    const buildMs=ms(clock()-started);
    const lexical=db.prepare("SELECT source_id FROM temp.scope_lexical WHERE scope_lexical MATCH ? AND kind=? AND state=? ORDER BY rank,source_id DESC LIMIT 8");
    const pageTimes:number[]=[], traversalTimes:number[]=[], metrics:Metric[]=[];
    let checked=0,lexicalFound=0,lexicalWrong=0;
    for(const p of fixture.probes){
      let cursor:number|undefined,pages=0,bytes=0,maxBytes=0,queryMs=0,emptyContinuations=0;
      const ids:number[]=[],first:number[]=[],budget:number[]=[];
      do{
        const start=clock(), page=searchHistory({...p.input,before_id:cursor,limit:8}), elapsed=clock()-start;
        pageTimes.push(elapsed);queryMs+=elapsed;pages++;
        assert(page.scanned<=256 && page.items.length<=8);assert(pages<=records+1);
        const json=JSON.stringify(page), length=Buffer.byteLength(json);bytes+=length;maxBytes=Math.max(maxBytes,length);
        assert(length<=8192,"fixture compact-page byte budget exceeded");
        assert(!json.includes("WRONG_SCOPE_FIXTURE") && !json.includes(privateTail));
        let previous=cursor??Infinity;
        for(const hit of page.items){
          assert(hit.id<previous && !ids.includes(hit.id));previous=hit.id;
          checkDetail(hit,p.input,fixture.source,fixture.quote);checked++;
          ids.push(hit.id);if(pages===1)first.push(hit.id);if(pages<=3)budget.push(hit.id);
        }
        if(page.next_before_id!==null){
          assert(page.next_before_id>0 && page.next_before_id< (cursor??Infinity) && page.next_before_id<=previous);
          if(!page.items.length)emptyContinuations++;
        }
        cursor=page.next_before_id??undefined;
      }while(cursor!==undefined);
      assert.deepEqual(ascending(ids),ascending([...(p.miss?[]:p.gold),...(p.irrelevant??[])]),p.name);
      traversalTimes.push(queryMs);
      metrics.push({probe:p.name,first:score(first,p.gold),three_pages:score(budget,p.gold),all:score(ids,p.gold),
        pages,empty_continuations:emptyContinuations,total_bytes:bytes,max_page_bytes:maxBytes});
      if(p.lexical){
        const hits=lexical.all('"'+p.input.query!.replaceAll('"','""')+'"',p.input.kind,p.input.status??"active") as {source_id:number}[];
        const lexicalIds=hits.map(h=>h.source_id);
        assert.deepEqual(ascending(lexicalIds),ascending(ids),"lexical/canonical evidence parity: "+p.name);
        const s=score(lexicalIds,p.gold);lexicalFound+=s.relevant;lexicalWrong+=s.irrelevant;
      }
    }
    assert(metrics.some(p=>p.empty_continuations>0));assert.equal(lexicalFound,7);
    const sum=(k:"first"|"three_pages"|"all")=>metrics.reduce((a,p)=>({relevant:a.relevant+p[k].relevant,irrelevant:a.irrelevant+p[k].irrelevant,omitted:a.omitted+p[k].omitted}),{relevant:0,irrelevant:0,omitted:0});
    console.log(JSON.stringify({records,node:process.version,sqlite,platform,arch,metrics,summary:{first:sum("first"),three_pages:sum("three_pages"),all:sum("all"),
      checked_expansions:checked,wrong_scope_hits:0,pages:pageTimes.length,max_page_bytes:Math.max(...metrics.map(m=>m.max_page_bytes)),
      total_page_bytes:metrics.reduce((n,m)=>n+m.total_bytes,0),page_ms_p50:percentile(pageTimes,.5),page_ms_p95:percentile(pageTimes,.95),
      traversal_ms_p50:percentile(traversalTimes,.5),traversal_ms_p95:percentile(traversalTimes,.95),
      lexical_first_page_gold:lexicalFound,lexical_first_page_irrelevant:lexicalWrong,lexical_build_ms:buildMs}}));
  }finally{closeDb();process.chdir(cwd);if(dirBefore===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=dirBefore;rmSync(dir,{recursive:true,force:true});}
}
