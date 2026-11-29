import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTask, listEditReservations, register, reserveEdits, updateEditReservation } from "../src/bus.js";
import { closeDb, getDb } from "../src/db.js";
import { BusError } from "../src/util/errors.js";

const scope={project:"edit",team:"alpha",repo_id:"logical/repo"}, owner="worker", other="reviewer";
const make=(...paths:string[])=>({...scope,by_agent:owner,request_id:randomUUID(),paths});
const deny=(op:()=>unknown,code:string)=>assert.throws(op,(e:unknown)=>e instanceof BusError && e.code===code);
const conflict="EDIT_RESERVATION_CONFLICT",stale="EDIT_RESERVATION_VERSION_CONFLICT";

async function race(args:unknown[], action:"acquire"|"update") {
  const children=args.map(()=>fork(fileURLToPath(import.meta.url),["--contend",action],{
    execArgv:["--import",import.meta.resolve("tsx")],stdio:["ignore","ignore","inherit","ipc"],
    env:{...process.env,AGENT_BUS_DIR:process.env.AGENT_BUS_DIR!},
  }));
  try {
    const codes=children.map(c=>once(c,"exit"));
    await Promise.all(children.map(c=>once(c,"message")));
    const replies=children.map(c=>once(c,"message").then(([v])=>v as string));
    children.forEach((c,i)=>c.send(JSON.stringify(args[i])));
    assert((await Promise.all(codes)).every(([exit])=>exit===0));
    return (await Promise.all(replies)).sort();
  } finally { for(const c of children) if(c.exitCode===null) c.kill(); }
}

async function suite() {
  const dir=mkdtempSync(join(tmpdir(),"edit-reservations-")),prev=process.env.AGENT_BUS_DIR,clock=Date.now;
  process.env.AGENT_BUS_DIR=dir;
  let at=clock();
  Date.now=()=>at;
  try {
    // Local registration is global; actor metadata does not confer a distinct identity per team or repo.
    register({name:owner,project:"another-project"});register({name:other,project:scope.project,team:scope.team});
    const task=createTask({requested_by:other,project:scope.project,team:scope.team,title:"Reserved work",edit_scope:["existing.ts"]});
    const taskBefore=getDb().prepare("SELECT * FROM tasks WHERE id=?").get(task.id);
    const args={...make("src/","safe's_%/file.ts"),task_id:task.id};
    for(const paths of [[],["/root"],["a\\b"],["a//b"],["a//"],["a/../b"],["./x"],["a/./"],["C:/x"],["a\0b"],
      ["a\nb"],["p/*.ts"],["p[0]"],["a?"],["{a,b}"],["@(foo)"],["dir/+(foo|bar)"],["a/!(keep)/b"],
      ["bad\uD800.ts"],["bad\uDC00/"],["x","x"],["x".repeat(501)],
      Array.from({length:101},(_,i)=>String(i)),Array.from({length:40},(_,i)=>"x".repeat(400)+i)]) {
      deny(()=>reserveEdits({...args,paths}),"INVALID_INPUT");
    }
    for(const patch of [{project:"*"},{team:""},{repo_id:"*"},{request_id:"not-a-uuid"},{ttl_seconds:59},{ttl_seconds:3601},
      {task_id:0},{clone_id:"private-clone"},{allow_conflicts:1}]) deny(()=>reserveEdits({...args,...patch}),"INVALID_INPUT");
    for(const patch of [{project:" edit"},{team:"alpha "},{repo_id:" logical/repo "},
      {project:"bad\ud800"},{team:"bad\udc00"},{repo_id:"bad\ud800"}]) {
      deny(()=>reserveEdits({...args,...patch}),"INVALID_INPUT");
      deny(()=>listEditReservations({...scope,...patch}),"INVALID_INPUT");
      deny(()=>updateEditReservation({...scope,...patch,by_agent:owner,reservation_id:1,expected_version:1,action:"renew"}),"INVALID_INPUT");
    }
    const literalPaths=["ui/(group)/screen.ts","unicode/\u{1F600}.ts"];
    const literal=reserveEdits({...make(...literalPaths),repo_id:"literal-repo"}).reservation;
    assert.deepEqual(listEditReservations({...scope,repo_id:"literal-repo"}).items[0]?.paths,literalPaths);
    assert.deepEqual(literal.paths,literalPaths);
    const unicodeScope={project:"project\u{1F600}",team:"team\u{1F600}",repo_id:"repo\u{1F600}"};
    const unicode=reserveEdits({...make("valid.ts"),...unicodeScope}).reservation;
    assert.deepEqual(listEditReservations({project:unicode.project,team:unicode.team!,repo_id:unicode.repo_id}).items,[unicode]);
    deny(()=>reserveEdits({...args,by_agent:"missing"}),"UNKNOWN_AGENT");
    deny(()=>reserveEdits({...args,team:undefined}),"TASK_FORBIDDEN");
    deny(()=>reserveEdits({...args,task_id:99999}),"TASK_FORBIDDEN");

    const acquired=reserveEdits(args),r=acquired.reservation;
    assert.deepEqual(acquired,{reservation:{id:r.id,...scope,by_agent:owner,request_id:args.request_id,
      paths:["safe's_%/file.ts","src/"],task_id:task.id,version:1,created_at:at,updated_at:at,expires_at:at+900000,released_at:null,state:"active"},
      advisory:true,replayed:false,conflicts:[],conflicts_truncated:false});
    assert.deepEqual(getDb().prepare("SELECT * FROM tasks WHERE id=?").get(task.id),taskBefore);
    closeDb(); // reopen the same fixture using the idempotent migration
    at+=1234;
    const replay=reserveEdits({...args,paths:[...args.paths].reverse(),ttl_seconds:900,allow_conflicts:false});
    assert(replay.replayed);assert.deepEqual(replay.reservation,r);
    for(const patch of [{paths:["else"]},{allow_conflicts:true},{ttl_seconds:60},{task_id:undefined}])
      deny(()=>reserveEdits({...args,...patch}),conflict);
    for(const path of ["src/deep/file.ts","src/sub/","src/","safe's_%/file.ts","safe's_%/"])
      deny(()=>reserveEdits(make(path)),conflict);
    for(const path of ["src2/file","SRC/file","safeXsABC/file.ts","safe's_%/file.ts.bak"]) reserveEdits(make(path));
    const independent=reserveEdits({...args,repo_id:"other-repo"});
    assert(!independent.replayed && !independent.conflicts.length);
    const separate=reserveEdits({...args,project:"other-project",task_id:undefined});
    assert(!separate.replayed && !separate.conflicts.length);
    const update={...scope,by_agent:owner,reservation_id:r.id,expected_version:1,action:"renew"};
    deny(()=>updateEditReservation({...update,by_agent:other}),"EDIT_RESERVATION_FORBIDDEN");
    deny(()=>updateEditReservation({...update,team:undefined}),"EDIT_RESERVATION_NOT_FOUND");
    deny(()=>updateEditReservation({...update,action:"release",ttl_seconds:900}),"INVALID_INPUT");
    const publicArgs={...make("src/public.ts","unique"),by_agent:other,allow_conflicts:true};
    const override=reserveEdits(publicArgs);
    assert.deepEqual(override.conflicts,[{reservation_id:r.id,by_agent:owner,expires_at:r.expires_at,paths:["src/public.ts"]}]);
    deny(()=>updateEditReservation(update),conflict);
    assert.equal(updateEditReservation({...update,by_agent:other,reservation_id:override.reservation.id}).reservation.version,2);

    const cross=reserveEdits({...make("src/","secret-beta"),team:"beta",allow_conflicts:true});
    assert.deepEqual(cross.conflicts,[{cross_team:true,paths:["src/"]}]);
    reserveEdits({...make("src/private.ts","secret-gamma"),team:"gamma",allow_conflicts:true});
    const anon={...make("src/","missing.ts"),team:undefined,request_id:args.request_id,task_id:undefined};
    assert.throws(()=>reserveEdits(anon),(e:unknown)=>e instanceof BusError && e.code===conflict &&
      !/worker|reviewer|alpha|beta|gamma|src|secret/.test(e.message));
    const warned=reserveEdits({...anon,allow_conflicts:true});
    assert.equal(warned.reservation.team,null);assert.deepEqual(warned.conflicts,[{cross_team:true,paths:["src/"]}]);
    assert.deepEqual(listEditReservations({...scope,team:undefined}).items,[warned.reservation]);
    const release=(reservation_id:number,expected_version:number,by_agent=owner)=>updateEditReservation({
      ...scope,reservation_id,expected_version,by_agent,action:"release"});
    const released=release(override.reservation.id,2,other);
    assert.equal(released.reservation.state,"released");assert.equal(released.reservation.version,3);
    deny(()=>release(override.reservation.id,2,other),stale);
    assert.deepEqual(release(override.reservation.id,3,other),released);
    deny(()=>updateEditReservation({...update,by_agent:other,reservation_id:override.reservation.id,expected_version:3}),"EDIT_RESERVATION_CLOSED");
    assert.deepEqual(reserveEdits(publicArgs).reservation,released.reservation);
    assert.deepEqual(listEditReservations({...scope,state:"released"}).items,[released.reservation]);

    const timedArgs={...make("dead"),ttl_seconds:60}, timed=reserveEdits(timedArgs).reservation;
    const timedUpdate={...update,reservation_id:timed.id,ttl_seconds:60};
    at=timed.expires_at-1;
    const renewed=updateEditReservation(timedUpdate).reservation;
    assert.equal(renewed.expires_at,at+60000);assert.equal(renewed.version,2);deny(()=>updateEditReservation(timedUpdate),stale);
    at=renewed.expires_at;
    const writes=()=>getDb().prepare("SELECT total_changes()").pluck().get();
    const n=writes(),page=listEditReservations({...scope,state:"expired"});
    assert.equal(n,writes());assert.equal(page.as_of,at);
    assert.deepEqual(page.items,[{...renewed,state:"expired"}]);
    assert(!listEditReservations(scope).items.some(v=>v.id===timed.id));
    assert.deepEqual(reserveEdits(timedArgs).reservation,page.items[0]);
    deny(()=>updateEditReservation({...timedUpdate,expected_version:2}),"EDIT_RESERVATION_EXPIRED");
    assert.deepEqual(reserveEdits(make("dead")).conflicts,[]);
    assert.equal(release(timed.id,2).reservation.state,"released");

    getDb().prepare("UPDATE tasks SET team=? WHERE id=?").run("moved",task.id);
    assert.deepEqual(reserveEdits(args).reservation,r);
    deny(()=>updateEditReservation(update),"TASK_FORBIDDEN"); assert.equal(release(r.id,1).reservation.state,"released");
    getDb().exec("CREATE TEMP TRIGGER reservation_abort AFTER INSERT ON edit_reservations BEGIN SELECT RAISE(ABORT,'fixture abort'); END");
    const rollbackArgs=make("rollback");
    assert.throws(()=>reserveEdits(rollbackArgs),/fixture abort/);
    getDb().exec("DROP TRIGGER temp.reservation_abort");
    assert.equal(reserveEdits(rollbackArgs).replayed,false);

    const capScope={project:"cap",repo_id:"repo"};
    for(let i=0;i<102;i++) reserveEdits({...make("hot"),...capScope,allow_conflicts:true});
    const cap=reserveEdits({...make("hot"),...capScope,team:"elsewhere",allow_conflicts:true});
    assert.deepEqual(cap.conflicts,[{cross_team:true,paths:["hot"]}]);assert(!cap.conflicts_truncated);
    const capped=reserveEdits({...make("hot"),...capScope,allow_conflicts:true});
    assert(capped.conflicts_truncated);assert.equal(capped.conflicts.length,100);
    assert.deepEqual(capped.conflicts[0],{cross_team:true,paths:["hot"]});
    deny(()=>reserveEdits({...make("hot"),...capScope}),conflict);
    const ids:number[]=[];let cursor:number|null=null;
    do {
      const p=listEditReservations({...capScope,team:scope.team,limit:17,before_id:cursor??undefined});
      ids.push(...p.items.map(v=>v.id));assert.equal(p.has_more,p.next_cursor!==null);cursor=p.next_cursor;
    } while(cursor!==null);
    assert.equal(ids.length,103);assert.deepEqual(ids,[...new Set(ids)].sort((a,b)=>b-a));

    // A candidate limit before path matching would miss the only overlap.
    const sparseScope={...scope,repo_id:"sparse"};
    reserveEdits({...make("hidden-extra","old-foreign"),...sparseScope,team:"secret-team",by_agent:other});
    reserveEdits({...make("old-local"),...sparseScope});
    for(let i=0;i<105;i++) {
      reserveEdits({...make("local/"+i),...sparseScope});
      reserveEdits({...make("foreign/"+i),...sparseScope,team:"secret-team",by_agent:other});
    }
    for(const path of ["old-foreign","old-local"]) deny(()=>reserveEdits({...make(path),...sparseScope}),conflict);
    const sparse=reserveEdits({...make("old-foreign"),...sparseScope,allow_conflicts:true});
    assert.deepEqual(sparse.conflicts,[{cross_team:true,paths:["old-foreign"]}]);
    assert.equal(sparse.conflicts_truncated,false);
    at=Math.max(released.reservation.expires_at,renewed.expires_at)+1;
    assert.deepEqual(reserveEdits(publicArgs).reservation,released.reservation);
    assert.deepEqual(reserveEdits(timedArgs).reservation,listEditReservations({...scope,state:"released"}).items.find(v=>v.id===timed.id));

    Date.now=clock; // Parent and independent child processes now use the same real clock.
    const raceScope={...scope,repo_id:"same-logical-repo"}, request={...make("shared/"),...raceScope};
    assert.deepEqual(await race([request,{...request,request_id:randomUUID(),by_agent:other}],"acquire"),[conflict,"ok"].sort());
    const [winner]=listEditReservations(raceScope).items;assert(winner);
    const cas={...raceScope,by_agent:winner.by_agent,reservation_id:winner.id,expected_version:1,action:"renew"};
    assert.deepEqual(await race([cas,cas],"update"),[stale,"ok"].sort());
    assert.equal(listEditReservations(raceScope).items[0]!.version,2);
    closeDb();
    process.env.AGENT_BUS_DIR=join(dir,"isolated-workspace");
    assert.deepEqual(listEditReservations({...scope,state:"all"}).items,[]);
    closeDb();process.env.AGENT_BUS_DIR=dir;
    assert.deepEqual(listEditReservations({...scope,state:"released"}).items.map(v=>v.id).sort((a,b)=>a-b),
      [r.id,override.reservation.id,timed.id].sort((a,b)=>a-b));
    console.log("PASS isolated edit reservations: validation, migration, TTL, replay, authority, scope, redaction, paging, rollback, atomic acquire and CAS");
  } finally {
    closeDb();Date.now=clock;
    if(prev===undefined) delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=prev;
    rmSync(dir,{recursive:true,force:true});
  }
}

if(process.argv[2]==="--contend") {
  assert(process.send && process.env.AGENT_BUS_DIR);
  try {
    getDb(); const input=once(process,"message");process.send("ready");
    const [msg]=await input;
    try {
      (process.argv[3]==="acquire"?reserveEdits:updateEditReservation)(JSON.parse(String(msg)));
      process.send("ok");
    } catch(e) { if(!(e instanceof BusError)) throw e;process.send(e.code); }
  } finally {closeDb();process.disconnect();}
} else await suite();
