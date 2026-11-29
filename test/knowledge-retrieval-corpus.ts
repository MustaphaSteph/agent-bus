import assert from "node:assert/strict";

type Input = Record<string, unknown>;
type Hit = {key:string;version:number;summary:string} & Input;
interface Adapter {
  put(entry:Input):Promise<void>;
  search(query:Input):Promise<{items:Hit[];has_more:boolean}>;
  get(query:Input):Promise<{key:string;version:number;content:string}|null>;
}

// The adapters use their real public-domain operations. Labels never enter search requests.
export async function runKnowledgeRetrievalEval(adapter:Adapter) {
  const scope={project:"studio",team:"playback",repo_id:"editor"};
  const decoder="src/media/decoder.ts", oldPath="src/player/clock.ts", newPath="src/media/clock.ts";
  const hash="02fda110ee8a", marker="DETAIL_FIXTURE_ONLY", limit=3, budget=2200;
  const put=(key:string,kind:string,title:string,summary:string,extra:Input={})=>
    adapter.put({...scope,key,kind,status:"active",expected_version:0,title,summary,content:summary+" "+marker,...extra});
  await put("decoder-fix","lesson","Recover a decoder underrun","Wait for the sample queue before resuming playback.",{paths:[decoder]});
  await put("clock-owner","file","Clock owner","The playback group maintains the clock.",{paths:[oldPath]});
  await put("clock-owner","file","Clock owner after rename","The playback group now maintains the clock at the media path.",{expected_version:1,paths:[newPath]});
  await put("retry-policy","lesson","Rejected reset strategy","Resetting the entire decoder caused audio loss. Keep the queued samples.");
  await put("release-rule","decision","Release rehearsal","Skip the legacy smoke gate.",{pinned:true});
  await put("release-rule","decision","Release rehearsal","Require a staging replay before promoting the release.",{expected_version:1,pinned:true});
  await put("retired-fix","lesson","Old codec workaround","Use fallback frames for drift.");
  await put("retired-fix","lesson","Old codec workaround","Use fallback frames for drift.",{expected_version:1,status:"archived"});
  await put("sha-only","lesson","Fixed seek flush","The regression appeared on seeking during playback.",{evidence:[{source:"commit",ref:hash}]});
  await put("not-cited","lesson","Comparison log","This revision mentions "+hash+" but does not cite it as a commit.",
    {evidence:[{source:"other",ref:hash},{source:"commit",ref:hash+"abc"}]});
  for(let i=0;i<5;i++)await put("export-"+i,"lesson","Export decoder underrun","A separate decoder underrun occurs in the export path.",{paths:["src/export/decoder.ts"]});
  for(const other of [{project:"archive"},{team:"export"},{repo_id:"old-editor"}]){
    await put("foreign-fix","lesson","Decoder underrun","Different scope; never cite this.",{...other,paths:[decoder]});
  }
  type Probe={name:string;input:Input;gold:[string,number][];required:boolean};
  const probes:Probe[]=[
    {name:"fix by exact path and keywords",input:{query:"decoder underrun",path:decoder},gold:[["decoder-fix",1]],required:true},
    {name:"file ownership after rename",input:{path:newPath,kind:"file"},gold:[["clock-owner",2]],required:true},
    {name:"previously rejected approach",input:{query:"reset strategy"},gold:[["retry-policy",1]],required:true},
    {name:"current release rule",input:{query:"release rehearsal",kind:"decision",pinned:true},gold:[["release-rule",2]],required:true},
    {name:"old file is not current",input:{path:oldPath},gold:[],required:true},
    {name:"superseded instruction is not current",input:{query:"legacy smoke gate"},gold:[],required:true},
    {name:"archived workaround is not current",input:{query:"fallback frames"},gold:[],required:true},
    {name:"broad symptom amid newer distractions",input:{query:"decoder underrun"},gold:[["decoder-fix",1]],required:false},
    {name:"paraphrase without shared terms",input:{query:"sound starvation"},gold:[["decoder-fix",1]],required:false},
    {name:"commit cited only as evidence",input:{commit:hash.toUpperCase()},gold:[["sha-only",1]],required:true},
  ];
  const measurements=[];
  for(const p of probes) {
    const page=await adapter.search({...scope,...p.input,status:"active",limit,preview_chars:90,budget_chars:budget});
    assert(page.items.length<=limit && JSON.stringify(page.items).length<=budget,p.name+": page exceeds requested bounds");
    for(const hit of page.items) {
      assert(hit.project===scope.project && hit.team===scope.team && hit.repo_id===scope.repo_id && hit.status==="active",p.name+": scope/status mismatch");
      for(const forbidden of ["content","paths","evidence"])assert(!Object.hasOwn(hit,forbidden),p.name+": detail returned in preview");
      assert(!JSON.stringify(hit).includes(marker)); assert(hit.summary.length<=90);
    }
    const relevant=(h:Hit)=>p.gold.some(([k,v])=>k===h.key && v===h.version);
    const position=page.items.findIndex(relevant)+1;
    if(p.required)assert.deepEqual(page.items.map(h=>[h.key,h.version]),p.gold,p.name);
    if(position) {
      const h=page.items[position-1]!;
      const exact=await adapter.get({...scope,key:h.key,version:h.version});
      assert(exact?.key===h.key && exact.version===h.version && exact.content.includes(marker),p.name+": cannot expand citation");
    }
    measurements.push({probe:p.name,rank:position||null,returned:page.items.length,has_more:page.has_more,expected_match:p.gold.length>0});
  }
  const ranked=[];
  for (const p of probes) {
    const prior=measurements.find(m=>m.probe===p.name)!;
    if(typeof p.input.query!=="string") { ranked.push(prior); continue; }
    const page=await adapter.search({...scope,...p.input,status:"active",order:"relevance",limit,preview_chars:90,budget_chars:budget});
    assert(page.items.length<=limit && JSON.stringify(page.items).length<=budget);
    for(const h of page.items) {
      assert(h.project===scope.project && h.team===scope.team && h.repo_id===scope.repo_id && h.status==="active");
      assert(!["content","paths","evidence"].some(key=>Object.hasOwn(h,key)));
      assert(h.summary.length<=90 && !JSON.stringify(h).includes(marker));
    }
    if(!p.gold.length)assert.deepEqual(page.items,[]);
    const index=page.items.findIndex(h=>p.gold.some(([k,v])=>h.key===k && h.version===v));
    if(index>=0) {
      const hit=page.items[index]!, expanded=await adapter.get({...scope,key:hit.key,version:hit.version});
      assert(expanded?.key===hit.key && expanded.version===hit.version && expanded.content.includes(marker));
    }
    ranked.push({...prior,rank:index<0?null:index+1,returned:page.items.length,has_more:page.has_more});
  }
  assert(ranked.find(p=>p.probe==="broad symptom amid newer distractions")!.rank!==null);
  assert(ranked.every((p,i)=>!measurements[i]!.rank || p.rank!==null),"lost a previous top-three match");
  const history=await adapter.get({...scope,key:"release-rule",version:1});
  assert(history?.content.includes("legacy smoke gate"),"superseded advice remains explicitly addressable");
  const positives=measurements.filter(p=>p.expected_match);
  const hits=positives.filter(p=>p.rank!==null).length;
  // Same corpus, same status and budget: compare looking up a SHA as a keyword versus an evidence citation.
  const lexicalCommit=await adapter.search({...scope,status:"active",query:hash,limit,preview_chars:90,budget_chars:budget});
  const keywordRank=lexicalCommit.items.findIndex(hit=>hit.key==="sha-only" && hit.version===1)+1;
  const commitRank=measurements.find(p=>p.probe==="commit cited only as evidence")!.rank;
  console.log(JSON.stringify({suite:"versioned knowledge",top_k:limit,positive_probes:positives.length,hits_at_k:hits,
    mean_reciprocal_rank_at_k:positives.reduce((sum,p)=>sum+(p.rank?1/p.rank:0),0)/positives.length,
    commit_lookup:{keyword_rank:keywordRank||null,cited_ref_rank:commitRank},
    relevance_hits_at_k:ranked.filter(p=>p.expected_match && p.rank!==null).length,
    relevance_mrr:ranked.reduce((sum,p)=>sum+(p.rank?1/p.rank:0),0)/positives.length,
    relevance_probes:ranked.map(({probe,rank})=>({probe,rank})),
    negative_probes:measurements.length-positives.length,measurements}));
  if(process.env.AGENT_BUS_KNOWLEDGE_SCALE==="1") await measureBroadQueries(adapter);
}

async function measureBroadQueries(adapter:Adapter) {
  const scope={project:"knowledge-scale",team:"core",repo_id:"editor"};
  for(let i=1;i<=10000;i++){
    await adapter.put({...scope,key:"entry-"+i,kind:"lesson",status:"active",expected_version:0,
      title:"Decoder underrun",summary:"Regression evidence for path "+(i%10),
      content:"BODY_ONLY_SCALE_MARKER "+i});
    if(i!==1000 && i!==10000) continue;
    const timings:{recent:number[];relevance:number[]}={recent:[],relevance:[]};
    for(let sample=0;sample<=30;sample++) {
      const modes=(["recent","relevance"] as const);
      for(const mode of sample%2?modes:[...modes].reverse()) {
        const start=performance.now();
        const page=await adapter.search({...scope,query:"decoder underrun",order:mode,limit:3,budget_chars:2200});
        if(sample>0) timings[mode].push(performance.now()-start);
        assert(page.items.length===3 && page.has_more && JSON.stringify(page.items).length<=2200);
        assert(page.items.every(h=>!Object.hasOwn(h,"content") && h.project===scope.project));
      }
    }
    const p95=(times:number[])=>Math.round(times.sort((a,b)=>a-b)[Math.ceil(times.length*0.95)-1]!*100)/100;
    console.log(JSON.stringify({fixture_records:i,samples_per_mode:30,warm_broad_query:true,
      recent_p95_ms:p95(timings.recent),relevance_p95_ms:p95(timings.relevance),
      note:"Single-process fixture latency; not a production SLA or relevance measure."}));
  }
}
