import assert from "node:assert/strict";
import { memoryJobsPage, memoryReviewConflictPage, parseMemoryReviewRequest, parseMemoryPublishRequest } from "../src/ui/memory-jobs.js";
import { buildMemoryLesson } from "../src/core/memory-publication.js";
import { parseMemoryProposal } from "../src/core/memory-proposal.js";

const link = (query:string)=>new URL("/memory-jobs?"+query,"http://127.0.0.1");
const base="project=one&job_id=5";
const body="expected_version=3&decision=keep";
const parse=(q=base,b=body)=>parseMemoryReviewRequest(link(q),new URLSearchParams(b));
assert.deepEqual(parse(base+"&team=&review=unreviewed",body+"&csrf_token=a"),{
  input:{job_id:5,project:"one",expected_version:3,decision:"keep"},token:"a",
});
for(const q of [base+"&project=other",base+"&before_id=4",base+"&review=unknown",base+"&team=*",base+"&area=%00a",base+"&decision=keep","job_id=01","job_id=9007199254740992"])
  assert.throws(()=>parse(q));
for(const b of [body+"&actor=owner",body+"&project=one",body+"&job_id=5",body+"&decision=dismiss",
  body+"&csrf_token=a&csrf_token=b","expected_version=3&decision=approve","expected_version=-1&decision=keep"])
  assert.throws(()=>parse(base,b));
const job={id:5,version:3,state:"proposed",task_id:1,source_event_id:8,milestone:"completed",project:"one",area:null,team:null};
const data={enabled:true,job,proposal:{kind:"fact",summary:"Unverified fixture",evidence_event_ids:[8]},authority:"unapproved"};
const detail=(override:object,edit?:{token?:string})=>memoryJobsPage(link(base),()=>({...data,...override}),"/","",edit);
assert(!(await detail({})).html.includes('method="post"'));
const writable=await detail({},{token:"token-only-for-form"});
assert.match(writable.html,/name="expected_version" value="3"/);
assert.match(writable.html,/type="hidden" name="csrf_token"/);
assert(!/action="[^"]*token-only-for-form/.test(writable.html));
for(const decision of ["keep","dismiss"]) {
  const review={decision,reviewed_at:1000,source_version:3}, current={...job,version:4,review};
  const done=await detail({job:current},{token:"never-for-reviewed"});
  assert.equal(done.status,200);assert(!done.html.includes('method="post"'));assert(!done.html.includes("never-for-reviewed"));
  assert.match(done.html,/Unapproved fact/);
  for(const invalid of [{decision:"approved"},{source_version:2},{reviewed_at:"yesterday"}])
    assert.equal((await detail({job:{...current,review:{...review,...invalid}}},{})).status,502);
}
assert.equal((await detail({authority:"verified"},{})).status,502);
assert.deepEqual(parse(base+"&area=release%20").input.area,"release ");
assert.throws(()=>parse(base+"&area=%20"));
const mismatch=await detail({proposal:{...data.proposal,evidence_event_ids:[9]}},{});
assert.equal(mismatch.status,502);assert(!mismatch.html.includes(data.proposal.summary));assert(!mismatch.html.includes('method="post"'));
let input:unknown;
await memoryJobsPage(link("project=one&review=keep"),(_,s)=>{input=s;return {enabled:true,jobs:[],next_before_id:null};},"/");
assert.deepEqual(input,{project:"one",limit:20,review:"keep"});
const stale=memoryReviewConflictPage(link(base));
assert.match(stale,/href="\/memory-jobs\?project=one&amp;job_id=5"/);
assert(!stale.includes("<form"));
assert.equal((await memoryJobsPage(link("project=one&review=keep"),()=>({enabled:true,jobs:[job]}),"/")).status,502);
console.log("PASS exact review forms, no hidden writes, authority and revision checks, compact review filter");

const dest="adopted:handling", query=base+"&area=web&publish_key="+dest;
const pubBody="action=publish&expected_version=4&expected_knowledge_version=0";
const publish=(q:string,b:string)=>parseMemoryPublishRequest(link(q),new URLSearchParams(b));
assert.deepEqual(publish(query,pubBody+"&share_area=1"),{token:null,input:{project:"one",area:"web",job_id:5,key:dest,expected_version:4,expected_knowledge_version:0,share_area:true}});
for(const b of [pubBody,pubBody+"&share_area=0",pubBody+"&share_area=1&actor=forged",pubBody+"&share_area=1&expected_knowledge_version=1",
  pubBody.replace("version=0","version=00")+"&share_area=1",pubBody+"&share_area=1&key=adopted:other"])
  assert.throws(()=>publish(query,b));
assert.throws(()=>parse(query));assert.throws(()=>publish(base,pubBody));assert.throws(()=>publish(base+"&publish_key="+dest,pubBody+"&share_area=1"));
const reviewed={...data,job:{...job,area:"web",version:4,review:{decision:"keep",source_version:3,reviewed_at:1000}}};
const row={key:dest,version:2,project:"one",team:null,repo_id:null,kind:"lesson",title:"Past lesson",summary:"Old summary",publication:{origin:"human_publication",verification:"reported_only",published_at:700}};
let hits=0;
const lookup=(value:unknown)=>({lookupDuplicate:()=>null,lookupKnowledge:(input:unknown)=>{hits++;assert.deepEqual(input,{project:"one",key:dest});return value;}});
const getPreview=(value:unknown)=>memoryJobsPage(link(query),()=>reviewed,"/","",lookup(value));
assert.match((await getPreview(null)).html,/New revision 1/);
const revised=await getPreview(row);
const longName="p".repeat(200);
const scopePreview=(maxKnowledgeScopeLength:128|200)=>memoryJobsPage(link(query.replace("project=one","project="+longName)),
  ()=>({...reviewed,job:{...reviewed.job,project:longName}}),"/","",{maxKnowledgeScopeLength,lookupDuplicate:()=>null,lookupKnowledge:()=>null});
assert.match((await scopePreview(128)).html,/no matching knowledge destination/);
assert.match((await scopePreview(200)).html,/Publication preview/);
assert.match(revised.html,/Current revision 2/);assert.match(revised.html,/New revision 3/);assert.match(revised.html,/Old summary/);
assert.match(revised.html,/Share outside this area/);assert.match(revised.html,/task-event:8/);
const collision=await getPreview({...row,publication:undefined,by_agent:"local_operator"});
assert.equal(collision.status,409);assert(!collision.html.includes("Old summary"));
for(const patch of [{project:"other"},{team:"other"},{repo_id:"other"},{key:"adopted:other"},{version:0}]){
  const denied=await getPreview({...row,...patch,summary:"foreign marker"});
  assert.equal(denied.status,502);assert(!denied.html.includes("foreign marker"));
}
const previousHits=hits;
const reported=buildMemoryLesson(parseMemoryProposal(reviewed.proposal,8),{id:5,task_id:job.task_id});
const match={project:"one",team:null,key:"adopted:first",version:1,title:reported.title,summary:reported.summary,published_at:700};
const stored={...row,...match,status:"active",task_id:2,content:reported.content,
  evidence:[{source:"task",ref:"2"},{source:"other",ref:"memory-job:3"},{source:"other",ref:"task-event:4"}]};
const compare=(candidate:unknown,revision:unknown)=>memoryJobsPage(link(query),()=>reviewed,"/","",{
  lookupDuplicate:input=>{assert.deepEqual(input,{project:"one",area:"web",team:null,expected_version:4,job_id:5});return candidate;},
  lookupKnowledge:input=>{assert.deepEqual(input,{project:"one",key:match.key,version:1});return revision;},
});
const same=await compare(match,stored);
assert.equal(same.status,200); assert.match(same.html,/Already published/);assert.match(same.html,/Published sources.*task-event:4.*Proposal sources.*task-event:8/s);
assert.doesNotMatch(same.html,/method="post"|Publish to knowledge/);
for(const candidate of [undefined,{...match,team:"foreign"},{...match,summary:"foreign marker"}]){
  const bad=await compare(candidate,stored); assert.equal(bad.status,502);assert(!bad.html.includes("foreign marker"));
}
for(const changed of [{version:2},{project:"another"},{publication:null},{content:"foreign marker"},{evidence:[{source:"other",ref:{}}]}]){
  const bad=await compare(match,{...stored,...changed});assert.equal(bad.status,502);assert(!bad.html.includes("foreign marker"));
}
// Publishable proposals may carry eight events plus a commit. All remain inert text.
const commit="a".repeat(40), summary="Do not execute <example>";
const withCommit={...reviewed.proposal,summary,commit};
const eight=buildMemoryLesson(parseMemoryProposal({...withCommit,evidence_event_ids:[1,2,3,4,5,6,7,8]},8),{id:3,task_id:2});
const fullMatch={...match,title:eight.title,summary:eight.summary};
const fullRevision={...stored,...fullMatch,content:eight.content,evidence:eight.evidence};
const renderWithCommit=(revision:unknown)=>memoryJobsPage(link(query),()=>({...reviewed,proposal:withCommit}),"/","",{
  lookupDuplicate:()=>fullMatch,lookupKnowledge:()=>revision,
});
const full=await renderWithCommit(fullRevision);
assert.equal(full.status,200);assert.match(full.html,/Already published/);assert.match(full.html,/task-event:8, commit: a{40}/);
assert(!full.html.includes("<example>"));assert(full.html.includes("&lt;example&gt;"));
assert.equal((await renderWithCommit({...fullRevision,evidence:eight.evidence.slice(0,-1)})).status,502);
assert.equal((await memoryJobsPage(link(query),()=>reviewed,"/")).status,403);
assert.equal((await memoryJobsPage(link(query),()=>({...data,job:{...job,area:"web"}}),"/","",lookup(null))).status,409);
assert.equal(hits,previousHits);
const lesson={kind:"outcome",summary:"Retry completed",evidence_event_ids:[8],file_path:"lib/io.ts"} as const;
const a=buildMemoryLesson({...lesson,evidence_event_ids:[8]}, {id:5,task_id:1});
const b=buildMemoryLesson({...lesson,evidence_event_ids:[10]}, {id:6,task_id:2});
assert.equal(a.identity,b.identity);assert.notDeepEqual(a.evidence,b.evidence);
assert.deepEqual(a.paths,["lib/io.ts"]);assert.match(a.content,/Reported outcome: Retry completed/);
assert.notEqual(buildMemoryLesson({...lesson,file_path:"lib/io2.ts",evidence_event_ids:[8]}, {id:5,task_id:1}).identity,a.identity);
console.log("PASS exact destination preview, area consent, target version and content identity independent of evidence IDs");
