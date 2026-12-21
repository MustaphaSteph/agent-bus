/**
 * Install with db.exec(coordinationSchema) after agents has scope and removed_at.
 * Local UI: gate GET/POST with localGoalRequestAllowed before calling
 * await handleCoordination(req, res, url, writeToken). Query: project required,
 * team/area omitted or blank = exact NULL. POST body (full replacement):
 * {expected_version: number, coordinator: string|null, roles: Record<string,string[]>}.
 * Both return {version, coordinator, roles, history, writeToken}. History is the
 * last 20 {version, actor, at (epoch ms), coordinator, roles}, newest first.
 * Actor is human:local-ui for edits or system:membership for automatic revocation.
 * Errors: {error:{code,message}}, 400 INVALID_INPUT, 409 COORDINATION_CONFLICT
 * (reload before retrying), 405 METHOD_NOT_ALLOWED; unexpected errors propagate.
 *
 * Brief/discovery: readCoordination({project, team, area}) synchronously returns
 * {version, coordinator, roles} only, filtered to current exact members. Starts
 * at {version:0, coordinator:null, roles:{}}. Skip unscoped/wildcard briefs;
 * invalid scope throws CoordinationError (400). Never use labels as permissions.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { getDb } from "../db.js";

export class CoordinationError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function invalid(message: string): never {
  throw new CoordinationError(400, "INVALID_INPUT", message);
}

function scopeValue(value: unknown): string {
  if (value == null || (typeof value === "string" && !value.trim())) return "";
  if (typeof value !== "string" || !/^[a-zA-Z0-9_.-]{1,64}$/.test(value)) invalid("Expected an exact scope");
  return value;
}

// Leaving a scope revokes the old assignment permanently, even after rejoining.
// Empty SQL keys represent absent team/area only in this journal, not in agents.
const revoke = `
  INSERT INTO coordination_events(project, team, area, version, actor, at, coordinator, roles)
  SELECT project, team, area, version + 1, 'system:membership',
    CAST(unixepoch('subsec') * 1000 AS INTEGER), nullif(coordinator, OLD.name),
    json_patch(roles, json_object(OLD.name, NULL))
  FROM (
    SELECT * FROM coordination_events
    WHERE project = OLD.project AND team = coalesce(OLD.team, '') AND area = coalesce(OLD.area, '')
    ORDER BY version DESC LIMIT 1
  ) WHERE coordinator = OLD.name OR EXISTS (SELECT 1 FROM json_each(roles) WHERE key = OLD.name);
`;

export const coordinationSchema = `
  CREATE TABLE IF NOT EXISTS coordination_events (
    project TEXT NOT NULL, team TEXT NOT NULL, area TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    actor TEXT NOT NULL, at INTEGER NOT NULL, coordinator TEXT, roles TEXT NOT NULL,
    PRIMARY KEY (project, team, area, version)
  );
  CREATE TRIGGER IF NOT EXISTS coordination_leave
    AFTER UPDATE OF name, project, team, area, removed_at ON agents
    WHEN OLD.removed_at IS NULL AND (NEW.removed_at IS NOT NULL OR NEW.name IS NOT OLD.name
      OR NEW.project IS NOT OLD.project OR NEW.team IS NOT OLD.team OR NEW.area IS NOT OLD.area)
    BEGIN ${revoke} END;
  CREATE TRIGGER IF NOT EXISTS coordination_delete AFTER DELETE ON agents
    WHEN OLD.removed_at IS NULL BEGIN ${revoke} END;
`;

type Scope = { project?: unknown; team?: unknown; area?: unknown };
type Roles = Record<string, string[]>;
type Snapshot = { version: number; coordinator: string | null; roles: Roles };
type EventRow = { version: number; actor: string; at: number; coordinator: string | null; roles: string };

const eventsSql = `SELECT version, actor, at, coordinator, roles FROM coordination_events
  WHERE project = ? AND team = ? AND area = ? ORDER BY version DESC LIMIT ?`;
const membersSql = `SELECT name FROM agents WHERE project = ? AND team IS ? AND area IS ?
  AND removed_at IS NULL AND name IN (SELECT value FROM json_each(?))`;

function scopeKeys(scope: Scope): [string, string, string] {
  const project = scopeValue(scope.project);
  if (!project) invalid("Project is required");
  return [project, scopeValue(scope.team), scopeValue(scope.area)];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function peer(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_.-]{1,64}$/.test(value)) invalid("Invalid peer name");
  return value;
}

function replacement(body: unknown) {
  const fields = ["coordinator", "roles", "expected_version"];
  if (!isObject(body) || Object.keys(body).length !== fields.length || !fields.every(k => Object.hasOwn(body, k)))
    invalid("Expected coordinator, roles and expected_version");
  const { expected_version: version, roles } = body;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0)
    invalid("Expected a non-negative integer version");
  const coordinator = body.coordinator === null ? null : peer(body.coordinator);
  if (!isObject(roles) || Object.keys(roles).length > 256) invalid("Expected roles for up to 256 peers");
  const entries = Object.entries(roles).map(([name, labels]) => {
    if (!Array.isArray(labels) || labels.length > 32) invalid("Expected up to 32 roles per peer");
    const clean = labels.map(label => {
      if (typeof label !== "string" || !label.trim() || label.length > 128 || /[\x00-\x1f\x7f]/.test(label))
        invalid("Roles must be nonblank single-line strings up to 128 characters");
      return label.trim();
    });
    return [peer(name), [...new Set(clean)]] as const;
  });
  // Check even empty assignments, but never persist empty role lists.
  const names = new Set(entries.map(([name]) => name));
  if (coordinator !== null) names.add(coordinator);
  const encoded = JSON.stringify(Object.fromEntries(entries.filter(([, labels]) => labels.length)));
  if (new TextEncoder().encode(encoded).length > 65536) invalid("Roles exceed 64 KiB");
  return { version, coordinator, names, encoded };
}

function projectEvents(rows: EventRow[], members: Set<string>) {
  const history = rows.map(row => ({ ...row, roles: JSON.parse(row.roles) as Roles }));
  const current = history[0];
  const snapshot: Snapshot = {
    version: current?.version ?? 0,
    coordinator: current?.coordinator && members.has(current.coordinator) ? current.coordinator : null,
    roles: Object.fromEntries(Object.entries(current?.roles ?? {}).filter(([name]) => members.has(name))),
  };
  return { snapshot, history };
}

function assigned(row: EventRow | undefined) {
  if (!row) return [];
  const names = Object.keys(JSON.parse(row.roles));
  if (row.coordinator) names.push(row.coordinator);
  return names;
}

function members([project, team, area]: string[], names: string[]) {
  const rows = getDb().prepare(membersSql).all(project, team || null, area || null, JSON.stringify(names)) as { name: string }[];
  return new Set(rows.map(row => row.name));
}

function load(keys: string[], limit: number) {
  const rows = getDb().prepare(eventsSql).all(...keys, limit) as EventRow[];
  return projectEvents(rows, members(keys, assigned(rows[0])));
}

export function readCoordination(scope: Scope): Snapshot {
  const keys = scopeKeys(scope);
  return getDb().transaction(() => load(keys, 1).snapshot)();
}

function manage(scope: Scope, body?: unknown, rosterCurrent?: () => boolean) {
  const keys = scopeKeys(scope);
  const change = body === undefined ? null : replacement(body);
  const db = getDb();
  const transaction = db.transaction(() => {
    if (rosterCurrent && !rosterCurrent())
      throw new CoordinationError(409, "COORDINATION_CONFLICT", "Roster changed. Reopen Team roles.");
    if (change) {
      const { version, coordinator, names, encoded } = change;
      const latest = db.prepare(eventsSql).get(...keys, 1) as EventRow | undefined;
      if ((latest?.version ?? 0) !== version)
        throw new CoordinationError(409, "COORDINATION_CONFLICT", "Coordination changed. Reload before saving.");
      if (members(keys, [...names]).size !== names.size) invalid("All peers must belong to this exact scope");
      db.prepare(`INSERT INTO coordination_events(project, team, area, version, actor, at, coordinator, roles)
        VALUES (?, ?, ?, ?, 'human:local-ui', ?, ?, ?)`).run(...keys, version + 1, Date.now(), coordinator, encoded);
    }
    const { snapshot, history } = load(keys, 20);
    return { ...snapshot, history };
  });
  return change ? transaction.immediate() : transaction();
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 65536) invalid("Request exceeds 64 KiB");
    chunks.push(bytes);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    invalid("Expected a JSON object");
  }
}

export async function handleCoordination(req: IncomingMessage, res: ServerResponse, url: URL, writeToken: string,
  rosterCurrent?: () => boolean): Promise<void> {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      throw new CoordinationError(405, "METHOD_NOT_ALLOWED", "Expected GET or POST");
    }
    const scope: Scope = {};
    for (const [key, value] of url.searchParams) {
      if (key !== "project" && key !== "team" && key !== "area") invalid("Unknown scope field");
      if (Object.hasOwn(scope, key)) invalid("Ambiguous scope");
      scope[key] = value;
    }
    const result = manage(scope, req.method === "POST" ? await readBody(req) : undefined, rosterCurrent);
    res.end(JSON.stringify({ ...result, writeToken }));
  } catch (error) {
    if (!(error instanceof CoordinationError)) throw error;
    res.statusCode = error.status;
    res.end(JSON.stringify({ error: { code: error.code, message: error.message } }));
  }
}
