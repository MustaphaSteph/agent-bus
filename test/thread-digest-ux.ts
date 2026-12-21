import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const dir = mkdtempSync(join(tmpdir(),"local-thread-digest-ux-"));
const prevDir = process.env.AGENT_BUS_DIR, cwd = process.cwd();
process.env.AGENT_BUS_DIR = dir; process.chdir(dir);
const bus = await import("../src/bus.js");
const {getDb,closeDb} = await import("../src/db.js");
const {createUiServer} = await import("../src/cli/ui.js");
const server = createUiServer();
let browser: {close():Promise<void>} | undefined;
try {
  const scope = {project:"atlas"}, thread_id = "review-fixture";
  for (const name of ["author","reader"]) bus.register({...scope,name});
  bus.register({...scope,name:"foreign",team:"other",area:"other"});
  const summary = "Check <b>review</b> " + "大".repeat(165);
  const secret = "FULL-ONLY <img src=x> quote";
  const sent = bus.send({from:"author",to:"reader",thread_id,content:secret,work:{
    intent:"review_request",action_required:true,requested_action:"Read the full report",summary,
    evidence:[{kind:"run",label:"First report",ref:"https://example.invalid/fixture"}, {kind:"file",label:"L".repeat(100),ref:"path/fixture.md"},
      {kind:"commit",label:"Hidden third label",ref:"abcdef1"}]}});
  const foreign = bus.send({from:"foreign",to:"reader",thread_id,content:"Foreign scope sentinel"});
  const elsewhere = bus.send({from:"author",to:"reader",thread_id:"other-thread",content:"Other thread sentinel"});
  const paddedThread = " "+thread_id+" ";
  const padded = bus.send({from:"author",to:"reader",thread_id:paddedThread,content:"Only in padded thread"});
  const db = getDb();
  const add = db.prepare("INSERT INTO messages(from_agent,to_agent,kind,reply_to,content,status,project,thread_id,created_at) VALUES(?,?,?,?,?,'pending',?,?,?)");
  const ask = (content:string) => Number(add.run("author","reader","ask",null,content,scope.project,thread_id,Date.now()).lastInsertRowid);
  const open = ask("Unanswered"), answered = ask("Reply received");
  const reply = Number(add.run("reader","author","reply",answered,"Reply",scope.project,thread_id,Date.now()).lastInsertRowid);
  const record = (text:string,supersedes_id?:number) => bus.recordDecision({...scope,by_agent:"author",decision:text,supersedes_id,
    source:{kind:"message",message_id:sent.id,quote:secret}});
  const older = Array.from({length:9},(_,i)=>record("Earlier decision "+i));
  const replaced = record("Original decision"), current = record("Changed decision",replaced.id);
  const notRelated = bus.recordDecision({...scope,by_agent:"author",decision:"Same wording, unrelated",source:{kind:"message",message_id:elsewhere.id}});
  const state = () => JSON.stringify([db.prepare("SELECT * FROM messages ORDER BY id").all(),db.prepare("SELECT * FROM agents ORDER BY name").all(),
    db.prepare("SELECT * FROM decisions ORDER BY id").all()]);
  const initial = state();
  const cli = (args:string[],success=true) => {
    const r = spawnSync(process.execPath,["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("../src/cli/index.ts",import.meta.url)),"thread-digest",...args],
      {cwd:dir,encoding:"utf8",env:{...process.env,HOME:dir,AGENT_BUS_DIR:dir,NO_COLOR:"1"}});
    if (success) assert.equal(r.status,0,r.stderr); else assert.notEqual(r.status,0); return r.stdout;
  };
  const flags = ["--project","atlas","--thread-id",thread_id,"--limit","1"];
  const json = (...args:string[]) => JSON.parse(cli([...flags,...args,"--json"]));
  const p = json(), m = p.items[0], select = ["--message-id",String(sent.id)];
  assert.equal(p.kind,"derived_thread_digest"); assert.equal(p.has_more,true); assert.equal(p.through_message_id,sent.id); assert.equal(p.next_after_message_id,sent.id);
  assert.equal(m.excerpt,Array.from(summary).slice(0,180).join("")); assert.equal(m.request_state,"action_requested");
  assert.deepEqual(m.evidence_labels,["First report","L".repeat(80)]); assert.equal(m.evidence_count,3);
  assert.deepEqual(m.decisions.map((d:{id:number;status:string})=>[d.id,d.status]),[[current.id,"active"],[replaced.id,"superseded"]]);
  assert.equal(m.more_decisions,true); assert.equal(m.decision_lookup.arguments.source_message_id,sent.id);
  assert(!JSON.stringify(p).includes(secret)); assert(!JSON.stringify(p).includes("example.invalid"));
  assert(Buffer.byteLength(JSON.stringify(p))<4096);
  assert.match(cli(flags),/Earlier requests are not covered/);
  const all = json("--limit","20");
  assert.deepEqual(all.items.map((d:{message_id:number;request_state:string|null})=>[d.message_id,d.request_state]),
    [[sent.id,"action_requested"],[open,"awaiting_answer"],[answered,"answered"],[reply,null]]);
  assert.equal(json("--after-message-id",String(sent.id)).items[0].message_id,open);
  assert.deepEqual(json("--after-message-id",String(reply)),{kind:"derived_thread_digest",items:[],through_message_id:reply,has_more:false,next_after_message_id:null});
  assert.equal(json(...select).content,secret); assert.equal(json(...select,"--decision-id",String(current.id)).source.text,secret);
  const related = json(...select,"--before-decision-id",String(replaced.id)); assert.equal(related.decisions.length,8);
  assert.deepEqual(json(...select,"--before-decision-id",String(related.next_before_decision_id)).decisions.map((d:{id:number})=>d.id),[older[0]!.id]);
  assert(!JSON.stringify(related).includes(secret));
  for (const args of [["--team","*"],["--limit","21"],["--after-message-id","-1"],["--message-id",String(foreign.id)],
    ["--message-id",String(elsewhere.id)],[...select,"--decision-id",String(notRelated.id)]]) cli([...flags,...args],false);
  console.log("PASS isolated digest CLI: cursor, NULL scope, asks, compact work, sourced decisions, explicit detail and omissions");

  if (process.argv.includes("--browser")) {
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const addr=server.address(); assert(addr && typeof addr==="object"); const origin="http://127.0.0.1:"+addr.port;
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const instance=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome",headless:true}); browser=instance;
    const page=await instance.newPage({viewport:{width:320,height:820}}); const requests:string[]=[], external:string[]=[];
    await page.route("**/*",(route: {request():{url():string};continue():Promise<void>;abort():Promise<void>})=>{
      const u=new URL(route.request().url()); if (u.origin!==origin) {external.push(u.origin);return route.abort();} requests.push(u.pathname);return route.continue();
    });
    await page.goto(origin+"/thread-digest"); assert(!requests.includes("/thread-digest/page"));
    await page.getByLabel("Exact project").fill("atlas"); await page.getByLabel("Thread ID").fill(thread_id); await page.getByLabel("Page size").fill("1");
    await page.getByRole("button",{name:"Read digest",exact:true}).click(); const pageUrl=page.url();
    await page.getByText("action_requested",{exact:false}).waitFor();
    assert(!requests.includes("/thread-digest/source")); assert(!requests.some(path=>path.startsWith("/api/")));
    assert(!(await page.locator("main").textContent()).includes(secret)); assert.equal(await page.locator("article b").count(),0);
    await page.getByLabel("Thread ID").fill("edited"); assert(await page.locator("#digest-results").isHidden());
    await page.goto(pageUrl);
    await page.getByRole("link",{name:"Open message #"+sent.id,exact:true}).click();
    assert.equal(await page.locator("pre").first().textContent(),secret); assert.equal(await page.locator("main img").count(),0);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.getByRole("link",{name:"Back to digest page"}).click(); assert.equal(page.url(),pageUrl);
    await page.getByRole("link",{name:"Older source-linked decisions"}).click(); assert.equal(await page.locator("li").count(),8);
    const relatedUrl=page.url();
    await page.getByRole("link",{name:"Open decision #"+older.at(-1)!.id,exact:true}).click();
    assert((await page.locator("pre").last().textContent()).includes(secret)); assert.equal(await page.locator("main img").count(),0);
    await page.getByRole("link",{name:"Back to source-linked decisions"}).click(); assert.equal(page.url(),relatedUrl);
    await page.getByRole("link",{name:"Back to digest page"}).click(); await page.getByRole("link",{name:"Next messages"}).click();
    assert.equal(new URL(page.url()).searchParams.get("after_message_id"),String(sent.id));
    await page.getByRole("heading",{name:"Message #"+open}).waitFor();
    for (const width of [320,390,1280]) {
      await page.setViewportSize({width,height:820}); assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    for (const query of ["message_id="+elsewhere.id,"message_id="+foreign.id,"message_id="+sent.id+"&decision_id="+notRelated.id]) {
      const r=await fetch(origin+"/thread-digest/source?project=atlas&thread_id="+thread_id+"&"+query);
      assert.equal(r.status,400); assert(!(await r.text()).includes("sentinel"));
    }
    assert.deepEqual(external,[]);
    await page.getByLabel("Thread ID").fill(paddedThread);
    await page.getByLabel("After message ID").fill("0");
    await page.getByRole("button",{name:"Read digest",exact:true}).click();
    assert.equal(new URL(page.url()).searchParams.get("thread_id"),paddedThread);
    await page.getByRole("link",{name:"Open message #"+padded.id,exact:true}).click();
    assert.equal(await page.locator("pre").first().textContent(),padded.content);
    console.log("PASS isolated digest Chrome: explicit loads, escaped detail, retained pages, scoped refusal, no external requests, mobile/desktop");
  }
  assert.equal(state(),initial,"digest reads modified messages, agents or decisions");
} finally {
  await browser?.close();
  if(server.listening){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
  closeDb();process.chdir(cwd);if(prevDir===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=prevDir;
  rmSync(dir,{recursive:true,force:true});
}
