import assert from "node:assert/strict";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {tsImport} from "tsx/esm/api";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-live-view-"));
process.env.AGENT_BUS_DIR = dir;
let browser;
try {
  const {chromium} = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
  const {liveCss, liveScript} = await tsImport("../src/core/live-view.ts", import.meta.url);
  browser = await chromium.launch({headless:true});
  const errors = [];
  for (const width of [320, 390, 1024, 1440]) {
    const v2 = width !== 390;
    const page = await browser.newPage({viewport:{width, height:844},colorScheme:"light",
      reducedMotion:width===320?"reduce":"no-preference"});
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(4000);
    const at = Date.UTC(2026, 0, 1);
    const task = (id, status, fields={}) => ({
      id, title:"Task "+id, state:status, status, updated_at:at, review_state:"none", ...fields
    });
    const pulse = {
      next:"Check open owner questions before dependent work.",
      plan:{title:"Release <img>", version:3, created_at:at, by_agent:"writer", summary:"Verify current work.",
        approved:false, status:"proposed", done:1, total:6, missing:[6],
        phases:[{title:"Prepare", tasks:[1]}, {title:"Check <img>", tasks:[2,3,4,5]}, {title:"Ship", tasks:[6]}]},
      plans:[{key:"live:other", title:"Other <img>", view_path:"/plans?project=studio&plan_key=live:other&repo_id=ui"}],
      tasks:[
        task(1,"completed"),
        task(2,"review",{state:"completed", claimed_by:"sam", review_required:1, independent_review:1}),
        task(3,"blocked",{blocker:"Need access <img>", pending_assignee:"alex"}),
        task(4,"revalidate",{state:"completed", needs_reconciliation:1, unresolved_failure:15, last_test:"passed"}),
        task(5,"working",{claimed_by:"long-owner-name".repeat(4)})
      ],
      questions:[{id:10, question:"Which build?", task_id:2}, {id:11, question:"Other work", task_id:99}],
      events:[
        {seq:3,category:"task_change",ref:3,task_id:3,change:"blocked",title:"Need access <img>",at},
        {seq:2,category:"task_change",ref:99,task_id:99,change:"working",title:"Outside plan",at}
      ], decisions:[]
    };
    const requests = [];
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/plans") return route.fulfill({contentType:"text/html", body:`
        <style>body{margin:0}#panel{height:100vh;--text:light-dark(#192321,#eef3fa);--muted:#536562;--bg:light-dark(#fff,#0d121a);--panel:#f5f8f7;
          --panel-2:#e1e9e7;--line:#d6e1dc;--accent:#007363;--red:#b12332;--amber:#915911;--green:#15733e}</style>
        <section id="panel"><button id="plan-menu"></button></section>`});
      if (url.pathname === "/plans.css") return route.fulfill({body:liveCss, contentType:"text/css"});
      if (url.pathname !== "/pulse") return route.abort();
      requests.push(url.searchParams);
      const id = Number(url.searchParams.get("detail_task_id"));
      const detail = id ? {task:{id, description:"Proof for "+id}, tests:[
        {id:9,status:"passed",created_at:at,command:"test <img>",by_agent:"sam"}
      ], delivery:[], activity:[]} : null;
      const scope={project:url.searchParams.get("project"),team:url.searchParams.get("team"),repo_id:url.searchParams.get("repo_id")};
      if(scope.project==="mismatch")scope.team="wrong-team";
      return route.fulfill({json:{result:{...pulse, scope, detail, verification:{tests:[{id:9,binding:"different_revision"}]}}}});
    });
    await page.goto("http://live.test/plans?project=studio&plan_key=live:release&repo_id=ui");
    await page.evaluate(enabled => {
      document.documentElement.dataset.busV2 = String(enabled);
      document.documentElement.dataset.theme = "dark";
    }, v2);
    await page.addScriptTag({content:liveScript});
    await page.evaluate(() => {
      window.unmount = window.mountLivePlans(document.querySelector("#panel"), {
        params:new URLSearchParams(location.search), endpoint:"/pulse", approval:"/approved-plans",
        navigate:params => window.destination = params.toString()
      });
    });
    const $ = selector => page.locator(selector);
    const fits = async () => {
      for (const selector of ["header", "#scroll", "article", ".toolbar", ".task summary"]) {
        assert(await $(selector).first().evaluate(el => el.scrollWidth <= el.clientWidth+1), selector+" overflow at "+width);
      }
    };
    await $(".milestone").waitFor();
    const colors=()=>$("#panel").evaluate(node=>[getComputedStyle(node).colorScheme,getComputedStyle(node).backgroundColor]);
    if(v2) {
      assert.deepEqual(await colors(),["dark","rgb(13, 18, 26)"]);
      await $("#location").click();
      assert.equal(await $("#picker").evaluate(el=>getComputedStyle(el).animationName),width===320?"none":"plan-picker-in");
      await $("#location").click();
    } else {
      assert.equal(await $("#panel").getAttribute("data-plan-theme"),null);
    }
    await fits();
    assert.match(await $(".milestone").innerText(), /Check <img>/);
    assert.match(await $("#location").innerText(), /studio \/ Unteamed \/ ui/);
    assert(await $("#fresh").isVisible());
    assert.match(await $(".meta").innerText(), /Not approved/);
    assert.equal(await $('[data-filter="All"] span').innerText(), "6");
    assert.match(await $("#rows").innerText(), /Independent review required/);
    assert.match(await $("#rows").innerText(), /Need access <img>/);
    assert.match(await $("#rows").innerText(), /Pending: alex/);
    assert.match(await $("#rows").innerText(), /needs reconciliation/);
    assert.match(await $("#rows").innerText(), /Unresolved test failure #15/);
    if (v2) {
      assert.match(await $(".toolbar h2").innerText(), /Linked tasks · 6/);
      assert.match(await $(".outline [aria-current=step]").innerText(), /Check <img>/);
      assert.equal(await $(".completed [data-task]").count(), 1);
      assert.equal(await $(".event-task").count(), 1);
      await $(".event-task").click();
      await page.getByText("Proof for 3").waitFor();
      const before=requests.length;
      await page.evaluate(()=>document.documentElement.dataset.theme="light");
      assert.deepEqual(await colors(),["light","rgb(255, 255, 255)"]);
      await page.evaluate(()=>document.documentElement.dataset.theme="dark");
      assert.deepEqual(await colors(),["dark","rgb(13, 18, 26)"]);
      assert.equal(requests.length,before);
      assert.equal(await $(".task[open]").getAttribute("data-id"),"3");
      await $("#search").fill("nothing");
      await $(".completion button").click();
      assert.equal(await $(".task").count(), 1);
      assert.equal(await $("#search").inputValue(), "");
      await $(".completed [data-task]").click();
      await page.getByText("Proof for 1").waitFor();
      assert.equal(await $(".task").count(), 5);
      await $(".task[open] summary").click();
    } else {
      assert.equal(await $(".completed, .event-task, .completion button").count(), 0);
    }
    if (process.env.AGENT_BUS_UI_ARTIFACTS) await page.screenshot({path:join(process.env.AGENT_BUS_UI_ARTIFACTS,"tracker-"+width+".png")});
    await $("#fold").click();
    await $(".milestone").click();
    assert.equal(await $(".phase[open]").count(), 1);
    await $('[data-filter="Attention"]').click();
    assert.equal(await $(".task").count(), 3);
    assert.match(await $("#rows").innerText(), /Unavailable tasks: #6/);
    await $("#owner").selectOption({label:"alex"});
    assert.equal(await $(".task").count(), 1);
    await $("#search").fill("absent");
    await $("#reset").click();
    assert.equal(await $(".task").count(), 5);
    await $("#to-questions").click();
    assert.equal(await $("aside p [data-task]").count(), 1);
    await $("aside p [data-task]").click();
    await $(".evidence").waitFor();
    assert.match(await $(".evidence").innerText(), /Proof for 2/);
    assert.match(await $(".evidence").innerText(), /different revision/);
    assert.equal(requests.at(-1).get("detail_task_id"), "2");
    assert.equal(requests.at(-1).get("repo_id"), "ui");
    assert.equal(await $("#panel img").count(), 0);
    await fits();

    pulse.tasks = [task(1,"completed")];
    Object.assign(pulse.plan, {total:1, missing:[], phases:[pulse.plan.phases[0]]});
    pulse.questions = [];
    pulse.next = "Compare this revision with the approved plan before starting work.";
    await $("#refresh").click();
    await page.getByText("All linked tasks complete").waitFor();
    assert.equal(await $(".milestone, .evidence").count(), 0);
    assert.match(await $(".meta").innerText(), /Not approved/);
    assert.equal(await $('[data-filter="Attention"]').count(), 0);
    pulse.tasks = [task(1,"claimed",{claimed_by:"sam",covered:true})];
    Object.assign(pulse.plan, {done:0, approved:true});
    pulse.next = "Check ownership and scope before editing.";
    await $("#refresh").click();
    await page.getByText("Revision approved").waitFor();
    assert.equal(requests.at(-1).has("detail_task_id"), false);
    await $(".actions [data-task]").click();
    await $(".evidence").waitFor();
    assert.match(await $(".evidence").innerText(), /Covered by approval/);
    assert.equal(requests.at(-1).get("detail_task_id"), "1");
    if (v2) {
      pulse.plan.status = "archived";
      await $("#refresh").click();
      await page.getByText("Archived plan",{exact:true}).waitFor();
      assert.equal(await $(".milestone, .completed, [aria-current=step], .event-task").count(), 0);
    }
    await $("#switch").selectOption({index:1});
    const destination = new URLSearchParams(await page.evaluate(() => window.destination));
    assert.deepEqual(Object.fromEntries(destination), {project:"studio", plan_key:"live:other", repo_id:"ui"});
    await page.evaluate(() => window.unmount());
    await page.evaluate(()=>document.documentElement.dataset.theme="light");
    assert.equal(await $("#panel").getAttribute("data-plan-theme"),null);
    // The dashboard owns project/team. Standalone and classic keep the full picker.
    assert.equal(await $("#picker").count(),0);
    const mount=async params=>page.evaluate(params=>{
      const panel=document.querySelector("#panel, #plan-panel");
      panel.id="plan-panel";
      if(!document.getElementById("project-picker")){
        const header=document.createElement("select");
        header.id="project-picker";
        document.body.prepend(header);
      }
      window.unmount=window.mountLivePlans(panel,{
        params:new URLSearchParams(params),endpoint:"/pulse",approval:"/approved-plans",
        navigate:p=>window.destination=p.toString()
      });
    },params);
    await mount({project:"studio",team:"engineering",repo_id:"ui"});
    await $(".plan").first().waitFor();
    assert.equal(requests.at(-1).get("team"),"engineering");
    await $("#location").click();
    assert.equal(await $('#picker [name="project"],#picker [name="team"]').count(),v2?0:2);
    await $('#picker [name="repo_id"]').fill("service");
    await $('#picker [name="repo_id"]').press("Enter");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(await page.evaluate(()=>window.destination))),
      {project:"studio",team:"engineering",repo_id:"service"});
    await page.evaluate(()=>window.unmount());
    await mount({project:"another"});
    await $(".plan").first().waitFor();
    assert.equal(requests.at(-1).get("project"),"another");
    assert.equal(requests.at(-1).has("team"),false);
    assert.equal(requests.at(-1).has("repo_id"),false);
    await page.evaluate(()=>window.unmount());
    if(v2){
      await mount({project:"mismatch",team:"engineering"});
      await $("#fresh").getByText("Offline").waitFor();
      assert.equal(await $(".plan").count(),0);
      await page.evaluate(()=>window.unmount());
      const before=requests.length;
      await mount({project:"studio",team:"*"});
      await $("#notice").getByText(/Choose a project/).waitFor();
      assert.equal(requests.length,before);
      await page.evaluate(()=>window.unmount());
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS live view: responsive layout, milestone, attention, ownership, evidence, scope and switching");
} finally {
  await browser?.close();
  rmSync(dir,{recursive:true, force:true});
}
