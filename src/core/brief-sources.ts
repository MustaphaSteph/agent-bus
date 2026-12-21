import { getDb } from "../db.js";
import type { BriefInput, BriefSource } from "./brief-compiler.js";
import { exactDecisionSource } from "./thread-digest.js";

// Candidate bounds are independent of the compiler's ranking and output limits.
const PER_KIND = 64;
const credential = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:bearer|basic)\s+\S+|\b[a-z]+:\/\/[^\s/]+@|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i;
const token = /(?:gh[pousr]_|github_pat_|(?<![a-z0-9])sk-|xox[baprs]-|[sr]k_(?:live|test)_|glpat-)[a-z0-9_-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}/i;
const assignment = /(?:password|passwd|secret|token|(?:api|private|access|secret)[ _-]?key|authorization|cookie|signature)["']?\s*[:=]|--(?:password|token|secret|api-key)\s/i;
function sensitive(value: string): boolean {
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cf}]/u.test(value) ||
    credential.test(value) || token.test(value) || assignment.test(value);
}

type Statement = { id: number; area: string | null; body: string; at: number };

export function collectBriefSources({ project, team, repo_id }: BriefInput): BriefSource[] {
  if ([project, team, repo_id].some(s => s !== undefined &&
    (!s.trim() || s === "*" || s.length > 200 || sensitive(s)))) return [];
  const scope = { project, ...(team ? { team } : {}), ...(repo_id ? { repo_id } : {}) };
  const db = getDb();
  return db.transaction(() => {
    const sources: BriefSource[] = [];
    // Knowledge uses empty scope sentinels; the other tables use SQL NULL.
    // Check for newer revisions regardless of status, including archival.
    const knowledge = db.prepare<unknown[], {
      key: string; version: number; title: string; summary: string; at: number;
    }>(`SELECT k.key, k.version, k.title, k.summary, k.created_at AS at
      FROM knowledge_revisions k
      WHERE k.project=? AND k.team=? AND k.repo_id=? AND k.status='active'
        AND NOT EXISTS (SELECT 1 FROM knowledge_revisions n WHERE n.project=k.project
          AND n.team=k.team AND n.repo_id=k.repo_id AND n.key=k.key AND n.version>k.version)
        AND length(k.key)<=128 AND length(k.title)<=200 AND length(k.summary)<=2000
      ORDER BY k.id DESC LIMIT ?`).all(project, team ?? "", repo_id ?? "", PER_KIND);
    for (const { key, version, title, summary, at } of knowledge) {
      if ([key, title, summary].some(sensitive)) continue;
      sources.push({ kind: "knowledge", id: `${key}@${version}`, title, text: summary, at,
        lookup: { tool: "knowledge_get", input: { ...scope, key, version } } });
    }

    // Both statement types store a DecisionSource. Validate the embedded scope
    // and continued existence of message sources, never project their wording.
    const bindings = [project, team ?? null, repo_id ?? null, PER_KIND];
    const decisions = db.prepare<unknown[], Statement>(`SELECT d.id, d.area, d.decision AS body, d.updated_at AS at
      FROM decisions d WHERE d.project=? AND d.team IS ? AND d.repo_id IS ?
        AND NOT EXISTS (SELECT 1 FROM decisions n WHERE n.supersedes_id=d.id)
        AND length(CAST(d.decision AS BLOB))<=4096
        AND (d.source_json IS NULL OR length(CAST(d.source_json AS BLOB))<=131072)
        AND ${exactDecisionSource("d")}
      ORDER BY d.id DESC LIMIT ?`).all(...bindings);
    const questions = db.prepare<unknown[], Statement>(`SELECT d.id, d.area, d.question AS body, d.updated_at AS at
      FROM owner_questions d WHERE d.project=? AND d.team IS ? AND d.repo_id IS ? AND d.state='open'
        AND length(CAST(d.question AS BLOB))<=16000 AND length(CAST(d.source_json AS BLOB))<=131072
        AND d.scope_key=json_array(d.project,d.area,d.team,d.repo_id) AND ${exactDecisionSource("d")}
      ORDER BY d.id DESC LIMIT ?`).all(...bindings);
    for (const { id, area, body, at } of decisions) {
      if (sensitive(body) || (area && sensitive(area))) continue;
      sources.push({ kind: "decision", id: String(id), title: "Decision", text: body, at,
        lookup: { tool: "list_decisions", input: { ...scope, ...(area ? { area } : {}),
          id, exact_scope: true, status: "active", source_preview_chars: 0 } } });
    }
    for (const { id, area, body, at } of questions) {
      if (sensitive(body) || (area && sensitive(area))) continue;
      sources.push({ kind: "question", id: String(id), title: "Open question", text: body, at,
        lookup: { tool: "question_get", input: { ...scope, ...(area ? { area } : {}),
          question_id: id, source_preview_chars: 0 } } });
    }

    if (repo_id !== undefined) return sources;
    const tasks = db.prepare<unknown[], { id: number; title: string; state: string; at: number }>(`
      SELECT id, title, state, updated_at AS at FROM tasks
      WHERE project=? AND team IS ? AND state IN ('backlog','open','claimed','working','blocked')
        AND length(CAST(title AS BLOB))<=1024
      ORDER BY id DESC LIMIT ?`)
      .all(project, team ?? null, PER_KIND);
    for (const { id, title, state, at } of tasks) {
      if (sensitive(title)) continue;
      sources.push({ kind: "task", id: String(id), title, text: state, at,
        lookup: { tool: "get_task", input: { task_id: id } } });
    }

    const tests = db.prepare<unknown[], {
      id: number; task_id: number | null; status: string; summary: string | null; at: number;
    }>(`SELECT r.id, r.task_id, r.status, r.created_at AS at,
        CASE WHEN length(CAST(r.output_summary AS BLOB))<=2048 THEN r.output_summary END AS summary
      FROM test_results r WHERE r.project=? AND r.team IS ?
        AND (r.task_id IS NULL OR EXISTS (SELECT 1 FROM tasks t WHERE t.id=r.task_id
          AND t.project=r.project AND t.team IS r.team))
      ORDER BY r.id DESC LIMIT ?`).all(project, team ?? null, PER_KIND);
    for (const { id, task_id, status, summary, at } of tests) {
      if (summary && sensitive(summary)) continue;
      // list_test_results treats omitted team as all teams, not unscoped.
      const lookup = team ? { tool: "list_test_results", input: { ...scope, status,
        ...(task_id ? { task_id } : {}), limit: PER_KIND } } : {};
      sources.push({ kind: "test", id: String(id), title: task_id ? `Test report for task #${task_id}` : "Test report",
        text: [status, summary].filter(Boolean).join(": "), at, flags: ["reported"], lookup });
    }
    return sources;
  }).deferred();
}
