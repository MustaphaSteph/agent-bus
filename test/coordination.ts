import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { coordinationSchema, handleCoordination, readCoordination } from "../src/core/coordination.js";
import { closeDb, getDb } from "../src/db.js";

const dir = mkdtempSync(join(tmpdir(), "local-coordination-"));
const previous = process.env.AGENT_BUS_DIR;
process.env.AGENT_BUS_DIR = dir;
const scope = { project: "app", team: "dev", area: "ui" };
const query = new URLSearchParams(scope).toString();
const first = { expected_version: 0, coordinator: "a.one", roles: { "a.one": ["lead", "review"], b: ["tests"] } };

async function request(body?: unknown, status = 200, params = query, method = body === undefined ? "GET" : "POST",
  rosterCurrent?: () => boolean) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const req = Object.assign(Readable.from(raw ? [raw] : []), { method }) as IncomingMessage;
  let output = "";
  const headers = new Map<string, string>();
  const res = {
    statusCode: 200,
    setHeader: (name: string, value: string) => headers.set(name.toLowerCase(), value),
    end: (s: string) => { output = s; },
  } as unknown as ServerResponse;
  await handleCoordination(req, res, new URL("http://localhost/api/coordination?" + params), "test-token", rosterCurrent);
  assert.equal(res.statusCode, status, output);
  assert.equal(headers.get("cache-control"), "no-store");
  const result = JSON.parse(output);
  if (status === 200) assert.equal(result.writeToken, "test-token");
  else assert.ok(result.error.code && !result.writeToken);
  return result;
}

try {
  const db = getDb();
  db.exec(coordinationSchema);
  db.exec(coordinationSchema);
  db.exec(`INSERT INTO agents(name, project, team, area, registered_at, last_seen, role) VALUES
    ('a.one','app','dev','ui',1,1,'original'), ('b','app','dev','ui',1,1,NULL),
    ('other','app','dev','api',1,1,NULL), ('root','app',NULL,NULL,1,1,NULL),
    ('gone','app','dev','ui',1,1,NULL);
    UPDATE agents SET removed_at=2 WHERE name='gone';`);
  assert.deepEqual((await request()).history, []);
  await request(first, 409, query, "POST", () => {
    assert.equal(db.inTransaction, true);
    return false;
  });
  assert.deepEqual((await request()).history, []);
  for (const params of ["", "project=*", "project=app&area=*", "project=a&project=b", "project=app&teams=dev"])
    await request(undefined, 400, params);
  await request(undefined, 405, query, "DELETE");
  for (const bad of ["{", null, {}, { ...first, actor: "admin" }, { ...first, expected_version: "0" },
    { ...first, roles: { b: [" "] } }, { ...first, roles: { b: "lead" } }, { ...first, roles: [] },
    { ...first, roles: { other: [] } }, { ...first, coordinator: "gone" }, { ...first, coordinator: "missing" }])
    await request(bad, 400);
  for (const params of ["project=app", "project=app&team=dev", "project=app&area=ui", "project=other&team=dev&area=ui"])
    await request(first, 400, params);
  const saved = await request(first);
  assert.equal(saved.history[0].actor, "human:local-ui");
  assert.ok(saved.history[0].at > 0);
  assert.deepEqual(readCoordination(scope), { version: 1, coordinator: "a.one", roles: first.roles });
  assert.equal((await request(first, 409)).error.code, "COORDINATION_CONFLICT");
  await request({ expected_version: 0, coordinator: "root", roles: {} }, 200, "project=app&team=&area=");
  assert.equal(readCoordination({ project: "app" }).coordinator, "root");
  assert.equal(db.prepare("SELECT role FROM agents WHERE name='a.one'").pluck().get(), "original");
  closeDb();
  const reopened = getDb();
  reopened.exec(coordinationSchema);
  assert.deepEqual(await request(), saved);
  const transfer = await request({ ...first, expected_version: 1, coordinator: "b", roles: { b: ["qa"], "a.one": [] } });
  assert.equal(transfer.coordinator, "b");
  assert.deepEqual(transfer.roles, { b: ["qa"] });
  assert.deepEqual(transfer.history[1], saved.history[0]);
  await request({ expected_version: 2, coordinator: null, roles: {} });
  assert.deepEqual(readCoordination(scope), { version: 3, coordinator: null, roles: {} });
  await request({ ...first, expected_version: 3 });
  reopened.exec("UPDATE agents SET area='api' WHERE name='a.one'; UPDATE agents SET area='ui' WHERE name='a.one'");
  assert.deepEqual(readCoordination(scope), { version: 5, coordinator: null, roles: { b: ["tests"] } });
  reopened.exec("UPDATE agents SET removed_at=3 WHERE name='b'");
  await request({ ...first, expected_version: 5 }, 409);
  const revoked = await request();
  assert.equal(revoked.version, 6);
  assert.equal(revoked.history[0].actor, "system:membership");
  assert.deepEqual(revoked.roles, {});
  assert.deepEqual(revoked.history[2].roles, first.roles);
  assert.equal(readCoordination({ project: "app" }).version, 1);
  console.log("Local coordination passed");
} finally {
  closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR;
  else process.env.AGENT_BUS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
