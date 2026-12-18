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
    const page = await browser.newPage({viewport:{width, height:844}});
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
      events:[], decisions:[]
    };
    const requests = [];
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/plans") return route.fulfill({contentType:"text/html", body:`
        <style>body{margin:0}#panel{height:100vh;--text:#192321;--muted:#536562;--bg:#fff;--panel:#f5f8f7;
          --panel-2:#e1e9e7;--line:#d6e1dc;--accent:#007363;--red:#b12332;--amber:#915911;--green:#15733e}</style>
        <section id="panel"><button id="plan-menu"></button></section>`});
      if (url.pathname === "/plans.css") return route.fulfill({body:liveCss, contentType:"text/css"});
      if (url.pathname !== "/pulse") return route.abort();
      requests.push(url.searchParams);
      const id = Number(url.searchParams.get("detail_task_id"));
      const detail = id ? {task:{id, description:"Proof for "+id}, tests:[
        {id:9,status:"passed",created_at:at,command:"test <img>",by_agent:"sam"}
      ], delivery:[], activity:[]} : null;
      return route.fulfill({json:{result:{...pulse, detail, verification:{tests:[{id:9,binding:"different_revision"}]}}}});
    });
    await page.goto("http://live.test/plans?project=studio&plan_key=live:release&repo_id=ui");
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
    assert.equal(await $("[data-task]").count(), 1);
    await $("[data-task]").click();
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
    await $("#switch").selectOption({index:1});
    const destination = new URLSearchParams(await page.evaluate(() => window.destination));
    assert.deepEqual(Object.fromEntries(destination), {project:"studio", plan_key:"live:other", repo_id:"ui"});
    await page.evaluate(() => window.unmount());
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS live view: responsive layout, milestone, attention, ownership, evidence, scope and switching");
} finally {
  await browser?.close();
  rmSync(dir,{recursive:true, force:true});
}
