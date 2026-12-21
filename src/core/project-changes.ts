type Value = string | number | null;
type Row = Record<string, Value>;
type Read = (sql: string, ...args: Value[]) => Row[];
type Scope = { project: string; team: string | null; repo_id: string | null };

// Resolve only the ledger page already selected by project_context. Never infer
// a historical actor from a current holder, reviewer or question state.
export function catchUpPacket(read: Read, scope: Scope, page: Row[], next: string | null,
  more: boolean, after?: number, budget = 12000) {
  const same = (alias: string, repo = true) =>
    `${alias}.id=e.ref AND ${alias}.project=e.project AND coalesce(${alias}.team,'')=e.team AND ` +
    (repo ? `coalesce(${alias}.repo_id,'')=e.repo_id` : "e.repo_id=''");
  // Only the latest task transition can carry current (not historical) task paths.
  const rows = page.length ? read(`WITH sources AS (SELECT e.seq,
      coalesce(t.requested_by,a.by_agent,r.by_agent,m.by_agent,d.by_agent,k.by_agent,
        g.by_agent,b.by_agent,CASE WHEN e.category='question' THEN q.requested_by END,
        json_extract(p.approval_json,'$.approved_by.actor')) actor,
      k.key,k.version,k.status,k.kind,substr(k.title,1,100) knowledge_title,
      coalesce(d.area,q.area) area,b.revision,g.clone_id,g.worktree_id,
      CASE WHEN k.kind='file' THEN substr(k.summary,1,140)
        WHEN b.id IS NOT NULL THEN substr(b.summary,1,140) END reason,
      coalesce(json_array_length(k.evidence),0) citations,
      g.observed_at,json_extract(g.observation,'$.coverage.files_truncated') incomplete,
      coalesce(b.revision,r.git_ref,json_extract(g.observation,'$.head')) sha,
      b.observation_id,b.milestone,b.outcome,r.status test_status,
      current_task.updated_at task_at,
      coalesce(k.paths,json_extract(g.observation,'$.changed_paths'),
        CASE WHEN json_valid(current_task.changed_files) THEN current_task.changed_files END) file_list
    FROM json_each(?) ids CROSS JOIN project_pulse e ON e.seq=ids.value
    LEFT JOIN tasks t ON e.category='task' AND ${same("t", false)}
    LEFT JOIN tasks current_task ON e.category IN ('task','task_change') AND ${same("current_task", false)}
      AND NOT EXISTS (SELECT 1 FROM project_pulse newer WHERE newer.project=e.project AND newer.team=e.team
        AND newer.task_id=e.ref AND newer.category='task_change' AND newer.seq>e.seq)
    LEFT JOIN task_events a ON e.category='activity' AND ${same("a", false)}
    LEFT JOIN test_results r ON e.category='test' AND ${same("r", false)}
    LEFT JOIN memories m ON e.category='memory' AND ${same("m", false)}
    LEFT JOIN decisions d ON e.category='decision' AND ${same("d")}
    LEFT JOIN owner_questions q ON e.category IN ('question','answer') AND ${same("q")}
    LEFT JOIN knowledge_revisions k ON e.category='knowledge' AND ${same("k")}
    LEFT JOIN git_observations g ON e.category='git' AND ${same("g")}
    LEFT JOIN git_delivery_reports b ON e.category='delivery' AND ${same("b")}
    LEFT JOIN approved_plan_revisions p ON e.category='approval' AND ${same("p")}
    WHERE e.project=? AND e.team=?
      AND (? IS NULL OR e.repo_id=?))
    SELECT seq,actor,key,version,status,kind,knowledge_title,area,revision,clone_id,worktree_id,
      reason,citations,observed_at,incomplete,sha,observation_id,milestone,outcome,test_status,task_at,
      json_array_length(file_list) path_count,
      (SELECT json_group_array(value) FROM (SELECT value FROM json_each(file_list)
        WHERE type='text' AND length(value) BETWEEN 1 AND 160 LIMIT 3)) paths
    FROM sources`,
    JSON.stringify(page.map(event => event.seq)), scope.project, scope.team ?? "", scope.repo_id, scope.repo_id) : [];
  const sources = new Map(rows.map(row => [row.seq, row]));
  const candidates = page.map(event => {
    const row = sources.get(event.seq);
    const planned = event.category === "task" || row?.kind === "plan" || row?.status === "proposed";
    const signal = row?.status === "archived" ? "archived" : planned ? "planned" :
      event.category === "approval" ? "approval_record" :
      event.category === "test" ? "test_report" :
      event.category === "delivery" ? "delivery_report" : "reported";
    const actor = typeof row?.actor === "string" && row.actor.length <= 128 ? row.actor : null;
    return {
      seq: event.seq, category: event.category, ref: event.ref, task_id: event.task_id,
      at: event.at, repo_id: event.repo_id,
      change: typeof event.change === "string" && event.change.length > 100 ? "[omitted]" : event.change,
      // A linked legacy task is not a repository-scoped title source.
      title: event.category === "knowledge" ? row?.knowledge_title ?? null : event.repo_id ? null : event.title,
      actor, signal, verified: false,
      ...(row?.status ? { status: row.status } : {}),
      ...(row ? evidence(row) : {}),
      drill_down: row ? drillDown(event, row) : null,
    };
  });
  // Recent pages and cursor replay have opposite order. Keep existing live
  // task/question guidance ahead of historical event hints.
  const events: typeof candidates = [];
  let used = 2, required: number | undefined;
  for (const candidate of candidates) {
    const size = used + (events.length ? 1 : 0) + JSON.stringify(candidate).length;
    if (size > budget) {
      if (!events.length) required = size;
      break;
    }
    used = size;
    events.push(candidate);
  }
  const latest = after === undefined ? events[0] : events.at(-1);
  const tool = latest?.drill_down?.tool ?? "project_context";
  const truncated = events.length < candidates.length;
  return { events, next_cursor: Number(latest?.seq ?? after ?? 0),
    has_more: after !== undefined && (more || truncated),
    event_budget: { budget_chars: budget, used_chars: used, truncated, required_chars: required },
    next: required ? `Retry with budget_chars >= ${required} before advancing.` : next ?? (latest ?
      `Check ${latest.category} #${latest.ref} via ${tool}; verify current scope and evidence before acting.` :
      "No recent changes in this scope.") };
}

function evidence(row: Row) {
  const paths = (JSON.parse(String(row.paths)) as string[]).filter(path =>
    !/^(?:[a-z]:|~)|[\\\x00-\x1f]/i.test(path) && !path.split("/").some(p => !p || p === "." || p === ".."));
  const count = Number(row.path_count);
  return {
    ...(count || row.incomplete ? { files: {
      source: row.task_at != null ? "current_task_claim" : row.observed_at != null ? "git_snapshot" : "knowledge_reference",
      paths, count, truncated: !!row.incomplete || paths.length < count,
      ...(row.task_at != null ? { as_of: row.task_at } : {}),
    } } : {}),
    ...(row.observed_at != null ? { observed_at: row.observed_at } : {}),
    ...(row.reason ? { reason_preview: row.reason } : {}),
    ...(row.citations ? { citation_count: row.citations } : {}),
    ...(typeof row.sha === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(row.sha) ? { revision: row.sha } : {}),
    ...(row.test_status ? { reported_test: row.test_status } : {}),
    ...(row.milestone ? { reported_delivery: { milestone: row.milestone, outcome: row.outcome,
      observation_id: row.observation_id } } : {}),
  };
}

// Scoped tools inherit project/team and the event's nonempty repo_id. Keep
// identifiers intact: a shortened key or SHA can resolve to the wrong source.
function drillDown(event: Row, row: Row) {
  if (typeof row.area === "string" && row.area.length > 200) return null;
  const area = row.area ? { area: row.area } : {};
  switch (event.category) {
    case "knowledge": return row.key ? { tool: "knowledge_get", key: row.key, version: row.version } : null;
    case "decision": return { tool: "list_decisions", ...area, id: event.ref, exact_scope: true, status: "all" };
    case "answer":
    case "question": return { tool: "question_get", ...area, question_id: event.ref };
    case "approval": return { tool: "approved_plan_get" };
    case "git": return row.clone_id ? { tool: "git_overview", clone_id: row.clone_id, worktree_id: row.worktree_id } : null;
    case "delivery": return row.revision ? { tool: "git_delivery", revision: row.revision, history: true } : null;
    case "memory": return { tool: "project_context" };
    default: return event.task_id ? { tool: "task_result", task_id: event.task_id } : null;
  }
}
