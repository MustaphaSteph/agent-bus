import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { get, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir=mkdtempSync(join(tmpdir(),"memory-queue-ui-"));
process.env.AGENT_BUS_DIR=dir;
process.env.AGENT_BUS_MEMORY_MAINTENANCE="1";
const bus=await import("../src/bus.js");
const {closeDb,getDb}=await import("../src/db.js");
const {createUiServer}=await import("../src/cli/ui.js");
const {memoryJobsPage}=await import("../src/ui/memory-jobs.js");
const server=createUiServer();
let browser:{close():Promise<void>}|undefined;
try{
  const scope={project:"reader",team:"core"};
  const identity={...scope,session_id:"session-1",by_agent:"editor"};
  bus.register({...scope,name:"editor",session_id:identity.session_id});
  for(let i=0;i<21;i++){
    const t=bus.createTask({...scope,title:"review fixture",requested_by:"editor"});
    bus.claimTask({agent:"editor",task_id:t.id});
    bus.updateTask({agent:"editor",task_id:t.id,state:"completed"});
  }
  const [job,mobileJob,httpJob,pendingJob]=bus.listMemoryJobs(scope).jobs;
  assert(job && mobileJob && httpJob && pendingJob);
  const viewUrl=new URL("http://localhost/memory-jobs?project=reader&team=core");
  for(const invalid of [{},{enabled:true,jobs:[{...job,team:"other",summary:"wrong team sentinel"}]}]){
    const view=await memoryJobsPage(viewUrl,()=>invalid,"/");
    assert.equal(view.status,502);assert(!view.html.includes("wrong team sentinel"));
  }
  const wrongAuthority=await memoryJobsPage(new URL(viewUrl+"&job_id="+job.id),()=>({enabled:true,job:{...job,state:"proposed"},
    authority:"approved",proposal:{summary:"unverified status sentinel"}}),"/");
  assert.equal(wrongAuthority.status,502);assert(!wrongAuthority.html.includes("unverified status sentinel"));
  const summary="A <b>reported</b> approach, not an approval.";
  function propose(j:typeof job) {
    const claim=bus.updateMemoryJob({...identity,job_id:j.id,action:"claim",expected_version:j.version});
    bus.updateMemoryJob({...identity,job_id:j.id,action:"submit",expected_version:claim.job.version,claim_token:claim.claim_token,
      proposal:{kind:"procedure",summary,evidence_event_ids:[j.source_event_id]}});
    return claim;
  }
  const claim=propose(job); propose(mobileJob); propose(httpJob);
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const addr=server.address();assert(addr&&typeof addr==="object");
  const base="http://127.0.0.1:"+addr.port;
  const path="/memory-jobs?project=reader&team=core";
  const html=await (await fetch(base+path)).text();
  assert(html.includes("Older jobs")&&!html.includes("reported")&&!html.includes(claim.claim_token!));
  const detail=await (await fetch(base+path+"&job_id="+job.id)).text();
  assert(detail.includes("A &lt;b&gt;reported&lt;/b&gt; approach"));
  assert(detail.includes("Proposed by</dt><dd>editor") && detail.match(/<time datetime=/g)?.length===2);
  assert.equal((await fetch(base+path+"&job_id="+job.id+"&area=foreign")).status,404);
  assert.equal((await fetch(base+path+"&team=foreign")).status,400);
  assert.equal((await fetch(base+path,{method:"PUT"})).status,405);
  const getWithHeaders=(url:string,headers:Record<string,string>)=>new Promise<[number|undefined,string]>((resolve,reject)=>{
    get(base+url,{headers},res=>{
      let body="";res.setEncoding("utf8");res.on("data",chunk=>{body+=chunk;});
      res.on("end",()=>resolve([res.statusCode,body]));res.on("error",reject);
    }).on("error",reject);
  });
  const otherPort=addr.port===65535?65534:addr.port+1;
  const otherOrigin="http://127.0.0.1:"+otherPort;
  const denied:Record<string,string>[]=[
    {host:"foreign.invalid:"+addr.port},{host:"localhost:"+otherPort},
    {origin:otherOrigin},{origin:"null"},{referer:otherOrigin+"/"},{referer:"invalid"},
    {"sec-fetch-site":"same-site"},{"sec-fetch-site":"cross-site"},
  ];
  for(const target of [path,path+"&job_id="+job.id]){
    for(const headers of denied){
      assert.deepEqual(await getWithHeaders(target,headers),[403,"Local navigation required."]);
    }
    for(const headers of [
      {host:"localhost:"+addr.port,"sec-fetch-site":"none"},
      {origin:base,referer:base+"/","sec-fetch-site":"same-origin"},
    ] as Record<string,string>[]) assert.equal((await getWithHeaders(target,headers))[0],200);
  }
  const formToken=detail.match(/name="csrf_token" value="([0-9a-f]{64})"/)?.[1];
  assert(formToken && !html.includes(formToken));
  assert(!(await (await fetch(base+path+"&job_id="+pendingJob.id)).text()).includes(formToken));
  const target=(j:{id:number})=>path+"&state=proposed&job_id="+j.id;
  const read=(j:{id:number})=>bus.getMemoryJob({...scope,job_id:j.id});
  const before=read(httpJob), version=String(before.job!.version);
  const form=new URLSearchParams({expected_version:version,decision:"keep",csrf_token:formToken}).toString();
  const media="application/x-www-form-urlencoded";
  // Use node:http so Host and fetch-metadata tests send precisely the supplied headers.
  const post=(body:string|Buffer,query=target(httpJob),headers:Record<string,string>={origin:base,"content-type":media})=>
    new Promise<Response>((resolve,reject)=>{
      const req=request(base+query,{method:"POST",headers},res=>{
        const chunks:Buffer[]=[];res.on("data",chunk=>chunks.push(chunk));res.on("error",reject);
        res.on("end",()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers as Record<string,string>})));
      });req.on("error",reject);req.end(body);
    });
  async function deniedPost(status:number,body:string|Buffer=form,query=target(httpJob),headers?:Record<string,string>){
    const r=await post(body,query,headers);
    assert.equal(r.status,status);assert.equal(r.headers.get("cache-control"),"no-store");
    assert(!r.headers.has("location"));assert(!(await r.text()).includes(formToken!));
  }
  for(const extra of denied)await deniedPost(403,form,target(httpJob),{origin:base,"content-type":media,...extra});
  await deniedPost(403,form,target(httpJob),{"content-type":media});
  await deniedPost(403,form.replace(formToken,"1".repeat(64)));
  await deniedPost(403,"decision=keep&expected_version="+version);
  for(const extra of ["decision=dismiss","expected_version=1","csrf_token=x","area=other","job_id=123","actor=owner"])
    await deniedPost(400,form+"&"+extra);
  for(const extra of ["team=core","job_id=1","before_id=5","csrf_token=x","area=*"])
    await deniedPost(400,form,target(httpJob)+"&"+extra);
  await deniedPost(400,form,path);
  await deniedPost(400,form.replace("decision=keep","decision=approve"));
  await deniedPost(404,form,target(httpJob)+"&area=elsewhere");
  await deniedPost(409,form.replace("expected_version="+version,"expected_version=1"));
  for(const type of ["application/json",media+";charset=iso-8859-1"])
    await deniedPost(415,form,target(httpJob),{origin:base,"content-type":type});
  await deniedPost(400,form+"%ff");await deniedPost(400,Buffer.from([0xff]));
  await deniedPost(413,"x".repeat(1025));
  await deniedPost(413,"x".repeat(1025),target(httpJob),{origin:base,"content-type":media,"transfer-encoding":"chunked"});
  assert.deepEqual(read(httpJob),before);
  const redirect=await post(form,target(httpJob),{origin:base,"content-type":media+"; charset=UTF-8"});
  assert.equal(redirect.status,303);assert.equal(redirect.headers.get("location"),target(httpJob));
  assert.equal(redirect.headers.get("cache-control"),"no-store");
  const reviewed=read(httpJob);
  assert.equal(reviewed.job?.review?.decision,"keep");assert.equal(reviewed.authority,"unapproved");
  assert.equal(reviewed.job.version,before.job!.version+1);
  await deniedPost(409,form.replace("decision=keep","decision=dismiss"));
  assert.deepEqual(read(httpJob),reviewed);
  const afterHtml=await (await fetch(base+target(httpJob))).text();
  assert(afterHtml.includes("Kept in this scope") && !afterHtml.includes(formToken));

  function keptLesson(project:string,team:string,area:string,agent:string,text:string){
    const s={project,team,area}, actor={by_agent:agent,session_id:agent+"-session"};
    bus.register({...s,name:agent,session_id:actor.session_id});
    const task=bus.createTask({...s,requested_by:agent,title:"Publication fixture"});
    bus.claimTask({agent,task_id:task.id});bus.updateTask({agent,task_id:task.id,state:"completed"});
    const j=bus.listMemoryJobs(s).jobs[0]!;assert.equal(j.task_id,task.id);
    const lease=bus.updateMemoryJob({...s,...actor,job_id:j.id,action:"claim",expected_version:j.version});
    const submitted=bus.updateMemoryJob({...s,...actor,job_id:j.id,action:"submit",expected_version:lease.job.version,
      claim_token:lease.claim_token,proposal:{kind:"procedure",summary:text,evidence_event_ids:[j.source_event_id]}});
    const kept=bus.reviewLocalMemoryJob({...s,job_id:j.id,decision:"keep",expected_version:submitted.job.version}).job;
    return {scope:s,job:kept,detail:"/memory-jobs?"+new URLSearchParams({...s,state:"proposed",job_id:String(j.id)})};
  }
  const key="adopted:fixture";
  const preview=(j:ReturnType<typeof keptLesson>,selectedKey=key)=>j.detail+"&publish_key="+encodeURIComponent(selectedKey);
  const publishForm=(j:ReturnType<typeof keptLesson>,destVersion:number,share:boolean)=>new URLSearchParams({
    action:"publish",csrf_token:formToken,expected_version:String(j.job.version),expected_knowledge_version:String(destVersion),
    ...(share?{share_area:"1"}:{}),
  }).toString();
  const candidate=keptLesson("reader","core","release","publisher","Candidate lesson marker");
  const rival=keptLesson("reader","core","release","rival","Concurrent destination marker");
  const foreign=keptLesson("reader","other","release","neighbor","Foreign team text marker");
  const otherProject=keptLesson("elsewhere","core","release","distant","Foreign project text marker");
  const changes=()=>getDb().prepare("SELECT total_changes()").pluck().get();
  for(const other of [foreign,otherProject]){
    const r=await post(publishForm(other,0,true),preview(other));
    assert.equal(r.status,303);assert.equal(r.headers.get("location"),other.detail);
    assert.equal(bus.getKnowledge({project:other.scope.project,team:other.scope.team,key})?.version,1);
  }
  const dest={project:candidate.scope.project,team:candidate.scope.team,key};
  // A non-default repository may have a legacy row predating reserved publication keys.
  getDb().prepare(`INSERT INTO knowledge_revisions(project,team,repo_id,key,version,kind,status,title,summary,content,paths,evidence,pinned,by_agent,created_at)
    VALUES (?,?,'fixture-repo',?,1,'lesson','active','Foreign repo text marker','Foreign repo text marker','Other scope','[]','[]',0,'neighbor',?)`)
    .run(dest.project,dest.team,key,Date.now());
  const sameJob=()=>bus.getMemoryJob({...candidate.scope,job_id:candidate.job.id});
  const unmodified=changes(),source=sameJob();
  const previewRes=await fetch(base+preview(candidate)),previewHtml=await previewRes.text();
  assert.equal(previewRes.status,200);assert.equal(previewRes.headers.get("cache-control"),"no-store");
  assert(previewHtml.includes("Publish to knowledge") && previewHtml.includes("Share outside this area"));
  assert(!/Foreign (team|project|repo) text marker/.test(previewHtml));
  assert.match(previewHtml,/name="expected_knowledge_version" value="0"/);
  const pubForm=publishForm(candidate,0,true),pubPath=preview(candidate);
  const readOnly=await memoryJobsPage(new URL(base+pubPath),()=>assert.fail("viewer preview must not call storage"),"/");
  assert.equal(readOnly.status,403);assert(!readOnly.html.includes("Candidate lesson marker") && !readOnly.html.includes(formToken));
  for(const extra of ["decision=keep","key=adopted:spoof","publish_key=adopted:spoof","project=elsewhere","team=other","area=foreign",
      "repo_id=other","share_area=1","expected_knowledge_version=2"])
    await deniedPost(400,pubForm+"&"+extra,pubPath);
  await deniedPost(400,pubForm,candidate.detail);
  await deniedPost(400,form,pubPath);
  await deniedPost(400,pubForm,pubPath+"&publish_key=adopted:spoof");
  await deniedPost(403,pubForm.replace(formToken,"0".repeat(64)),pubPath);
  await deniedPost(403,pubForm,pubPath,{origin:otherOrigin,"content-type":media});
  assert.equal((await getWithHeaders(pubPath,{origin:otherOrigin}))[0],403);
  await deniedPost(404,pubForm,pubPath.replace("area=release","area=other"));
  const noConsent=await post(publishForm(candidate,0,false),pubPath);
  assert.equal(noConsent.status,400);assert(!noConsent.headers.has("location"));
  assert.deepEqual(sameJob(),source);assert.equal(bus.getKnowledge(dest),null);
  assert.equal(changes(),unmodified,"preview and rejected forms must not write");

  const originalKey="adopted:canonical-procedure",alternateKey="adopted:alternative-procedure";
  const makeDuplicate=(agent:string,text="Foreign team text marker")=>keptLesson("reader","duplicates","release",agent,text);
  const seed=makeDuplicate("revision-seed","Earlier unrelated lesson");
  const original=makeDuplicate("original-author"),duplicate=makeDuplicate("duplicate-author");
  const dupPreview=preview(duplicate,alternateKey);
  assert.notEqual(original.job.source_event_id,duplicate.job.source_event_id);
  assert.equal((await post(publishForm(seed,0,true),preview(seed,originalKey))).status,303);
  // The identical lesson in reader/other is already published, but is not a match in this scope.
  const foreignOnly=await fetch(base+dupPreview),foreignOnlyHtml=await foreignOnly.text();
  assert.equal(foreignOnly.status,200);assert(!foreignOnlyHtml.includes("Already published"));
  assert(foreignOnlyHtml.includes("Publish to knowledge"));
  assert.equal((await post(publishForm(original,1,true),preview(original,originalKey))).status,303);
  const dupDest={project:duplicate.scope.project,team:duplicate.scope.team};
  const published=bus.getKnowledge({...dupDest,key:originalKey});
  assert.equal(published?.version,2);
  const getDuplicate=()=>bus.getMemoryJob({...duplicate.scope,job_id:duplicate.job.id});
  const keptDuplicate=getDuplicate(),beforeDuplicate=changes();
  const dupResponse=await fetch(base+dupPreview),dupHtml=await dupResponse.text();
  assert.equal(dupResponse.status,200);assert.match(dupHtml,/Already published/);
  assert(dupHtml.includes(originalKey) && dupHtml.includes("Published sources") && dupHtml.includes("Proposal sources"));
  assert(!dupHtml.includes("Publish to knowledge") && !dupHtml.includes(formToken) && !/<form\b[^>]*method=["']?post/i.test(dupHtml));
  await deniedPost(409,publishForm(duplicate,0,true),dupPreview);
  assert.deepEqual(getDuplicate(),keptDuplicate);
  assert.equal(bus.getKnowledge({...dupDest,key:alternateKey}),null);
  assert.deepEqual(bus.getKnowledge({...dupDest,key:originalKey}),published);
  assert.equal(changes(),beforeDuplicate,"duplicate preview and rejected publish must not write");
  const db=getDb(), sentinel="PRIVATE_FIXTURE_MARKER";
  async function safeFailure(r:Response,status:number,message:string){
    assert.equal(r.status,status);assert.equal(r.headers.get("cache-control"),"no-store");
    assert(r.headers.has("content-security-policy"));assert(!r.headers.has("location"));
    const text=await r.text();assert(!text.includes(sentinel));assert.equal(text,message);
  }
  db.exec("SAVEPOINT proposal_error_fixture");
  try {
    const malformedKey="adopted:malformed-legacy";
    db.prepare(`INSERT INTO knowledge_revisions(project,team,repo_id,key,version,kind,status,title,summary,content,paths,evidence,pinned,by_agent,created_at)
      VALUES (?,?,'',?,1,'lesson','active','Legacy','Legacy','Legacy','[]',?,0,'editor',?)`)
      .run(dest.project,dest.team,malformedKey,sentinel,Date.now());
    await safeFailure(await fetch(base+preview(candidate,malformedKey)),500,"Proposal unavailable.");

    // Model a damaged stored revision. The domain rejects this match before expanding it.
    db.exec("DROP TRIGGER knowledge_no_update");
    db.prepare("UPDATE knowledge_revisions SET evidence=? WHERE id=?").run(sentinel,published!.id);
    await safeFailure(await fetch(base+dupPreview),409,"Proposal preview conflicts with the current record.");

    db.exec(`CREATE TEMP TRIGGER fail_proposal_write BEFORE INSERT ON memory_job_adoptions
      BEGIN SELECT RAISE(ABORT,'${sentinel}'); END`);
    await safeFailure(await post(pubForm,pubPath),500,"Proposal unavailable.");
    assert.equal(bus.getKnowledge(dest),null);assert.deepEqual(sameJob(),source);
  } finally { db.exec("ROLLBACK TO proposal_error_fixture; RELEASE proposal_error_fixture"); }
  if(process.argv.includes("--browser")){
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
    const instance=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL||"chrome"});browser=instance;
    for(const width of [1280,320]){
      const page=await instance.newPage({viewport:{width,height:820}});
      await page.route("**/*",(r:{request():{url():string;method():string};continue():Promise<void>})=>{
        assert.equal(new URL(r.request().url()).origin,base);assert.equal(r.request().method(),"GET");return r.continue();
      });
      await page.goto(base+path);
      await page.getByRole("link",{name:"Older jobs"}).click();
      assert.equal(await page.locator("main li").count(),1);
      await page.goBack();
      await page.getByRole("link",{name:"Job #"+job.id,exact:true}).click();
      await page.getByText(summary,{exact:true}).waitFor();
      assert.equal(await page.locator("article b").count(),0);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.getByRole("link",{name:"Proposal queue"}).click();
      await page.getByLabel("State").selectOption("proposed");await page.getByRole("button",{name:"Filter"}).click();
      assert.equal(await page.locator("main li").count(),3);
      await page.close();
    }
    // A second port is same-site, not same-origin. Serve only its entry link synthetically.
    const page=await instance.newPage();
    await page.route("**/*",route=>{
      const url=route.request().url();
      if(url===otherOrigin+"/entry")return route.fulfill({contentType:"text/html",
        body:'<a href="'+base+path.replaceAll("&","&amp;")+'&amp;job_id='+job.id+'">Open proposal</a>'+
          '<form method="post" action="'+base+target(job).replaceAll("&","&amp;")+'">'+
          '<input name="decision" value="dismiss"><input name="expected_version" value="'+read(job).job!.version+'">'+
          '<input name="csrf_token" value="'+formToken+'"><button>Submit review</button></form>'});
      return new URL(url).origin===base?route.continue():route.abort();
    });
    await page.goto(otherOrigin+"/entry");
    const [response]=await Promise.all([page.waitForResponse(base+path+"&job_id="+job.id),
      page.getByRole("link",{name:"Open proposal"}).click()]);
    assert.equal(response.status(),403);assert.equal(await response.text(),"Local navigation required.");
    await page.goto(otherOrigin+"/entry");
    const [refused]=await Promise.all([page.waitForResponse(base+target(job)),page.getByRole("button",{name:"Submit review"}).click()]);
    assert.equal(refused.request().method(),"POST");assert.equal(refused.status(),403);
    assert.equal(read(job).job?.review,undefined);
    await page.close();

    for(const [j,width,decision] of [[job,1280,"keep"],[mobileJob,320,"dismiss"]] as const){
      const ctx=await instance.newContext({viewport:{width,height:820}});
      try {
        const address=base+target(j);
        await ctx.route("**/*",route=>{
          const req=route.request(),url=new URL(req.url());
          assert(url.origin===base && !req.url().includes(formToken) && !url.searchParams.has("csrf_token"));
          if(req.method()==="POST")assert.equal(req.url(),address);else assert.equal(req.method(),"GET");
          return route.continue();
        });
        const active=await ctx.newPage(),stale=await ctx.newPage();
        await active.goto(address);await stale.goto(address);
        const buttons=["Keep for this scope","Dismiss proposal"];
        assert(await active.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        const original=read(j);
        const [saved]=await Promise.all([
          active.waitForResponse(r=>r.request().method()==="POST"),
          active.getByRole("button",{name:buttons[decision==="keep"?0:1],exact:true}).click(),
        ]);
        assert.equal(saved.status(),303);assert.equal(saved.headers().location,target(j));
        await active.getByRole("heading",{name:decision==="keep"?"Kept in this scope":"Dismissed",exact:true}).waitFor();
        assert.equal(active.url(),address);assert.equal(await active.locator("[name=csrf_token]").count(),0);
        const final=read(j);
        assert.equal(final.job?.review?.decision,decision);assert.equal(final.job.version,original.job!.version+1);
        assert.equal(final.authority,"unapproved");assert.deepEqual(final.proposal,original.proposal);
        const [conflict]=await Promise.all([
          stale.waitForResponse(r=>r.request().method()==="POST"),
          stale.getByRole("button",{name:buttons[decision==="keep"?1:0],exact:true}).click(),
        ]);
        assert.equal(conflict.status(),409);
        assert.match(conflict.headers()["content-type"],/^text\/html\b/);
        assert.equal(conflict.headers()["cache-control"],"no-store");
        assert.equal(conflict.headers()["content-security-policy"],saved.headers()["content-security-policy"]);
        assert.match(conflict.headers()["content-security-policy"],/frame-ancestors 'none'/);
        const recovery=stale.getByRole("link",{name:"View current proposal",exact:true});
        assert.equal(await recovery.getAttribute("href"),target(j));
        const [current]=await Promise.all([stale.waitForResponse(address),recovery.click()]);
        assert.equal(current.request().method(),"GET");assert.equal(current.status(),200);
        await stale.getByRole("heading",{name:decision==="keep"?"Kept in this scope":"Dismissed",exact:true}).waitFor();
        assert.deepEqual(read(j),final);
      } finally { await ctx.close(); }
    }
    const publication=await instance.newPage({viewport:{width:320,height:820}});
    await publication.route("**/*",route=>{
      const req=route.request();
      assert.equal(new URL(req.url()).origin,base);assert(!req.url().includes(formToken));
      return route.continue();
    });
    const beforePreview=changes();
    await publication.goto(base+candidate.detail);
    const showPreview=async()=>{
      await publication.getByLabel("Knowledge key").fill(key);
      await publication.getByRole("button",{name:"Preview publication",exact:true}).click();
      await publication.getByRole("button",{name:"Publish to knowledge",exact:true}).waitFor();
    };
    await showPreview();
    assert.equal(await publication.locator("[name=expected_knowledge_version]").inputValue(),"0");
    assert.equal(await publication.getByLabel("Share outside this area").isChecked(),false);
    assert.equal(changes(),beforePreview,"browser GET preview must not write");
    // Another operator publishes a different kept draft into the previewed destination.
    assert.equal((await post(publishForm(rival,0,true),preview(rival))).status,303);
    const winner=bus.getKnowledge(dest);assert.equal(winner?.version,1);
    const save=async()=>{
      await publication.getByLabel("Share outside this area").check();
      const [r]=await Promise.all([publication.waitForResponse(r=>r.request().method()==="POST"),
        publication.getByRole("button",{name:"Publish to knowledge",exact:true}).click()]);
      return r;
    };
    const staleDest=await save();assert.equal(staleDest.status(),409);
    assert.equal(staleDest.headers()["cache-control"],"no-store");
    const recover=publication.getByRole("link",{name:"View current proposal",exact:true});
    await recover.click();assert(!new URL(publication.url()).searchParams.has("publish_key"));
    assert.deepEqual(sameJob(),source);assert.deepEqual(bus.getKnowledge(dest),winner);
    await showPreview();
    assert.equal(await publication.locator("[name=expected_knowledge_version]").inputValue(),"1");
    const saved=await save();assert.equal(saved.status(),303);
    await publication.getByText("Published to knowledge",{exact:true}).waitFor();
    const finalUrl=new URL(publication.url());
    assert.deepEqual([...finalUrl.searchParams].sort(),[...new URL(base+candidate.detail).searchParams].sort());
    const lesson=bus.getKnowledge(dest);assert.equal(lesson?.version,2);assert.match(lesson.content,/Candidate lesson marker/);
    assert.equal(lesson.repo_id,null);
    await publication.reload();assert.equal(bus.getKnowledge(dest)?.version,2);
    assert.equal(await publication.getByRole("button",{name:"Publish to knowledge"}).count(),0);
    await publication.close();

    const dupPage=await instance.newPage({viewport:{width:320,height:820}});
    try {
      await dupPage.route("**/*",route=>{
        const req=route.request();assert.equal(new URL(req.url()).origin,base);
        assert.equal(req.method(),"GET","duplicate preview must not POST");return route.continue();
      });
      await dupPage.goto(base+duplicate.detail);
      await dupPage.getByLabel("Knowledge key").fill(alternateKey);
      const [previewed]=await Promise.all([dupPage.waitForResponse(r=>new URL(r.url()).searchParams.get("publish_key")===alternateKey),
        dupPage.getByRole("button",{name:"Preview publication",exact:true}).click()]);
      assert.equal(previewed.status(),200);
      await dupPage.getByText("Already published",{exact:true}).waitFor();
      const field=(label:string)=>dupPage.getByText(label,{exact:true}).locator("xpath=following-sibling::dd[1]").innerText();
      const [matchedKey,matchedVersion]=(await field("Published revision")).split(" · ");
      assert.equal(matchedKey,originalKey);assert.equal(matchedVersion,"Revision 2");
      for(const [label,j] of [["Published sources",original.job],["Proposal sources",duplicate.job]] as const){
        const refs=(await field(label)).split(/,\s*/).sort();
        assert.deepEqual(refs,["task: "+j.task_id,"other: memory-job:"+j.id,"other: task-event:"+j.source_event_id].sort());
      }
      assert.equal(await dupPage.getByRole("button",{name:"Publish to knowledge",exact:true}).count(),0);
      assert.equal(await dupPage.locator('form[method="post" i]').count(),0);
    } finally { await dupPage.close(); }
  }
  console.log("PASS Local guarded proposal review and publication: exact scope, pure preview, origin/CSRF, area consent"+
    ", same-scope duplicate preview and refused publication"+(browser?", desktop/mobile Chrome and destination race recovery":""));
}finally{
  await browser?.close();
  if(server.listening)await new Promise<void>(r=>server.close(()=>r()));
  closeDb();rmSync(dir,{recursive:true,force:true});
}
