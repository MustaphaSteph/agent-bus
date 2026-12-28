import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "local-knowledge-order-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const {closeDb} = await import("../src/db.js");
const {createUiServer} = await import("../src/cli/ui.js");
const server = createUiServer();
const scope = {project:"rank-ui", team:"editors", repo_id:"main"};
const filters = {...scope, path:"src/main.ts", query:"needle", kind:"lesson", status:"active", commit:"ab12cde"};
const row = {...scope, paths:[filters.path], summary:"needle", kind:"lesson" as const, status:"active" as const,
  content:"content", evidence:[{source:"commit" as const, ref:filters.commit}], by_agent:"writer", expected_version:0};
const keys = Array.from({length:74}, (_,i)=>"entry-"+i);
const label = "Relevance within 64 matches";
const matches = (html:string)=>Array.from(html.matchAll(/data-knowledge-key="([^"]+)"/g), m=>m[1]!);
const next = (html:string)=>/data-context-cursor="([^"]+)"/.exec(html)?.[1];

try {
  bus.register({name:"writer", ...scope});
  bus.register({name:"other-writer",project:"other",team:scope.team});
  for (const [i,key] of keys.entries()) bus.writeKnowledge({...row,key,title:key,pinned:i===20});
  for (const [key,patch] of Object.entries({other:{project:"other"},unteamed:{team:undefined},repo:{repo_id:"elsewhere"},
    path:{paths:["src/other.ts"]},kind:{kind:"plan" as const},status:{status:"archived" as const},
    commit:{evidence:[]},query:{summary:"another"}})) bus.writeKnowledge({...row,key,title:key,...patch});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const addr=server.address();assert(addr && typeof addr==="object");
  const base="http://127.0.0.1:"+addr.port;
  const search=async(params:Record<string,string>)=>{
    const r=await fetch(base+"/api/context/knowledge?"+new URLSearchParams(params));
    return {status:r.status,...await r.json() as {html:string;error?:{message:string}}};
  };
  const recent=await search(filters);assert.equal(matches(recent.html)[0],"entry-73");
  assert(!recent.html.includes(label));assert.match(next(recent.html)!,/^\d+$/);
  const ranked={...filters,order:"relevance"};
  let result=await search(ranked);
  const first=result.html,firstCursor=next(first)!;assert(firstCursor);
  const seen:string[]=[],cursors=new Set<string>();
  while(true){
    assert.equal(result.status,200);assert(result.html.includes(label));
    const page=matches(result.html);assert(page.length && page.every(k=>!seen.includes(k)));
    seen.push(...page);
    const cursor=next(result.html);if(!cursor)break;
    assert(!cursors.has(cursor));cursors.add(cursor);
    result=await search({...ranked,rank_cursor:cursor});
  }
  assert.deepEqual([...seen].sort(),[...keys].sort());
  assert.deepEqual(seen.slice(0,64).sort(),keys.slice(-64).sort());assert.notEqual(matches(first)[0],matches(recent.html)[0]);
  for(const patch of [{query:" "},{before_cursor:"1"},{rank_cursor:"invalid"},{rank_cursor:firstCursor,project:"other"},
    {rank_cursor:firstCursor,order:"recent"}]){
    const invalid=await search({...ranked,...patch});assert.equal(invalid.status,400);assert(invalid.error && !invalid.html);
  }
  console.log("PASS HTTP: default recent order, exact filters, lossless ranked windows and invalid cursor errors");

  if(process.argv.includes("--browser")){
    const {chromium}=await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH||"playwright");
    const browser=await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL||"chrome"});
    try {
      for(const width of [1280,390]){
        const page=await browser.newPage({viewport:{width,height:820}});
        try {
          const path="/api/context/knowledge";
          const requests: URLSearchParams[]=[];
          await page.route("**/*",route=>{
            const url=new URL(route.request().url());assert.equal(url.origin,base);assert.equal(route.request().method(),"GET");
            if(url.pathname===path)requests.push(url.searchParams);
            return route.continue();
          });
          await page.goto(base+"/#p=rank-ui&t=editors&v=knowledge");
          const form=page.locator("#ctxForm"),box=page.locator("#ctxResults"),order=form.getByLabel("Search order");
          await form.getByText("More filters",{exact:true}).click();
          const q=form.getByLabel("Search",{exact:true}),project=page.locator("#project-picker");
          const more=box.getByRole("button",{name:"Next results"});
          const keysOnPage=()=>box.locator("[data-knowledge-key]").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("data-knowledge-key")));
          const item=(key:string)=>box.locator('[data-knowledge-key="'+key+'"]');
          await more.waitFor();assert.equal(await order.inputValue(),"recent");assert(!requests.at(-1)!.has("order"));
          await order.selectOption("relevance");await q.fill("  ");
          const count=requests.length;await q.press("Enter");
          assert.equal(await q.evaluate(el=>el.checkValidity()),false);assert.equal(requests.length,count);
          await q.fill(filters.query);await form.getByLabel("Repository").fill(scope.repo_id);
          await form.getByLabel("Cited commit").fill(filters.commit);await form.getByLabel("Path",{exact:true}).fill(filters.path);
          await form.getByLabel("Kind").selectOption(filters.kind);await form.getByLabel("Status",{exact:true}).selectOption(filters.status);
          await box.getByText(label,{exact:true}).waitFor();await more.waitFor();
          let batch=await keysOnPage();const browserKeys=[...batch];
          while(await more.count()){
            const cursor=await more.getAttribute("data-context-cursor");
            await more.click();await box.locator("[data-knowledge-key]").first().waitFor();
            const sent=requests.at(-1)!;assert.equal(sent.get("rank_cursor"),cursor);assert(!sent.has("before_cursor"));
            for(const [k,v] of Object.entries(ranked))assert.equal(sent.get(k),v);
            batch=await keysOnPage();assert(batch.length && batch.every(k=>!browserKeys.includes(k)));browserKeys.push(...batch);
          }
          assert.deepEqual(browserKeys.sort(),[...keys].sort());
          await q.press("Enter");await more.waitFor();
          // Editing a result from the current window makes the outstanding cursor stale.
          const old=bus.getKnowledge({...scope,key:"entry-20"})!;
          bus.writeKnowledge({...row,key:old.key,title:old.title,pinned:true,expected_version:old.version});
          await more.click();await box.getByText(/stale|restart/i).waitFor();assert(!/No knowledge entries/.test(await box.innerText()));
          await q.press("Enter");await more.waitFor();assert(!requests.at(-1)!.has("rank_cursor"));
          // A silent filter edit (e.g. autofill) must not reuse the previous cursor.
          const pathFilter=form.getByLabel("Path",{exact:true});
          await pathFilter.evaluate(el=>{el.value="src/other.ts";});await more.click();await item("path").waitFor();
          assert(!requests.at(-1)!.has("rank_cursor"));assert.equal(await more.count(),0);
          await pathFilter.fill(filters.path);await more.waitFor();
          let release!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;});
          const paging=(url:string)=>new URL(url).pathname===path && new URL(url).searchParams.has("rank_cursor");
          await page.route("**/api/context/knowledge?**",async route=>{
            if(!paging(route.request().url()))return route.fallback();
            const response=await route.fetch();await hold;
            return width===390?route.fulfill({status:400,json:{error:{message:"stale error sentinel"}}}):route.fulfill({response});
          });
          try {
            await Promise.all([page.waitForRequest(r=>paging(r.url())),more.click()]);
            await project.selectOption("other");await item("other").waitFor();
          } finally {release();}
          await page.waitForLoadState("networkidle");assert.deepEqual(await keysOnPage(),["other"]);
          assert(!(await box.innerText()).includes("stale error sentinel"));
          await form.getByLabel("View").selectOption("changes");assert.equal(await order.isVisible(),false);
          await form.getByLabel("View").selectOption("knowledge");await item("other").waitFor();
          assert.equal(await order.inputValue(),"recent");assert(!requests.at(-1)!.has("rank_cursor"));
        } finally { await page.close(); }
      }
      console.log("PASS desktop/mobile Chrome: keyword validation, complete paging, edits, conflict recovery and stale responses");
    } finally {await browser.close();}
  }
} finally {
  server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  closeDb();rmSync(dir,{recursive:true,force:true});
}
