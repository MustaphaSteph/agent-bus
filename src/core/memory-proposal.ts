import { isWorkFilePath } from "./message-work.js";

export interface MemoryProposal {
  kind: "fact" | "outcome" | "procedure";
  summary: string;
  evidence_event_ids: number[];
  successful_approach?: string;
  failed_approach?: string;
  file_path?: string;
  commit?: string;
}

const fields = new Set(["kind", "summary", "evidence_event_ids", "successful_approach", "failed_approach", "file_path", "commit"]);
const invalid = (field: string): never => { throw new Error("Invalid memory proposal: " + field + "."); };

// Reject common credentials rather than copying them into a second durable record.
// This is not a general secret scanner; unfamiliar values still require review.
const credential = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:bearer|basic)\s+[A-Za-z0-9+/_.~=-]{8,}|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-)[A-Za-z0-9_-]{12,}|\bAKIA[A-Z0-9]{16}\b|(?:https?|ssh):\/\/[^\s/]+@|(?:\b(?:password|(?:api|private|access|secret)[_-]?key|(?:access|refresh|claim|lease|receiver)[_-]?token|authorization)\b["']?\s*[:=]\s*["']?[^\s"']{4,})/i;
const controls = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

function line(value: unknown, max: number, field: string): string {
  if (typeof value !== "string" || value.length > max || controls.test(value) || credential.test(value)) return invalid(field);
  const trimmed = value.trim();
  return trimmed || invalid(field);
}

export function parseMemoryProposal(value: unknown, sourceEventId: number): MemoryProposal {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Number.isSafeInteger(sourceEventId) || sourceEventId < 1)
    return invalid("object or source");
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !fields.has(key))) return invalid("unexpected field");
  if (v.kind !== "fact" && v.kind !== "outcome" && v.kind !== "procedure") return invalid("kind");
  const ids = v.evidence_event_ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 8 || ids.some(id => !Number.isSafeInteger(id) || id <= 0) ||
      !ids.includes(sourceEventId) || new Set(ids).size !== ids.length) return invalid("evidence_event_ids");
  const proposal: MemoryProposal = {kind:v.kind, summary:line(v.summary, 480, "summary"), evidence_event_ids:[...ids].sort((a,b) => a-b)};
  for (const key of ["successful_approach", "failed_approach"] as const)
    if (Object.hasOwn(v, key)) proposal[key] = line(v[key], 480, key);
  if (Object.hasOwn(v, "file_path")) {
    const path = line(v.file_path, 512, "file_path");
    if (path !== v.file_path || !isWorkFilePath(path)) return invalid("file_path");
    proposal.file_path = path;
  }
  if (Object.hasOwn(v, "commit")) {
    if (typeof v.commit !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(v.commit)) return invalid("commit");
    proposal.commit = v.commit.toLowerCase();
  }
  return proposal;
}
