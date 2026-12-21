type Task = {
  id: number;
  state: string;
  owner: string | null;
  blocker: string | null;
  required_capability?: string | null;
};

type Agent = {
  name: string;
  status: string;
  capabilities: string[];
  last_seen: number;
  paused: boolean;
};

type Route = { task_id: number; agent: string; reason: string };

const STALE_MS = 5 * 60_000;
const MAX_LOAD = 2;

export type TaskAttention = {
  task_id:number; kind:"stalled"|"conflict"|"blocked"; reason:string;
  owner:string|null; agent:string|null; updated_at:number; question_id:number|null;
};

export function stalled(updated:number, lastSeen:number, now:number) {
  return Math.max(updated,lastSeen) <= now - 30 * 60_000;
}

// Recovery is stricter than routing: never add work to an occupied agent.
export function replacement(agents:(Agent & {area:string|null})[], busy:Set<string>,
  area:string|null, capability:string|null, owner:string, now:number) {
  return agents.filter(a=>a.name!==owner && a.area===area && !a.paused && a.status==="idle" &&
    !busy.has(a.name) && now>=a.last_seen && now-a.last_seen<STALE_MS &&
    (capability===null || a.capabilities.includes(capability)))
    .sort((a,b)=>b.last_seen-a.last_seen || a.name.localeCompare(b.name))[0]?.name ?? null;
}

// Callers supply an already scoped snapshot, including owned work and reservations.
export function recommendRoutes(tasks: Task[], agents: Agent[], now: number): Route[] {
  const loads = new Map<string, number>();
  const blocked = new Set<string>();
  for (const task of tasks) {
    if (task.owner === null || !["open", "claimed", "working", "blocked"].includes(task.state)) continue;
    if (task.state === "blocked" || task.blocker !== null) blocked.add(task.owner);
    loads.set(task.owner, (loads.get(task.owner) ?? 0) + 1);
  }

  const available = agents.filter(agent => {
    const age = now - agent.last_seen;
    return !agent.paused && !blocked.has(agent.name) && age >= 0 && age < STALE_MS &&
      (agent.status === "idle" || agent.status === "working");
  }).sort((a, b) => b.last_seen - a.last_seen || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const agent of available) {
    // A working agent may have work outside the supplied task list.
    if (agent.status === "working" && !loads.has(agent.name)) loads.set(agent.name, 1);
  }

  const ready = tasks.filter(task => task.state === "open" && task.owner === null && task.blocker === null)
    .sort((a, b) => Number(a.required_capability == null) - Number(b.required_capability == null) || a.id - b.id);
  const routes: Route[] = [];
  for (const task of ready) {
    const capability = task.required_capability;
    let best: Agent | undefined;
    let lowest = MAX_LOAD;
    for (const agent of available) {
      const load = loads.get(agent.name) ?? 0;
      if (load >= lowest || (capability != null && !agent.capabilities.includes(capability))) continue;
      best = agent;
      lowest = load;
      if (lowest === 0) break;
    }
    if (!best) continue;
    loads.set(best.name, lowest + 1);
    const match = capability == null ? "Available" : `Matches ${capability}`;
    routes.push({ task_id: task.id, agent: best.name, reason: `${match}; load ${lowest}/${MAX_LOAD} before assignment.` });
  }
  return routes;
}

// This checks the autonomy ceiling only. Operator authorization is independent.
export function canAct(level: number, action: string): boolean {
  if (!Number.isInteger(level) || level < 0 || level > 5) return false;
  switch (action) {
    case "policy":
    case "decide":
    case "overview":
    case "gate":
    case "receipt": return true;
    case "signal":
    case "escalate":
    case "promote": return level >= 1;
    case "recover":
    case "route": return level >= 2;
    case "verify": return level >= 3;
    case "deliver": return level >= 4;
    case "merge": return level >= 5;
    default: return false;
  }
}

type Check = { recipe: string; revision: string; passed: boolean };
type GateInput = {
  level: number;
  revision: string;
  reviewed: boolean;
  files: string[];
  checks: Check[];
  required: string[];
  head: string;
  approved: boolean;
};

function lowRiskDoc(path: string): boolean {
  if (path === "README.md") return true;
  // Match raw repository paths, never normalized or decoded variants.
  return typeof path === "string" && /^docs\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md$/.test(path) &&
    !/\/(?:agents|claude|gemini|skill)\.md$/i.test(path);
}

function validRecipe(recipe: string): boolean {
  return typeof recipe === "string" && recipe.length > 0 && recipe.trim() === recipe;
}

// The adapter supplies the live head, complete diff and trusted checks oldest first.
// Never fall back to an older pass after a failed or differently pinned rerun.
export function evaluateGate(input: GateInput): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!canAct(input.level, "merge")) reasons.push("Merge requires autonomy level 5.");
  if (input.approved !== true) reasons.push("Explicit operator approval required.");
  if (input.reviewed !== true) reasons.push("Review required.");
  if (typeof input.revision !== "string" || !input.revision || /\s/.test(input.revision) || input.revision !== input.head)
    reasons.push("Revision must match the current head exactly.");
  if (!Array.isArray(input.files) || !input.files.length || !Array.from(input.files).every(lowRiskDoc))
    reasons.push("Only low-risk documentation changes are allowed.");

  const latest = new Map<string, Check>();
  if (Array.isArray(input.checks)) {
    for (const check of input.checks) {
      if (!check || !validRecipe(check.recipe)) {
        reasons.push("Cannot identify the recipe for a check.");
        break;
      }
      latest.set(check.recipe, check);
    }
  }
  if (!Array.isArray(input.required) || !input.required.length) {
    reasons.push("At least one required recipe must be configured.");
  } else {
    for (const recipe of new Set(input.required)) {
      if (!validRecipe(recipe)) {
        reasons.push("Invalid required recipe.");
        continue;
      }
      const check = latest.get(recipe);
      if (check?.passed !== true || check.revision !== input.head)
        reasons.push(`Missing passing check on the current head: ${recipe}.`);
    }
  }
  return { allowed: reasons.length === 0, reasons };
}
