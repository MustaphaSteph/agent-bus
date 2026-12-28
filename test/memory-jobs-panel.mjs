import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const dir=mkdtempSync(join(tmpdir(),"memory-panel-"));
process.env.AGENT_BUS_DIR=dir;
let browser;
try {
  const { chromium }=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
  const { memoryJobsClient,memoryJobsPage }=await tsImport("../src/ui/memory-jobs.ts",import.meta.url);
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:320,height:760}});
  const errors=[], requests=[], reads=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.setDefaultTimeout(5000);
  const held=Promise.withResolvers();
  await page.route("**/*",async route=>{
    const req=route.request(), url=new URL(req.url());
    requests.push(req.method());
    if(url.pathname==="/")return route.fulfill({contentType:"text/html",body:
      '<!doctype html><html data-bus-v2="true"><body><section id="jobs"></section></body></html>'});
    if(url.pathname!=="/memory-jobs")return route.abort();
    if(url.searchParams.get("team")==="slow"){held.resolve(route);return;}
    const result=await memoryJobsPage(url,(op,input)=>{
      reads.push({op,...input});
      const id=input.before_id?9:input.team?11:12;
      return {enabled:true,jobs:[{project:input.project,team:input.team??null,area:input.area??null,
        id,state:input.state||"proposed",task_id:3,milestone:"completed",version:1}],
        next_before_id:input.before_id?null:9};
    },"/");
    await route.fulfill({contentType:"text/html",status:result.status,body:result.html});
  });
  await page.goto("http://panel.test/");
  await page.addScriptTag({content:memoryJobsClient});
  const mount=scope=>page.evaluate(scope=>{
    window.dispose?.();
    window.dispose=window.mountMemoryJobs(document.querySelector("#jobs"),{
      endpoint:"/memory-jobs",params:new URLSearchParams(scope)
    });
  },scope);
  const scope={project:"project",team:"core",area:"design"};
  await mount(scope);
  const link=page.getByRole("link");
  await link.waitFor();
  assert.equal(await page.locator("form, input, [name=project], [name=team]").count(),0);
  assert.deepEqual(reads[0],{op:"memory_jobs",...scope,limit:20});
  await page.getByLabel("State").selectOption("proposed");
  await link.waitFor();
  await page.getByLabel("Review").selectOption("unreviewed");
  await link.waitFor();
  const filtered={...scope,state:"proposed",review:"unreviewed"};
  await page.getByRole("button",{name:"Older proposals"}).click();
  await page.getByText("Job #9",{exact:false}).waitFor();
  assert.deepEqual(reads.at(-1),{op:"memory_jobs",...filtered,limit:20,before_id:9});
  assert.deepEqual(Object.fromEntries(new URL(await link.getAttribute("href")).searchParams),{...filtered,job_id:"9"});
  assert.equal(await link.getAttribute("target"),"_blank");
  assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await page.getByRole("button",{name:"Newer proposals"}).click();
  await page.getByText("Job #11",{exact:false}).waitFor();
  await mount({project:"project",team:"slow"});
  const old=await held.promise;
  await mount({project:"other"});
  await page.getByText("Job #12",{exact:false}).waitFor();
  await old.fulfill({status:403,body:"Old team"});
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.deepEqual(reads.at(-1),{op:"memory_jobs",project:"other",limit:20});
  assert.deepEqual(Object.fromEntries(new URL(await link.getAttribute("href")).searchParams),{project:"other",job_id:"12"});
  for(const invalid of [{},{project:"*"},{project:"project",team:"*"}]){
    await mount(invalid);
    await page.getByText(/Choose a project/).waitFor();
  }
  assert.deepEqual(errors,[]);
  assert(requests.every(method=>method==="GET"));
  assert(reads.every(r=>r.op==="memory_jobs"));
  console.log("PASS scoped proposal queue: exact GET, filters, paging, stale response, no writes");
} finally {
  await browser?.close();
  rmSync(dir,{recursive:true,force:true});
}
