import { createHash } from "node:crypto";

const windowSize = 64;
type Query = {
  project:string; team?:string|null; repo_id?:string|null; kind?:string|null; path?:string|null; query?:string|null;
  status?:string|null; commit?:string|null; task_id?:number|null; pinned?:boolean|null; rank_cursor?:string|null;
};
type Candidate = {
  id:number; version:number; status:string; kind:string; title:string; summary:string; pinned:unknown; repo_id?:string|null;
};

export class KnowledgeRankCursorError extends Error {
  constructor() { super("Invalid or changed relevance cursor. Restart the search without a cursor."); }
}
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const positive=(n:number)=>Number.isSafeInteger(n) && n>0;

function prioritize<T extends Candidate>(rows:T[],query:string):T[] {
  const words=[...new Set(query.trim().toLowerCase().split(/\s+/))];
  const repeats=new Map<string,number>();
  // Keep every match. Prefer a pinned representative when descriptions repeat.
  rows=[...rows].sort((a,b)=>Number(Boolean(b.pinned))-Number(Boolean(a.pinned)) || b.id-a.id);
  const scored=rows.map(row=>{
    const group=JSON.stringify([row.repo_id??null,row.kind,row.status,row.title,row.summary]);
    const round=repeats.get(group)??0; repeats.set(group,round+1);
    const title=row.title.toLowerCase(),summary=row.summary.toLowerCase();
    return {row,round,titleHits:words.filter(w=>title.includes(w)).length,summaryHits:words.filter(w=>summary.includes(w)).length};
  });
  scored.sort((a,b)=>a.round-b.round || Number(b.row.status==="active")-Number(a.row.status==="active") ||
    Number(Boolean(b.row.pinned))-Number(Boolean(a.row.pinned)) || b.titleHits-a.titleHits || b.summaryHits-a.summaryHits || b.row.id-a.row.id);
  return scored.map(s=>s.row);
}

// Storage must apply its normal authorization, exact filters and current-revision rules before this callback.
export function rankedKnowledgeWindow<T extends Candidate>(input:Query,namespace:string,load:(ceiling:number|undefined,limit:number)=>T[]) {
  const query=input.query?.trim();
  if (!query) throw new KnowledgeRankCursorError();
  const filter=[namespace,input.project,input.team??null,input.repo_id??null,input.kind??null,input.path??null,
    query,input.status??null,input.commit?.toLowerCase()??null,input.task_id??null,input.pinned??null];
  let ceiling:number|undefined,offset=0,proof:string|undefined;
  if (input.rank_cursor!==undefined && input.rank_cursor!==null) {
    const parts=/^r1:([1-9]\d{0,15}):([1-9]\d?):([a-f0-9]{64})$/.exec(input.rank_cursor);
    if (!parts || parts[0]!==input.rank_cursor) throw new KnowledgeRankCursorError();
    ceiling=Number(parts[1]); offset=Number(parts[2]); proof=parts[3]!;
    if (!positive(ceiling) || offset>windowSize) throw new KnowledgeRankCursorError();
  }
  const read=(upper:number|undefined)=>{
    const raw=load(upper,windowSize+1);
    if (raw.length>windowSize+1 || raw.some((r,i)=>!positive(r.id) || (upper!==undefined && r.id>upper) || (i>0 && r.id>=raw[i-1]!.id)))
      throw new Error("Invalid relevance candidate order.");
    return {rows:raw.slice(0,windowSize),more:raw.length>windowSize};
  };
  let block=read(ceiling);
  const signature=(rows:T[],anchor:number|undefined,n:number)=>digest(["knowledge-rank-v1",filter,anchor,n,rows.map(r=>[r.id,r.version])]);
  if(proof && (offset>block.rows.length || proof!==signature(block.rows,ceiling,offset))) throw new KnowledgeRankCursorError();
  if(offset===windowSize) {
    const last=block.rows.at(-1)!;
    block=block.more ? read(last.id-1) : {rows:[],more:false};
    offset=0;
  }
  const anchor=block.rows[0]?.id;
  const rows=prioritize(block.rows,query).slice(offset);
  return {rows,finish(returned:number) {
    if (!Number.isSafeInteger(returned) || returned<0 || returned>rows.length) throw new Error("Invalid relevance result count.");
    const consumed=offset+returned,more=returned<rows.length || block.more;
    // An under-budget first entry hasn't been consumed. Retry the original request with more room.
    const next=more && returned>0 ? "r1:"+anchor+":"+consumed+":"+signature(block.rows,anchor,consumed) : null;
    return {order:"relevance" as const,rank_window:windowSize,next_rank_cursor:next,next_cursor:null,has_more:more,truncated:more};
  }};
}
