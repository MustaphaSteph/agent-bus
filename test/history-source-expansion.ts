import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { getDb, closeDb } from "../src/db.js";
import { register, recordDecision, send } from "../src/bus.js";

const dir = mkdtempSync(join(tmpdir(), "bus-source-expansion-"));
process.env.AGENT_BUS_DIR = dir;
const client = new Client({ name: "source-expansion-fixture", version: "1" });
try {
  const project = "example", area = "ambient";
  writeFileSync(join(dir, ".agent-bus.json"), JSON.stringify({ project, area }));
  register({ name: "writer", project });
  register({ name: "reviewer", project, area });
  register({ name: "other", project, area: "different" });
  const noArea = recordDecision({ project, by_agent: "writer", decision: "Choose the unscoped option" });
  const ambient = recordDecision({ project, area, by_agent: "reviewer", decision: "Choose the ambient option" });
  const other = recordDecision({ project, area: "different", by_agent: "other", decision: "Choose the other option" });
  const work = { intent: "info", action_required: false, summary: "Report", evidence: [{ kind: "file", label: "File", ref: "detail-only.ts" }] };
  const values = [null, "{broken", "null", "[]", JSON.stringify({ ...work, evidence: "not an array" }), JSON.stringify(work)];
  const ids = values.map((value, i) => {
    const { id } = send({ from: "writer", to: "reviewer", content: "readable body " + i });
    getDb().prepare("UPDATE messages SET work_json=? WHERE id=?").run(value, id);
    return id;
  });
  closeDb();
  await client.connect(new StdioClientTransport({
    command: resolve("node_modules/.bin/tsx"), args: [resolve("src/mcp/server.ts")], cwd: dir,
    env: { PATH: process.env.PATH!, AGENT_BUS_DIR: dir },
  }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    assert(!r.isError, JSON.stringify(r.content));
    return JSON.parse((r.content as {text: string}[])[0]!.text);
  };
  const decisionPage = await call("history_search", { project, kind: "decision", query: "Choose" });
  assert.deepEqual(decisionPage.items.map((hit: {id: number}) => hit.id), [noArea.id]);
  const { tool, arguments: lookup } = decisionPage.items[0].lookup;
  assert(!Object.hasOwn(lookup, "area"));
  assert.equal((await call(tool, lookup))[0].id, noArea.id);
  assert.deepEqual(await call(tool, { ...lookup, id: ambient.id }), []);
  assert.equal((await call(tool, { ...lookup, id: ambient.id, area }))[0].id, ambient.id);
  const legacyList = (await call(tool, {})).map((d: {id: number}) => d.id);
  assert(legacyList.includes(ambient.id));
  assert(!legacyList.includes(other.id), "non-exact reads must still use the configured ambient area");

  const page = await call("history_search", { project, kind: "message", query: "readable body" });
  assert.deepEqual(page.items.map((hit: {id: number}) => hit.id), [...ids].reverse());
  for (const hit of page.items) for (const full of [true, false]) {
    const { message } = await call(hit.lookup.tool, { ...hit.lookup.arguments, include_content: full });
    assert.equal(message[full ? "content" : "content_preview"], "readable body " + ids.indexOf(hit.id));
    assert.equal(message.status, "pending");
    assert(!Object.hasOwn(message, "work_json"));
    assert(!Object.hasOwn(message, full ? "work_preview" : "work"));
    if (hit.id !== ids.at(-1)) assert(!Object.hasOwn(message, full ? "work" : "work_preview"));
    else if (full) assert.deepEqual(message.work.evidence, work.evidence);
    else {
      assert.equal(message.work_preview.summary, work.summary);
      assert(!JSON.stringify(message).includes("detail-only"));
    }
  }
  console.log("PASS Local MCP: exact decision expansion with ambient area; corrupt, legacy and valid message full/preview reads");
} finally { await client.close(); closeDb(); rmSync(dir, { recursive: true, force: true }); }
