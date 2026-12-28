import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
const dir = mkdtempSync(join(tmpdir(), "agent-bus-memory-overview-"));
process.env.AGENT_BUS_DIR = dir;
delete process.env.AGENT_BUS_EMBEDDING_CONFIG;
const shots = process.env.MEMORY_SHOTS;
if (shots) mkdirSync(shots,{recursive:true});
let browser, server, closeDb;
try {
  const bus = await tsImport("../src/bus.ts", import.meta.url);
  ({ closeDb } = await tsImport("../src/db.ts", import.meta.url));
  const { createUiServer } = await tsImport("../src/cli/ui.ts", import.meta.url);
  for (const [project,team,label] of [["atlas","core","Web"],["atlas","ops","Internal"],["harbor","core","Mobile"]]) {
    const by_agent = "dev-"+label, to = "qa-"+label;
    const scope = {project,team,by_agent};
    for (const name of [by_agent,to]) bus.register({project,team,name});
    for(const title of ["Verify accessibility","Review onboarding"]) bus.createTask({project,team,requested_by:by_agent,title});
    bus.send({from:by_agent,to,content:label+" release checks are ready for review.",thread_id:"review-"+label});
    bus.openQuestion({...scope,key:"gate",question:label+": can we invite the pilot group?",decision_maker:"Product lead"});
    bus.recordDecision({...scope,decision:label+": start with a small rollout",rationale:"Verify recovery before opening invitations."});
    for(const [key,title,pinned] of [["gate","release checklist",true],["migration","migration rehearsal",false]]) {
      bus.writeKnowledge({...scope,key,pinned,expected_version:0,kind:"lesson",status:"active",
        title:label+" "+title,summary:"Keep the previous version available for rollback. <img>",content:"Read the full runbook for "+label});
    }
    bus.writeKnowledge({...scope,key:"old",expected_version:0,kind:"lesson",status:"archived",
      title:"Retired note",summary:"Retired",content:"Restricted"});
  }
  bus.register({project:"empty",team:"core",name:"new-agent"});
  for(let i=0;i<6;i++) bus.register({project:"sample-"+i,team:"other",name:"preview-"+i});
  server = createUiServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base = "http://127.0.0.1:"+server.address().port+"/#v=memory&p=atlas&t=core";
  browser = await chromium.launch({channel:process.env.AGENT_BUS_BROWSER_CHANNEL});
  for(const width of [900,1920,1380,375]) {
    const page = await browser.newPage({viewport:{width,height:900},hasTouch:width===375,colorScheme:width===375?"light":"dark"});
    page.setDefaultTimeout(9000);
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    const hub=page.locator("#memory-content");
    const row=view=>hub.locator('[data-mem-row="'+view+'"]').first();
    const shot=async name=>{
      const dashboard=name==="page-overview" && await page.locator("html").getAttribute("data-bus-v2")==="true";
      if(dashboard) await page.locator("#v2-overview .v2-tools h1").waitFor();
      const chat=name==="page-chat" && await page.locator("html").getAttribute("data-bus-v2")==="true";
      const frame=await page.evaluate(({dashboard,chat})=>{
        if(chat){
          const header=document.querySelector("#mainHead");
          const title=header.querySelector(".v2c-title strong");
          const bar=header.querySelector(".v2c-bar");
          const rect=header.getBoundingClientRect();
          const feed=document.querySelector("#mainBody").getBoundingClientRect();
          return {inset:Math.round(bar.getBoundingClientRect().left-rect.left),size:getComputedStyle(title).fontSize,
            narrow:header.closest(".chat-card").clientWidth<=540,height:rect.height,
            full:Math.abs(rect.left-feed.left)<=1 && Math.abs(rect.width-feed.width)<=1,
            contentFits:title.clientWidth>0 && bar.scrollWidth<=bar.clientWidth+1};
        }
        const plans=document.querySelector("#plan-panel");
        const embedded=document.querySelector("#embedded iframe")?.contentDocument;
        const panel=plans.offsetWidth?plans:document.querySelector(embedded?"#embedded":".center");
        const doc=embedded||panel.shadowRoot||panel;
        const title=doc.querySelector(dashboard?"#v2-overview .v2-tools h1":"#home,main > h1,main > header h1,#mainHead h2,#mainHead .ttl,.mem-head h2");
        const header=dashboard?title.closest(".v2-tools"):title.closest("header,#mainHead,.mem-head")||title;
        const content=doc.querySelector(dashboard?"#v2-overview":"#body,main,.mem-hub,.overview,.attention-list,.team-setup,.activity-feed,.people,#task-table,#ctxResults");
        const rect=header.getBoundingClientRect();
        const x=title.getBoundingClientRect().left+parseFloat(getComputedStyle(title).paddingLeft);
        const origin=embedded?0:panel.getBoundingClientRect().left;
        const container=dashboard?title.closest(".v2-dashboard"):panel;
        return {inset:Math.round(x-origin),size:getComputedStyle(title).fontSize,narrow:container.clientWidth<=720,
          full:Math.abs(rect.width-container.clientWidth)<=1,height:rect.height,
          contentFits:!content||!content.offsetWidth||content.offsetWidth===content.parentElement.clientWidth};
      },{dashboard,chat});
      const inset=chat?(frame.narrow?10:26):dashboard?(width<=1059?16:Math.round(Math.min(46,Math.max(24,width*.03)))):(width>1040?24:16);
      const size=chat?"17px":dashboard?(frame.narrow?"21px":"26px"):(width>1040?"20px":"18px");
      assert.equal(frame.inset,inset,name+" title alignment");
      assert.equal(frame.size,size,name+" heading");
      assert(frame.full && frame.height>=64 && frame.contentFits,name+" layout "+JSON.stringify(frame));
      const overflow=await page.evaluate(()=>["#mainBody","body","#embedded"].filter(id=>{
        const node=document.querySelector(id);
        return node.clientWidth && node.scrollWidth>node.clientWidth+2;
      }));
      assert.deepEqual(overflow,[],name);
      if(shots)await page.screenshot({path:join(shots,"local-"+width+"-"+name+".png")});
    };
    await page.goto(base.replace("v=memory","v=decisions"));
    const project=page.locator('#project-picker');
    const team=page.locator('#team-picker');
    assert.equal(await page.locator('#ctxForm [name=project]:visible,#ctxForm [name=team]:visible,#ctxForm [type=submit]:visible').count(),0);
    const picker=page.locator('.bus-picker');
    const press=el=>width===375?el.tap():el.click();
    const guide=page.getByRole("button",{name:"Help: Decision log"});
    await press(guide);
    await page.getByRole("dialog").getByText("Example",{exact:true}).waitFor();
    await shot("decision-guide");
    await page.keyboard.press("Escape");
    await page.locator(".bus-help-dialog").waitFor({state:"hidden"});
    assert(await guide.evaluate(el=>document.activeElement===el));
    await press(project);
    await picker.getByRole("option",{name:"harbor"}).waitFor();
    assert.equal(await picker.getByRole("option",{selected:true}).innerText(),"atlas");
    await shot("project-picker");
    await page.keyboard.press("Escape");
    await press(project);
    await picker.locator("input").fill("har");
    assert.equal(await picker.getByRole("option").count(),1);
    await press(picker.getByRole("option",{name:"harbor"}));
    assert.equal(await project.inputValue(),"harbor");
    assert.equal(await team.inputValue(),"core");
    await press(team);
    assert.deepEqual(await picker.getByRole("option").allInnerTexts(),["No team","core"]);
    await page.keyboard.press("Escape");
    const status=page.getByLabel("Decision status");
    await press(status);
    await press(picker.getByRole("option",{name:"Superseded"}));
    assert.equal(await status.inputValue(),"superseded");
    const switcher=page.locator("#project-picker");
    assert.equal(await switcher.inputValue(),"harbor");
    await press(switcher);
    const filter=picker.locator("input");
    await filter.fill("atl");
    assert.deepEqual(await picker.getByRole("option").allInnerTexts(),["atlas"]);
    await filter.press("Escape");
    assert.equal(await switcher.inputValue(),"harbor");
    await page.goto(base);
    await row("questions").waitFor();
    const content=await hub.innerText();
    for (const expected of ["Web release checklist","Web migration rehearsal","Web release checks","Web: start","Web: can"]) assert.ok(content.includes(expected),content);
    assert.doesNotMatch(content,/Internal|Mobile|Retired note|full runbook/);
    assert.equal(await hub.locator("img").count(),0);
    await shot("overview");
    await page.getByRole("button",{name:"Display options"}).click();
    await page.getByRole("menuitemradio",{name:"Compact"}).click();
    await hub.locator('[data-compact=true]').waitFor();
    await page.locator("#bus-pulse button").click();
    const pulse=page.locator(".bus-flyout[role=dialog]");
    await pulse.getByRole("tab",{name:/Unassigned/}).click();
    await pulse.getByText("Verify accessibility",{exact:false}).first().waitFor();
    await page.keyboard.press("Escape");
    await pulse.waitFor({state:"hidden"});
    for (const [view,detail] of [["knowledge","Read the full runbook"],["questions","Web: can"],["decisions","Web: start"],["digest","Web release checks"],["history","Web release checks"],["recall","Web release checklist"]]) {
      const direct = ["knowledge","questions","decisions","digest"].includes(view);
      const button=direct?row(view):hub.locator('[data-mem-view="'+view+'"]');
      await button.focus();
      await button.press("Enter");
      const frame=["digest","history","recall"].includes(view);
      const root=frame?page.frameLocator("#embedded iframe").locator("body"):page.locator("#ctxResults");
      await root.getByText(detail,{exact:false}).first().waitFor();
      if(!frame)await root.locator("[data-context-back]").first().waitFor();
      assert.doesNotMatch(await root.innerText(),/Internal release|Mobile release/);
      assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+2),view);
      await shot(view);
      await page.goBack();
      await row("knowledge").waitFor();
    }
    await page.goto(base.replace("v=memory","v=kanban"));
    await page.getByRole("button",{name:"Table",exact:true}).click();
    const worklist=page.locator(".ab-worklist");
    await worklist.locator(".wl-open").filter({hasText:"Verify accessibility"}).waitFor();
    await shot("table-initial");
    assert(await worklist.getByLabel("Search tasks").isVisible(),"Search tasks must be visible at "+width);
    await worklist.getByLabel("Search tasks").click();
    await page.keyboard.type("accessibility");
    await worklist.getByText("Clear filters").waitFor();
    assert.equal(await worklist.locator(".wl-open").count(),1);
    await worklist.getByText("Clear filters").click();
    await worklist.getByLabel("Filter by owner").selectOption("=");
    if(width>900) await worklist.getByRole("button",{name:"Task",exact:true}).click();
    assert.equal(await worklist.locator(".wl-open").count(),2);
    await shot("table");
    await worklist.locator(".wl-open").filter({hasText:"Verify accessibility"}).press("Enter");
    await page.locator("#drawer").getByText("Verify accessibility",{exact:false}).first().waitFor();
    for(const view of ["overview","attention","chat","activity","plans","approved","git","people","setup","autonomy"]){
      await page.goto(base.replace("v=memory","v="+view));
      await page.waitForFunction(v=>{
        if(document.body.dataset.view!==v)return false;
        if(v==="plans")return !!document.querySelector("#plan-panel").shadowRoot?.querySelector("#body")?.innerText;
        if(v==="approved")return !!document.querySelector("#embedded iframe")?.contentDocument?.querySelector("main > header h1")?.offsetWidth;
        const text=document.querySelector("#mainBody").innerText.trim();
        return !!text&&!text.startsWith("Loading project");
      },view);
      await shot("page-"+view);
      await page.locator("header.top").getByRole("button",{name:/^Help: /}).waitFor();
    }
    await page.goto(base);
    await row("knowledge").waitFor();
    await page.selectOption("#team-picker","ops");
    await hub.getByText("Internal migration rehearsal").waitFor();
    assert.doesNotMatch(await hub.innerText(),/Web release/);
    await page.selectOption("#project-picker","empty");
    await hub.getByText("No active notes yet.",{exact:false}).waitFor();
    assert.equal(await hub.locator("[data-mem-row]").count(),0);
    await shot("empty");
    for(const fail of [false,true]) {
      let unblock,started;
      const delay=new Promise(resolve=>{unblock=resolve});
      const waiting=new Promise(resolve=>{started=resolve});
      await page.route("**/api/state?**",async route=>{
        if(!route.request().url().includes("project=atlas"))return route.continue();
        const response=await route.fetch();
        started();
        await delay;
        if(fail)await route.fulfill({status:403,json:{error:{message:"Delayed rejection"}}});
        else await route.fulfill({response});
      });
      await page.selectOption("#project-picker","atlas");
      await waiting;
      await page.selectOption("#project-picker","harbor");
      await hub.getByText("Mobile migration rehearsal").waitFor();
      const received=page.waitForResponse(r=>r.url().includes("/api/state?project=atlas"));
      unblock();
      await (await received).finished();
      await page.unrouteAll({behavior:"wait"});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.match(await hub.innerText(),/Mobile migration rehearsal/);
      assert.doesNotMatch(await page.locator("#mainBody").innerText(),/Web release|Delayed rejection/);
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log("Local: memory, navigation, task table, delayed success and failure, mobile and desktop passed.");
} finally {
  await browser?.close();
  if(server) {server.closeAllConnections();server.close();}
  closeDb?.();
  rmSync(dir,{recursive:true,force:true});
}
