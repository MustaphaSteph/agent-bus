import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as bus from "../src/bus.js";
import { closeDb, getDb } from "../src/db.js";
import { GIT_ATTENTION_REASONS, GIT_ATTENTION_NEXT_STEPS, GitAttentionInput } from "../src/core/git-attention.js";
import type { GitSnapshot } from "../src/core/project-context.js";

const previous=process.env.AGENT_BUS_DIR,dir=mkdtempSync(join(tmpdir(),"bus-git-attention-")),clock=Date.now;
const at=1_700_000_000_000,head="a".repeat(40),resultHead="b".repeat(40),otherHead="c".repeat(40);
closeDb();process.env.AGENT_BUS_DIR=dir;Date.now=()=>at;
const scope={project:"attention",team:"core",repo_id:"repo"},query={...scope,target_ref:"refs/heads/main"};
const snapshot:GitSnapshot={observed_at:at-100,head,branch:"topic",target_ref:query.target_ref,target_sha:resultHead,
  upstream:"origin/topic",upstream_sha:otherHead,ahead:2,behind:0,target_ancestor:false,consistent:true,errors:[],
  changed_paths:[],dirty:{staged:0,unstaged:0,untracked:0,conflicted:0},
  coverage:{files_truncated:false,ignored_files:false,remote:"cached"}};
let serial=0;
const task=(extra:Record<string,unknown>={})=>{
  const t=bus.createTask({project:scope.project,team:scope.team,requested_by:"writer",title:"Private task title",...extra});
  getDb().prepare("UPDATE tasks SET state='completed' WHERE id=?").run(t.id);return t.id;
};
const observe=(patch:Partial<GitSnapshot>={},extra:Record<string,unknown>={})=>bus.recordGitObservation({
  ...scope,clone_id:"clone",worktree_id:"tree-"+(++serial),by_agent:"writer",observation:{...snapshot,...patch},...extra}).id;
const rawObservation=(value:unknown,extra:Record<string,unknown>={})=>{
  const row={...scope,clone_id:"clone",worktree_id:"legacy-"+(++serial),by_agent:"writer",task_id:null,observed_at:at-100,
    recorded_at:at,observation:typeof value==="string"?value:JSON.stringify(value),...extra};
  return Number(getDb().prepare(`INSERT INTO git_observations(project,team,repo_id,clone_id,worktree_id,by_agent,task_id,observed_at,recorded_at,observation)
    VALUES(@project,@team,@repo_id,@clone_id,@worktree_id,@by_agent,@task_id,@observed_at,@recorded_at,@observation)`).run(row).lastInsertRowid);
};
const attempt=(task_id:number,pin:number|null,extra:Record<string,unknown>={})=>{
  const row={task_id,project:scope.project,team:scope.team,area:null,agent:"writer",session_id:"private-session",state:"succeeded",
    token_hash:"private-token",started_at:at-1000,lease_until:at+1000,finished_at:at-50,summary:"Private attempt summary",
    plan_revision:null,event_ids:"[]",retry_count:0,resolved_by:null,git_observation_id:pin,...extra};
  const keys=Object.keys(row);
  return Number(getDb().prepare(`INSERT INTO execution_attempts(${keys.join(",")}) VALUES(${keys.map(k=>"@"+k).join(",")})`).run(row).lastInsertRowid);
};
const reservation=(extra:Record<string,unknown>={})=>{
  const r=bus.reserveEdits({...scope,by_agent:"writer",request_id:randomUUID(),paths:["private/reserved-path"],allow_conflicts:true}).reservation;
  const row={expires_at:at,released_at:null,...extra};
  getDb().prepare(`UPDATE edit_reservations SET ${Object.keys(row).map(k=>`${k}=@${k}`).join(",")} WHERE id=@id`).run({...row,id:r.id});
  return r.id;
};
const report=(observation_id:number,extra:Record<string,unknown>={})=>bus.recordGitDelivery({...scope,by_agent:"writer",request_id:randomUUID(),
  observation_id,milestone:"integrated",target_ref:query.target_ref,expected_version:0,outcome:"succeeded",observed_at:at-10,
  integration_method:"squash",result_revision:resultHead,summary:"Private delivery summary",evidence:[{source:"test",ref:"private-proof"}],...extra}).record;
const row=(id:number,section:"worktrees"|"completed_tasks"|"expired_reservations"="worktrees",extra:Record<string,unknown>={})=>{
  const page=bus.gitAttention({...query,section,limit:50,budget_chars:64000,...extra});
  const item=page.items.find(r=>r.id===id);assert(item,`Missing ${section} row ${id}`);return item;
};
const scanAll=(q:Record<string,unknown>)=>{
  let cursor:string|null=null;const items:ReturnType<typeof bus.gitAttention>["items"]=[];
  for(let n=0;n<100;n++) {
    const page=bus.gitAttention({...query,...q,...(cursor?{before_cursor:cursor}:{})});
    assert(page.scanned<=64);assert.equal(page.used_chars,JSON.stringify(page.items).length);assert(page.used_chars<=page.budget_chars);
    for(const item of page.items) {
      assert.deepEqual(item.reasons,GIT_ATTENTION_REASONS.filter(r=>item.reasons.includes(r)));
      assert.deepEqual(item.next_steps,GIT_ATTENTION_NEXT_STEPS.filter(r=>item.next_steps.includes(r)));
    }
    items.push(...page.items);
    if(!page.has_more){assert.equal(page.next_cursor,null);return items;}
    assert(page.next_cursor);assert.notEqual(page.next_cursor,cursor);cursor=page.next_cursor;
  }
  throw Error("Nonterminating cursor");
};

try {
  const empty=bus.gitAttention(query);assert.deepEqual(empty.items,[]);assert.equal(empty.scanned,0);assert.equal(empty.used_chars,2);
  assert.deepEqual(empty.coverage,{inventory_complete:false,live_scan:true,completed_basis:"latest_attempt_or_legacy_report"});
  for(const bad of [{project:"*"},{team:" padded"},{repo_id:""},{target_ref:" "},{target_ref:"main\n"},{repo_id:"bad\ud800"},
    {section:"all"},{limit:51},{budget_chars:511},{stale_after_ms:999},{before_cursor:"ga1:0:bad"},{agent:"writer"},{command:"git clean"}])
    assert.throws(()=>bus.gitAttention({...query,...bad}),{code:"INVALID_INPUT"});
  assert(GitAttentionInput.safeParse({...query,repo_id:"valid-\u{1f600}"}).success);
  bus.register({name:"writer",project:scope.project,team:scope.team});

  const finishedTask=task(),finishSource=observe({head:head.toUpperCase(),changed_paths:["private/changed-path"],dirty:{...snapshot.dirty,unstaged:1}},
    {task_id:finishedTask,worktree_id:"reused"});
  const pin=attempt(finishedTask,finishSource);
  const nextTask=task(),later=observe({head:otherHead,target_ref:"refs/heads/other",observed_at:at-50},{task_id:nextTask,worktree_id:"reused"});
  const displayed=row(later);
  assert.equal(displayed.observation!.head,otherHead);assert.equal(displayed.observation!.target_matches,false);
  assert.equal(displayed.observation!.target_contains_head,null);assert(displayed.reasons.includes("target_evidence_unknown"));
  assert(displayed.reasons.includes("ahead_of_cached_upstream"));assert.equal(displayed.task!.id,nextTask);
  assert(!bus.gitAttention(query).items.some(r=>r.id===finishSource));
  const completed=row(finishedTask,"completed_tasks");
  assert.equal(completed.source_basis,"latest_attempt_finish");assert.equal(completed.observation!.id,finishSource);assert.equal(completed.attempt!.id,pin);
  assert(completed.reasons.includes("dirty_snapshot"));assert(completed.reasons.includes("integration_unreported"));
  const newerSameTask=observe({head:otherHead,observed_at:at-1},{task_id:finishedTask,worktree_id:"reused"});
  assert.equal(row(finishedTask,"completed_tasks").observation!.id,finishSource);
  assert.equal(row(newerSameTask).task!.id,finishedTask);

  const success=report(finishSource),pushed=report(finishSource,{milestone:"pushed",integration_method:undefined,result_revision:undefined});
  const delivered=row(finishedTask,"completed_tasks");
  assert.equal(delivered.delivery.integrated!.id,success.id);assert.equal(delivered.delivery.pushed!.id,pushed.id);
  assert.equal(delivered.delivery.integrated!.integration_method,"squash");assert.equal(delivered.delivery.integrated!.result_revision,resultHead);
  assert(!delivered.reasons.includes("integration_unreported"));
  const recollection=observe({}, {worktree_id:"recollected"});
  assert.equal(row(recollection).delivery.integrated!.observation_id,finishSource);
  const corrected=report(recollection,{expected_version:1,outcome:"failed",observed_at:at-9});
  assert.equal(row(finishedTask,"completed_tasks").delivery.integrated!.id,corrected.id);
  assert(row(finishedTask,"completed_tasks").reasons.includes("integration_failed"));
  report(recollection,{expected_version:2,outcome:"unknown",observed_at:at-8});
  assert(row(finishedTask,"completed_tasks").reasons.includes("integration_unknown"));
  assert.equal(row(recollection,"worktrees",{target_ref:"refs/heads/not-main"}).delivery.integrated,null);
  assert(!row(recollection).reasons.some(r=>r.startsWith("integration_")));

  const legacy=task(),legacyReport=observe({observed_at:at-20},{task_id:legacy});
  observe({observed_at:at-30,head:otherHead},{task_id:legacy});
  assert.equal(row(legacy,"completed_tasks").observation!.id,legacyReport);
  assert.equal(row(legacy,"completed_tasks").source_basis,"legacy_task_report");assert(row(legacy,"completed_tasks").reasons.includes("legacy_finish_unproven"));
  const missing=task();observe({}, {task_id:missing});attempt(missing,null);
  assert.equal(row(missing,"completed_tasks").source_basis,"missing");assert.equal(row(missing,"completed_tasks").observation,null);
  assert(row(missing,"completed_tasks").reasons.includes("finished_revision_missing"));
  const wrongRepo=task();observe({}, {task_id:wrongRepo});const foreignPin=observe({}, {task_id:wrongRepo,repo_id:"foreign-repo"});attempt(wrongRepo,foreignPin);
  assert.equal(row(wrongRepo,"completed_tasks").observation,null);
  const wrongTask=task();observe({}, {task_id:wrongTask});attempt(wrongTask,finishSource);
  assert.equal(row(wrongTask,"completed_tasks").observation,null);
  const dangling=task();observe({}, {task_id:dangling});getDb().pragma("foreign_keys=OFF");attempt(dangling,999999);getDb().pragma("foreign_keys=ON");
  assert.equal(row(dangling,"completed_tasks").observation,null);
  const reconciled=task(),reconciledSource=observe({}, {task_id:reconciled});attempt(reconciled,reconciledSource,{resolved_by:"writer"});
  assert.equal(row(reconciled,"completed_tasks").observation,null);
  const scoped=task({area:"new-area"}),scopedSource=observe({}, {task_id:scoped});
  attempt(scoped,scopedSource,{area:"new-area"});attempt(scoped,null,{area:"old-area"});
  assert.equal(row(scoped,"completed_tasks").observation!.id,scopedSource);
  attempt(scoped,null,{area:"new-area"});assert.equal(row(scoped,"completed_tasks").observation,null);
  const unlinked=task();assert(!bus.gitAttention({...query,section:"completed_tasks",limit:50,budget_chars:64000}).items.some(r=>r.id===unlinked));

  const bound=task({area:"bound-area"});
  getDb().prepare(`INSERT INTO task_edit_bindings(task_id,project,team,area,repo_id,holder,reservation_id,accepted_version,paths,bound_at)
    VALUES(?,?,?,?,?,'writer',999,1,'["private/binding"]',?)`).run(bound,scope.project,scope.team,"bound-area",scope.repo_id,at);
  assert.equal(row(bound,"completed_tasks").source_basis,"missing");
  getDb().prepare("UPDATE tasks SET area='elsewhere' WHERE id=?").run(bound);
  assert(!bus.gitAttention({...query,section:"completed_tasks",limit:50,budget_chars:64000}).items.some(r=>r.id===bound));
  const moved=task(),movedSource=observe({}, {task_id:moved});
  getDb().prepare("UPDATE tasks SET team='elsewhere' WHERE id=?").run(moved);
  assert.equal(row(movedSource).task,null);assert(row(movedSource).reasons.includes("task_link_unavailable"));

  const stale=observe({observed_at:at-300001,dirty:{...snapshot.dirty,staged:1}});
  assert(row(stale).reasons.includes("stale_observation"));assert(row(stale).reasons.includes("dirty_snapshot"));
  const boundary=observe({observed_at:at-300000});assert.equal(row(boundary).observation!.stale,false);
  const future=observe({observed_at:at+1});assert.equal(row(future).observation!.stale,true);
  const noUpstream=observe({upstream:null,upstream_sha:null,ahead:null,behind:null});
  assert(row(noUpstream).reasons.includes("upstream_unknown"));assert(!row(noUpstream).reasons.includes("ahead_of_cached_upstream"));
  const detached=observe({branch:null});assert(row(detached).reasons.includes("detached_head"));
  for(const patch of [{consistent:false},{errors:["private diagnostic"]},{coverage:{...snapshot.coverage,files_truncated:true}}]) {
    const r=row(observe(patch));assert.equal(r.observation!.unreadable,false);assert.equal(r.observation!.head,head);
    assert.equal(r.observation!.dirty,null);assert(r.reasons.includes("incomplete_snapshot"));assert(!r.reasons.includes("ahead_of_cached_upstream"));
  }
  const corruptTask=task();
  for(const malformed of ["{private broken", "[\"private array\"]", "null", {...snapshot,branch:["private path"]},
    {...snapshot,branch:"x".repeat(1025)},{...snapshot,branch:"\u{1f600}".repeat(513)},
    {...snapshot,head:{secret:"private"}},{...snapshot,ahead:"2"},{...snapshot,observed_at:"123"},
    {...snapshot,dirty:{...snapshot.dirty,staged:"0"}},{...snapshot,dirty:{...snapshot.dirty,staged:-1}},
    {...snapshot,consistent:1},{...snapshot,errors:{}},{...snapshot,changed_paths:"private"},
    {...snapshot,coverage:{...snapshot.coverage,files_truncated:"false"}},{...snapshot,branch:"bad\u202e"}]) {
    const id=rawObservation(malformed,{task_id:corruptTask});attempt(corruptTask,id);
    const r=row(id);assert.equal(r.observation!.unreadable,true);assert.equal(r.observation!.head,null);assert.equal(r.observation!.dirty,null);
    assert.equal(r.observation!.ahead,null);assert.equal(r.observation!.target_contains_head,null);assert.equal(r.delivery.integrated,null);
    assert(r.reasons.includes("report_unreadable"));assert(!r.reasons.includes("ahead_of_cached_upstream"));
    const done=row(corruptTask,"completed_tasks");assert.equal(done.observation!.id,id);assert(done.reasons.includes("finished_revision_missing"));
  }
  const numericDirty=rawObservation({...snapshot,dirty:{staged:null,unstaged:0,untracked:0,conflicted:0}});
  assert.equal(row(numericDirty).observation!.dirty,null);
  const invalidFinish=task(),invalidFinishSource=observe({}, {task_id:invalidFinish});
  attempt(invalidFinish,invalidFinishSource,{finished_at:"private-invalid-time"});
  assert.equal(row(invalidFinish,"completed_tasks").attempt!.finished_at,null);
  assert.equal(row(invalidFinish,"completed_tasks").observation,null);

  const expired=reservation(),released=reservation({released_at:at}),live=reservation({expires_at:at+1});
  assert.equal(row(expired,"expired_reservations").reservation!.path_count,1);
  assert(!bus.gitAttention({...query,section:"expired_reservations"}).items.some(r=>[released,live].includes(r.id)));
  const brokenPaths=reservation({paths:"{invalid"});assert.equal(row(brokenPaths,"expired_reservations").reservation!.path_count,null);
  assert(row(brokenPaths,"expired_reservations").reasons.includes("report_unreadable"));
  const movedReservation=reservation({task_id:moved});assert.equal(row(movedReservation,"expired_reservations").task,null);
  const invalidVersion=reservation({version:"private-invalid-version"});
  assert.equal(row(invalidVersion,"expired_reservations").reservation!.version,null);
  assert(row(invalidVersion,"expired_reservations").reasons.includes("report_unreadable"));
  const invalidExpiry=reservation({expires_at:1.5});
  assert.equal(row(invalidExpiry,"expired_reservations").reservation!.expires_at,null);
  assert(row(invalidExpiry,"expired_reservations").reasons.includes("report_unreadable"));
  const invalidHolder=reservation({by_agent:"private-invalid\u202eholder"});
  const invalidHolderItem=row(invalidHolder,"expired_reservations");
  assert.equal(invalidHolderItem.reservation!.holder,null);
  assert(invalidHolderItem.reasons.includes("report_unreadable"));
  assert(!JSON.stringify(invalidHolderItem).includes("private-invalid"));

  const first=bus.gitAttention({...query,limit:1});assert(first.next_cursor);
  for(const patch of [{project:"other"},{team:"other"},{team:undefined},{repo_id:"other"},{target_ref:"other"},{section:"completed_tasks"},{stale_after_ms:1000}])
    assert.throws(()=>bus.gitAttention({...query,before_cursor:first.next_cursor!,...patch}),{code:"INVALID_INPUT"});
  const tiny=bus.gitAttention({...query,budget_chars:512});assert.deepEqual(tiny.items,[]);assert.equal(tiny.next_cursor,null);assert(tiny.required_chars!>512);
  const fits=bus.gitAttention({...query,budget_chars:tiny.required_chars});assert.equal(fits.items.length,1);assert.equal(fits.items[0]!.id,first.items[0]!.id);
  const nextTiny=bus.gitAttention({...query,before_cursor:first.next_cursor!,budget_chars:512});
  assert.deepEqual(nextTiny.items,[]);assert.equal(nextTiny.next_cursor,first.next_cursor);
  const all=scanAll({limit:3});assert.equal(new Set(all.map(r=>r.id)).size,all.length);
  const secretText=JSON.stringify(all);for(const secret of ["private/","private diagnostic","private-session","private-token","Private task title","Private attempt summary","Private delivery summary","private-proof"])
    assert(!secretText.includes(secret),secret);

  // Deep candidate windows deliberately contain only nonqualifying history.
  const deep={...query,repo_id:"deep"};
  const latestDeep=observe({}, {repo_id:"deep",worktree_id:"deep-tree"});
  for(let i=0;i<130;i++) observe({observed_at:at-1000-i},{repo_id:"deep",worktree_id:"deep-tree"});
  const gap=bus.gitAttention(deep);assert.equal(gap.scanned,64);assert.deepEqual(gap.items,[]);assert(gap.has_more&&gap.next_cursor);
  assert.deepEqual(scanAll({repo_id:"deep"}).map(r=>r.id),[latestDeep]);
  const expiredDeep=reservation({expires_at:at-1});
  for(let i=0;i<70;i++)reservation({expires_at:at+1});
  const resGap=bus.gitAttention({...query,section:"expired_reservations"});assert.equal(resGap.scanned,64);assert.deepEqual(resGap.items,[]);
  const afterGap=bus.gitAttention({...query,section:"expired_reservations",before_cursor:resGap.next_cursor!,budget_chars:512});
  if(afterGap.items.length===0 && afterGap.required_chars) {
    assert(afterGap.next_cursor);assert.notEqual(afterGap.next_cursor,resGap.next_cursor);
    const resumed=bus.gitAttention({...query,section:"expired_reservations",before_cursor:afterGap.next_cursor!,budget_chars:afterGap.required_chars});
    assert.equal(resumed.items[0]!.id,expiredDeep);
  }
  for(let i=0;i<70;i++)task();
  const taskGap=bus.gitAttention({...query,section:"completed_tasks"});assert.equal(taskGap.scanned,64);assert.deepEqual(taskGap.items,[]);assert(taskGap.has_more);
  assert(scanAll({section:"completed_tasks",limit:5}).some(r=>r.id===finishedTask));

  // Reopen migrations without changing observations, attempts, reservations, or task metadata.
  const tables=["git_observations","execution_attempts","edit_reservations","tasks","agents","git_delivery_reports"];
  const capture=()=>JSON.stringify(tables.map(t=>getDb().prepare(`SELECT * FROM ${t} ORDER BY ${t==="agents"?"name":"id"}`).all()));
  const stable=capture();for(let i=0;i<2;i++){closeDb();getDb();assert.equal(capture(),stable);}
  const db=getDb(),total=()=>db.prepare("SELECT total_changes() AS n").get(),beforeReads=total();
  for(const section of ["worktrees","completed_tasks","expired_reservations"] as const)scanAll({section,limit:2});
  assert.deepEqual(total(),beforeReads);assert.equal(capture(),stable);
  const plans=[
    ["SELECT id FROM git_observations WHERE project=? AND team=? AND repo_id=? AND id<? ORDER BY id DESC LIMIT 65",[scope.project,scope.team,scope.repo_id,999999],"ix_git_attention_observations"],
    ["SELECT id FROM tasks WHERE project=? AND team IS ? AND state='completed' AND id<? ORDER BY id DESC LIMIT 65",[scope.project,scope.team,999999],"ix_git_attention_completed_tasks"],
    ["SELECT id FROM edit_reservations WHERE project=? AND team=? AND repo_id=? AND id<? ORDER BY id DESC LIMIT 65",[scope.project,scope.team,scope.repo_id,999999],"ix_edit_reservations_page"],
    ["SELECT id FROM git_observations WHERE project=? AND team=? AND repo_id=? AND task_id=? ORDER BY observed_at DESC,id DESC LIMIT 1",[scope.project,scope.team,scope.repo_id,finishedTask],"ix_git_attention_task_reports"],
  ] as const;
  for(const [sql,args,index] of plans) {
    const detail=JSON.stringify(db.prepare("EXPLAIN QUERY PLAN "+sql).all(...args));assert(detail.includes(index),detail);assert(!detail.includes("TEMP B-TREE"),detail);
  }
  // Capture the actual membership query, then exercise its newest-row proof against deep history.
  let membershipSql="";
  const prepare=db.prepare;
  db.prepare=((sql:string)=>{
    if(sql.startsWith("SELECT 1 FROM git_observations g WHERE g.id=?"))membershipSql=sql;
    return prepare.call(db,sql);
  }) as typeof db.prepare;
  try {bus.gitAttention(deep);} finally {db.prepare=prepare;}
  assert(membershipSql.includes("ORDER BY n.observed_at DESC,n.id DESC LIMIT 1"));
  const membershipPlan=JSON.stringify(db.prepare("EXPLAIN QUERY PLAN "+membershipSql).all(latestDeep));
  assert(membershipPlan.includes("COVERING INDEX idx_git_observation_latest"),membershipPlan);
  assert(!membershipPlan.includes("TEMP B-TREE") && !membershipPlan.includes("SCAN n"),membershipPlan);
  const scaleLatest=observe({}, {repo_id:"scale",worktree_id:"scale-tree"});
  const addHistory=db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?)
    INSERT INTO git_observations(project,team,repo_id,clone_id,worktree_id,by_agent,observed_at,recorded_at,observation)
    SELECT ?,?,'scale','clone','scale-tree','writer',?,?,'{}' FROM seq`);
  const membership=db.prepare(membershipSql);
  const measure=()=>{const start=performance.now();for(let i=0;i<100;i++)assert(membership.get(scaleLatest));return performance.now()-start;};
  addHistory.run(1000,scope.project,scope.team,at-1000,at);const shallowMs=measure();
  addHistory.run(99000,scope.project,scope.team,at-1000,at);const deepMs=measure();
  assert(deepMs<Math.max(250,shallowMs*20),`Membership degraded with history: ${shallowMs}ms -> ${deepMs}ms`);
  assert.equal(bus.gitAttention({...query,repo_id:"scale"}).scanned,64);
  console.log(`Membership probes (100): 1k=${shallowMs.toFixed(2)}ms, 100k=${deepMs.toFixed(2)}ms`);
  console.log("PASS Git attention domain: finish-only precedence, exact scope/repo/area, checkout reuse, delivery corrections, corrupt scalar redaction, bounded windows/cursors/budgets, covering indexes and read purity");
} finally {
  closeDb();Date.now=clock;if(previous===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previous;
  rmSync(dir,{recursive:true,force:true});
}
