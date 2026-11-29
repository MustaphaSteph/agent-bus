import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_RECEIVER_OPERATOR } from "../src/core/receiver-check.js";

const previous=process.env.AGENT_BUS_DIR,cwd=process.cwd(),dir=mkdtempSync(join(tmpdir(),"bus-receiver-ui-"));
process.env.AGENT_BUS_DIR=dir;process.chdir(dir);
const bus=await import("../src/bus.js"),{getDb,closeDb}=await import("../src/db.js"),{createUiServer}=await import("../src/cli/ui.js");
const server=createUiServer({project:"not-inherited",team:"not-inherited"});
const scope={project:"diagnostics",team:"operators",area:"backend"};
const target=(name:string,patch:object={})=>bus.register({name,...scope,session_id:"fixture-"+name,...patch,replace:true});
const form=(agent:string,extra:object={})=>bus.receiverCheckOperatorForm({...scope,agent,...extra});
const startInput=(input:object)=>({...input,receiving_mode:"codex-listen",allow_model_turn:true,ttl_s:30});
const query=(input:object)=>new URLSearchParams(Object.entries(input).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)]));
const read=(check:{check_id:number},extra:object={})=>bus.receiverCheckGet({...scope,check_id:check.check_id,...extra});
const checks=()=>getDb().prepare("SELECT count(*) FROM receiver_checks").pluck().get() as number;
const messages=()=>getDb().prepare("SELECT count(*) FROM messages").pluck().get();
const changes=()=>getDb().prepare("SELECT total_changes()").pluck().get();
async function nativeReply(check:{message_id:number;agent:string},wrong=false){
  const packet=(await bus.wakeInbox({agent:check.agent,wait_s:0},new AbortController().signal)).messages[0]!;
  assert.equal(packet.id,check.message_id);
  const content=getDb().prepare("SELECT content FROM messages WHERE id=?").pluck().get(check.message_id) as string;
  const nonce=content.match(/AGENT_BUS_CHECK_[a-f0-9-]{36}/)![0];
  const receipt={agent:check.agent,message_id:packet.id,claim_token:packet.claim_token};
  bus.wakeReply({...receipt,message:wrong?"Mismatch":nonce});return receipt;
}
try{
  target("worker");const beforeForm=changes(),prepared=form("worker");assert.equal(changes(),beforeForm);
  assert(prepared.request_id);assert(prepared.target_generation>0);
  for(const patch of [{by_agent:"worker"},{allow_model_turn:false},{allow_model_turn:undefined},{target_generation:undefined},{target_generation:0},{ttl_s:9},{extra:true}])
    assert.throws(()=>bus.receiverCheckStartAsOperator({...startInput(prepared),...patch}),{code:"INVALID_INPUT"});
  assert.equal(checks(),0);
  const check=bus.receiverCheckStartAsOperator(startInput(prepared));assert.equal(check.by_agent,LOCAL_RECEIVER_OPERATOR);
  assert.equal(getDb().prepare("SELECT from_agent FROM messages WHERE id=?").pluck().get(check.message_id),LOCAL_RECEIVER_OPERATOR);
  assert(!bus.directory({project:"*"}).some(a=>a.name===LOCAL_RECEIVER_OPERATOR));
  assert.throws(()=>target(LOCAL_RECEIVER_OPERATOR),{code:"INVALID_INPUT"});
  assert.throws(()=>bus.receiverCheckStart({...startInput(prepared),by_agent:LOCAL_RECEIVER_OPERATOR}),{code:"INVALID_INPUT"});
  const beforeReplay=changes();assert.deepEqual(bus.receiverCheckStartAsOperator(startInput(prepared)),check);assert.equal(changes(),beforeReplay);
  assert.throws(()=>bus.receiverCheckStartAsOperator({...startInput(prepared),receiving_mode:"claude-channel"}),/different input/);
  assert.throws(()=>bus.receiverCheckStartAsOperator({...startInput(prepared),target_generation:prepared.target_generation+1}),/different input/);
  assert.throws(()=>bus.receiverCheckStartAsOperator(startInput(form("worker"))),/outstanding/);
  const receipt=await nativeReply(check);assert.equal(read(check).state,"replied");bus.wakeAck(receipt);assert.equal(read(check).state,"passed");
  const stable=read(check);closeDb();getDb();assert.deepEqual(read(check),stable);assert.deepEqual(bus.receiverCheckStartAsOperator(startInput(prepared)),stable);
  bus.setPaused("worker",true);assert.equal(bus.receiverCheckStartAsOperator(startInput(prepared)).state,"stale");
  assert.throws(()=>form("worker"),/active/);bus.setPaused("worker",false);
  assert.throws(()=>bus.receiverCheckStartAsOperator({...startInput(prepared),request_id:crypto.randomUUID()}),/binding changed/);
  for(const extra of [{project:"wrong"},{team:undefined},{area:undefined}])assert.throws(()=>form("worker",extra),/exact-scope/);
  target("unscoped",{team:null,area:null});const nullForm=form("unscoped",{team:undefined,area:undefined});
  const nullCheck=bus.receiverCheckStartAsOperator(startInput(nullForm));assert.equal(nullCheck.team,null);assert.equal(nullCheck.area,null);
  target("atomic");const atomicForm=form("atomic"),beforeFailure=[checks(),messages()];
  getDb().exec("CREATE TRIGGER receiver_ui_abort BEFORE INSERT ON receiver_checks BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  assert.throws(()=>bus.receiverCheckStartAsOperator(startInput(atomicForm)),/fixture failure/);assert.deepEqual([checks(),messages()],beforeFailure);
  getDb().exec("DROP TRIGGER receiver_ui_abort");

  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();assert(address&&typeof address==="object");const base="http://127.0.0.1:"+address.port;
  async function get(path:string,input:object,headers:Record<string,string>={"x-agent-bus-ui":"read"},status=200){
    const r=await fetch(base+"/api/receiver-check/"+path+"?"+query(input),{headers});assert.equal(r.status,status,await r.clone().text());
    assert.equal(r.headers.get("cache-control"),"no-store");return r.json();
  }
  async function post(input:object,headers:Record<string,string>,status=200,suffix=""){
    const r=await fetch(base+"/api/receiver-check/start"+suffix,{method:"POST",headers,body:JSON.stringify(input)});
    assert.equal(r.status,status,await r.clone().text());return r.json();
  }
  target("http-target");const lookup={...scope,agent:"http-target"};
  const beforeGet=changes(),f=await get("form",lookup);assert.equal(changes(),beforeGet);
  const headers={origin:base,"x-agent-bus-ui":f.write_token,"content-type":"application/json"};
  await get("form",lookup,{},403);await get("form",lookup,{"x-agent-bus-ui":"read",origin:"https://foreign.invalid"},403);
  await get("form",lookup,{"x-agent-bus-ui":"read","sec-fetch-site":"cross-site"},403);
  await get("form",{...lookup,by_agent:"forged"},{"x-agent-bus-ui":"read"},400);
  assert.equal((await fetch(base+"/api/receiver-check/form?"+query(lookup)+"&team=other",{headers:{"x-agent-bus-ui":"read"}})).status,400);
  const body=startInput(f.input),beforeDenied=[checks(),messages()];
  for(const badHeaders of [{...headers,origin:""},{...headers,origin:"https://foreign.invalid"},{...headers,"x-agent-bus-ui":"wrong"},
    {...headers,"sec-fetch-site":"cross-site"},{...headers,"content-type":"text/plain"}])await post(body,badHeaders,403);
  await post({...body,by_agent:"worker"},headers,400);await post({...body,allow_model_turn:false},headers,400);
  await post(body,{...headers,"content-encoding":"gzip"},400);await post(body,headers,400,"?project=other");
  assert.deepEqual([checks(),messages()],beforeDenied);
  const [first,second]=await Promise.all([post(body,headers),post(body,headers)]);assert.deepEqual(first,second);assert.equal(first.by_agent,LOCAL_RECEIVER_OPERATOR);
  const beforeRead=changes();assert.deepEqual(await get("get",{...scope,check_id:first.check_id}),first);assert.equal(changes(),beforeRead);
  await get("get",{...scope,check_id:first.check_id,area:undefined},{"x-agent-bus-ui":"read"},400);
  await get("get",{...scope,check_id:first.check_id,team:"wrong"},{"x-agent-bus-ui":"read"},400);
  target("http-target",{session_id:"rebound"});assert.equal((await post(body,headers)).state,"stale");
  assert.equal((await fetch(base+"/api/receiver-check/start",{headers:{"x-agent-bus-ui":"read"}})).status,405);
  console.log("PASS Local operator domain/HTTP: reserved attribution, exact scope, generation-bound form, consent, atomic creation/replay, native-only proof, restart, CSRF and pure redacted reads");

  if(process.argv.includes("--browser")){
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
    const browser=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL||"chrome"});
    const screenshots=mkdtempSync(join(tmpdir(),"bus-receiver-ui-screens-"));
    try{
      for(const width of [1280,375,320]){
        const p="diagnostics-"+width,agent="browser-"+width;target(agent,{project:p});
        const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage();page.setDefaultTimeout(10000);
        const errors:string[]=[],posts:any[]=[];page.on("pageerror",e=>errors.push(e.message));
        await context.route("**/*",route=>{assert.equal(new URL(route.request().url()).origin,base,"no external fixture requests");return route.continue();});
        page.on("request",r=>{if(r.method()==="POST"&&r.url().endsWith("/api/receiver-check/start"))posts.push(r.postDataJSON());});
        const dialog=page.locator("#receiverCheckDialog"),state=dialog.locator(".receiver-check-state");
        const open=async()=>{await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();await dialog.getByLabel("Requested setup",{exact:true}).waitFor();};
        try{
          await page.goto(base+"/#p="+p+"&t=operators&v=people");
          const otherAgent="substitute-"+width;target(otherAgent,{project:p});
          const otherForm=await get("form",{project:p,team:scope.team,area:scope.area,agent:otherAgent});
          const originalForm=await get("form",{project:p,team:scope.team,area:scope.area,agent});
          const invalidForms=[otherForm,
            {...originalForm,input:{...originalForm.input,project:"wrong"}},
            {...originalForm,input:{...originalForm.input,team:undefined}},
            {...originalForm,input:{...originalForm.input,area:"wrong"}},
            {...originalForm,input:{...originalForm.input,area:null}},
            {...originalForm,input:{...originalForm.input,target_generation:0}},
            {...originalForm,input:{...originalForm.input,target_generation:"1"}},
            {...originalForm,input:{...originalForm.input,target_generation:Number.MAX_SAFE_INTEGER+1}},
            {...originalForm,input:{...originalForm.input,request_id:"invalid"}},
            {...originalForm,input:{...originalForm.input,by_agent:"forged"}},
            {...originalForm,input:{...originalForm.input,allow_model_turn:true}},
            {...originalForm,write_token:null},{...originalForm,write_token:123},{...originalForm,write_token:"short"},
            {...originalForm,unexpected:true},{...originalForm,input:[]},
          ];
          const beforeBadForms=[checks(),messages(),posts.length];
          for(const badForm of invalidForms){
            await page.route("**/api/receiver-check/form?**",route=>route.fulfill({json:badForm}),{times:1});
            await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();
            await dialog.getByRole("alert").getByText("Invalid diagnostic form response",{exact:true}).waitFor();
            assert.equal(await dialog.locator('form,input,select').count(),0,"reject before enabling consent or submit");
            assert.equal(await dialog.getByRole("button",{name:"Start one test",exact:true}).count(),0);
            assert.deepEqual([checks(),messages(),posts.length],beforeBadForms,"substituted forms must create zero writes");
            await dialog.getByRole("button",{name:"Close",exact:true}).click();
          }
          bus.removeAgent({name:otherAgent});
          console.log(`PASS Chrome ${width}px: target-B substitution and ${invalidForms.length-1} malformed forms rejected before consent; zero diagnostic writes`);
          await open();
          assert.equal(await dialog.getByLabel("Requested setup",{exact:true}).inputValue(),"");
          await dialog.getByLabel("Requested setup",{exact:true}).selectOption("codex-listen");
          assert.match(await dialog.innerText(),/not an authenticated human/);assert.match(await dialog.innerText(),/deadline does not cancel/);
          const beforeClick=checks();await dialog.getByRole("button",{name:"Start one test",exact:true}).click();
          assert.equal(posts.length,0);assert.equal(checks(),beforeClick);
          await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).check();
          await page.route("**/api/receiver-check/start",async route=>{await route.fetch();await route.abort("failed");},{times:1});
          await dialog.getByRole("button",{name:"Start one test",exact:true}).click();await dialog.getByRole("button",{name:"Retry same request",exact:true}).waitFor();
          assert.equal(checks(),beforeClick+1);assert.equal(posts.length,1);
          await page.route("**/api/receiver-check/start",async route=>{const response=await route.fetch(),result=await response.json();
            await route.fulfill({json:{...result,state:"passed",reply_id:null,replied_at:null,acknowledged_at:null}});},{times:1});
          await dialog.getByRole("button",{name:"Retry same request",exact:true}).click();await dialog.getByRole("alert").getByText(/Invalid diagnostic response/).waitFor();
          assert.equal(await state.count(),0,"a malformed start response must not display proof");assert.equal(checks(),beforeClick+1);
          await dialog.getByRole("button",{name:"Retry same request",exact:true}).click();await state.getByText("queued",{exact:true}).waitFor();
          assert.equal(await dialog.getByRole("button",{name:"New test",exact:true}).count(),0);
          assert.deepEqual(posts[0],posts[1]);assert.deepEqual(posts[0],posts[2]);assert.equal(checks(),beforeClick+1);
          const checkRow=getDb().prepare("SELECT id AS check_id,message_id,agent FROM receiver_checks WHERE request_id=?").get(posts[0].request_id) as any;
          const native=await nativeReply(checkRow);
          await dialog.getByRole("button",{name:/Refresh/}).click();await state.getByText("replied",{exact:true}).waitFor();
          assert.equal(await dialog.getByRole("button",{name:"New test",exact:true}).count(),0);
          bus.wakeAck(native);await dialog.getByRole("button",{name:/Refresh/}).click();await state.getByText("passed",{exact:true}).waitFor();
          assert.match(await dialog.innerText(),/not current listening/);assert.match(await dialog.innerText(),/Acknowledged/);
          assert(!await dialog.locator("img,script").count());
          assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth));
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"People view must not overflow horizontally");
          await page.screenshot({path:join(screenshots,`receiver-passed-${width}.png`),fullPage:true});
          if(width===1280){
            const beforeResize=posts.length;
            for(const extraWidth of [768,1440]){
              await page.setViewportSize({width:extraWidth,height:900});
              await state.getByText("passed",{exact:true}).waitFor();
              assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().left>=0&&el.getBoundingClientRect().right<=innerWidth));
              assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`People view overflow at ${extraWidth}px`);
              assert(await dialog.locator('header').evaluate(el=>{const title=el.querySelector('h2')!.getBoundingClientRect(),close=el.querySelector('button')!.getBoundingClientRect();return title.right<=close.left&&close.right<=el.getBoundingClientRect().right;}));
              await page.screenshot({path:join(screenshots,`receiver-passed-${extraWidth}.png`),fullPage:true});
              assert.equal(posts.length,beforeResize,"viewport changes must not send diagnostics");
              console.log(`PASS Chrome ${extraWidth}px: historical passed state, bounded dialog/page/header, no diagnostic sends`);
            }
            await page.setViewportSize({width,height:900});
          }
          await page.reload();await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();
          await state.getByText("passed",{exact:true}).waitFor();assert.equal(posts.length,3,"reopen/reload must never automatically send");
          const valid=bus.receiverCheckGet({project:p,team:scope.team,area:scope.area,check_id:checkRow.check_id});
          const corruptions=[
            {reply_id:null,replied_at:null,acknowledged_at:null},{reply_id:valid.message_id},
            {started_at:null},{expires_at:null},{started_at:8640000000000001},{expires_at:Number.MAX_SAFE_INTEGER},
            {replied_at:8640000000000001},{acknowledged_at:8640000000000001},{expires_at:valid.started_at-1},
            {proof_kind:"notification"},{requested_receiving_mode:"other"},{requested_receiving_mode:"claude-channel"},
            {check_id:valid.check_id+100},{binding_current:false},{reason:"proof_expired"},
            {replied_at:valid.started_at-1},{acknowledged_at:valid.replied_at!-1},
            {acknowledged_at:valid.expires_at+1},{replied_at:valid.expires_at+1,acknowledged_at:valid.expires_at+2},
            {state:"queued"},{state:"replied"},{state:"replied",reply_id:null,replied_at:null,acknowledged_at:null},
            {state:"failed",reason:"reply_mismatch",reply_id:null,replied_at:null,acknowledged_at:null},
            {state:"stale",reason:"binding_changed"},{state:"expired",reason:"proof_expired"},
          ];
          const requestsBeforeCorruption=posts.length;
          for(const patch of corruptions){
            await dialog.getByRole("button",{name:"Close",exact:true}).click();
            await page.route("**/api/receiver-check/get?**",route=>route.fulfill({json:{...valid,...patch}}),{times:1});
            await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();
            await dialog.getByRole("alert").getByText(/Invalid diagnostic response/).waitFor();
            assert.equal(await state.count(),0,JSON.stringify(patch));assert.equal(await dialog.getByRole("button",{name:"New test",exact:true}).count(),0);
            assert.equal(posts.length,requestsBeforeCorruption,"corrupt reads must not enqueue or retry diagnostics");
          }
          await dialog.getByRole("button",{name:"Reload diagnostic",exact:true}).click();await state.getByText("passed",{exact:true}).waitFor();
          console.log(`PASS Chrome ${width}px: malformed start and ${corruptions.length} corrupt proof responses rejected; explicit read recovery without sends`);
          await dialog.getByRole("button",{name:"Close",exact:true}).click();
          await page.evaluate(()=>{for(const key of Object.keys(sessionStorage)){if(!key.startsWith('agent-bus:receiver-check:'))continue;var saved=JSON.parse(sessionStorage.getItem(key)!);
            saved.result={check_id:'<img src=x onerror="window.receiverInjected=1">',message_id:'<script>window.receiverInjected=1</script>',state:'passed'};sessionStorage.setItem(key,JSON.stringify(saved));}});
          let releaseStored!:()=>void,enteredStored!:()=>void;const storedHold=new Promise<void>(r=>{releaseStored=r;}),storedBegun=new Promise<void>(r=>{enteredStored=r;});
          await page.route("**/api/receiver-check/get?**",async route=>{const response=await route.fetch();enteredStored();await storedHold;await route.fulfill({response});},{times:1});
          await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();await storedBegun;
          assert.equal(await state.count(),0,"persisted result must not render before a server read");assert.equal(await dialog.locator("img,script").count(),0);
          releaseStored();await state.getByText("passed",{exact:true}).waitFor();assert.equal(await page.evaluate(()=>Object.hasOwn(window,"receiverInjected")),false);
          await dialog.getByRole("button",{name:"New test",exact:true}).click();await dialog.getByLabel("Requested setup",{exact:true}).selectOption("claude-channel");
          assert(!(await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).isChecked()));
          await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).check();await dialog.getByRole("button",{name:"Start one test",exact:true}).click();await state.getByText("queued",{exact:true}).waitFor();
          assert.notEqual(posts.at(-1).request_id,posts[0].request_id);
          const wrong=getDb().prepare("SELECT id AS check_id,message_id,agent FROM receiver_checks WHERE request_id=?").get(posts.at(-1).request_id) as any;
          bus.wakeAck(await nativeReply(wrong,true));await dialog.getByRole("button",{name:/Refresh/}).click();await state.getByText("failed",{exact:true}).waitFor();
          await dialog.getByRole("button",{name:"New test",exact:true}).click();await dialog.getByLabel("Requested setup",{exact:true}).waitFor();
          await dialog.getByLabel("Requested setup",{exact:true}).selectOption("codex-listen");
          await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).check();await dialog.getByRole("button",{name:"Start one test",exact:true}).click();await state.getByText("queued",{exact:true}).waitFor();
          const expired=getDb().prepare("SELECT id FROM receiver_checks WHERE request_id=?").pluck().get(posts.at(-1).request_id);
          getDb().prepare("UPDATE receiver_checks SET expires_at=? WHERE id=?").run(Date.now()-1,expired);
          await dialog.getByRole("button",{name:/Refresh/}).click();await state.getByText("expired",{exact:true}).waitFor();
          bus.setPaused(agent,true);await dialog.waitFor({state:"hidden"});
          await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();
          await state.getByText("stale",{exact:true}).waitFor();bus.setPaused(agent,false);await dialog.waitFor({state:"hidden"});
          await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();
          await state.getByText("stale",{exact:true}).waitFor();
          await page.screenshot({path:join(screenshots,`receiver-stale-${width}.png`),fullPage:true});
          // A pending read cannot repopulate a dialog after leaving and returning to its scope.
          let release!:()=>void,entered!:()=>void;const hold=new Promise<void>(r=>{release=r;}),begun=new Promise<void>(r=>{entered=r;});
          await page.route("**/api/receiver-check/get?**",async route=>{const response=await route.fetch();entered();await hold;
            await route.fulfill(width===375?{status:500,json:{error:{message:"STALE READ ERROR"}}}:{response});},{times:1});
          await dialog.getByRole("button",{name:/Refresh/}).click();await begun;
          await page.evaluate(()=>{location.hash="p=elsewhere&v=people";});await dialog.waitFor({state:"hidden"});release();
          await page.waitForLoadState("networkidle");assert(!await dialog.isVisible());assert(!await page.getByText("STALE READ ERROR").count());
          await page.goto(base+"/#p="+p+"&t=operators&v=people");
          await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();
          await state.getByText("stale",{exact:true}).waitFor();await dialog.getByRole("button",{name:"New test",exact:true}).click();
          await dialog.getByLabel("Requested setup",{exact:true}).selectOption("codex-listen");
          await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).check();
          target(agent,{project:p,session_id:"rebound-ui"});
          await dialog.waitFor({state:"hidden"});
          await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();
          await state.getByText("stale",{exact:true}).waitFor();await dialog.getByRole("button",{name:"New test",exact:true}).click();
          assert(!(await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).isChecked()));
          await dialog.getByLabel("Requested setup",{exact:true}).selectOption("codex-listen");
          let releaseWrite!:()=>void,enteredWrite!:()=>void;const writeHold=new Promise<void>(r=>{releaseWrite=r;}),writeBegun=new Promise<void>(r=>{enteredWrite=r;});
          await page.route("**/api/receiver-check/start",async route=>{const response=await route.fetch();enteredWrite();await writeHold;
            await route.fulfill(width===375?{status:500,json:{error:{message:"STALE WRITE ERROR"}}}:{response});},{times:1});
          await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).check();
          await dialog.getByRole("button",{name:"Start one test",exact:true}).click();await writeBegun;
          const postCount=posts.length,persistedRequest=posts.at(-1).request_id;
          await page.evaluate(()=>{location.hash="p=elsewhere&v=people";});await dialog.waitFor({state:"hidden"});releaseWrite();
          await page.waitForLoadState("networkidle");assert(!await dialog.isVisible());assert(!await page.getByText("STALE WRITE ERROR").count());assert.equal(posts.length,postCount);
          await page.goto(base+"/#p="+p+"&t=operators&v=people");
          await page.locator('.person').filter({has:page.locator('.pn',{hasText:agent})}).getByRole("button",{name:"Check receiving path",exact:true}).click();
          if(width===375){await dialog.getByRole("button",{name:"Retry same request",exact:true}).waitFor();
            assert(!(await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).isChecked()));
            await dialog.getByLabel("I authorize one model-turn test for this target.",{exact:true}).check();await dialog.getByRole("button",{name:"Retry same request",exact:true}).click();}
          await state.getByText("queued",{exact:true}).waitFor();assert.equal(posts.at(-1).request_id,persistedRequest);
          assert.deepEqual(errors,[]);console.log(`PASS fresh Chrome ${width}px: explicit consent, commit/lost-response retry, all six states, reload without sends, exact scope and stale read success/error guard`);
        }catch(error){console.error("Receiver dialog:",await dialog.innerText(),errors);throw error;}
        finally{await context.close();}
      }
      console.log("Screenshots: "+screenshots);
    }finally{await browser.close();}
  }
}finally{
  server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  closeDb();process.chdir(cwd);rmSync(dir,{recursive:true,force:true});
  if(previous===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previous;
}
