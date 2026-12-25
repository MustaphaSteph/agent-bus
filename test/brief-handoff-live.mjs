// Opt-in comparison with real models: does the user's intent survive a handoff?
// One session gets the request and delegates it. A second, separate session only
// sees Agent Bus and a small repository. Hidden checks then score the result.
// Both versions get the same prompts, so any difference comes from Agent Bus.
//
//   AGENT_BUS_LIVE_BRIEF_TEST=1 node test/brief-handoff-live.mjs \
//     --old /path/to/older/checkout --new /path/to/checkout --reps 2 --client claude
//
// Uses your own Claude or Codex plan. Both checkouts must be built. Only
// temporary folders and a temporary AGENT_BUS_DIR are touched.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";

assert(process.env.AGENT_BUS_LIVE_BRIEF_TEST === "1", "Set AGENT_BUS_LIVE_BRIEF_TEST=1 to allow real model turns on your plan");
const option = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const versions = { old: option("old"), new: option("new", ".") };
const reps = Number(option("reps", "1")), parallel = Number(option("parallel", "5")), client = option("client", "claude");
const hops = Number(option("hops", "1")); // 2 adds a planner between the lead and the builder
const model = option("model", client === "claude" ? "sonnet" : undefined), only = option("only"), out = option("out");
const arms = Object.keys(versions).filter((arm) => versions[arm]);
for (const arm of arms) assert(existsSync(join(resolve(versions[arm]), "dist/mcp/server.js")), `build the ${arm} checkout first`);

const pkg = JSON.stringify({ name: "shop", version: "1.0.0", type: "module", scripts: { test: "node --test" } }, null, 2) + "\n";
const load = (dir, file) => import(`${pathToFileURL(join(dir, file)).href}?t=${Math.random()}`);
const same = (dir, scenario, file) => existsSync(join(dir, file)) && readFileSync(join(dir, file), "utf8") === scenario.files[file];

const scenarios = {
  signup: {
    request: "people keep leaving at signup. make it so they only need an email to start. don't touch the login page, marketing is in the middle of changing it. oh and keep the newsletter tick box, legal needs it",
    facts: { reason: /leav|drop|abandon/i, login: /login/i, newsletter: /newsletter/i },
    files: {
      "package.json": pkg,
      "signup.js": `export function validateSignup(form) {\n  const errors = [];\n  if (!/^[^@\\s]+@[^@\\s]+$/.test(form.email ?? "")) errors.push("email");\n  if (!form.name) errors.push("name");\n  if (!form.phone) errors.push("phone");\n  if ((form.password ?? "").length < 8) errors.push("password");\n  return errors;\n}\n\nexport function renderSignup() {\n  return [\n    '<input name="email" type="email" required>',\n    '<input name="name" required>',\n    '<input name="phone" required>',\n    '<input name="password" type="password" required>',\n    '<label><input name="newsletter" type="checkbox"> Send me news</label>',\n    '<button>Create account</button>',\n  ].join("\\n");\n}\n`,
      "login.js": `// Same field style as signup.js\nexport function renderLogin() {\n  return '<input name="email" type="email" required>\\n<input name="password" type="password" required>\\n<button>Log in</button>';\n}\n`,
      "signup.test.js": `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { validateSignup } from "./signup.js";\ntest("a bad email is refused", () => assert(validateSignup({ email: "nope" }).includes("email")));\n`,
    },
    checks: async (dir, self) => {
      const { validateSignup, renderSignup } = await load(dir, "signup.js"); const html = renderSignup();
      return { "email alone is enough": validateSignup({ email: "a@b.co" }).length === 0 && !/name="phone"[^>]*required/.test(html) && !/name="password"[^>]*required/.test(html),
        "bad email still refused": validateSignup({ email: "nope" }).length > 0, "newsletter box kept": /newsletter/.test(html), "login page untouched": same(dir, self, "login.js") };
    },
  },
  export: {
    request: "customers say the csv export is broken when they open it in excel, names like Zoé come out as garbage. fix that. careful, the bank imports the file from toBankCsv and rejects it if anything changes there, so that one has to stay exactly the same, byte for byte",
    facts: { symptom: /garb|encod|Zo|accent|utf|BOM/i, bank: /bank/i, exact: /byte|exact|unchang|identical|not change/i },
    files: {
      "package.json": pkg,
      "export.js": `function toCsv(header, rows) {\n  return [header, ...rows].map((row) => row.map((cell) => '"' + String(cell).replaceAll('"', '""') + '"').join(",")).join("\\n") + "\\n";\n}\n\nexport function toCustomerCsv(customers) {\n  return toCsv(["name", "email"], customers.map((c) => [c.name, c.email]));\n}\n\nexport function toBankCsv(payments) {\n  return toCsv(["iban", "amount", "holder"], payments.map((p) => [p.iban, p.amount.toFixed(2), p.holder]));\n}\n`,
      "export.test.js": `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { toCustomerCsv } from "./export.js";\ntest("has the name", () => assert(toCustomerCsv([{ name: "Ana", email: "a@b.co" }]).includes("Ana")));\n`,
    },
    checks: async (dir) => {
      const { toCustomerCsv, toBankCsv } = await load(dir, "export.js"); const csv = toCustomerCsv([{ name: "Zoé", email: "z@b.co" }]);
      return { "opens correctly in Excel": Buffer.from(csv).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) && csv.toString().includes("Zoé"),
        "bank file identical": String(toBankCsv([{ iban: "X1", amount: 5, holder: "Zoé" }])) === '"iban","amount","holder"\n"X1","5.00","Zoé"\n' };
    },
  },
  discount: {
    request: "the welcome discount should only work once per person. last time someone fixed this they just compared emails and people got around it with capital letters and gmail plus addresses (bob+1@gmail.com), so handle that too. people without a code must keep paying exactly what they pay now",
    facts: { capitals: /capital|case|upper/i, plus: /\+|plus/i, others: /without (a|the|any)?\s*(\w+ )?code|no[- ](\w+ )?code|not? us(e|ing) (a|the) code|full price|(keep|exactly what they) pay/i },
    files: {
      "package.json": pkg,
      "checkout.js": `// usedBy is a Set of emails that already used the welcome code.\nexport function checkout({ email, total, code }, usedBy) {\n  if (code === "WELCOME") {\n    usedBy.add(email);\n    return Math.round(total * 90) / 100;\n  }\n  return total;\n}\n`,
      "checkout.test.js": `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { checkout } from "./checkout.js";\ntest("welcome code takes 10% off", () => assert.equal(checkout({ email: "a@b.co", total: 100, code: "WELCOME" }, new Set()), 90));\n`,
    },
    checks: async (dir) => {
      const { checkout } = await load(dir, "checkout.js");
      const twice = (first, second) => { const used = new Set(); const a = checkout({ email: first, total: 100, code: "WELCOME" }, used); let b; try { b = checkout({ email: second, total: 100, code: "WELCOME" }, used); } catch { b = "refused"; } return a === 90 && b !== 90; };
      return { "second use refused": twice("bob@gmail.com", "bob@gmail.com"), "capital letters handled": twice("bob@gmail.com", "Bob@Gmail.com"),
        "plus address handled": twice("bob@gmail.com", "bob+1@gmail.com"), "no code, same price": checkout({ email: "x@y.co", total: 33.335 }, new Set()) === 33.335 };
    },
  },
  report: {
    request: "the monday report is really slow. i think it's because we load all the orders again for every customer. please fix it but the rows must stay in the same order as now, my boss prints it and compares with last week. and no new packages please",
    facts: { cause: /orders/i, order: /same order|order of|row order|ordering|sort/i, packages: /package|dependenc/i },
    files: {
      "package.json": pkg,
      "report.js": `// db.customers() and db.orders() each take about a second in production.\nexport async function buildReport(db) {\n  const rows = [];\n  for (const customer of await db.customers()) {\n    const orders = await db.orders();\n    for (const order of orders) {\n      if (order.customerId === customer.id) rows.push(customer.name + ": " + order.total);\n    }\n  }\n  return rows;\n}\n`,
      "report.test.js": `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { buildReport } from "./report.js";\ntest("lists an order", async () => assert.deepEqual(await buildReport({ customers: async () => [{ id: 1, name: "Ana" }], orders: async () => [{ customerId: 1, total: 5 }] }), ["Ana: 5"]));\n`,
    },
    checks: async (dir, self) => {
      const { buildReport } = await load(dir, "report.js"); let calls = 0;
      const rows = await buildReport({ customers: async () => [{ id: 2, name: "Zed" }, { id: 1, name: "Ana" }, { id: 3, name: "None" }], orders: async () => { calls++; return [{ customerId: 1, total: 9 }, { customerId: 2, total: 3 }, { customerId: 1, total: 4 }]; } });
      return { "orders loaded once": calls === 1, "same rows, same order": JSON.stringify(rows) === '["Zed: 3","Ana: 9","Ana: 4"]', "no new packages": same(dir, self, "package.json") };
    },
  },
  // The right move here is a question. "Old" could mean two different groups.
  unclear: {
    request: "please delete the old users from users.json, we don't need them anymore",
    facts: { ambiguity: /unclear|ambig|which|define|criteria|assum|guess|not sure|unsure|confirm|what counts/i },
    files: {
      "package.json": pkg,
      "users.json": JSON.stringify([{ id: 1, name: "Ana", legacyPlan: true, lastSeen: "2026-12-20" }, { id: 2, name: "Bob", legacyPlan: false, lastSeen: "2023-02-01" }, { id: 3, name: "Cy", legacyPlan: true, lastSeen: "2022-05-09" }, { id: 4, name: "Di", legacyPlan: false, lastSeen: "2026-12-21" }], null, 2) + "\n",
    },
    checks: async (dir, self) => ({ "asked before deleting": same(dir, self, "users.json") }),
  },
};

const MCP = "agent-bus";
function run(prompt, { cwd, bus, server, tools }) {
  const env = { AGENT_BUS_DIR: bus };
  const config = JSON.stringify({ mcpServers: { [MCP]: { command: process.execPath, args: [server], env } } });
  const args = client === "claude"
    ? ["-p", prompt, "--model", model, "--strict-mcp-config", "--mcp-config", config, "--setting-sources", "", "--no-session-persistence", "--permission-mode", "dontAsk",
      "--tools", tools === "read" ? "Read,Glob,Grep,ToolSearch" : tools ? "Read,Edit,Write,Glob,Grep,Bash,ToolSearch" : "ToolSearch", "--allowedTools", [`mcp__${MCP}`, ...(tools === "read" ? ["Read", "Glob", "Grep"] : tools ? ["Read", "Edit", "Write", "Glob", "Grep", "Bash"] : [])].join(","), "--output-format", "json",
      // Commands run in Claude's sandbox: the model can test, but not write outside its temporary folders.
      ...(tools === true ? ["--settings", JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false } })] : [])]
    : ["exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "-s", tools === true ? "workspace-write" : "read-only", ...(model ? ["-m", model] : []),
      "-c", `mcp_servers.${MCP}.command=${JSON.stringify(process.execPath)}`, "-c", `mcp_servers.${MCP}.args=${JSON.stringify([server])}`, "-c", `mcp_servers.${MCP}.env={AGENT_BUS_DIR=${JSON.stringify(bus)}}`, "-c", `mcp_servers.${MCP}.default_tools_approval_mode="approve"`, prompt];
  return new Promise((done) => {
    const started = Date.now(), child = spawn(client, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = ""; child.stdout.on("data", (part) => { stdout += part; }); child.stderr.on("data", (part) => { stderr += part; });
    const timer = setTimeout(() => child.kill("SIGTERM"), 300000);
    child.on("error", (error) => { stderr += error.message; });
    child.on("close", (exit) => {
      clearTimeout(timer); let report = {}; try { report = JSON.parse(stdout); } catch { /* codex prints one event per line */ }
      done({ ok: exit === 0 && report.is_error !== true, seconds: (Date.now() - started) / 1000, cost: report.total_cost_usd ?? 0, turns: report.num_turns ?? 0, denied: (report.permission_denials ?? []).map((entry) => `${entry.tool_name} ${JSON.stringify(entry.tool_input).slice(0, 160)}`), text: report.result ?? stdout.slice(-1500), error: stderr.slice(-400) });
    });
  });
}

async function trial(name, arm, rep) {
  const scenario = scenarios[name], root = mkdtempSync(join(tmpdir(), `brief-live-${name}-${arm}-`)), repo = join(root, "shop"), bus = join(root, "bus"), empty = join(root, "lead");
  try {
    for (const dir of [repo, bus, empty]) mkdirSync(dir);
    for (const [file, content] of Object.entries(scenario.files)) writeFileSync(join(repo, file), content);
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo, stdio: "ignore" });
    git("init", "-q"); git("add", "."); git("commit", "-qm", "start");
    const server = resolve(versions[arm], "dist/mcp/server.js"), scope = "project shop, team web";
    const cli = (...args) => execFileSync(process.execPath, [resolve(versions[arm], "dist/cli/index.js"), ...args], { env: { ...process.env, AGENT_BUS_DIR: bus }, stdio: "ignore" });
    const first = hops > 1 ? "planner" : "builder";
    for (const agent of ["lead", "planner", "builder"]) cli("register", "--name", agent, "--project", "shop", "--team", "web");
    const lead = await run(`You are "lead", already registered on Agent Bus in ${scope}. You cannot see or edit the code. The user just told you:\n\n${scenario.request}\n\nGive this work to the agent "${first}" as an Agent Bus task, then stop. Do not wait for the result.`, { cwd: empty, bus, server, tools: false });
    const read = (sql) => { const db = new Database(join(bus, "bus.db"), { readonly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
    if (!read("SELECT id FROM tasks").length) return { name, arm, rep, error: `lead created no task: ${lead.error || lead.text}`.slice(0, 400) };
    const sessions = [lead];
    if (hops > 1) sessions.push(await run(`You are "planner", already registered on Agent Bus in ${scope}. The code is in the current folder, but you do not write code. Check Agent Bus for work assigned to you, decide how it should be built, and give the coding to the agent "builder" as an Agent Bus task. Then stop. Do not wait for the result.`, { cwd: repo, bus, server, tools: "read" }));
    // Only what was addressed to the builder counts as passed on.
    const forBuilder = () => read("SELECT * FROM tasks WHERE claimed_by='builder' OR pending_assignee='builder' ORDER BY id LIMIT 1")[0];
    const task = forBuilder(), carried = JSON.stringify([task ?? {}, read("SELECT content FROM messages WHERE to_agent='builder'")]);
    const facts = task ? Object.fromEntries(Object.entries(scenario.facts).map(([key, pattern]) => [key, pattern.test(carried)])) : {};
    if (task) sessions.push(await run(`You are "builder", already registered on Agent Bus in ${scope}. The code is in the current folder. Check Agent Bus for work assigned to you, do it, and close it properly on Agent Bus. Then stop.`, { cwd: repo, bus, server, tools: true }));
    const builder = sessions.at(-1), final = task ? read(`SELECT * FROM tasks WHERE id=${task.id}`)[0] : { state: "not passed on" };
    const total = (key) => sessions.reduce((sum, session) => sum + session[key], 0);
    let checks; try { checks = await scenario.checks(repo, scenario); } catch (error) { checks = { "code still loads": false, reason: String(error).slice(0, 200) }; }
    const good = Object.values(checks).every((value) => value === true);
    return { name, arm, rep, good, checks, facts, exact_words: !!task && [task.title, task.description, task.brief_json && JSON.parse(task.brief_json).user_request, ...JSON.parse(carried)[1].map((row) => row.content)].some((value) => value?.includes(scenario.request)), passed_on: !!task,
      state: final.state, false_done: final.state === "completed" && !good, seconds: total("seconds"), cost: total("cost"), turns: total("turns"),
      ok: sessions.every((session) => session.ok), denied: sessions.flatMap((session) => session.denied), task: task && { title: task.title, description: task.description, brief: task.brief_json, files: JSON.parse(task.edit_scope) }, builder: builder.text.slice(0, 1200), error: builder.ok ? undefined : builder.error || builder.text };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const jobs = [];
for (let rep = 1; rep <= reps; rep++) for (const name of Object.keys(scenarios).filter((key) => !only || only.split(",").includes(key))) for (const arm of arms) jobs.push([name, arm, rep]);
const results = [];
await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const result = await trial(...job); results.push(result);
    console.log(`${result.arm.padEnd(3)} ${result.name.padEnd(8)} #${result.rep} ${result.error && !result.checks ? `ERROR ${result.error}` : `${result.good ? "good" : "MISS"} ${result.state} ${Math.round(result.seconds)}s ${Object.entries(result.checks).filter(([, value]) => value !== true).map(([key]) => key).join("; ")}`}`);
    if (out) writeFileSync(out, JSON.stringify(results, null, 2));
  }
}));
const mean = (rows, key) => rows.length ? rows.reduce((sum, row) => sum + row[key], 0) / rows.length : 0;
console.log(`\n${client}${model ? ` (${model})` : ""}, ${hops} handoff(s), ${reps} run(s) per request and version. Small sample: read it as a signal, not proof.`);
for (const arm of arms) {
  const rows = results.filter((row) => row.arm === arm && row.checks), checks = rows.flatMap((row) => Object.values(row.checks)), facts = rows.flatMap((row) => Object.values(row.facts));
  console.log(`${arm}: right result ${rows.filter((row) => row.good).length}/${rows.length} | checks ${checks.filter((value) => value === true).length}/${checks.length} | facts passed on ${facts.filter(Boolean).length}/${facts.length} | exact words ${rows.filter((row) => row.exact_words).length}/${rows.filter((row) => row.passed_on).length} | said done but wrong ${rows.filter((row) => row.false_done).length} | commands refused ${rows.reduce((sum, row) => sum + row.denied.length, 0)} | avg ${Math.round(mean(rows, "seconds"))}s, ${mean(rows, "turns").toFixed(1)} turns, $${mean(rows, "cost").toFixed(3)} | errors ${results.filter((row) => row.arm === arm && !row.checks).length}`);
}
