import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { get as httpGet } from "node:http";

const previousDir=process.env.AGENT_BUS_DIR,dir=mkdtempSync(join(tmpdir(),"bus-assessment-ui-"));
process.env.AGENT_BUS_DIR=dir;
const bus=await import("../src/bus.js");
const {getDb,closeDb}=await import("../src/db.js");
const {createUiServer}=await import("../src/cli/ui.js");
const server=createUiServer();
const scope={project:"assessment-ui",team:"reviewers",repo_id:"main"};
const target={...scope,key:'lesson&"one',knowledge_version:1};
const hostile='<img src=x onerror=alert(1)>',literal="http:reports.example.test/run";
const evidence=[{source:"url",ref:literal},{source:"url",ref:"//reports.example.test/relative"},
  {source:"document",ref:"javascript:alert(1)",label:hostile},{source:"test",ref:"x".repeat(450)}];
const report=(patch:Record<string,unknown>={})=>({...target,request_id:randomUUID(),expected_version:0,
  verdict:"disputed",method:"review",summary:"Reported concern",evidence,observed_at:100,...patch});
const params=(input:object)=>new URLSearchParams(Object.entries(input).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)]));
const totalChanges=()=>getDb().prepare("SELECT total_changes()").pluck().get();
const unrelated=()=>JSON.stringify(Object.fromEntries(["knowledge_revisions","agents","tasks","task_events","messages","memories","decisions"]
  .map(table=>[table,getDb().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()])));
try {
  for(const name of ["author","peer"])bus.register({name,project:scope.project,team:scope.team});
  const source={...scope,key:target.key,by_agent:"author",expected_version:0,kind:"lesson",status:"active",
    title:"Assessment subject",summary:"Assessment source summary",content:"Original source"};
  bus.writeKnowledge(source);
  bus.writeKnowledge({...source,expected_version:1,content:"New unassessed source"});
  const history=[];
  for(let version=0;version<13;version++)history.push(bus.assessKnowledge(report({by_agent:"author",expected_version:version,
    verdict:version===12?"stale":"disputed",summary:`Report ${version+1} ${hostile}`})).assessment);
  bus.assessKnowledge(report({by_agent:"peer",verdict:"supported",summary:"Independent writer support"}));
  bus.writeKnowledge({...source,key:"visible",title:"Visible concerns"});
  bus.assessKnowledge(report({key:"visible",by_agent:"author",summary:"Visible disputed report"}));
  bus.assessKnowledge(report({key:"visible",by_agent:"peer",verdict:"stale",summary:"Visible stale report"}));
  const oversizedTarget={...target,key:"oversized"};
  bus.writeKnowledge({...source,key:oversizedTarget.key,title:"Oversized report subject"});
  const oversized=bus.assessKnowledge(report({...oversizedTarget,by_agent:"author",
    summary:"Selected oversized historical report "+'"'.repeat(400),
    evidence:Array.from({length:8},(_,i)=>({source:"document",ref:'"'.repeat(511)+i,label:'"'.repeat(120)}))})).assessment;
  assert(JSON.stringify([oversized]).length>8000,"a valid report must exceed the default read budget");
  bus.assessKnowledge(report({...oversizedTarget,by_agent:"author",expected_version:1,verdict:"inconclusive",evidence:[],summary:"Newer oversized correction"}));
  for(const other of [{project:"foreign-project"},{team:"other-team"},{repo_id:"other-repo"},{team:undefined,repo_id:undefined}]){
    bus.writeKnowledge({...source,...other,title:"Foreign subject"});
    bus.assessKnowledgeAsOperator(report({...other,summary:"FOREIGN report "+JSON.stringify(other)}));
  }
  const stable=unrelated(),readStart=totalChanges();
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();assert(address&&typeof address==="object");
  const base=`http://127.0.0.1:${address.port}`;
  const url=(path:string,input:object={})=>`${base}/api/context/${path}?${params(input)}`;
  const get=async(path:string,input:object=target,headers:Record<string,string>={},status=200)=>{
    const r=await fetch(url(path,input),{headers});assert.equal(r.status,status,await r.clone().text());
    assert.equal(r.headers.get("cache-control"),"no-store");return await r.json();
  };
  const current=await get("assessments");
  assert.match(current.summary_html,/stale 1.*inconclusive 0/s);assert.match(current.summary_html,/supported 1/);
  assert(!current.html.includes("Reported assessments of"));
  assert.equal((current.html.match(/<article/g)||[]).length,2);
  assert.match(current.html,/Report 13 &lt;img/);assert(!current.html.includes("Report 12"));
  const beforeCurrent=await get("assessments",{...target,before_id:history.at(-1)!.id});
  assert.match(beforeCurrent.html,/No assessments on this page/);assert(!beforeCurrent.html.includes("Report 12"));
  for(const bad of ["FOREIGN","<img","href=\"javascript:","href=\"//"])assert(!current.html.includes(bad),bad);
  assert(current.html.includes('href="http://reports.example.test/run"'));assert(current.html.includes(literal));
  const one=await get("assessments",{...target,history:true,limit:1});
  assert.equal((one.html.match(/<article/g)||[]).length,1);
  const firstHistory=await get("assessments",{...target,history:true,budget_chars:64000});
  assert.equal((firstHistory.html.match(/<article/g)||[]).length,10);
  const nextEscaped=firstHistory.html.match(/data-assessment-page="([^"]+)"[^>]*>Older assessments/)![1]!;
  const next=Object.fromEntries(new URLSearchParams(nextEscaped.replaceAll("&amp;","&")));
  const older=await get("assessments",next);assert.match(older.html,/Report 1 &lt;img/);
  assert(!older.html.includes("Report 13"));
  const exact=await get("assessments",{...target,assessment_id:history[0]!.id});
  assert.match(exact.html,/Selected historical assessment/);assert.match(exact.html,/Report 1 &lt;img/);assert(!exact.html.includes("Report 13"));
  const oversizedPage=await get("assessments",{...oversizedTarget,assessment_id:oversized.id});
  assert.match(oversizedPage.html,/Next report exceeds this page budget/);
  const oversizedRetry=new URLSearchParams(oversizedPage.html.match(/data-assessment-page="([^"]+)"[^>]*>Load next report/)![1]!.replaceAll("&amp;","&"));
  assert.equal(oversizedRetry.get("assessment_id"),String(oversized.id));
  assert.equal(Number(oversizedRetry.get("budget_chars")),JSON.stringify([oversized]).length);
  const oversizedLoaded=await get("assessments",Object.fromEntries(oversizedRetry));
  assert.match(oversizedLoaded.html,/Selected oversized historical report/);assert(!oversizedLoaded.html.includes("Newer oversized correction"));
  assert.equal((oversizedLoaded.html.match(/<article/g)||[]).length,1);
  const budget=await get("assessments",{...target,budget_chars:256});assert.match(budget.html,/Next report exceeds/);
  const resume=budget.html.match(/data-assessment-page="([^"]+)"[^>]*>Load next report/)![1]!;
  assert.match((await get("assessments",Object.fromEntries(new URLSearchParams(resume.replaceAll("&amp;","&"))))).html,/Independent writer support/);
  assert.match((await get("assessments",{...target,knowledge_version:2})).summary_html,/No assessments recorded/);
  assert.match((await get("assessments",{project:scope.project,key:target.key,knowledge_version:1})).html,/FOREIGN/);
  for(const mode of ["knowledge","brief","changes"]){
    const html=(await get(mode,{...scope,...(mode==="knowledge"?{query:"Visible",order:"relevance"}:{})})).html;
    assert.match(html,/disputed 1/);assert.match(html,/stale 1/);assert.match(html,/Not verified truth/);assert(!html.includes("FOREIGN"));
  }
  assert.match((await get("knowledge",{...scope,query:"Visible"})).html,/stale 1/);
  assert.match((await get("detail",{...scope,key:target.key,version:1})).html,/Assessments of knowledge v1/);
  assert.match((await get("detail",{...scope,key:target.key,version:2})).html,/No assessments recorded/);
  const feed=await get("assessment-changes",{...scope,limit:1});
  assert.match(feed.html,/Historical knowledge revision/);assert.match(feed.html,new RegExp(`data-assessment-id="${history[0]!.id}"`));
  assert(!feed.html.includes(literal));assert(!feed.html.includes("FOREIGN"));assert.match(feed.html,/Next assessment changes/);
  const feedNext=feed.html.match(/data-assessment-changes-page="([^"]+)"/)![1]!;
  const feedSecond=await get("assessment-changes",Object.fromEntries(new URLSearchParams(feedNext.replaceAll("&amp;","&"))));
  assert.match(feedSecond.html,new RegExp(`data-assessment-id="${history[1]!.id}"`));
  assert(!feedSecond.html.includes(`data-assessment-id="${history[0]!.id}"`));
  assert.match((await get("assessment-changes",{...scope,after_cursor:999999})).html,/No further assessment changes/);
  const feedBudget=await get("assessment-changes",{...scope,budget_chars:256});assert.match(feedBudget.html,/Next event exceeds/);
  const feedResume=feedBudget.html.match(/data-assessment-changes-page="([^"]+)"/)![1]!;
  assert.match((await get("assessment-changes",Object.fromEntries(new URLSearchParams(feedResume.replaceAll("&amp;","&"))))).html,
    new RegExp(`data-assessment-id="${history[0]!.id}"`));
  const form=await get("assessment-form",target,{"x-agent-bus-ui":"read"});
  assert.equal(form.writer_version,0);assert.deepEqual(form.target,target);assert.equal(form.write_token.length,64);
  assert.equal(current.write_token,undefined);assert(!current.html.includes(form.write_token));
  for(const patch of [{project:"*"},{team:""},{knowledge_version:"1.1"},{limit:0},{unexpected:1},{by_agent:"author"},
      {assessment_id:history[0]!.id,before_id:history[1]!.id}])await get("assessments",{...target,...patch},{},400);
  await get("assessments",{...target,team:"absent"},{},400);
  assert.equal((await fetch(url("assessments",target)+"&team=other-team")).status,400);
  await get("assessment-form",target,{},403);
  await get("assessment-form",target,{"x-agent-bus-ui":"read",origin:"https://foreign.invalid"},403);
  await get("assessment-form",target,{"x-agent-bus-ui":"read","sec-fetch-site":"cross-site"},403);
  assert.equal(await new Promise<number|undefined>((resolve,reject)=>{
    httpGet(url("assessment-form",target),{headers:{"x-agent-bus-ui":"read",host:`foreign.invalid:${address.port}`}},r=>{
      r.resume();r.on("end",()=>resolve(r.statusCode));
    }).on("error",reject);
  }),403);
  await get("assessment-form",{...target,history:true},{"x-agent-bus-ui":"read"},400);
  assert.equal((await fetch(url("assessments",target),{method:"POST"})).status,400);
  assert.equal(totalChanges(),readStart,"reads and rejected guards never mutate the temporary store");
  const post=async(body:unknown,patch:Record<string,string>={},query="",status=200)=>{
    const r=await fetch(base+"/api/context/assessment-write"+query,{method:"POST",headers:{origin:base,
      "content-type":"application/json","x-agent-bus-ui":form.write_token,...patch},body:JSON.stringify(body)});
    assert.equal(r.status,status,await r.clone().text());assert.equal(r.headers.get("cache-control"),"no-store");return await r.json();
  };
  const input=report({verdict:"inconclusive",evidence:[],summary:"HTTP historical operator report"});
  const saved=await post(input);assert.equal(saved.assessment.origin,"local_operator");assert.equal(saved.assessment.by_agent,"human:local-ui");
  assert.equal(saved.assessment.knowledge_version,1);assert.equal(saved.assessment.assessment_version,1);
  assert.deepEqual((await post(input)).assessment,saved.assessment);
  await post({...input,request_id:randomUUID()},{},"",409);
  for(const patch of [{by_agent:"author"},{origin:"agent_reported"},{expected_version:-1},{observed_at:Date.now()+60000},
      {summary:"Bearer abcdefghijklmnop"},{evidence:[{source:"url",ref:"https://user:pass@host.invalid"}]}])
    await post({...input,...patch,request_id:randomUUID(),expected_version:patch.expected_version??1},{},"",400);
  await post(input,{"x-agent-bus-ui":"wrong"},"",403);
  await post(input,{origin:"https://foreign.invalid"},"",403);
  await post(input,{"content-type":"text/plain"},"",403);
  await post(input,{},"?team=other-team",400);
  for(const body of ['{"summary":"secret-like-sentinel",',"[]","null"]){
    const malformed=await fetch(base+"/api/context/assessment-write",{method:"POST",headers:{origin:base,
      "content-type":"application/json","x-agent-bus-ui":form.write_token},body});
    assert.equal(malformed.status,400);assert.equal(malformed.headers.get("cache-control"),"no-store");
    const error=await malformed.json();assert.equal(error.error.code,"INVALID_INPUT");assert(!JSON.stringify(error).includes("sentinel"));
  }
  assert.equal(unrelated(),stable,"assessment writes must not change knowledge or operational state");
  console.log("PASS HTTP: current/history/exact detail, compact summaries and feed, paging/budget, scope, operator guards, CAS/replay, inert evidence and read purity");

  if(process.argv.includes("--browser")){
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
    const browser=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL||"chrome"});
    const screenshots=mkdtempSync(join(tmpdir(),"bus-assessment-ui-screens-"));
    try {
      for(const width of [1280,375]){
        const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(10000);
        const errors:string[]=[],writes:Record<string,unknown>[]=[],reads:URL[]=[];
        page.on("pageerror",error=>errors.push(error.message));
        await page.route("**/*",route=>{
          const u=new URL(route.request().url());assert.equal(u.origin,base,"no evidence reference is fetched");
          if(u.pathname==="/api/context/assessment-write")writes.push(route.request().postDataJSON());
          else {assert.equal(route.request().method(),"GET");reads.push(u);}
          return route.continue();
        });
        const box=page.locator("#ctxResults"),panel=box.getByRole("region",{name:"Revision assessments"});
        const editor=panel.locator(".ctx-assessment-form");
        const openHistorical=async()=>{
          await page.goto(base+"/?fixture="+randomUUID()+"#p=assessment-ui&t=reviewers&v=knowledge");
          await box.getByRole("button",{name:"Assessment subject",exact:true}).click();
          await panel.getByRole("heading",{name:"Assessments of knowledge v2"}).waitFor();
          await box.getByRole("button",{name:"Previous revision",exact:true}).click();
          await panel.getByRole("heading",{name:"Assessments of knowledge v1"}).waitFor();
        };
        const fillDraft=async(summary:string)=>{
          await panel.getByRole("button",{name:"Assess this revision",exact:true}).click();
          await editor.getByLabel("Verdict",{exact:true}).selectOption("disputed");
          await editor.getByLabel("Method",{exact:true}).selectOption("test_execution");
          await editor.getByLabel("Summary",{exact:true}).fill(summary);
          await editor.getByLabel("Evidence source",{exact:true}).selectOption("url");
          await editor.getByLabel("Reference",{exact:true}).fill(literal);
        };
        const switchScope=async()=>{
          await box.getByRole("button",{name:"Back to results"}).click();
          await page.locator("#ctxForm").getByLabel("Team",{exact:true}).fill("other-team");
          await page.locator("#ctxForm").getByRole("button",{name:"Apply",exact:true}).click();
          await box.getByRole("button",{name:"Foreign subject",exact:true}).click();
          await panel.getByRole("heading",{name:"Assessments of knowledge v1"}).waitFor();
        };
        try {
          await openHistorical();assert.equal(reads.filter(u=>u.pathname.endsWith("/assessments")).length,0);
          const load=panel.getByRole("button",{name:"Load assessments",exact:true});
          await load.focus();await page.keyboard.press("Enter");
          await panel.getByText("Report 13 "+hostile,{exact:true}).waitFor();
          assert.equal(await panel.locator("img,script").count(),0);
          const links=await panel.locator("a").evaluateAll(nodes=>nodes.map(n=>({href:n.getAttribute("href"),rel:n.getAttribute("rel")})));
          assert(links.length>0);assert(links.every(a=>a.href==="http://reports.example.test/run"&&a.rel==="noopener noreferrer"));
          await panel.getByRole("button",{name:"Assessment history",exact:true}).click();
          for(let pageNumber=0;pageNumber<10;pageNumber++){
            const more=panel.getByRole("button",{name:"Older assessments",exact:true});
            await panel.getByText("Immutable assessment history for this knowledge revision.",{exact:true}).waitFor();
            if(await panel.getByText("Report 1 "+hostile,{exact:true}).count())break;
            await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/assessments")),more.click()]);
          }
          await panel.getByText("Report 1 "+hostile,{exact:true}).waitFor();
          await panel.getByRole("button",{name:"Current reports",exact:true}).click();
          await panel.getByText("Report 13 "+hostile,{exact:true}).waitFor();
          assert.equal(await panel.getByText("Report 1 "+hostile,{exact:true}).count(),0);
          await fillDraft("Preserved browser draft "+width);
          const beforeInvalid=writes.length;
          await editor.getByRole("button",{name:"Remove evidence",exact:true}).click();
          await editor.getByRole("button",{name:"Record assessment",exact:true}).click();
          await editor.getByText("This verdict requires a citation.",{exact:true}).waitFor();
          assert.equal(writes.length,beforeInvalid);
          await editor.getByRole("button",{name:"Add evidence",exact:true}).click();
          await editor.getByLabel("Evidence source",{exact:true}).selectOption("url");
          await editor.getByLabel("Reference",{exact:true}).fill(literal);
          const prior=bus.listKnowledgeAssessments({...target,by_agent:"human:local-ui"}).writer_version!;
          bus.assessKnowledgeAsOperator(report({expected_version:prior,summary:"Concurrent operator correction "+width}));
          const countBefore=writes.length;
          await editor.getByRole("button",{name:"Record assessment",exact:true}).click();
          await editor.getByText(/Assessment conflict. Your draft is preserved/).waitFor();
          assert.equal(await editor.getByLabel("Summary",{exact:true}).inputValue(),"Preserved browser draft "+width);
          assert(await editor.getByRole("button",{name:"Record assessment",exact:true}).isDisabled());
          assert.equal(writes.length,countBefore+1);assert.deepEqual(Object.fromEntries(Object.keys(target).map(k=>[k,writes.at(-1)![k]])),target);
          assert.equal(writes.at(-1)!.expected_version,prior);
          await editor.getByRole("button",{name:"Review current assessment",exact:true}).click();
          await editor.getByText("Concurrent operator correction "+width,{exact:true}).waitFor();
          assert.equal(await panel.locator(".ctx-assessment-summary").count(),1,"CAS refresh must replace, not duplicate, the summary");
          assert.match(await panel.locator(".ctx-assessment-summary").innerText(),/disputed 1 \/ stale 1 \/ inconclusive 0/);
          await editor.getByRole("button",{name:"Use refreshed version",exact:true}).click();
          assert.equal(writes.length,countBefore+1,"refresh never auto-submits");
          assert.equal(await editor.getByLabel("Summary",{exact:true}).inputValue(),"Preserved browser draft "+width);
          assert(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
          await editor.getByRole("heading",{name:"Assess knowledge v1",exact:true}).scrollIntoViewIfNeeded();
          await page.screenshot({path:join(screenshots,`assessment-form-${width}.png`),fullPage:true});
          await editor.getByRole("button",{name:"Record assessment",exact:true}).click();
          await panel.getByRole("heading",{name:"Assessments of knowledge v1"}).waitFor();
          await load.click();await panel.getByText("Preserved browser draft "+width,{exact:true}).waitFor();
          assert.equal(writes.at(-1)!.expected_version,prior+1);assert.equal(writes.at(-1)!.knowledge_version,1);
          assert.notEqual(writes.at(-1)!.request_id,writes.at(-2)!.request_id);
          assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
          await panel.getByRole("heading",{name:"Assessments of knowledge v1",exact:true}).scrollIntoViewIfNeeded();
          await page.screenshot({path:join(screenshots,`assessment-history-${width}.png`),fullPage:true});
          await box.getByRole("button",{name:"Back to results"}).click();
          await page.locator("#ctxForm select[name=mode]").selectOption("assessment-changes");
          await box.getByText(/Assessment changes are historical events/).waitFor();
          assert.equal(await box.locator("a").count(),0);
          await box.locator(`[data-assessment-id="${history[0]!.id}"]`).click();
          await panel.getByText(/Selected historical assessment/).waitFor();
          await panel.getByText("Report 1 "+hostile,{exact:true}).waitFor();
          assert.equal(await panel.getByText("Report 13 "+hostile,{exact:true}).count(),0);
          assert(reads.some(u=>u.pathname.endsWith("/assessments")&&u.searchParams.get("assessment_id")===String(history[0]!.id)));

          await box.getByRole("button",{name:"Back to results"}).click();
          for(let pageNumber=0;pageNumber<10;pageNumber++){
            await box.getByText(/Assessment changes are historical events/).waitFor();
            if(await box.locator(`[data-assessment-id="${oversized.id}"]`).count())break;
            await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/assessment-changes")),
              box.getByRole("button",{name:"Next assessment changes",exact:true}).click()]);
          }
          await box.locator(`[data-assessment-id="${oversized.id}"]`).click();
          await panel.getByText("Next report exceeds this page budget.",{exact:true}).waitFor();
          const larger=panel.getByRole("button",{name:/Load next report/});
          assert.equal(new URLSearchParams((await larger.getAttribute("data-assessment-page"))!).get("assessment_id"),String(oversized.id));
          await larger.click();await panel.getByText(oversized.summary,{exact:true}).waitFor();
          assert.equal(await panel.getByText("Newer oversized correction",{exact:true}).count(),0);
          assert.equal(await panel.locator("article").count(),1);
          assert.equal(await panel.locator(".ctx-assessment-summary").count(),1);
          const exactRetry=reads.filter(u=>u.pathname.endsWith("/assessments")).at(-1)!;
          assert.equal(exactRetry.searchParams.get("assessment_id"),String(oversized.id));
          assert.equal(Number(exactRetry.searchParams.get("budget_chars")),JSON.stringify([oversized]).length);
          for(const name of ["Current reports","Assessment history"])
            assert(!new URLSearchParams((await panel.getByRole("button",{name,exact:true}).getAttribute("data-assessment-page"))!).has("assessment_id"));
          await panel.getByRole("button",{name:"Current reports",exact:true}).click();
          await panel.getByText(width===1280?"Newer oversized correction":"Fresh oversized correction 1280",{exact:true}).waitFor();
          const oversizedVersion=bus.listKnowledgeAssessments({...oversizedTarget,by_agent:"author"}).writer_version!;
          bus.assessKnowledge(report({...oversizedTarget,by_agent:"author",expected_version:oversizedVersion,
            verdict:width===1280?"supported":"stale",evidence:[{source:"test",ref:"local fixture"}],summary:"Fresh oversized correction "+width}));
          if(width===1280)await load.click();
          else await panel.getByRole("button",{name:"Assess this revision",exact:true}).click();
          if(width===1280)await panel.getByText("Fresh oversized correction "+width,{exact:true}).waitFor();
          else await editor.getByRole("heading",{name:"Assess knowledge v1",exact:true}).waitFor();
          assert.equal(await panel.locator(".ctx-assessment-summary").count(),1);
          assert.match(await panel.locator(".ctx-assessment-summary").innerText(),width===1280?
            /supported 1 \/ disputed 0 \/ stale 0 \/ inconclusive 0/:/supported 0 \/ disputed 0 \/ stale 1 \/ inconclusive 0/);
          console.log(`PASS Chrome ${width}px: oversized exact historical retry and one refreshed summary after correction`);

          // Hold actual server reads/writes, then change scope before success or failure arrives.
          for(const path of ["assessments","assessment-form","assessment-write"]){
            await openHistorical();if(path==="assessment-write")await fillDraft("Late write "+width);
            let release!:()=>void,entered!:()=>void,finished!:()=>void;
            const held=new Promise<void>(r=>{release=r;}),started=new Promise<void>(r=>{entered=r;}),done=new Promise<void>(r=>{finished=r;});
            const pattern=`**/api/context/${path}*`;
            await page.route(pattern,async route=>{
              const response=await route.fetch();entered();await held;
              try{await route.fulfill(width===375?{status:500,json:{error:{message:"LATE SCOPE FAILURE"}}}:{response});}finally{finished();}
            });
            try {
              if(path==="assessment-write")await editor.getByRole("button",{name:"Record assessment",exact:true}).click();
              else await panel.getByRole("button",{name:path==="assessments"?"Load assessments":"Assess this revision",exact:true}).click();
              await started;await switchScope();
            }finally{release();await done;await page.unroute(pattern);}
            await page.waitForLoadState("networkidle");
            assert(!/LATE SCOPE FAILURE|Report 13|Late write|Preserved browser draft/.test(await box.innerText()));
            assert.equal(await editor.count(),0);assert.equal(await panel.locator("article").count(),0);
          }
          await openHistorical();await fillDraft("Discard on revision change");
          await box.getByRole("button",{name:"Latest revision",exact:true}).click();
          await panel.getByRole("heading",{name:"Assessments of knowledge v2"}).waitFor();
          assert.equal(await editor.count(),0);assert.match(await panel.innerText(),/No assessments recorded/);
          const readPattern="**/api/context/assessments?**";
          await page.route(readPattern,route=>route.fulfill({status:500,json:{error:{message:"Visible read failure"}}}));
          await load.click();await panel.getByText("Visible read failure",{exact:true}).waitFor();
          assert.equal(await panel.getByText("No assessments on this page.",{exact:true}).count(),0);
          await page.unroute(readPattern);await load.click();
          await panel.getByText("No assessments on this page.",{exact:true}).waitFor();
          await fillDraft("Permission denial draft");
          const writePattern="**/api/context/assessment-write";
          await page.route(writePattern,route=>route.fulfill({status:403,json:{error:{message:"Operator unavailable"}}}));
          await editor.getByRole("button",{name:"Record assessment",exact:true}).click();
          await panel.getByText("Operator access unavailable. Reopen the form.",{exact:true}).waitFor();
          assert.equal(await editor.count(),0);await page.unroute(writePattern);
          assert.deepEqual(errors,[]);
          console.log(`PASS Chrome ${width}px: keyboard/current/history/exact feed detail, CAS draft recovery, inert links, stale success/error and revision reset`);
        } catch(error) {
          console.error("Browser state:",await box.innerText(),"Page errors:",errors);
          await page.screenshot({path:join(screenshots,`failure-${width}.png`),fullPage:true});throw error;
        } finally {await page.close();}
      }
      console.log("Screenshots: "+screenshots);
    } finally {await browser.close();}
  }
  assert.equal(unrelated(),stable,"only explicit assessments changed");
} finally {
  server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  closeDb();rmSync(dir,{recursive:true,force:true});
  if(previousDir===undefined)delete process.env.AGENT_BUS_DIR;else process.env.AGENT_BUS_DIR=previousDir;
}
