import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bus-git-delivery-ui-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer({ project: "not-inherited", team: "not-inherited" });
const scope = { project: "delivery", team: "dev", repo_id: "main" }, actor = "reporter";
const head = "a".repeat(64), newer = "b".repeat(64), result = "c".repeat(64);
const target = "refs/heads/main", hostile = '<img src=x onerror="alert(1)">';
type Scope = { project: string; team?: string; repo_id: string };
const snapshot = (revision: string, s: Scope = scope, tree = "checkout") => bus.recordGitObservation({
  ...s, by_agent: actor, clone_id: "laptop", worktree_id: tree, observation: {
    observed_at: Date.now(), head: revision, branch: "feature", target_ref: target, target_sha: newer,
    upstream: null, upstream_sha: null, dirty: { staged: 1, unstaged: 0, untracked: 0, conflicted: 0 },
    changed_paths: ["work.ts"], ahead: null, behind: null, target_ancestor: true, consistent: true, errors: [],
    coverage: { files_truncated: true, ignored_files: false, remote: "cached" },
  },
});
try {
  bus.register({ name: actor, project: scope.project, team: scope.team });
  const source = snapshot(head.toUpperCase());
  const odd = "http:reports.example.test/run", canonical = "http://reports.example.test/run";
  const inert = ["//reports.example.test/run", "./reports/run", "https://user:pass@example.invalid/", "javascript:alert(1)"];
  const evidence = [{ source: "url", ref: "https://example.invalid/review", label: hostile },
    { source: "url", ref: odd, label: "Run report" }, ...inert.map(ref => ({ source: "url", ref }))];
  const put = (summary: string, patch: Record<string, unknown> = {}) => bus.recordGitDelivery({
    ...scope, by_agent: actor, request_id: randomUUID(), observation_id: source.id, observed_at: Date.now(),
    milestone: "tested", outcome: "succeeded", target_ref: target, expected_version: 0, summary, evidence, ...patch,
  }).record;
  for (let i = 0; i < 6; i++) put("prior-success-" + i, { expected_version: i });
  const current = put(hostile, { expected_version: 6, outcome: "failed" });
  put("squash report", { milestone: "integrated", integration_method: "squash", result_revision: result });
  put("older production report", { milestone: "deployed", environment: "prod", result_revision: result });
  put("older staging report", { milestone: "deployed", environment: "stage", outcome: "failed" });
  const prod = put("later uncertainty", { milestone: "deployed", environment: "prod", outcome: "unknown", expected_version: 1 });
  put("staging report", { milestone: "deployed", environment: "stage", result_revision: result, expected_version: 1 });
  for (let i = 0; i < 5; i++) put("branch-" + i, { milestone: "pushed", target_ref: target + "-" + i });
  const replacement = snapshot(newer);
  put("OTHER-REVISION", { observation_id: replacement.id, milestone: "reviewed" });
  for (const [name, s] of [["TEAM", { ...scope, team: "other" }], ["REPO", { ...scope, repo_id: "other" }],
    ["PROJECT", { ...scope, project: "other" }], ["UNTEAMED", { ...scope, team: undefined }]] as const) {
    const obs = snapshot(head, s); put("OTHER-" + name, { ...s, observation_id: obs.id });
  }
  snapshot("abbreviated", scope, "partial");
  const changes = () => getDb().prepare("SELECT total_changes()").pluck().get();
  const initial = changes();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address(); assert(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port, path = "/api/context/git-delivery";
  const key = { ...scope, revision: head }, url = (p: Record<string,string>) => base + path + "?" + new URLSearchParams(p);
  const read = async (fields: Record<string,string>) => {
    const r = await fetch(url(fields)); assert.equal(r.status, 200);
    return (await r.json() as { html: string }).html;
  };
  const html = await read({ ...key, revision: head.toUpperCase() });
  assert.equal((html.match(/class="ctx-delivery-stage"/g) || []).length, 6);
  for (const text of ["Unknown: no report", "failed", "squash", result, "stage", "prod", "later uncertainty", "Caller-reported",
    "Dirty source worktree", "partial list", "Observed at", "Recorded at", "Reported by", "#"+source.id, "&lt;img"]) assert(html.includes(text), text);
  assert.doesNotMatch(html, /prior-success|OTHER-|branch-0|<img|href="javascript:|href="https:\/\/user:pass/);
  assert.match(html, /href="https:\/\/example.invalid\/review" target="_blank" rel="noopener noreferrer"/);
  assert(html.includes(`href="${canonical}"`), "emit the validated absolute destination");
  for (const ref of [odd, ...inert]) {
    assert(html.includes(ref), "keep the literal citation: " + ref);
    assert(!html.includes(`href="${ref}"`), "do not emit an unvalidated destination: " + ref);
  }
  const historical = await read({ ...key, history: "true", milestone: "tested", target_ref: target, before_id: String(current.id) });
  assert.match(historical, /prior-success-5/); assert.doesNotMatch(historical, /prior-success-0|staging report|squash report/);
  const productionHistory = await read({ ...key, history:"true", milestone:"deployed", target_ref:target, environment:"prod", before_id:String(prod.id) });
  assert.match(productionHistory, /older production report/);assert.doesNotMatch(productionHistory, /staging/);
  assert.match(await read({ project: scope.project, repo_id: scope.repo_id, revision: head }), /OTHER-UNTEAMED/);
  assert.match(await read({ ...key, revision: newer }), /OTHER-REVISION/);
  for (const bad of [url(scope), url({ ...key, revision: "abc" }), url({ project: scope.project, revision: head }),
    url({ ...key, team: "*" }), url(key)+"&project=other", url({ ...key, before_id: "2" }),
    url({ ...key, history: "true", milestone:"deployed", target_ref:target }), url({ ...key, history: "falsey" })])
    assert.equal((await fetch(bad)).status, 400, bad);
  assert.equal((await fetch(url(key), { method: "POST" })).status, 400);
  assert.equal(changes(), initial);
  console.log("PASS HTTP: six exact-revision milestones, distinct targets/environments, pinned history, empty/error and inert evidence");

  if (process.argv.includes("--browser")) {
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const browser = await chromium.launch({ channel: process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome" });
    try {
      for (const width of [1280, 390]) {
        snapshot(head);
        const page = await browser.newPage({ viewport: { width, height: 820 } });
        try {
          const reads: URL[] = [];
          await page.route("**/*", route => {
            const r = route.request(), u = new URL(r.url()); assert.equal(u.origin, base); assert.equal(r.method(), "GET");
            if (u.pathname === path) reads.push(u); return route.continue();
          });
          await page.goto(base+"/#p=delivery&t=dev&v=git");
          const box = page.locator("#ctxResults");
          const card = box.locator(".ctx-git").filter({ has: page.getByText("checkout", { exact: true }) }).filter({ has: page.getByRole("heading",{name:"main",exact:true}) });
          const open = card.getByRole("button", { name: "Delivery evidence" });
          await open.waitFor(); assert.equal(reads.length, 0);
          assert.equal(await box.locator(".ctx-git").filter({has:page.getByText("partial",{exact:true})}).getByRole("button",{name:"Delivery evidence"}).count(),0);
          snapshot(newer); const before = changes();
          await open.focus(); await page.keyboard.press("Enter");
          const panel = card.getByRole("region", { name: "Delivery evidence", exact:true });
          const stage = (name:string) => panel.locator(".ctx-delivery-stage").filter({has:page.getByRole("heading",{name,exact:true})});
          await stage("Tested").getByText("failed", {exact:true}).waitFor();
          assert.deepEqual(Object.fromEntries(reads[0]!.searchParams),key);
          const citations = stage("Tested").locator(".ctx-evidence");
          assert.deepEqual(await citations.locator("a").evaluateAll((links: HTMLAnchorElement[]) => links.map(a => a.href)),
            ["https://example.invalid/review", canonical]);
          assert(await citations.getByText(odd, { exact:true }).isVisible());
          for (const ref of inert) {
            const citation = citations.getByText("url: " + ref, { exact:true });
            assert(await citation.isVisible());
            assert.equal(await citation.locator("a").count(), 0);
          }
          assert.equal(await panel.locator("img, script").count(),0); assert.equal(await panel.getByText("prior-success-0").count(),0);
          assert(await stage("Reviewed").getByText(/Unknown: no report/).isVisible());
          assert(await stage("Deployed").getByText("staging report").isVisible()); assert(await stage("Deployed").getByText("later uncertainty").isVisible());
          const screenshotDir = process.env.AGENT_BUS_SCREENSHOT_DIR;
          if (screenshotDir) {
            await open.evaluate(button => button.scrollIntoView({ block: "start" }));
            await page.screenshot({ path: join(screenshotDir, `local-git-delivery-${width}.png`) });
          }
          await stage("Pushed").getByRole("button",{name:"Load more reports"}).click(); await stage("Pushed").getByText("branch-0").waitFor();
          assert.equal(reads.at(-1)!.searchParams.get("milestone"),"pushed");
          assert(!reads.some(u=>u.searchParams.has("history")));
          await stage("Tested").getByRole("button",{name:"Earlier reports"}).click();
          await stage("Tested").getByText("prior-success-5").waitFor();
          const hp=reads.at(-1)!.searchParams;
          assert.equal(hp.get("target_ref"),target);assert.equal(hp.get("before_id"),String(current.id));assert.equal(hp.get("history"),"true");
          await stage("Tested").getByRole("button",{name:"Load more history"}).click();await stage("Tested").getByText("prior-success-0").waitFor();
          const prodReport=stage("Deployed").locator(".ctx-delivery-report").filter({has:page.getByText("later uncertainty",{exact:true})});
          await prodReport.getByRole("button",{name:"Earlier reports"}).click();
          await prodReport.getByText("older production report",{exact:true}).waitFor();
          assert.equal(reads.at(-1)!.searchParams.get("environment"),"prod");
          assert.equal(await prodReport.getByText("older staging report",{exact:true}).count(),0);
          assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1));
          await open.click(); let release!:()=>void;
          const gate=new Promise<void>(resolve=>{release=resolve;});
          await page.route("**/api/context/git-delivery?**",async route=>{
            const response=await route.fetch();await gate;
            if(width===390) await route.fulfill({status:500,json:{error:{message:"late fixture error"}}});
            else await route.fulfill({response});
          },{times:1});
          try {
            await Promise.all([page.waitForRequest(r=>new URL(r.url()).pathname===path),open.click()]);
            await panel.getByText("Loading delivery evidence...").waitFor();
            const form=page.locator("#ctxForm");await form.getByLabel("Team",{exact:true}).fill("other");
            await form.getByRole("button",{name:"Apply"}).click();
            await box.getByRole("button",{name:"Delivery evidence"}).click();await box.getByText("OTHER-TEAM",{exact:true}).waitFor();
          } finally {release();}
          await page.waitForLoadState("networkidle");assert.doesNotMatch(await box.innerText(),/prior-success|staging report|late fixture error/);
          assert.equal(changes(),before,"UI must not write");
        } finally {await page.close();}
      }
      console.log("PASS desktop/mobile Chrome: pinned source after new HEAD, explicit paging/history, read-only and stale scope success/error");
    } finally {await browser.close();}
  }
} finally {
  server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  closeDb();rmSync(dir,{recursive:true,force:true});
}
