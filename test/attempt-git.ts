import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { assignTask, changeWorkAttempt, createTask, listWorkAttempts, recordGitObservation, recordTaskEvent, register } from "../src/bus.js";
import type { GitSnapshot } from "../src/core/project-context.js";
import { closeDb, getDb } from "../src/db.js";
import { dispatchProjectContext } from "../src/mcp/project-context.js";

const previous = process.env.AGENT_BUS_DIR, dir = mkdtempSync(join(tmpdir(), "attempt-git-"));
process.env.AGENT_BUS_DIR = dir;
try {
  const scope = {project:"pin", team:"core", area:"editor"}, who = {agent:"worker", session_id:"worker-session"};
  register({...scope, name:"owner", session_id:"owner-session"});
  register({...scope, name:who.agent, session_id:who.session_id});
  const task = (title:string) => createTask({...scope, title, requested_by:"owner"}).id;
  const key = {...scope, task_id:task("Pin exact observation")}, other = task("Unrelated task");
  assignTask({task_id:key.task_id, to_agent:who.agent});
  const start = () => changeWorkAttempt({...key, ...who, action:"start"});
  const begin = (s: ReturnType<typeof start>) => {
    assert(s.attempt && s.lease_token);
    return {...key, ...who, action:"finish", outcome:"succeeded", summary:"Holder report",
      attempt_id:s.attempt.id, lease_token:s.lease_token};
  };
  const enqueue = () => recordTaskEvent({task_id:key.task_id, by_agent:"owner", message:"New batch"});
  const snap: GitSnapshot = {observed_at:123, branch:"topic", head:"a".repeat(40), upstream:null, upstream_sha:null,
    target_ref:"main", target_sha:null, ahead:null, behind:null, target_ancestor:null, consistent:true, errors:[],
    coverage:{files_truncated:false,ignored_files:false,remote:"unavailable"},
    dirty:{staged:0,unstaged:0,untracked:0,conflicted:0}, changed_paths:[]};
  const identity = {repo_id:"repo",clone_id:"clone",worktree_id:"worktree",by_agent:"owner"};
  const observe = (task_id:number|undefined, patch:Partial<GitSnapshot>={}) => recordGitObservation({
    project:scope.project,team:scope.team,...identity,task_id,observation:{...snap,...patch}}).id;
  const first = observe(key.task_id,{changed_paths:["private/raw-path.ts"]});
  const second = observe(key.task_id,{head:null,branch:null,observed_at:456});
  const expected = (id:number, patch:Partial<GitSnapshot>, dirty:boolean|null) =>
    ({id,...identity,head:snap.head,branch:snap.branch,observed_at:snap.observed_at,...patch,dirty});
  const latest = () => listWorkAttempts(key).attempts[0]!;
  const legacy = begin(start());
  changeWorkAttempt(legacy);
  // Recreate the prior attempt schema with a real terminal row and matching observations.
  getDb().exec("ALTER TABLE execution_attempts DROP COLUMN git_observation_id");
  for (let i=0;i<2;i++) {
    closeDb();
    assert.equal(latest().git_observation_id,null);
    assert.equal(latest().git_observation,null);
    assert.deepEqual(getDb().pragma("foreign_key_check"),[]);
    assert.deepEqual(changeWorkAttempt(legacy).attempt,latest());
    assert.throws(()=>changeWorkAttempt({...legacy,git_observation_id:first}),{code:"ATTEMPT_STALE"});
  }

  enqueue();
  const started = start(), finish = begin(started);
  const unchanged = listWorkAttempts(key);
  for (const action of ["start","renew","reconcile"]) {
    const args = action==="start"?{...key,...who,action}:action==="renew"?
      {...key,...who,action,attempt_id:finish.attempt_id,lease_token:finish.lease_token}:
      {...key,...who,action,attempt_id:finish.attempt_id,summary:"Checked",outcome:"retry"};
    assert.throws(()=>dispatchProjectContext("work_attempt_update",{...args,git_observation_id:first}),{code:"INVALID_INPUT"});
  }
  for (const value of [null,"1",0,-1,1.5,2**53]) {
    assert.throws(()=>changeWorkAttempt({...finish,git_observation_id:value}),{code:"INVALID_INPUT"});
  }
  const historical = (project:string,team:string,report?:string) => Number(getDb().prepare(`INSERT INTO git_observations
    (project,team,task_id,repo_id,clone_id,worktree_id,by_agent,observed_at,recorded_at,observation)
    SELECT ?,?,task_id,repo_id,clone_id,worktree_id,by_agent,observed_at,recorded_at,COALESCE(?,observation) FROM git_observations WHERE id=?`)
    .run(project,team,report??null,first).lastInsertRowid);
  for (const id of [99999,observe(undefined),observe(other),historical("old",scope.team),historical(scope.project,"")]) {
    assert.throws(()=>changeWorkAttempt({...finish,git_observation_id:id}),{code:"INVALID_INPUT"});
  }
  for (const patch of [{agent:"owner",session_id:"owner-session"},{session_id:"stale"}]) {
    assert.throws(()=>changeWorkAttempt({...finish,...patch,git_observation_id:first}),{code:"ATTEMPT_FORBIDDEN"});
  }
  assert.throws(()=>changeWorkAttempt({...finish,area:"elsewhere",git_observation_id:first}),{code:"TASK_NOT_FOUND"});
  for (const id of [first,99999]) {
    assert.throws(()=>changeWorkAttempt({...finish,lease_token:"x".repeat(36),git_observation_id:id}),{code:"ATTEMPT_STALE"});
  }
  assert.deepEqual(listWorkAttempts(key),unchanged);

  const args = ["work-attempt-update","--project",scope.project,"--team",scope.team,"--area",scope.area,
    "--task-id",String(key.task_id),"--agent",who.agent,"--session-id",who.session_id,"--action","finish",
    "--attempt-id",String(finish.attempt_id),"--lease-token-file","-","--outcome",finish.outcome,"--summary",finish.summary,
    "--git-observation-id"];
  const cli = (id:string) => spawnSync(process.execPath,["--import",import.meta.resolve("tsx"),
    fileURLToPath(new URL("../src/cli/index.ts",import.meta.url)),...args,id],{
    input:finish.lease_token,encoding:"utf8",timeout:15000,cwd:dir,env:{...process.env,HOME:dir,AGENT_BUS_DIR:dir}});
  assert.notEqual(cli("1junk").status,0);
  const run = cli(String(first));
  assert.ifError(run.error); assert.equal(run.status,0,run.stderr);
  const pinned = JSON.parse(run.stdout).attempt;
  assert.deepEqual(pinned.git_observation,expected(first,{},true));
  assert.equal(pinned.git_observation_id,first);
  assert.deepEqual(latest(),pinned);
  const replay = {...finish,git_observation_id:first};
  const client = new Client({name:"attempt-git-test",version:"1"});
  try {
    await client.connect(new StdioClientTransport({command:process.execPath,
      args:["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("../src/mcp/server.ts",import.meta.url))],
      cwd:dir,env:{PATH:process.env.PATH!,HOME:dir,AGENT_BUS_DIR:dir}}));
    const schema = (await client.listTools()).tools.find(t=>t.name==="work_attempt_update")!.inputSchema;
    assert(schema.properties?.git_observation_id && schema.additionalProperties===false);
    const replayed = await client.callTool({name:"work_attempt_update",arguments:replay});
    assert(!replayed.isError);
    const [body] = replayed.content as {text:string}[];
    assert.deepEqual(JSON.parse(body!.text),{attempt:pinned});
  } finally { await client.close(); }
  for (const id of [undefined,second]) assert.throws(()=>changeWorkAttempt({...finish,git_observation_id:id}),{code:"ATTEMPT_STALE"});
  assert.throws(()=>changeWorkAttempt({...replay,lease_token:"x".repeat(36)}),{code:"ATTEMPT_STALE"});

  enqueue();
  const later = begin(start());
  const clean = changeWorkAttempt({...later,git_observation_id:second}).attempt!;
  assert.deepEqual(clean.git_observation,expected(second,{branch:null,head:null,observed_at:456},false));
  closeDb();
  assert.deepEqual(listWorkAttempts({...key,limit:1,before_id:clean.id}).attempts,[pinned]);
  assert(!JSON.stringify(listWorkAttempts(key)).includes("private/raw-path.ts"));
  // Seed pre-validation citations without mutating any append-only observation.
  enqueue();
  const active = begin(start());
  const citeLegacy = (id:number) => getDb().prepare("UPDATE execution_attempts SET git_observation_id=? WHERE id=?").run(id,legacy.attempt_id);
  for (const raw of ['{"private/path":', '["private/path"]', '"private/path"', '42', 'null']) {
    const id = historical(scope.project,scope.team,raw);
    citeLegacy(id);
    const page = listWorkAttempts(key);
    const old = page.attempts.find(a=>a.id===legacy.attempt_id)!;
    assert.equal(old.git_observation_id,id);
    assert.equal(old.git_observation,null);
    assert.deepEqual(page.attempts.find(a=>a.id===pinned.id),pinned);
    assert.deepEqual(changeWorkAttempt({...legacy,git_observation_id:id}).attempt,old);
    assert.throws(()=>changeWorkAttempt({...active,git_observation_id:id}),{code:"INVALID_INPUT"});
    assert.deepEqual(listWorkAttempts(key),page);
  }
  for (const [branch,head,wantBranch,wantHead] of [
    [["private/path"],snap.head,null,snap.head], [snap.branch,{path:"private/path"},snap.branch,null],
    [9,false,null,null], ["b".repeat(1025),"h".repeat(129),null,null],
    ["b".repeat(1024),"h".repeat(128),"b".repeat(1024),"h".repeat(128)],
  ] as const) {
    const id = historical(scope.project,scope.team,JSON.stringify({...snap,branch,head}));
    citeLegacy(id);
    const old = listWorkAttempts(key).attempts.find(a=>a.id===legacy.attempt_id)!;
    assert.equal(old.git_observation_id,id);
    assert.deepEqual(old.git_observation,expected(id,{branch:wantBranch,head:wantHead},false));
  }
  changeWorkAttempt({...active,git_observation_id:second});
  for (const patch of [{consistent:false},{errors:["private diagnostic"]},{coverage:{...snap.coverage,files_truncated:true}}]) {
    enqueue();
    const done = changeWorkAttempt({...begin(start()),git_observation_id:observe(key.task_id,patch)}).attempt!;
    assert.equal(done.git_observation!.dirty,null);
    assert(!JSON.stringify(done).includes("private diagnostic"));
  }

  enqueue();
  const expired = begin(start());
  getDb().prepare("UPDATE execution_attempts SET lease_until=0 WHERE id=?").run(expired.attempt_id);
  assert.throws(()=>changeWorkAttempt({...expired,git_observation_id:first}),{code:"ATTEMPT_STALE"});
  assert.equal(latest().state,"needs_reconciliation"); assert.equal(latest().git_observation_id,null);
  const resolved = changeWorkAttempt({...key,...who,attempt_id:expired.attempt_id,action:"reconcile",outcome:"blocked",summary:"Checked"}).attempt!;
  assert.equal(resolved.git_observation,null);

  const bare = {project:"bare"};
  register({...bare,name:"bare-worker",session_id:"bare-session"});
  const bareId = createTask({...bare,requested_by:"bare-worker",title:"No team or area"}).id;
  assignTask({task_id:bareId,to_agent:"bare-worker"});
  const params = {...bare,task_id:bareId,agent:"bare-worker",session_id:"bare-session"};
  const lease = changeWorkAttempt({...params,action:"start"});
  const bareObs = recordGitObservation({...bare,...identity,by_agent:"bare-worker",task_id:bareId,
    observation:{...snap,dirty:{...snap.dirty,staged:1}}});
  const bareFinish = changeWorkAttempt({...params,action:"finish",attempt_id:lease.attempt!.id,lease_token:lease.lease_token,
    outcome:"failed",summary:"Recorded",git_observation_id:bareObs.id}).attempt!;
  assert.equal(bareFinish.git_observation!.dirty,true);
  assert.deepEqual(listWorkAttempts({...bare,task_id:bareId}).attempts,[bareFinish]);
  console.log("PASS isolated attempt Git migration, exact scope, authority, replay, expiry, worktree reuse, bounded projections, MCP and CLI");
} finally {
  closeDb();
  if(previous===undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR=previous;
  rmSync(dir,{recursive:true,force:true});
}
