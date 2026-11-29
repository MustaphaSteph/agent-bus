import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const previous = process.env.AGENT_BUS_DIR;
const previousPoll = process.env.AGENT_BUS_POLL_MS;
const dir = mkdtempSync(join(tmpdir(), "bus-wake-binding-"));
process.env.AGENT_BUS_DIR = dir;
process.env.AGENT_BUS_POLL_MS = "10";
const bus = await import("../src/bus.js");
const { getDb, closeDb } = await import("../src/db.js");
const scope = { project: "binding", team: "core", area: "backend", session_id: "session-a" };
const register = (name: string, extra: Partial<typeof scope> = {}) => bus.register({ name, ...scope, ...extra, replace: true });
const poll = (agent: string, filters: { project?: string; team?: string; since_id?: number; binding_generation?: number } = {}) =>
  bus.wakeInbox({ agent, wait_s: 0, ...filters }, new AbortController().signal);
const generation = (agent: string) => (getDb().prepare("SELECT generation FROM wake_agent_bindings WHERE agent=?").get(agent) as { generation: number }).generation;
const receipt = (agent: string, delivery: { id: number; claim_token: string }) => ({ agent, message_id: delivery.id, claim_token: delivery.claim_token });
const expire = (id: number) => getDb().prepare("UPDATE messages SET claim_deadline=? WHERE id=?").run(Date.now() - 1, id);
const message = (id: number) => getDb().prepare("SELECT * FROM messages WHERE id=?").get(id);
const changes = () => getDb().prepare("SELECT total_changes() AS n").get();
function rejected(r: ReturnType<typeof receipt>, pattern = /binding|not registered/) {
  const before = changes(), stored = message(r.message_id);
  assert.throws(() => bus.wakeReply({ ...r, message: "stale side effect" }), pattern);
  assert.throws(() => bus.wakeAck(r), pattern);
  assert.deepEqual(changes(), before);
  assert.deepEqual(message(r.message_id), stored);
}
async function claim(agent: string) {
  const sent = bus.send({ from: "sender", to: agent, content: "handle once" });
  const delivery = (await poll(agent)).messages[0]!;
  assert.equal(delivery.id, sent.id);
  return receipt(agent, delivery);
}

try {
  register("sender");
  assert.throws(() => bus.wakeBinding("bad/name"), { code: "INVALID_INPUT" });
  assert.throws(() => bus.wakeBinding("not-registered"), { code: "UNKNOWN_AGENT" });
  register("poll-binding");
  const cachedBinding = bus.wakeBinding("poll-binding"), beforeBindingRead = changes();
  assert.deepEqual(bus.wakeBinding("poll-binding"), cachedBinding);
  assert.deepEqual(changes(), beforeBindingRead, "reading a binding must not heartbeat");
  for (const binding_generation of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
    await assert.rejects(poll("poll-binding", { binding_generation }), { code: "INVALID_INPUT" });
  assert.equal((await poll("poll-binding", cachedBinding)).messages.length, 0);
  bus.setPaused("poll-binding", true);
  await assert.rejects(poll("poll-binding", cachedBinding), /binding/);
  const pausedBinding = bus.wakeBinding("poll-binding");
  assert.equal((await poll("poll-binding")).paused, true);
  assert.equal((await poll("poll-binding", pausedBinding)).paused, true);
  bus.setPaused("poll-binding", false);
  await assert.rejects(poll("poll-binding", pausedBinding), /binding/);
  await assert.rejects(poll("poll-binding", cachedBinding), /binding/);
  assert.equal((await poll("poll-binding", bus.wakeBinding("poll-binding"))).messages.length, 0);

  register("presence-trigger");
  const presenceDb = getDb(), recursive = presenceDb.pragma("recursive_triggers", { simple: true });
  const presenceGeneration = generation("presence-trigger"), listening = Date.now() + 60000;
  presenceDb.pragma("recursive_triggers=ON");
  try {
    presenceDb.prepare("UPDATE agents SET listening_until=? WHERE name='presence-trigger'").run(listening);
    presenceDb.prepare("UPDATE agents SET area='different-area' WHERE name='presence-trigger'").run();
    assert.equal(presenceDb.prepare("SELECT listening_until FROM agents WHERE name='presence-trigger'").pluck().get(), null);
    assert.equal(generation("presence-trigger"), presenceGeneration + 1, "presence cleanup must not recurse into the generation trigger");
    presenceDb.prepare("UPDATE agents SET listening_until=? WHERE name='presence-trigger'").run(listening);
    presenceDb.prepare("UPDATE agents SET area=area WHERE name='presence-trigger'").run();
    assert.equal(presenceDb.prepare("SELECT listening_until FROM agents WHERE name='presence-trigger'").pluck().get(), listening);
  } finally { presenceDb.pragma("recursive_triggers=" + Number(recursive)); }

  // A single waiting call must not follow a new binding, even if an ABA completes before it wakes.
  for (const mode of ["session", "scope", "pause", "remove"] as const) {
    const name = "waiting-" + mode;
    register(name);
    const pending = bus.wakeInbox({ agent: name, wait_s: 1 }, new AbortController().signal);
    const stopped = assert.rejects(pending, /binding/);
    if (mode === "pause") { bus.setPaused(name, true); bus.setPaused(name, false); }
    else if (mode === "remove") { bus.removeAgent({ name }); register(name); }
    else { register(name, mode === "session" ? { session_id: "session-b" } : { project: "other-project" }); register(name); }
    const queued = bus.send({ from: "sender", to: name, content: "only the new binding may claim" });
    const newerListening = Date.now() + 60000;
    getDb().prepare("UPDATE agents SET listening_until=? WHERE name=?").run(newerListening, name);
    await stopped;
    assert.equal((message(queued.id) as { claimed_by: string | null }).claimed_by, null);
    assert.equal(getDb().prepare("SELECT listening_until FROM agents WHERE name=?").pluck().get(name), newerListening,
      "old poll cleanup must not clear replacement presence");
    const delivery = (await poll(name, bus.wakeBinding(name))).messages[0]!;
    assert.equal(delivery.id, queued.id);
    const fresh = receipt(name, delivery);
    bus.wakeReply({ ...fresh, message: "handled after explicit rebinding" }); bus.wakeAck(fresh);
  }

  register("stable");
  const stable = await claim("stable"), initial = generation("stable");
  assert.throws(() => bus.wakeAck(stable), /reply before/);
  bus.heartbeat("stable");
  bus.setAgentStatus("stable", "working");
  bus.setPaused("stable", false);
  register("stable");
  assert.equal(generation("stable"), initial, "no-op binding updates and presence must not revoke receipts");
  const saved = bus.wakeReply({ ...stable, message: "durable result" });
  assert.equal(bus.wakeReply({ ...stable, message: "retry after lost response" }).id, saved.id);
  bus.wakeAck(stable); bus.wakeAck(stable);
  closeDb(); getDb(); closeDb(); getDb();
  assert.equal(generation("stable"), initial, "idempotent migrations must not revoke current receipts");
  assert.equal(bus.wakeReply({ ...stable, message: "restart retry" }).id, saved.id);
  bus.wakeAck(stable);
  bus.setPaused("stable", true); bus.setPaused("stable", false);
  rejected(stable); // Even already-acknowledged idempotent retries require the original live binding.

  const transitions = [
    { name: "session", away: (name: string) => register(name, { session_id: "session-b" }), back: (name: string) => register(name) },
    { name: "project", away: (name: string) => register(name, { project: "other-project" }), back: (name: string) => register(name) },
    { name: "team", away: (name: string) => register(name, { team: "other-team" }), back: (name: string) => register(name) },
    { name: "area", away: (name: string) => register(name, { area: "other-area" }), back: (name: string) => register(name) },
    { name: "null-scope", away: (name: string) => getDb().prepare("UPDATE agents SET project=NULL,team=NULL,area=NULL,session_id=NULL WHERE name=?").run(name), back: (name: string) => register(name) },
    { name: "pause", away: (name: string) => bus.setPaused(name, true), back: (name: string) => bus.setPaused(name, false) },
    { name: "remove", away: (name: string) => bus.removeAgent({ name }), back: (name: string) => register(name) },
    { name: "delete", away: (name: string) => getDb().prepare("DELETE FROM agents WHERE name=?").run(name), back: (name: string) => register(name) },
  ];
  for (const transition of transitions) {
    const name = "aba-" + transition.name;
    register(name);
    const unhandled = await claim(name), handled = await claim(name), before = generation(name);
    const reply = bus.wakeReply({ ...handled, message: "already handled before change" });
    transition.away(name);
    assert(generation(name) > before);
    rejected(unhandled); rejected(handled);
    if (transition.name === "pause") assert.equal((await poll(name)).paused, true);
    if (["remove", "delete"].includes(transition.name)) await assert.rejects(poll(name), /not registered/);
    transition.back(name);
    assert(generation(name) > before);
    rejected(unhandled); rejected(handled);
    // Fresh claims retain the original reply even across session/scope ABA, without another handler turn.
    expire(handled.message_id);
    const replay = (await poll(name, { since_id: handled.message_id + 100 })).messages[0]!;
    assert.equal(replay.id, handled.message_id); assert.equal(replay.wake_handled, true);
    assert.notEqual(replay.claim_token, handled.claim_token);
    const current = receipt(name, replay);
    assert.equal(bus.wakeReply({ ...current, message: "must not replace the saved result" }).id, reply.id);
    bus.wakeAck(current); bus.wakeAck(current);
    rejected(handled, /receipt/);
    expire(unhandled.message_id);
    const retry = (await poll(name)).messages[0]!;
    assert.equal(retry.id, unhandled.message_id); assert.equal(retry.wake_handled, false);
    const fresh = receipt(name, retry);
    bus.wakeReply({ ...fresh, message: "handled by current binding" }); bus.wakeAck(fresh);
  }

  // INSERT OR REPLACE also invalidates, even when SQLite omits its implicit DELETE trigger.
  register("replacement");
  const replaced = await claim("replacement"), oldGeneration = generation("replacement");
  const db = getDb(), agent = db.prepare("SELECT * FROM agents WHERE name='replacement'").get() as Record<string, unknown>;
  const columns = Object.keys(agent);
  db.pragma("recursive_triggers=OFF");
  db.prepare(`INSERT OR REPLACE INTO agents(${columns.join(",")}) VALUES(${columns.map(k => "@" + k).join(",")})`).run(agent);
  assert(generation("replacement") > oldGeneration); rejected(replaced);

  register("expired");
  const expired = await claim("expired");
  bus.wakeReply({ ...expired, message: "saved before expiration" });
  expire(expired.message_id); rejected(expired, /expired/);
  const refreshed = (await poll("expired")).messages[0]!;
  assert.equal(refreshed.wake_handled, true); bus.wakeAck(receipt("expired", refreshed));

  // Message scope filters select messages, not globally unique recipient identities.
  register("cross-scope", { project: "recipient-project", team: "recipient-team", area: "recipient-area" });
  const cross = bus.send({ from: "sender", to: "cross-scope", content: "explicit cross-scope delivery" });
  assert.equal((await poll("cross-scope", { project: "recipient-project" })).messages.length, 0);
  assert.equal((await poll("cross-scope", { team: "recipient-team" })).messages.length, 0);
  const crossDelivery = (await poll("cross-scope", { project: scope.project, team: scope.team })).messages[0]!;
  assert.equal(crossDelivery.id, cross.id);
  const crossReceipt = receipt("cross-scope", crossDelivery);
  bus.wakeReply({ ...crossReceipt, message: "authorized by current recipient binding" }); bus.wakeAck(crossReceipt);
  const ordinary = bus.send({ from: "sender", to: "cross-scope", kind: "ask", content: "ordinary cross-scope ask" });
  bus.setPaused("cross-scope", true);
  bus.reply({ from: "cross-scope", ask_id: ordinary.id, answer: "ordinary API remains unchanged" });
  bus.ack({ agent: "cross-scope", message_id: ordinary.id });

  // Simulate the actual pre-binding schema, preserving both pending and already-stored replies.
  register("legacy");
  const legacyEmpty = await claim("legacy"), legacyHandled = await claim("legacy");
  const legacyReply = bus.wakeReply({ ...legacyHandled, message: "legacy durable result" });
  db.exec(`DROP TRIGGER wake_binding_inserted; DROP TRIGGER wake_binding_changed; DROP TRIGGER wake_binding_deleted;
    ALTER TABLE wake_receipts DROP COLUMN binding_agent;
    ALTER TABLE wake_receipts DROP COLUMN binding_generation;
    DROP TABLE wake_agent_bindings;`);
  closeDb(); getDb();
  rejected(legacyEmpty); rejected(legacyHandled);
  const migrated = getDb().prepare("SELECT binding_agent,binding_generation,reply_id FROM wake_receipts WHERE message_id=?").get(legacyHandled.message_id);
  assert.deepEqual(migrated, { binding_agent: null, binding_generation: null, reply_id: legacyReply.id });
  const migratedGeneration = generation("legacy");
  closeDb(); getDb();
  assert.equal(generation("legacy"), migratedGeneration); rejected(legacyHandled);
  expire(legacyHandled.message_id);
  const recovered = (await poll("legacy")).messages[0]!;
  assert.equal(recovered.id, legacyHandled.message_id); assert.equal(recovered.wake_handled, true);
  bus.wakeAck(receipt("legacy", recovered));
  expire(legacyEmpty.message_id);
  const recoveredEmpty = (await poll("legacy")).messages[0]!;
  assert.equal(recoveredEmpty.id, legacyEmpty.message_id); assert.equal(recoveredEmpty.wake_handled, false);
  const recoveredReceipt = receipt("legacy", recoveredEmpty);
  bus.wakeReply({ ...recoveredReceipt, message: "handled after migration" }); bus.wakeAck(recoveredReceipt);
  console.log("PASS native wake receipt binding: retry/expiry, session/scope/pause/removal ABA, replacement, durable replay, legacy migration and ordinary cross-scope messaging");
} finally {
  closeDb();
  if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous;
  if (previousPoll === undefined) delete process.env.AGENT_BUS_POLL_MS; else process.env.AGENT_BUS_POLL_MS = previousPoll;
  rmSync(dir, { recursive: true, force: true });
}
