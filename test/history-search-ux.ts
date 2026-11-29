import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const tmp = mkdtempSync(join(tmpdir(), "agent-bus-history-ux-"));
const old = process.env.AGENT_BUS_DIR, cwd = process.cwd();
process.env.AGENT_BUS_DIR = tmp; process.chdir(tmp);
const bus = await import("../src/bus.js"), { getDb, closeDb } = await import("../src/db.js");
const { createUiServer } = await import("../src/cli/ui.js");
const server = createUiServer();
let browser: { close(): Promise<void> } | undefined;
try {
  const scope = { project: "atlas", team: "core", area: "local" };
  for (const name of ["owner", "reader"]) bus.register({ name, ...scope });
  const hostile = '<b title="fixture">literal_%</b>';
  const first = bus.send({ from: "owner", to: "reader", content: "Full source: " + "x".repeat(220) + hostile,
    work: { intent: "info", action_required: false, summary: "Structured note",
      evidence:[{kind:"file",label:"Parser",ref:"src/parser.ts:21:4"},{kind:"commit",label:"Revision",ref:"c11ba55"}] } });
  for (let i = 0; i < 256; i++) bus.send({ from: "reader", to: "owner", content: "routine update" });
  bus.register({ name: "other", project: "atlas" });
  const other = bus.send({ from: "other", to: "reader", content: "Foreign-only " + hostile });
  const controls = "\x1b[31m\x07\x9b1m\u202e\r\t";
  const d = bus.recordDecision({ ...scope, by_agent: "owner", decision: "Keep prior wording", rationale: "Prior notes " + controls,
    source: { kind: "external_quote", author: "Reporter", reference: "Fixture notes", text: "Exact source wording " + hostile } });
  bus.recordDecision({ ...scope, by_agent: "owner", decision: "Use new wording", supersedes_id: d.id });
  // Historical storage permits NULL/oversized threads and unsanitized sender or report text.
  const legacyScope = ["fixture.2", "test-team", "area_1"];
  const insert = getDb().prepare(`INSERT INTO messages(project,team,area,thread_id,from_agent,to_agent,kind,content,status,created_at,work_json)
    VALUES(?,?,?,?,?,?,'msg',?,'pending',?,?)`);
  const legacyIds = [null, "t".repeat(201)].map(thread => Number(insert.run(...legacyScope, thread,
    "legacy" + controls, "reader", "Missing thread " + controls, first.created_at,
    JSON.stringify({ ...first.work, summary: "Reported " + controls })).lastInsertRowid));
  const snapshot = () => JSON.stringify([getDb().prepare("SELECT id,status,claim_deadline,claimed_by,delivered_at FROM messages ORDER BY id").all(),
    getDb().prepare("SELECT name,last_seen FROM agents ORDER BY name").all()]);
  const unchanged = snapshot();
  const cli = (args: string[], ok = true) => {
    const r = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../src/cli/index.ts", import.meta.url)), ...args],
      { cwd: tmp, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    if (ok) assert.equal(r.status, 0, r.stderr); else assert.notEqual(r.status, 0);
    return r.stdout;
  };
  const scoped = ["--project","atlas","--team","core","--area","local"];
  const exact=JSON.parse(cli(["history-search",...scoped,"--kind","message","--before-id",String(first.id+1),"--file-path","src/parser.ts","--commit","C11BA55","--json"]));
  assert.equal(exact.items[0]?.excerpt,"src/parser.ts:21:4");
  const legacyFlags = ["--project",legacyScope[0]!, "--team",legacyScope[1]!, "--area",legacyScope[2]!, "--kind","message"];
  const legacyText = cli(["history-search",...legacyFlags,"--query","Missing thread"]);
  const noControls = (output: string) => assert.doesNotMatch(output, /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/);
  noControls(legacyText);
  assert(!legacyText.includes("undefined") && !legacyText.includes("t".repeat(201)));
  for (const id of legacyIds) {
    const argv = ["history-source",...legacyFlags,"--id",String(id)];
    assert(legacyText.split("\n").includes("  agent-bus " + argv.join(" ")), "exact copyable source command");
    const human = cli(argv); noControls(human); assert(!human.includes("Reported") && human.includes("Missing thread"),
      "keep the readable legacy body without treating invalid report metadata as valid");
    const json = cli([...argv,"--json"]); noControls(json); const detail = JSON.parse(json);
    assert.equal(detail.content,"Missing thread " + controls); assert(!Object.hasOwn(detail,"work"));
  }
  for (const key of ["--project","--team","--area"]) {
    const flags = [...legacyFlags]; flags[flags.indexOf(key)+1] = "invalid; extra";
    assert.equal(cli(["history-search",...flags,"--query","thread"], false), "", "no command printed for invalid " + key);
  }
  const decisionOut = cli(["history-source",...scoped,"--kind","decision","--id",String(d.id)]);
  noControls(decisionOut); assert.equal(JSON.parse(decisionOut).rationale, "Prior notes " + controls);
  const search = ["history-search",...scoped,"--kind","message","--query","LITERAL_%","--agent","reader","--thread-id",first.thread_id];
  const page1 = JSON.parse(cli([...search,"--json"])); assert.equal(page1.scanned, 256); assert.deepEqual(page1.items, []);
  assert.equal(typeof page1.next_before_id, "number");
  const next = ["--before-id",String(page1.next_before_id)];
  const page2 = JSON.parse(cli([...search,...next,"--json"]));
  assert.deepEqual(page2.items.map((x: { id: number }) => x.id), [first.id]); assert.equal(page2.next_before_id, null);
  assert.equal(page2.items[0].matched_field, "content"); assert(page2.items[0].excerpt.length <= 180);
  const dated = ["history-search",...scoped,"--kind","message","--query","structured note",...next,"--since-ms",String(first.created_at)];
  assert.equal(JSON.parse(cli([...dated,"--until-ms",String(first.created_at+1),"--json"])).items[0].matched_field,"summary");
  assert.deepEqual(JSON.parse(cli(["history-search",...scoped,"--kind","message",...next,"--until-ms",String(first.created_at),"--json"])).items,[]);
  assert.match(cli([...search,...next]), /agent-bus history-source --project atlas --team core --area local --kind message/);
  const source = ["history-source",...scoped,"--kind","message","--id",String(first.id)];
  assert.equal(JSON.parse(cli([...source,"--json"])).content, first.content);
  cli(["history-source","--project","atlas","--kind","message","--id",String(first.id)], false);
  cli(["history-search",...scoped,"--kind","decision","--status","all","--before-id","10"], false);
  cli(["history-search","--project","*","--kind","message","--query","x"], false);
  const dec = JSON.parse(cli(["history-search",...scoped,"--kind","decision","--query","LITERAL_%","--status","all","--json"]));
  assert.equal(dec.items[0].id,d.id); assert.equal(dec.items[0].verification,"unverified_external_quote");
  assert.equal(dec.items[0].status,"superseded"); assert.equal(dec.items[0].matched_field,"source_text");
  const bare = JSON.parse(cli(["history-search","--project","atlas","--kind","message","--query","literal_%","--json"]));
  assert.deepEqual(bare.items.map((x: { id: number }) => x.id),[other.id]);
  console.log("PASS CLI: sparse cursor, literal substring, scoped source, NULL scope, invalid filters and decision provenance");

  if (process.argv.includes("--browser")) {
    await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
    const a = server.address(); assert(a && typeof a === "object"); const origin = "http://127.0.0.1:" + a.port;
    const { chromium } = await import(process.env.AGENT_BUS_PLAYWRIGHT_PATH || "playwright");
    const instance = await chromium.launch({ channel: process.env.AGENT_BUS_BROWSER_CHANNEL || "chrome", headless: true }); browser = instance;
    const page = await instance.newPage(), requests: string[] = [], errors: string[] = [];
    page.setDefaultTimeout(8000);
    page.on("request", (r: { url(): string }) => requests.push(new URL(r.url()).pathname));
    page.on("pageerror", (err: Error) => errors.push(err.message));
    await page.goto(origin + "/history");
    assert.deepEqual(requests.filter(p => p.includes("/api/") || p.startsWith("/history/")), []);
    await page.getByLabel("Exact project").fill("atlas"); await page.getByLabel("Team", { exact: true }).fill("core");
    await page.getByLabel("Area", { exact: true }).fill("local");
    await page.getByRole("button", { name: "Search history" }).click(); await page.getByRole("alert").waitFor();
    await page.getByLabel("Literal text").fill("LITERAL_%");
    await page.getByRole("button", { name: "Search history" }).click();
    await page.getByText("0 matches on this page; 256 candidates scanned.").waitFor();
    await page.getByRole("link", { name: "Search older records" }).click();
    const hit = page.getByRole("link",{name:"Open message #"+first.id,exact:true});
    await hit.waitFor();
    assert(!requests.includes("/history/source")); assert.equal(await page.locator("b[title=fixture]").count(),0);
    const resultURL = page.url(); assert.equal(new URL(resultURL).searchParams.get("before_id"), String(page1.next_before_id));
    for (const width of [320,375,1280]) {
      await page.setViewportSize({width,height:850}); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await hit.click(); await page.getByRole("heading",{name:"Message #"+first.id}).waitFor();
      assert.equal(await page.locator("pre").innerText(),first.content); assert.equal(await page.locator("b[title=fixture]").count(),0);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByRole("link",{name:"Back to results"}).click(); assert.equal(page.url(), resultURL);
    }
    await page.getByLabel("Source",{exact:true}).selectOption("decision"); await page.getByText("More filters",{exact:true}).click();
    await page.getByLabel("Decision status").selectOption("all"); await page.getByRole("button",{name:"Search history"}).click();
    await page.getByText(/Source: unverified_external_quote/).waitFor();
    await page.getByRole("link",{name:"Open decision #"+d.id,exact:true}).click();
    await page.getByText("Exact source wording "+hostile,{exact:true}).waitFor();
    assert.equal(await page.locator("b[title=fixture]").count(),0);
    await page.goto(origin+"/history/search?project=atlas&area=local&team=core&kind=message&file_path=src%2Fparser.ts&commit=c11ba55&before_id="+(first.id+1));
    assert.equal(await page.getByLabel("Cited file path").inputValue(),"src/parser.ts");
    await page.getByLabel("Cited commit").fill("abcdef0"); await page.getByRole("button",{name:"Search history"}).click();
    await page.getByText("0 matches on this page; 256 candidates scanned.").waitFor();
    assert.equal((await fetch(origin+"/history/search?project=atlas&project=other&kind=message&query=test")).status,400);
    for (const [kind,id] of [["message",first.id],["decision",d.id]] as const) {
      const res = await fetch(origin+"/history/source?project=atlas&kind="+kind+"&source_id="+id);
      assert.equal(res.status,400); assert(!(await res.text()).includes("Exact source wording"));
    }
    assert.deepEqual(errors,[]); assert(!requests.some(p=>p.startsWith("/api/")));
    console.log("PASS Chrome: explicit search and scope, sparse continuation, full source on click, escaped text, Back and 320/375/1280px wrapping");
  }
  assert.equal(snapshot(),unchanged,"history reads must not change delivery, claims or presence");
} finally {
  await browser?.close();
  if (server.listening) {server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
  closeDb();process.chdir(cwd);rmSync(tmp,{recursive:true,force:true});
  if (old === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR=old;
}
