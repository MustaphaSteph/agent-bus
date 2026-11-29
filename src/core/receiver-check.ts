import { z } from "zod";

const name = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const literal = z.string().min(1).max(128).refine(value => value === value.trim() && value !== "*" &&
  !/[\p{Cc}\p{Cf}\u2028\u2029\uD800-\uDFFF]/u.test(value), "Expected a concrete exact scope");
const scope = { project: literal, team: literal.optional(), area: literal.optional() };
export const ReceiverCheckStart = z.object({
  ...scope, by_agent: name, agent: name,
  receiving_mode: z.enum(["claude-channel", "codex-listen"]),
  request_id: z.string().uuid().transform(value => value.toLowerCase()),
  allow_model_turn: z.literal(true), ttl_s: z.number().int().min(10).max(300).default(120),
}).strict();
export const ReceiverCheckGet = z.object({
  ...scope, check_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

// This attribution cannot pass the agent-name grammar and is never an MCP actor.
export const LOCAL_RECEIVER_OPERATOR = "operator:local-ui";
export const ReceiverCheckOperatorForm = z.object({ ...scope, agent:name }).strict();
export const ReceiverCheckOperatorStart = ReceiverCheckStart.omit({by_agent:true}).extend({
  target_generation:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

export interface ReceiverCheck {
  check_id: number; message_id: number; reply_id: number | null;
  by_agent: string; agent: string; project: string; team: string | null; area: string | null;
  requested_receiving_mode: "claude-channel" | "codex-listen";
  proof_kind: "native_reply_and_ack";
  started_at: number; expires_at: number; replied_at: number | null; acknowledged_at: number | null;
  state: "queued" | "replied" | "passed" | "failed" | "expired" | "stale";
  binding_current: boolean;
  reason: "binding_changed" | "reply_mismatch" | "proof_expired" | null;
}

export const receiverCheckDDL = `
  CREATE TABLE IF NOT EXISTS receiver_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id),
    reply_id INTEGER REFERENCES messages(id),
    by_agent TEXT NOT NULL, agent TEXT NOT NULL,
    project TEXT NOT NULL, team TEXT, area TEXT,
    requester_generation INTEGER NOT NULL, target_generation INTEGER NOT NULL,
    request_id TEXT NOT NULL, receiving_mode TEXT NOT NULL,
    ttl_s INTEGER NOT NULL, expected_hash TEXT NOT NULL,
    started_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    replied_at INTEGER, acknowledged_at INTEGER,
    reply_matched INTEGER CHECK(reply_matched IN (0,1)),
    UNIQUE(by_agent,requester_generation,request_id)
  );
  CREATE INDEX IF NOT EXISTS ix_receiver_check_outstanding
    ON receiver_checks(agent,target_generation,expires_at)
    WHERE acknowledged_at IS NULL AND (reply_matched IS NULL OR reply_matched=1);
`;
