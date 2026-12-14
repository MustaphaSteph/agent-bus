import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const dir=mkdtempSync(join(tmpdir(),"agent-bus-pulse-"));
process.env.AGENT_BUS_DIR=dir;
const bus=await import("../src/bus.js");
const {closeDb}=await import("../src/db.js");
const {dispatchProjectContext}=await import("../src/mcp/project-context.js");
try {
  const s={project:"studio",team:"design"};
  bus.register({...s,name:"lead"});
  bus.register({...s,team:"other",name:"other"});
  const ids=Array.from({length:31},(_,i)=>bus.createTask({...s,requested_by:"lead",title:"Task "+i}).id);
  const other=bus.createTask({...s,team:"other",requested_by:"other",title:"private"}).id;
  const write={...s,key:"live:editor",expected_version:0,by_agent:"lead",kind:"plan" as const,
    status:"proposed" as const,title:"Scenes",summary:"Restore templates",content:"## Templates\n"+ids.map(id=>"- #"+id).join("\n")};
  for(const content of ["## No tasks","## Bad\n- #"+other,"## Dup\n- #1\n- #1"])
    assert.throws(()=>bus.writeKnowledge({...write,content}),/live:/);
  dispatchProjectContext("knowledge_write",write);
  const input={...s,view:"plan",plan_key:write.key};
  const plan=bus.readProjectPulse(input);
  assert.equal(plan.plan?.total,31);
  assert.equal(plan.plan?.approved,false);
  const channel=plan.follow_channel!;
  bus.register({...s,name:"reviewer"});
  for(const agent of ["reviewer","lead","other"])bus.subscribe({agent,channel});
  assert.equal(plan.tasks.length,31);
  assert(!JSON.stringify(plan).includes("private"));
  assert.equal(bus.readProjectPulse({...input,team:"other"}).plan,null);
  assert.throws(()=>bus.writeKnowledge(write),/VERSION_CONFLICT/);
  bus.recordTestResult({by_agent:"lead",task_id:ids[0],command:"npm test",status:"failed"});
  const delta=bus.readProjectPulse({...input,after_event:plan.next_cursor,detail_task_id:ids[0]});
  assert.deepEqual(delta.events.map(e=>e.category),["test"]);
  assert.equal(delta.detail?.tests[0]?.status,"failed");
  assert.equal(delta.verification?.tests[0]?.binding,"unknown");
  const compact=dispatchProjectContext("project_context",{...input,changes_only:true,after_event:plan.next_cursor}) as Record<string,unknown>;
  assert.deepEqual(compact.events,delta.events);
  assert.equal(compact.revision,1);
  assert(!("tasks" in compact));
  const head="a".repeat(40);
  bus.recordGitObservation({...s,repo_id:"app",task_id:ids[0],by_agent:"lead",clone_id:"a",worktree_id:"main",
    observation:{observed_at:Date.now(),head,branch:"main",target_ref:"origin/main",target_sha:head,upstream:"origin/main",
      upstream_sha:head,dirty:{staged:0,unstaged:0,untracked:0,conflicted:0},changed_paths:[],ahead:0,behind:0,
      target_ancestor:true,consistent:true,errors:[],coverage:{files_truncated:false,ignored_files:false,remote:"cached"}}});
  for(const git_ref of ["b".repeat(40),head])bus.recordTestResult({task_id:ids[0],by_agent:"lead",command:"npm test",git_ref,status:"passed"});
  const proof=bus.readProjectPulse({...input,detail_task_id:ids[0]}).verification!;
  assert.equal(proof.provider_verified,false);
  assert.deepEqual(proof.tests.map(t=>t.binding),["matching_report","different_revision","unknown"]);
  assert.throws(()=>bus.readProjectPulse({...s,view:"plan"}),/plan_key/);
  assert.equal(bus.readProjectPulse(input).tasks.find(t=>t.id===ids[0])?.unresolved_failure,null);
  const test={task_id:ids[1],by_agent:"lead",command:"npm test",cwd:"app"};
  const failure=bus.recordTestResult({...test,status:"failed"});
  bus.recordTestResult({...test,status:"passed",command:"lint"});
  bus.recordTestResult({...test,status:"passed",cwd:"other"});
  bus.recordTestResult({...test,status:"skipped"});
  const failed=()=>bus.readProjectPulse(input).tasks.find(t=>t.id===ids[1])?.unresolved_failure;
  assert.equal(failed(),failure.id);
  bus.recordTestResult({...test,status:"passed"});
  assert.equal(failed(),null);
  assert.equal(bus.readProjectPulse({...input,detail_task_id:other}).detail,null);
  bus.approvePlanAsLocalOperator({...s,repo_id:null,key:write.key,task_ids:ids,expected_knowledge_version:1,expected_approval_id:0,reason:"Reviewed plan"});
  assert.equal(bus.readProjectPulse(input).plan?.approved,true);
  assert(bus.readProjectPulse(input).tasks.every(t=>t.status==="revalidate"));
  bus.writeKnowledge({...write,expected_version:1,title:"New version"});
  const notice=async(agent:string)=>(await bus.inbox({agent,mark_delivered:false})).filter(m=>m.channel===channel);
  assert.equal((await notice("other")).length,0);
  assert.equal((await notice("lead")).length,0);
  assert.equal((await notice("reviewer")).length,1);
  assert.match((await notice("reviewer"))[0]!.content,/Plan revision 2/);
  bus.unsubscribe({agent:"reviewer",channel});
  bus.writeKnowledge({...write,expected_version:2,title:"After unfollow"});
  assert.equal((await notice("reviewer")).length,1);
  assert.equal(bus.readProjectPulse(input).plan?.approved,false);
  bus.recordDecision({...s,by_agent:"lead",decision:"No deployment"});
  closeDb();
  const recent=bus.readProjectPulse({...s,view:"catch_up"});
  assert.equal(recent.decisions[0]?.decision,"No deployment");
  assert.equal(recent.events[0]?.category,"decision");
  const page=bus.readProjectPulse({...s,view:"catch_up",after_event:0});
  assert(page.has_more);
  const next=bus.readProjectPulse({...s,view:"catch_up",after_event:page.next_cursor});
  assert(next.events.length>0 && Number(next.events[0]?.seq)>Number(page.next_cursor));
  console.log("PASS Live Plans: 31 tasks, stale and foreign writes, approval, scoped evidence, offline replay and migration");
} finally {closeDb();rmSync(dir,{recursive:true,force:true});}
