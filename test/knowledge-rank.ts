import assert from "node:assert/strict";
import { KnowledgeRankCursorError, rankedKnowledgeWindow } from "../src/core/knowledge-rank.js";

const input={project:"project",team:"core",repo_id:"app",query:"decoder underrun"};
const rows=Array.from({length:150},(_,i)=>({id:150-i,version:1,status:"active",kind:"lesson",pinned:0,title:"Decoder underrun",
  summary:i%5===0?"Keep the samples":i%5===1?"Discard the samples":"Duplicate",repo_id:"app"}));
const observed:Array<[number|undefined,number]>=[];
const read=(ceiling:number|undefined,limit:number)=>{
  observed.push([ceiling,limit]);
  return rows.filter(r=>ceiling===undefined || r.id<=ceiling).slice(0,limit);
};
const page=(cursor?:string,overrides:Partial<typeof input>={},namespace="local")=>
  rankedKnowledgeWindow({...input,...overrides,rank_cursor:cursor},namespace,read);
const first=page();
const same=rows[7]!;
same.pinned=1;
assert.equal(page().rows[0]?.id,same.id);
same.pinned=0;
assert.deepEqual(first.rows.slice(0,3).map(r=>r.summary),["Keep the samples","Discard the samples","Duplicate"]);
const tiny=first.finish(0); assert(tiny.has_more && tiny.next_rank_cursor===null);
assert.equal(first.finish(64).rank_window,64);
const cursor=first.finish(1).next_rank_cursor!;
assert.throws(()=>page(cursor+"\n"),KnowledgeRankCursorError);
for(const changed of [{team:"foreign"},{project:"other"},{repo_id:"other"},{query:"different"}])
  assert.throws(()=>page(cursor,changed),KnowledgeRankCursorError);
assert.throws(()=>page(cursor,{},"another workspace"),KnowledgeRankCursorError);
assert.throws(()=>page(cursor.replace(":1:",":2:")),KnowledgeRankCursorError);
assert.throws(()=>page("r1:1:0:"+ "a".repeat(64)),KnowledgeRankCursorError);
const stale=rows.splice(10,1)[0]!;assert.throws(()=>page(cursor),KnowledgeRankCursorError);rows.splice(10,0,stale);
const seen:number[]=[first.rows[0]!.id];
let current:string|null=cursor;
rows.unshift({...rows[0]!,id:151}); // A new non-superseding entry is outside the anchored candidate window.
while(current) {
  const p=page(current), output=p.rows.slice(0,7);
  seen.push(...output.map(r=>r.id));
  const end=p.finish(output.length);assert.equal(end.next_cursor,null);
  current=end.next_rank_cursor;assert.equal(end.has_more,current!==null);
}
assert.deepEqual([...seen].sort((a,b)=>b-a),rows.slice(1).map(r=>r.id));
assert(observed.every(([,limit])=>limit===65));
// Superseding a revision before entering the next window must not serve that obsolete revision.
const boundary=page().finish(64).next_rank_cursor!;
const older=rows.splice(70,1)[0]!;
assert(!page(boundary).rows.some(r=>r.id===older.id));
assert.throws(()=>page().finish(65));
console.log("PASS relevance windows: bounded candidates, distinct and contradictory summaries, cursor binding, later writes, lossless paging and zero-budget retry");
