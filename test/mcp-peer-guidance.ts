import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_SERVER_INSTRUCTIONS as instructions, resultGuidance, workflowForTool } from "../src/mcp/workflow-guidance.js";

assert.match(instructions, /peers.*coordinator is optional/i);
assert.match(instructions, /list_tasks.*get_task.*record_task_event.*create_task/);
assert.match(instructions, /do not wake models/);
assert.match(workflowForTool("assign_task")!.next, /acknowledge_task, not claim_task/);
assert.match(workflowForTool("update_task")!.next, /task_result.*submit_review.*completed/);
assert.match(workflowForTool("knowledge_write")!.next, /approved_plan_get/);
for (const path of ["skills/agent-bus/SKILL.md", "llms.txt", "docs/mcp-workflow.md"]) {
  const guide = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  assert.match(guide, /coordinator is optional/i);
  assert.doesNotMatch(guide, /wakes you|you are not a worker|this session is the \*\*coordinator/i);
  for (const term of ["pending_assignee", "acknowledge_task", "claim_task", "record_task_event", "approved_plan_get"]) {
    assert(guide.includes(term), path + " missing " + term);
  }
}

const dir = mkdtempSync(join(tmpdir(), "agent-bus-peer-guidance-"));
process.env.AGENT_BUS_DIR = dir;
const bus = await import("../src/bus.js");
const { closeDb } = await import("../src/db.js");
const scope = { project: "fixture", team: "peers" };
const title = "UNTRUSTED_TASK_TITLE";
function hint(name: string, result: unknown, input: object = {}) {
  const text = resultGuidance(name, input, result)[0]!.text;
  assert(!text.includes(title));
  return text;
}
try {
  for (const name of ["one", "two"]) bus.register({ ...scope, name });
  const task = bus.createTask({ ...scope, requested_by: "one", title, state: "backlog" });
  assert.match(hint("create_task", task), /promote.*open/);
  const owner = { agent: "one", task_id: task.id };
  const peer = { agent: "two", task_id: task.id };
  bus.updateTask({ ...owner, state: "open" });
  const assigned = bus.assignTask({ task_id: task.id, to_agent: "two" });
  assert.match(hint("assign_task", assigned), /acknowledge_task, not claim_task/);
  assert.throws(() => bus.claimTask(peer), /claimed/);
  const declined = bus.acknowledgeTask({ ...peer, response: "declined" });
  assert.equal(declined.state, "open");
  assert.deepEqual(resultGuidance("acknowledge_task", { response: "declined" }, declined), []);
  assert.match(hint("claim_task", bus.claimTask(owner)), /working/);

  const delegated = bus.delegate({ ...scope, title, from: "one", to_agent: "two" });
  assert.match(hint("delegate", delegated), /acknowledge_task, not claim_task/);
  const pending = bus.delegate({ ...scope, title, from: "one", to_agent: "later", allow_pending_agent: true });
  assert.match(hint("delegate", pending), /register.*claim_task and acknowledge_task/);
  bus.register({ ...scope, name: "later" });
  const pickup = { agent: "later", task_id: pending.task.id };
  assert.match(hint("claim_task", bus.claimTask(pickup)), /acknowledge_task/);
  const accepted = bus.acknowledgeTask({ ...pickup, response: "claimed" });
  assert.match(hint("acknowledge_task", accepted, { response: "claimed" }), /working/);
  console.log("PASS Local peer guidance: backlog, assignment, decline, direct pickup and pending delegation");
} finally {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
}
