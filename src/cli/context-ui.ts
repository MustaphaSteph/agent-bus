import * as bus from "../bus.js";
import { workspaceIcons as icons } from "./workspace-ui.js";
import { compareKnowledgeRevisions } from "../core/knowledge-compare.js";
import { ReadEditReservations } from "../core/edit-reservations.js";
import {
  KNOWLEDGE_KINDS, KNOWLEDGE_STATUSES, getKnowledgeSchema, gitOverviewSchema,
  knowledgeChangesSchema, parseProjectInput, projectContextSchema, searchKnowledgeSchema,
  matchesCheckRun, type GitProviderObservation, type GitOverviewResult, type GitSnapshot, type Knowledge, type KnowledgePreview,
  type KnowledgeSearchResult, type ProjectContextResult,
} from "../core/project-context.js";
import { BusError } from "../util/errors.js";
import { GOAL_STATUS_PREFIX, LOCAL_GOAL_OPERATOR, getGoalStatusSchema, type GoalStatusResult, type GoalStatusData } from "../core/goal-status.js";
import { randomUUID } from "node:crypto";
import { assessmentSummaryHtml, knowledgeAssessmentPanel, assessmentReadPage, assessmentChangesPage, assessmentClientScript } from "./knowledge-assessment-ui.js";
import { gitAttentionPage, gitAttentionTaskPage, gitAttentionReservationPage, gitAttentionClientScript } from "./git-attention-ui.js";

export function escapeContext(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]!);
}
const e = escapeContext;
const empty = (message: string) => `<p class="ctx-empty">${e(message)}</p>`;
const field = (label: string, value: unknown) => `<dt>${e(label)}</dt><dd>${e(value ?? "Unknown")}</dd>`;
const date = (value: number) => new Date(value).toISOString();
const note = (message: string) => `<p class="ctx-note">${e(message)}</p>`;

function contextScope(params: URLSearchParams) {
  for (const key of ["project", "team", "area", "repo_id"]) {
    if (params.getAll(key).length > 1) throw new BusError("INVALID_INPUT", `Repeated ${key} filter`);
  }
  const project = params.get("project") ?? "", team = params.get("team");
  if (!project.trim() || project === "*" || project === "__null__" || team === "*" || team === "__null__")
    throw new BusError("INVALID_INPUT", "Choose a project and one team, or leave Team blank for unteamed records.");
  return { project, ...(team ? { team } : {}) };
}

function recordTime(timestamp: number, label = "") {
  const iso = date(timestamp);
  return `<time datetime="${iso}" title="${iso}">${label}${iso.slice(0, 16).replace("T", " ")} UTC</time>`;
}

function recordState(state: string) {
  return `<span class="ctx-state" data-state="${e(state)}">${e(state)}</span>`;
}

export function renderDecisions(rows: bus.Decision[], detail = false): string {
  if (!rows.length) return empty(detail ? "No decisions found for this ID in the selected scope." : "No decisions match. Check the team and area, or include all history.");
  return [...rows].reverse().map(row => {
    const source = row.source;
    const verification = { agent_reported: "Agent report", unverified_external_quote: "External quote (unverified)", stored_message: "Stored message", legacy_unattributed: "Legacy record (unattributed)", local_operator_reported: "Local operator (not authenticated identity)" }[source.verification];
    let reference = e(source.reference);
    try { const url = new URL(source.reference ?? ""); if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) reference = `<a class="ctx-link" href="${e(url.href)}" target="_blank" rel="noopener noreferrer">${e(source.reference)}</a>`; } catch { /* Non-URL references remain text. */ }
    return `<article class="ctx-entry ctx-record ctx-decision">
      <div class="ctx-row ctx-meta"><div class="ctx-facts">${recordState(row.status)}<span>Decision #${row.id}</span>
        <span>${row.implemented ? "Implementation reported" : "Not marked implemented"}</span></div>${recordTime(row.created_at)}</div>
      <h3>${detail ? e(row.decision) : `<button type="button" class="ctx-link" data-decision-id="${row.id}">${e(row.decision)}</button>`}</h3>
      ${row.rationale ? `<p class="ctx-summary"><strong>Why:</strong> ${e(row.rationale)}</p>` : note("No rationale recorded.")}
      ${detail ? "" : `<div class="ctx-facts ctx-meta">
        <span>${icons["user-round"]}${e(row.by_agent)}</span><span>${e(verification)}</span>
        <span>${e(row.repo_id ?? "Project-level")}</span>
        ${row.task_id ? `<span>${icons["list-checks"]}Task #${row.task_id}</span>` : ""}
        ${row.goal_id ? `<span>Goal: ${e(row.goal_id)}</span>` : ""}
      </div><details><summary>Source and links</summary>`}
      <dl class="ctx-fields">${field("Recorded by", row.by_agent)}${field("Recorded", date(row.created_at))}${field("Source", verification)}${field("Attributed author", source.author)}${field("Source time", source.occurred_at === null ? "Unknown" : date(source.occurred_at))}
      ${field("Project / area / team", [row.project, row.area, row.team].map(v => v ?? "Unscoped").join(" / "))}${field("Repository", row.repo_id ?? "Project-level")}${field("Task / goal", [row.task_id ?? "None", row.goal_id ?? "None"].join(" / "))}</dl>
      ${source.text ? `<h3>Source wording${source.text_truncated ? ` / ${source.text.length} of ${source.text_chars} characters` : ""}</h3><blockquote class="ctx-content">${e(source.text)}</blockquote>` : ""}
      ${reference ? `<p class="ctx-meta">Reference: ${reference}</p>` : ""}
      ${source.overrides_recorder ? note(`Explicit Local operator override of ${source.overrides_recorder}.`) : ""}
      ${note("Source attribution is not authenticated human approval.")}
      ${detail ? "" : "</details>"}
      <div class="ctx-actions">${row.supersedes_id ? `<button type="button" class="ctx-link" data-decision-id="${row.supersedes_id}">Supersedes #${row.supersedes_id}</button>` : ""}${row.superseded_by ? `<button type="button" class="ctx-link" data-decision-id="${row.superseded_by}">Replaced by #${row.superseded_by}</button>` : ""}</div></article>`;
  }).join("");
}

function questionLinks(row: Pick<ReturnType<typeof bus.getQuestion>["question"], "task_id" | "blocking_task_ids" | "goal_id">, preview = false): string {
  return (preview && !row.task_id ? "" : field("Informational task", row.task_id == null ? "None" : `#${row.task_id}`)) +
    (preview && !row.blocking_task_ids?.length ? "" : field("Tasks requiring an answer", row.blocking_task_ids?.map(id => `#${id}`).join(", ") || "None")) +
    (preview && !row.goal_id ? "" : field("Goal", row.goal_id ?? "None"));
}

export function renderQuestions(result: ReturnType<typeof bus.listQuestions>): string {
  return (result.items.length ? result.items.map(row => `<article class="ctx-entry ctx-record ctx-question">
    <div class="ctx-row ctx-meta"><div class="ctx-facts">${recordState(row.state)}<span>Question #${row.id} / v${row.version}</span>
      ${row.state === "answered" && !row.answer_current ? '<span class="ctx-warning">historical answer only</span>' : ""}
      ${row.answer_current && row.decision_id ? `<span>Answer: decision #${row.decision_id}</span>` : ""}
    </div>${recordTime(row.updated_at, "Updated ")}</div>
    <h3><button type="button" class="ctx-link" data-question-id="${row.id}">${e(row.question)}${row.question_truncated ? "..." : ""}</button></h3>
    <div class="ctx-row"><div class="ctx-meta ctx-facts">
      <span>${row.state === "open" ? icons.clock + "Waiting on" : "Decision maker"} <strong>${e(row.decision_maker)}</strong></span>
      <span>Requested by ${e(row.requested_by)}</span></div>
      ${row.state === "open" ? `<button type="button" class="ctx-link ctx-answer" data-question-action="answer" data-question-target="${row.id}">Answer${icons["arrow-right"]}</button>` : ""}
    </div>
    ${row.task_id || row.goal_id || row.blocking_task_ids?.length ? `<dl class="ctx-task-links">${questionLinks(row, true)}</dl>` : ""}
    </article>`).join("") : empty("No owner questions match this scope and search.") + note("Check the area and repository, or include all history.")) +
    (result.has_more ? `<button class="ctx-link" data-context-cursor="${result.next_cursor}">Older questions</button>` : "");
}
export function renderQuestionDetail(result: ReturnType<typeof bus.getQuestion>, readOnly = false): string {
  const row = result.question;
  return `<article class="ctx-detail"><div class="ctx-meta ctx-facts">${recordState(row.state)}<span>Question #${row.id} / v${row.version}</span>${recordTime(row.updated_at, "Updated ")}</div><h2>${e(row.question)}</h2>
    ${row.reason ? `<p class="ctx-summary"><strong>Reason:</strong> ${e(row.reason)}</p>` : ""}
    ${readOnly ? "" : `<div class="ctx-actions">${row.state === "open" ? `<button type="button" data-question-action="answer" data-question-target="${row.id}">Answer question</button>` : `<button type="button" data-question-action="reopen" data-question-target="${row.id}">Reopen question</button>`}
      ${row.state !== "cancelled" ? `<button type="button" data-question-action="cancel" data-question-target="${row.id}">Cancel question</button>` : ""}</div>`}
    ${result.warnings.map(warning => `<p class="ctx-warning">${e(warning)}</p>`).join("")}
    <dl class="ctx-fields ctx-question-fields">${field(row.state === "open" ? "Waiting on" : "Decision maker", row.decision_maker)}${field("Requested by", row.requested_by)}${field("Followers", result.follower_count)}${field("Question key", row.key)}${questionLinks(row)}</dl>
    ${row.source.text ? `<h3>Original source wording</h3><blockquote class="ctx-content">${e(row.source.text)}</blockquote>${note(row.source.verification)}` : ""}
    <h3>${result.answer_current ? "Recorded answer" : result.answer ? "Previous answer / not current" : "Answer"}</h3>
    ${result.answer ? renderDecisions([result.answer], true) : empty("No answer recorded.")}
    <h3>Question history</h3><ol class="ctx-history">${result.events.map(event => `<li><strong>${e(event.kind)}</strong> / v${e(event.version)} / ${e(event.by_agent === LOCAL_GOAL_OPERATOR ? "Local operator" : event.by_agent)}${event.operator_override ? " / explicit override" : ""} ${recordTime(Number(event.created_at))}
      ${event.reason ? `<p>${e(event.reason)}</p>` : ""}${event.linked_question ? `<p>${e(event.linked_question)}</p>` : ""}${event.linked_source?.text ? `<blockquote class="ctx-content">${e(event.linked_source.text)}</blockquote>` : ""}</li>`).join("")}</ol>
    ${result.has_more_events ? `<button class="ctx-link" data-question-id="${row.id}" data-question-events="${result.next_event_cursor}">Older events</button>` : ""}
    ${note("Question state and source attribution do not grant release permission.")}</article>`;
}

export function localQuestionForm(url: URL) {
  const params = url.searchParams, action = params.get("action") || "open";
  if (!["open", "answer", "cancel", "reopen"].includes(action)) throw new BusError("INVALID_INPUT", "Unknown question action");
  const scope = { ...contextScope(params), ...(params.get("area") ? { area: params.get("area")! } : {}),
    ...(params.get("repo_id") ? { repo_id: params.get("repo_id")! } : {}) };
  // Validate exact scope even for an empty project, without creating an agent.
  bus.listQuestions({ ...scope, limit: 1 });
  const detail = action === "open" ? null : bus.getQuestion({ ...scope, question_id: Number(params.get("id")) });
  const row = detail?.question;
  const target = action === "answer" && row ? bus.getLocalQuestionAnswerTarget({ ...scope, question_id: row.id }) : null;
  const canSubmit = !row || (action === "answer" ? row.state === "open" : action === "cancel" ? row.state !== "cancelled" : row.state !== "open");
  const takeover = action === "cancel" ? !!row && row.requested_by !== LOCAL_GOAL_OPERATOR : action === "answer" && !!target && target.by_agent !== LOCAL_GOAL_OPERATOR;
  const title = { open: "New owner question", answer: "Answer question", cancel: "Cancel question", reopen: "Reopen question" }[action]!;
  const input = (name: string, label: string, value = "", max = 200, required = true) => `<label>${e(label)}<input name="${name}" value="${e(value)}" maxlength="${max}" ${required ? "required" : ""}></label>`;
  const textarea = (name: string, label: string, max: number, rows = 5) => `<label>${e(label)}<textarea name="${name}" rows="${rows}" maxlength="${max}" required></textarea></label>`;
  const html = `<form id="ctxQuestionEditor" class="ctx-goal-editor"><h2>${title}</h2><p class="ctx-meta">${e([scope.project, scope.area || "Unscoped", scope.team || "Unteamed", scope.repo_id || "Project-level"].join(" / "))}</p>
    ${note("Recorded as Local operator, not authenticated identity or release permission.")}
    ${row ? `<p class="ctx-summary">${e(row.question)}</p><p class="ctx-meta">Question #${row.id} / v${row.version} / ${e(row.state)} / intended decision maker: ${e(row.decision_maker)}</p>` : ""}
    ${action === "open" ? `<input type="hidden" name="key" value="question-${randomUUID()}">${textarea("question", "Question", 4000)}${input("decision_maker", "Decision maker", "Local operator")}
      <details><summary>Links</summary>${input("task_id", "Informational task ID (optional)", "", 16, false)}
        <label>Task IDs requiring an answer (optional)<input name="blocking_task_ids" aria-describedby="ctxBlockerHint" placeholder="12, 34"></label>
        <p id="ctxBlockerHint" class="ctx-meta">Up to 32 unique task IDs, separated by commas. The informational link alone does not block a task.</p>
        ${input("goal_id", "Goal ID", "", 96, false)}${input("duplicate_of", "Duplicate of question ID", "", 16, false)}</details>` : ""}
    ${action === "answer" ? `${target ? `<details><summary>Existing answer #${target.id} to replace</summary>${renderDecisions([target], true)}</details>` : ""}${input("summary", "Decision summary", "", 2000)}${textarea("answer", "Your exact answer", 16000, 8)}` : ""}
    ${["cancel", "reopen"].includes(action) ? textarea("reason", "Reason", 2000) : ""}
    ${takeover ? `<label class="ctx-checkbox"><input type="checkbox" name="takeover" required>Explicitly override ${e(action === "cancel" ? row!.requested_by : target!.by_agent)} as Local operator</label>` : ""}
    <p id="ctxQuestionNotice" role="status">${canSubmit ? "" : "This action no longer applies to the current question state."}</p>
    <div class="ctx-actions"><button type="submit" ${canSubmit ? "" : "disabled"}>${action === "open" ? "Create question" : title}</button><button type="button" data-question-discard>Discard</button>
      <button type="button" data-question-latest hidden>Inspect latest</button><button type="button" data-question-reload hidden>Discard draft and reload</button></div>
    <pre class="ctx-content" id="ctxQuestionLatest"></pre></form>`;
  return { html, scope, action, question: row ?? null, target, can_submit: canSubmit };
}

function entryButton(item: Pick<Knowledge, "key" | "repo_id" | "version">, label: string, version = item.version): string {
  return `<button type="button" class="ctx-link" data-knowledge-key="${e(item.key)}" data-repo="${e(item.repo_id)}" data-version="${e(version)}">${e(label)}</button>`;
}

function knowledgeMeta(item: KnowledgePreview | Knowledge) {
  return `<div class="ctx-row ctx-meta"><div class="ctx-facts">
    ${item.pinned ? `<span class="ctx-pin">${icons.layers}Pinned</span>` : ""}
    <strong class="ctx-kind">${item.kind === "goal_status" ? "Goal status" : e(item.kind)}</strong>
    ${recordState(item.status)}<span>v${e(item.version)}</span>
    </div>${recordTime(item.created_at)}</div>`;
}

export function renderKnowledgeItems(items: KnowledgePreview[]): string {
  if (!items.length) return empty("No knowledge entries in this scope.");
  return items.map(item => `<article class="ctx-entry ctx-record">
    ${knowledgeMeta(item)}
    <h3>${entryButton(item, item.title)}</h3>
    <p class="ctx-summary">${e(item.summary)}${item.preview_truncated ? "..." : ""}</p>
    <div class="ctx-meta ctx-facts">
      <span>${icons["user-round"]}${e(item.by_agent)} (caller-reported)</span>
      <span>${e(item.repo_id ?? "Project-level")} / ${e(item.kind === "goal_status" ? item.key.slice(GOAL_STATUS_PREFIX.length) : item.key)}</span>
      ${item.task_id ? `<span>${icons["list-checks"]}Task #${item.task_id}</span>` : ""}
      ${item.path_count ? `<span>${icons["file-text"]}${item.path_count} ${item.path_count === 1 ? "path" : "paths"}</span>` : ""}
      ${item.evidence_count ? `<span>${icons.link}${item.evidence_count} ${item.evidence_count === 1 ? "reference" : "references"}</span>` : ""}
    </div>
    ${assessmentSummaryHtml((item as KnowledgePreview & {assessment_summary?:unknown}).assessment_summary,item.version)}
  </article>`).join("");
}

export function renderKnowledgeSearch(result: KnowledgeSearchResult, continuation = false, view: "knowledge" | "goals" | "changes" = "knowledge"): string {
  const ranked = result.order === "relevance";
  const cursor = ranked ? result.next_rank_cursor : result.next_cursor;
  const entries = result.items.length ? renderKnowledgeItems(result.items)
    : empty(result.required_chars ? "The next match exceeds the page budget." : continuation ? "No further matches. Change a filter to start a new search."
      : view === "goals" ? "No goals match. Check the filters or create a new goal."
      : view === "changes" ? "No revisions recorded for this team and repository."
      : "No knowledge entries match. Check the team, clear filters or look under Archived.");
  return (ranked ? note("Relevance within 64 matches") : "") + (result.match === "any_words" ? note("Partial matches: no entry contains every keyword.") : "") +
    entries + note(`${result.items.length} ${result.items.length === 1 ? "entry" : "entries"}; ${result.used_chars}/${result.budget_chars} payload characters${result.truncated ? "; results truncated" : ""}${result.required_chars ? `; required budget: ${result.required_chars} characters` : ""}`) +
    (result.has_more && result.items.length && cursor != null ? `<button type="button" class="ctx-link" data-context-cursor="${e(cursor)}">Next results</button>` : "");
}

export function renderKnowledgeDetail(item: ReturnType<typeof bus.getKnowledge>): string {
  if (!item) return empty("Entry or revision not found in this scope.");
  if (item.kind === "goal_status") return renderGoalStatus(bus.getGoalStatus({ project: item.project, team: item.team ?? undefined,
    repo_id: item.repo_id ?? undefined, goal_id: item.key.slice(GOAL_STATUS_PREFIX.length), version: item.version }));
  const compare = new URLSearchParams({project:item.project, key:item.key, version:String(item.version)});
  if (item.team !== null) compare.set("team",item.team);
  if (item.repo_id !== null) compare.set("repo_id",item.repo_id);
  return `<article class="ctx-detail">${knowledgeMeta(item)}
    <h2>${e(item.title)}</h2><p class="ctx-summary">${e(item.summary)}</p>
    <div class="ctx-reference"><section><h3>Content</h3><pre class="ctx-content">${e(item.content)}</pre></section>
    <section><h3>Source and links</h3>
    <dl class="ctx-fields">${field("Author", item.by_agent)}${field("Task", item.task_id === null ? "Not linked" : `#${item.task_id}`)}${field("Key", item.key)}${field("Revision", item.version)}${field("Project", item.project)}${field("Team", item.team ?? "Unteamed")}${field("Repository", item.repo_id ?? "Project-level")}${field("Recorded", date(item.created_at))}</dl>
    <h3>Paths</h3>${item.paths.length ? `<ul>${item.paths.map(path => `<li class="mono">${e(path)}</li>`).join("")}</ul>` : empty("No linked paths.")}
    <h3>Evidence references</h3>${item.evidence.length ? `<dl class="ctx-fields">${item.evidence.map(ref => field(ref.source + (ref.label ? ` / ${ref.label}` : ""), ref.ref)).join("")}</dl>` : empty("No evidence references.")}
    ${note(item.publication?.origin === "human_publication" && item.publication.verification === "reported_only"
      ? "Published by the Local operator. Claims are reported, not independently verified."
      : "Provenance: caller-reported. References are not independent verification.")}</section></div>
    <div class="ctx-actions">${item.version > 1 ? entryButton(item, "Previous revision", item.version - 1) : ""}${entryButton(item, "Latest revision", 0)}
      ${item.version > 1 ? `<button type="button" aria-expanded="false" aria-controls="ctxComparison" data-compare="${e(compare)}">Compare with previous</button>` : ""}</div>
    ${item.version > 1 ? '<section id="ctxComparison" aria-label="Revision comparison" hidden></section>' : ""}
    ${knowledgeAssessmentPanel(item)}</article>`;
}

function renderEvidence(refs: Knowledge["evidence"]): string {
  if (!refs.length) return empty("No evidence recorded.");
  return `<ul class="ctx-evidence">${refs.map(ref => {
    let href: string | undefined;
    try {
      const url = new URL(ref.ref);
      if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) href = url.href;
    } catch { /* Local references remain text. */ }
    const label = `${ref.source}: ${ref.label ?? ref.ref}`;
    return `<li>${href ? `<a href="${e(href)}" target="_blank" rel="noopener noreferrer">${e(label)}</a>` : e(label)}${ref.label ? `<span class="ctx-meta"> ${e(ref.ref)}</span>` : ""}</li>`;
  }).join("")}</ul>`;
}

type GoalLinkKind = "question" | "decision";

function goalScope(scope: { project: string; team?: string | null; repo_id?: string | null; area?: string | null }) {
  const p = new URLSearchParams({ project: scope.project });
  for (const key of ["team", "repo_id", "area"] as const) if (scope[key]) p.set(key, scope[key]);
  return p;
}

function renderGoalLinkPage(result: GoalStatusResult, kind: GoalLinkKind): string {
  const { record, live_links: links } = result;
  if (!record || !links) return empty("Goal links unavailable.");
  const row = (id: number, scope: URLSearchParams, preview: string, metadata: string) => {
    scope.set("id", String(id));
    scope.set("embedded", "1");
    return `<details data-goal-link="${e(scope)}"><summary>${kind === "question" ? "Question" : "Decision"} #${e(id)}: ${e(preview)} <span class="ctx-meta">${e(metadata)}</span></summary><div data-link-detail></div></details>`;
  };
  const rows = kind === "question"
    ? links.questions.map(q => row(q.lookup.question_id, goalScope(q.lookup), q.preview, `v${q.version}`))
    : links.decisions.map(d => row(d.id, goalScope({ ...record, area: d.area }), d.preview,
        [d.verification.replace(/_/g, " "), d.supersedes_id == null ? null : `supersedes #${d.supersedes_id}`].filter(Boolean).join(" / ")));
  const cursor = kind === "question" ? links.next_question_cursor : links.next_decision_cursor;
  return (rows.join("") || empty(`No linked ${kind}s on this page.`)) +
    (cursor == null ? "" : `<div><button type="button" class="ctx-link" data-goal-more="${e(cursor)}">Older ${kind}s</button><span role="status"></span></div>`);
}

export function renderGoalStatus(result: GoalStatusResult): string {
  const { record, data } = result;
  if (!record || !data) return empty("Goal status not found in this scope.");
  const list = (title: string, values: string[], fallback: string) => `<h3>${e(title)}</h3>${values.length ? `<ul>${values.map(value => `<li>${e(value)}</li>`).join("")}</ul>` : empty(fallback)}`;
  const pageScope = goalScope(record);
  pageScope.set("goal_id", record.key.slice(GOAL_STATUS_PREFIX.length));
  pageScope.set("version", String(record.version));
  const tasks = result.linked_tasks.map(task => {
    const unavailable = `<li>Task #${e(task.id)} unavailable in this scope.</li>`;
    if ("unavailable" in task) return unavailable;
    const s = task.lookup;
    if (!s || s.task_id !== task.id || !Number.isSafeInteger(task.id) || task.id < 1 || s.project !== record.project ||
        (s.team ?? null) !== record.team || ![s.project,s.team,s.area].every(v=>v===undefined || typeof v==="string" && /^[A-Za-z0-9_.-]{1,64}$/.test(v))) return unavailable;
    const lookup = {id:s.task_id, project:s.project, team:s.team ?? null, area:s.area ?? null};
    return `<li>Task #${e(task.id)} ${e(task.title)} / ${e(task.state)} / ${e(task.claimed_by ?? "Unassigned")}
      <details data-goal-attempts="${e(JSON.stringify(lookup))}"><summary>Work attempts for task #${e(task.id)}</summary></details></li>`;
  });
  return `<article class="ctx-detail ctx-goal" data-goal-scope="${e(pageScope)}"><div class="ctx-meta">Goal status / ${e(record.status)} / caller-reported</div>
    <div class="ctx-meta">${e(record.project)} / ${e(record.team ?? "Unteamed")} / ${e(record.repo_id ?? "Project-level")}</div>
    <h2>${e(record.title)}</h2><p class="ctx-summary">${e(data.summary)}</p><section class="ctx-next"><h3>Next action</h3><p class="ctx-summary">${e(data.next_action)}</p></section>
    <dl class="ctx-fields">${field("Goal", record.key.slice(GOAL_STATUS_PREFIX.length))}${field("Reported state", data.state)}${field("Maintainer", data.owner)}${field("Updated by", record.by_agent)}${field("Revision", record.version)}${field("Recorded", date(record.created_at))}<dt>Freshness</dt><dd data-goal-age="${e(result.age_ms)}" data-goal-stale="${e(result.stale)}">${e(result.stale ? "Stale / recheck current evidence" : "Recently updated / not independently verified")}</dd>${field("Environment", data.environment)}${field("Source revision", data.source_revision)}${field("Reported deployed revision", data.deployed_revision)}</dl>
    <div class="ctx-actions">${record.version === result.latest_version ? `<button type="button" data-goal-edit>${data.owner === LOCAL_GOAL_OPERATOR ? "Edit goal" : "Maintain this goal"}</button>` : ""}${record.version > 1 ? entryButton(record, "Previous revision", record.version - 1) : ""}${entryButton(record, "Latest revision", 0)}</div>
    ${result.writer?.kind === "local_operator" ? note(`Local operator action${result.writer.takeover ? " / explicit takeover" : ""}; not authenticated human identity.`) : ""}
    ${knowledgeAssessmentPanel(record)}
    <h3>Objective</h3><p class="ctx-summary">${e(data.objective)}</p>
    ${result.warnings.length ? `<div class="ctx-warning">${list("Needs attention", result.warnings, "")}</div>` : ""}
    ${list("Done", data.done, "No completed work reported.")}${list("Blockers", data.blockers, "No blockers reported.")}${list("Risks", data.risks, "No risks reported.")}${list("Waiting on", data.waiting_on, "Nobody reported.")}${list("Pending questions", data.pending_questions, "No questions reported.")}
    <h3>Reported checks</h3>${data.checks.length ? data.checks.map(check => `<section class="ctx-goal-check"><h4>${e(check.label)}: ${e(check.result)}</h4><p class="ctx-meta">${e(check.environment ?? "Environment unknown")} / ${e(check.revision ?? "Revision unknown")}</p>${renderEvidence(check.evidence)}</section>`).join("") : empty("No checks recorded.")}
    <h3>Current linked tasks</h3>${tasks.length ? note("Task state and attempt timelines are current reads, not snapshots of this goal revision.") + `<ul>${tasks.join("")}</ul>` : empty("No tasks linked.")}
    <h3>Live goal links</h3>${record.version !== result.latest_version ? note(`These links are current, not a snapshot of revision ${record.version}.`) : ""}
    ${(["question", "decision"] as const).map(kind => `<section data-goal-list="${kind}"><h4>${kind === "question" ? "Open questions" : "Active decisions"}</h4>${renderGoalLinkPage(result, kind)}</section>`).join("")}
    <h3>Activity coverage</h3>${result.coverage.length ? `<ul>${result.coverage.map(stream => `<li class="${stream.state !== "reflected" ? "ctx-warning" : ""}">${e(stream.stream)} ${e(stream.key)}: through #${e(stream.through_id)} / latest ${stream.latest_id === null ? "unknown" : "#" + e(stream.latest_id)} / ${stream.state === "unreflected" ? `${e(stream.unreflected_count)} updates not yet reflected` : stream.state === "unknown" ? "coverage unknown" : "declared checkpoint current"}</li>`).join("")}</ul>` : empty("Coverage unknown.")}
    ${note(`Coverage checked at ${date(result.as_of)} for declared streams only. New activity does not automatically invalidate this summary.`)}
    <h3>Evidence</h3>${renderEvidence(data.evidence)}${note("Reported completion, checks and deployment are not independent verification or release authorization.")}</article>`;
}

export function localGoalForm(url: URL): { html: string; goal: GoalStatusResult | null; scope: { project: string; team?: string; repo_id?: string } } {
  const q = url.searchParams;
  const scope = { ...contextScope(q), ...(q.get("repo_id") ? { repo_id: q.get("repo_id")! } : {}) };
  const input = parseProjectInput(getGoalStatusSchema, { ...scope, goal_id: q.get("goal_id") || "new", ...(q.has("version") ? { version: Number(q.get("version")) } : {}) });
  const goal = q.has("goal_id") ? bus.getGoalStatus(input) : null;
  if (goal && (!goal.record || goal.record.version !== goal.latest_version)) throw new BusError("INVALID_INPUT", "Only the current goal revision can be edited");
  return { html: renderLocalGoalForm(goal, [scope.project, scope.team ?? "Unteamed", scope.repo_id ?? "Project-level"].join(" / ")), goal, scope };
}

function renderLocalGoalForm(goal: GoalStatusResult | null, destination: string): string {
  const data = goal?.data, record = goal?.record;
  const select = (name: string, label: string, values: string[], current: string) => `<label>${e(label)}<select name="${e(name)}">${values.map(value => `<option value="${e(value)}"${value === current ? " selected" : ""}>${e(value.replaceAll("_", " "))}</option>`).join("")}</select></label>`;
  const input = (name: string, label: string, value: string, max: number, required = false) => `<label>${e(label)}<input name="${e(name)}" value="${e(value)}" maxlength="${max}"${required ? " required" : ""}></label>`;
  const text = (key: keyof GoalStatusData, label: string, max: number, required = false) => `<div><label for="ctxGoal-${e(key)}">${e(label)}</label><textarea id="ctxGoal-${e(key)}" name="${e(key)}" rows="3" maxlength="${max}"${required ? " required" : ""}>${e(Array.isArray(data?.[key]) ? (data?.[key] as string[]).join("\n") : data?.[key] ?? "")}</textarea></div>`;
  const evidence = (ref: { source?: string; ref?: string; label?: string } = {}) => `<div class="ctx-ref">${select("source", "Source", ["commit", "task", "review", "test", "message", "user", "agent", "document", "url", "other"], ref.source || "document")}${input("ref", "Reference", ref.ref || "", 1024, true)}${input("label", "Label", ref.label || "", 200)}<button type="button" data-goal-remove aria-label="Remove evidence" title="Remove evidence">&times;</button></div>`;
  const check = (c?: GoalStatusData["checks"][number]) => `<section class="ctx-check">${input("check_label", "Check", c?.label || "", 200, true)}${select("result", "Result", ["unknown", "not_run", "passed", "failed"], c?.result || "unknown")}${input("revision", "Revision", c?.revision || "", 128)}${input("check_environment", "Environment", c?.environment || "", 128)}<div data-check-refs>${(c?.evidence || []).map(evidence).join("")}</div><div class="ctx-actions"><button type="button" data-add-check-ref aria-label="Add check evidence" title="Add check evidence">+</button><button type="button" data-remove-check aria-label="Remove check" title="Remove check">&times;</button></div></section>`;
  const cursor = (kind: "thread" | "task", key = "", through = 0, existing = false) => `<div class="ctx-checkpoint" data-kind="${kind}"><label>${kind === "thread" ? "Thread ID" : "Task ID"}<input name="stream" value="${e(key)}" ${existing ? "readonly" : ""} required ${kind === "task" ? 'type="number" min="1" step="1" max="9007199254740991"' : 'maxlength="128"'}></label><label>Through ${kind === "thread" ? "message" : "event"}<input name="through" type="number" value="${through}" min="${through}" step="1" max="9007199254740991" required></label>${existing ? "" : '<button type="button" data-goal-remove aria-label="Remove checkpoint" title="Remove checkpoint">&times;</button>'}</div>`;
  return `<form id="ctxGoalEditor" class="ctx-goal-editor"><h2>${record ? `Revise goal / v${record.version}` : "New goal"}</h2>
    <p class="ctx-meta">${e(destination)}<br>Local operator / not authenticated identity</p>
    ${input("goal_id", "Goal ID", record?.key.slice(GOAL_STATUS_PREFIX.length) || "", 96, true)}
    ${input("title", "Title", record?.title || "", 200, true)}${select("state", "State", ["planned", "active", "blocked", "review", "complete", "canceled"], data?.state || "planned")}
    ${text("objective", "Objective", 2000, true)}${text("summary", "Current summary", 2000, true)}${text("next_action", "Next action", 1000, true)}
    ${text("done", "Done", 22000)}${text("blockers", "Blockers", 22000)}${text("risks", "Risks", 22000)}${text("waiting_on", "Waiting on", 22000)}${text("pending_questions", "Reported questions", 22000)}
    ${input("task_ids", "Linked task IDs", data?.task_ids.join(", ") || "", 500)}${input("environment", "Environment", data?.environment || "", 128)}${input("source_revision", "Source revision", data?.source_revision || "", 128)}${input("deployed_revision", "Reported deployed revision", data?.deployed_revision || "", 128)}
    <h3>Evidence</h3><div id="ctxGoalRefs">${(data?.evidence || []).map(evidence).join("")}</div><button type="button" data-add-goal-ref aria-label="Add goal evidence" title="Add goal evidence">+</button>
    <h3>Checks</h3><div id="ctxGoalChecks">${(data?.checks || []).map(check).join("")}</div><button type="button" data-add-goal-check aria-label="Add check" title="Add check">+</button>
    <details><summary>Activity checkpoints</summary><div id="ctxGoalCursors">${(data?.coverage.threads || []).map(c => cursor("thread", c.thread_id, c.through_message_id, true)).join("")}${(data?.coverage.tasks || []).map(c => cursor("task", String(c.task_id), c.through_event_id, true)).join("")}</div><div class="ctx-actions"><button type="button" data-add-cursor="thread">Add thread</button><button type="button" data-add-cursor="task">Add task</button></div></details>
    ${record && data?.owner !== LOCAL_GOAL_OPERATOR ? '<label class="ctx-checkbox"><input name="takeover" type="checkbox" required>Make the local operator the maintainer</label>' : ""}
    <label class="ctx-checkbox"><input name="archived" type="checkbox"${record?.status === "archived" ? " checked" : ""}>Archived</label>
    <div class="ctx-actions"><button type="submit">Save goal</button><button type="button" data-goal-cancel>Cancel</button><button type="button" data-goal-latest hidden>Review latest revision</button><button type="button" data-goal-reload hidden>Use latest revision</button></div><p id="ctxGoalNotice" role="status"></p><pre id="ctxGoalLatest" class="ctx-content"></pre>
    <template id="ctxRefTemplate">${evidence()}</template><template id="ctxCheckTemplate">${check()}</template><template id="ctxThreadTemplate">${cursor("thread")}</template><template id="ctxTaskTemplate">${cursor("task")}</template></form>`;
}

function renderFocusedBrief(result: ReturnType<typeof bus.focusedProjectBrief>): string {
  const { items, scope } = result;
  const status = result.status === "no_match" ? "No matches in recent evidence."
    : result.status === "budget_exhausted" ? "Matches exceed the brief budget. Narrow your search."
    : `${items.length} ${items.length === 1 ? "match" : "matches"}${result.truncated ? " shown. More matches omitted." : ""}`;
  return `<div class="ctx-row"><strong>${e(status)}</strong>
    <span class="ctx-meta">${e(scope.project)} / ${e(scope.team ?? "Unteamed")} / ${e(scope.repo_id ?? "Project-level")}</span></div>
    ${note(result.caution)}` + items.map(item => {
    const iso = date(item.at);
    const lookup = Object.keys(item.lookup).length
      ? `<pre class="ctx-content">${e(JSON.stringify(item.lookup, null, 2))}</pre>`
      : note("No lookup available in this scope.");
    return `<article class="ctx-entry">
      <div class="ctx-meta ctx-facts"><span><strong>${e(item.kind)}</strong> / <code>${e(item.id)}</code></span>
        <time datetime="${e(iso)}" title="${e(iso)}">${e(iso.slice(0, 19).replace("T", " "))} UTC</time>
        ${item.flags?.length ? `<strong>${e(item.flags.join(" / "))}</strong>` : ""}</div>
      <h3>${e(item.title)}</h3><p class="ctx-summary">${e(item.text)}</p>
      <details><summary aria-label="Source lookup: ${e(item.kind)} ${e(item.id)}">Source lookup</summary>${lookup}</details>
    </article>`;
  }).join("");
}

export function renderProjectContext(result: ProjectContextResult): string {
  return `<h3 class="ctx-section">Active knowledge</h3>${result.truncated && !result.knowledge.length ? empty("No entries included in this partial brief.") : renderKnowledgeItems(result.knowledge)}
    <h3 class="ctx-section">Tasks</h3>${result.tasks.length ? result.tasks.map(task => `<article class="ctx-entry"><h3>#${e(task.id)} ${e(task.title)}</h3><p class="ctx-meta">${e(task.state)} / owner: ${e(task.claimed_by ?? "Unassigned")}</p></article>`).join("") : empty(result.repo_id ? "Tasks are only included without a repository filter." : result.truncated ? "No tasks included in this partial brief." : "No active tasks for this team.")}
    <h3 class="ctx-section">Open owner questions</h3>${result.owner_questions.map(q => `<article class="ctx-entry"><button type="button" class="ctx-link" data-brief-question="${e(q.lookup.question_id)}" data-area="${e(q.lookup.area ?? "")}" data-repo="${e(q.lookup.repo_id ?? "")}">#${e(q.lookup.question_id)} ${e(q.question_preview)}</button></article>`).join("") || empty(result.truncated ? "No questions included in this partial brief." : "No open questions in this scope.")}
    <h3 class="ctx-section">Legacy memory</h3>${result.memories.length ? result.memories.map(memory => `<article class="ctx-entry"><div class="ctx-meta">${e(memory.kind)}${memory.pinned ? " / pinned" : ""} / ${e(memory.by_agent)}</div><p class="ctx-summary">${e(memory.content_preview)}</p></article>`).join("") : empty(result.repo_id ? "Legacy memory is only included without a repository filter." : result.truncated ? "No legacy memory included in this partial brief." : "No legacy memory in this scope.")}
    <h3 class="ctx-section">Legacy decisions</h3>${result.decisions.length ? result.decisions.map(decision => `<article class="ctx-entry"><p class="ctx-summary">${e(decision.decision_preview)}</p><div class="ctx-meta">${e(decision.by_agent)}</div></article>`).join("") : empty(result.truncated ? "No decisions included in this partial brief." : "No legacy decisions in this scope.")}
    <h3 class="ctx-section">Git observations</h3>${result.git?.length ? result.git.map(row => `<article class="ctx-entry"><h3>${e(row.repo_id)}</h3><p class="ctx-meta">${e(row.clone_id)} / ${e(row.worktree_id)}</p><p class="ctx-summary">${e(row.stale ? "Stale / current state unknown" : `Observed ${row.status}`)} / ${e(date(row.observed_at))}</p><p class="ctx-meta mono">HEAD: ${e(row.head ?? "Unknown")}</p></article>`).join("") : empty(result.truncated ? "No Git observations included in this partial brief." : "No Git observations in this scope.")}
    ${note(`${result.used_chars}/${result.budget_chars} payload characters${result.truncated ? "; brief truncated" : ""}; caller-reported`)}`;
}

export interface ContextTaskOwner { claimed_by: string | null; state: string }
function renderProviderComparison(snapshot: GitSnapshot): string {
  const provider = snapshot.provider;
  const comparison = provider?.revision_comparison;
  if (!provider || !comparison || comparison.revision !== snapshot.head || comparison.target_sha !== provider.target_sha ||
      typeof comparison.target_contains_revision !== "boolean") {
    return note("Target containment unknown: no matching provider comparison for this snapshot HEAD and target SHA.");
  }
  return `<section class="ctx-provider-comparison"><h4>Revision comparison</h4>
    ${note("Caller-reported provider observation; not independently verified by this server.")}
    <dl class="ctx-fields">${field("Revision SHA", comparison.revision)}${field("Selected target SHA", comparison.target_sha)}
    ${field("Provider observed at", date(provider.observed_at))}${field("Target relative to revision", comparison.status)}
    ${field("Target ahead / behind", `${comparison.ahead_by} / ${comparison.behind_by}`)}
    ${field("Selected target SHA contains revision", comparison.target_contains_revision ? "Yes" : "No")}</dl></section>`;
}
function renderPullRequest(pr: GitProviderObservation["pull_requests"][number], repository: string): string {
  const { checks, reviews } = pr;
  const checkLabels = { passed: "Passed", pending: "Pending", failed: "Failed", unknown: "Unknown",
    none: "None reported", other: "Other conclusions" };
  const reviewLabels = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", COMMENTED: "Commented", DISMISSED: "Dismissed" };
  const links = checks?.state === "failed" ? checks.failed.filter(link => matchesCheckRun(link.url, repository))
    .map(link => `<a class="ctx-link ctx-check-run" href="${e(link.url)}" target="_blank" rel="noopener noreferrer">${icons.link}<span>${e(link.name)}</span></a>`).join("") : "";
  return `<dl class="ctx-fields">${field("PR", `#${pr.number}`)}${field("URL", pr.url)}${field("State", pr.state)}
    ${field("Head SHA", pr.head_sha)}
    ${checks ? field("Head check runs", checkLabels[checks.state]) : ""}
    ${links ? `<dt>Failed runs</dt><dd>${links}</dd>` : ""}
    ${reviews ? field("Head review events", reviews.state === "observed" ? reviews.states.map(s => reviewLabels[s]).join(" / ") :
      reviews.state === "none" ? "None reported" : "Unknown") : ""}
    ${field("Base ref", pr.base_ref)}${field("Provider merge time", pr.merged_at ?? "Not reported")}${field("Merge commit SHA", pr.merge_commit_sha)}</dl>`;
}
export function renderGitOverview(result: GitOverviewResult, owners: Map<number, ContextTaskOwner> = new Map(), continuation = false): string {
  const observations = result.observations.map(row => {
    const snap = row.observation;
    const owner = row.task_id === null ? undefined : owners.get(row.task_id);
    const provider = snap.provider;
    const providerHtml = provider ? `<details><summary>Provider PR evidence (${e(provider.pull_requests.length)})</summary><dl class="ctx-fields">${field("Source", provider.source)}${field("Repository", provider.repository)}${field("Observed", date(provider.observed_at))}${field("Target branch", provider.target_branch)}${field("Target SHA", provider.target_sha)}</dl>${renderProviderComparison(snap)}${provider.pull_requests.map(pr => renderPullRequest(pr, provider.repository)).join("")}${provider.truncated ? note("Provider results truncated.") : ""}${note("Historical provider observations; merge method, reversal and deployment are not inferred.")}</details>` : "";
    const status = row.stale ? "Stale / current state unknown" : row.status === "unknown" ? "Unknown" : `Observed ${row.status}`;
    const comparison = snap.target_ancestor === null ? "Unknown" : snap.target_ancestor ? "HEAD is an ancestor of target" : "HEAD is not an ancestor of target";
    return `<article class="ctx-entry ctx-git"><div class="ctx-row"><h3>${e(row.repo_id)}</h3><p class="ctx-status ${row.stale || row.status !== "clean" ? "ctx-warning" : ""}" data-git-age="${e(row.age_ms)}" data-git-threshold="${e(result.stale_after_ms)}" data-git-status="${e(row.status)}" data-git-stale="${e(row.stale)}">${e(status)}</p></div>
      <div class="ctx-meta ctx-facts"><span>Clone: <strong>${e(row.clone_id)}</strong></span><span>Worktree: <strong>${e(row.worktree_id)}</strong></span><span>${e(row.by_agent)} / ${e(date(snap.observed_at))}</span></div>
      <p class="ctx-summary"><span class="mono">${e(snap.branch ?? "Detached / unavailable")}</span> / HEAD: <span class="mono">${e(snap.head ?? "Unknown")}</span></p>
      <details><summary>Snapshot, task and upstream</summary>
      <dl class="ctx-fields">${field("Observed", date(snap.observed_at))}${field("Recorded", date(row.recorded_at))}${field("Snapshot age", `${Math.round(row.age_ms / 1000)} seconds`)}${field("Reporter", row.by_agent)}${field("Task", row.task_id === null ? "Not linked" : `#${row.task_id}`)}${field("Current task owner", owner ? owner.claimed_by ?? "Unassigned" : "Unknown")}${field("Current task state", owner?.state)}
      ${field("Dirty counts (snapshot)", `${snap.dirty.staged} staged / ${snap.dirty.unstaged} unstaged / ${snap.dirty.untracked} untracked / ${snap.dirty.conflicted} conflicted`)}${field("Dirty fingerprint", snap.dirty_fingerprint ?? "Not recorded")}${field("Consistent snapshot", snap.consistent ? "Yes" : "No")}
      ${field("Upstream ref", snap.upstream)}${field("Upstream SHA", snap.upstream_sha)}${field("Ahead / behind upstream", `${snap.ahead ?? "Unknown"} / ${snap.behind ?? "Unknown"}`)}${field("Target ref", snap.target_ref)}${field("Target SHA", snap.target_sha)}${field("Ancestry (snapshot)", comparison)}${field("Remote evidence", snap.coverage.remote === "cached" ? "Cached refs; remote freshness unknown" : "Unavailable")}${field("Merged / squash merged", "Not established")}${field("Reverted / deployed", "Not established")}</dl></details>
      <details><summary>Changed paths (${e(snap.changed_paths.length)})${snap.coverage.files_truncated ? " / truncated" : ""}</summary>${snap.changed_paths.length ? `<ul>${snap.changed_paths.map(path => `<li class="mono">${e(path)}</li>`).join("")}</ul>` : empty("No changed paths recorded.")}</details>
      ${providerHtml}
      ${snap.head && /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(snap.head) ? deliveryDisclosure("Delivery evidence", new URLSearchParams({
        project: row.project, ...(row.team === null ? {} : { team: row.team }), repo_id: row.repo_id, revision: snap.head.toLowerCase(),
      })) : note("Delivery evidence unavailable: no full revision SHA in this observation.")}
      ${snap.errors.length ? `<h4>Collection errors</h4><ul>${snap.errors.map(error => `<li>${e(error)}</li>`).join("")}</ul>` : ""}
      ${note("Caller-reported snapshot; ignored files excluded. Task ownership is not file authorship.")}</article>`;
  }).join("");
  const conflicts = result.conflicts.map(conflict => `<li>${e(conflict.repo_id)} / <span class="mono">${e(conflict.path)}</span> / visible observations: ${e(conflict.observation_ids.join(", "))}${conflict.cross_team ? " / cross-team overlap (details withheld)" : ""}</li>`).join("");
  return (observations ? note(`Git reports older than ${Math.round(result.stale_after_ms / 1000)} seconds are marked stale.${result.truncated ? " Results truncated." : ""}`) : "") +
    (conflicts ? `<section class="ctx-conflicts"><h3>Path overlap warnings</h3><ul>${conflicts}</ul></section>` : "") +
    (result.conflicts_truncated ? note("Overlap warnings truncated.") : "") +
    (observations || (continuation ? empty("No further Git observations on this page.") :
      '<div class="git-empty"><strong>No Git updates here yet</strong><p>Repository status is unknown. Check the team or clear the filters, or ask an agent to share a Git snapshot.</p></div>')) +
    (result.has_more && result.next_cursor ? `<div class="ctx-git-more"><button type="button" class="ctx-link" data-git-cursor="${e(result.next_cursor)}">Load more</button></div>` : "");
}

const deliveryStages = ["implemented", "tested", "reviewed", "pushed", "integrated", "deployed"] as const;
function deliveryDisclosure(label: string, params: URLSearchParams): string {
  const id = "delivery-" + randomUUID();
  return `<div class="ctx-delivery-disclosure"><button type="button" class="ctx-link" data-delivery-open="${e(params)}" aria-expanded="false" aria-controls="${id}">${e(label)}</button>
    <div id="${id}" role="region" aria-label="${e(label)}" hidden></div></div>`;
}
function gitDeliveryHtml(params: URLSearchParams): string {
  for (const key of params.keys()) {
    if (!["project","team","repo_id","revision","milestone","target_ref","environment","history","before_id"].includes(key) || params.getAll(key).length !== 1)
      throw new BusError("INVALID_INPUT", "Unexpected or repeated delivery filter");
  }
  const project = params.get("project") ?? "", repo_id = params.get("repo_id") ?? "", team = params.get("team") ?? undefined;
  const revision = (params.get("revision") ?? "").toLowerCase();
  if (!project || !repo_id || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new BusError("INVALID_INPUT", "Exact project, repository and full revision required");
  const stage = params.get("milestone"), target_ref = params.get("target_ref") ?? undefined, environment = params.get("environment") ?? undefined;
  const history = params.get("history") === "true", cursor = params.get("before_id");
  if ((params.has("history") && !["true","false"].includes(params.get("history")!)) ||
      (stage !== null && !deliveryStages.some(s => s === stage)) ||
      (cursor !== null && (!stage || !/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) ||
      (history && (!stage || !target_ref || (stage === "deployed" ? !environment : environment !== undefined))))
    throw new BusError("INVALID_INPUT", "Invalid delivery stream or cursor");
  function pageFor(milestone: typeof deliveryStages[number]): string {
    const page = bus.listGitDelivery({ project, team, repo_id, revision, milestone, target_ref, environment, history,
      before_id: cursor === null ? undefined : Number(cursor), limit: 4 });
    const rows = page.items.map(row => {
      if (row.project !== project || row.team !== (team ?? null) || row.repo_id !== repo_id || row.revision !== revision || row.milestone !== milestone ||
          (target_ref !== undefined && row.target_ref !== target_ref) || (environment !== undefined && row.environment !== environment))
        throw new BusError("INVALID_INPUT", "Delivery stream mismatch");
      const older = new URLSearchParams(params);
      older.set("milestone", milestone); older.set("target_ref", row.target_ref); older.set("history", "true"); older.set("before_id", String(row.id));
      if (row.environment !== null) older.set("environment", row.environment);
      return `<article class="ctx-delivery-report"><h5>${e(row.target_ref)}${row.environment !== null ? ` / ${e(row.environment)}` : ""}</h5>
        <dl class="ctx-fields">${field("Reported outcome", row.outcome)}${field("Target ref", row.target_ref)}${field("Environment", row.environment ?? "Not applicable")}
        ${field("Report version", row.version)}${field("Reported by", row.by_agent)}${field("Observed at", date(row.observed_at))}${field("Recorded at", date(row.recorded_at))}
        ${field("Source observation", "#" + row.observation_id)}${field("Source revision", row.revision)}${field("Source observed at", date(row.source_observed_at))}
        ${field("Clone", row.clone_id)}${field("Worktree", row.worktree_id)}${field("Linked task", row.task_id === null ? "None" : "#" + row.task_id)}
        ${row.integration_method ? field("Reported integration method", row.integration_method) : ""}${row.result_revision ? field("Reported result revision", row.result_revision) : ""}</dl>
        ${row.source_dirty ? note("Dirty source worktree: this report is not evidence for the commit contents alone.") : ""}
        ${row.source_paths_truncated ? note("Source observation included only a partial list of changed paths.") : ""}
        <p class="ctx-summary">${e(row.summary)}</p>${renderEvidence(row.evidence)}
        ${!history && row.version > 1 ? deliveryDisclosure("Earlier reports", older) : ""}</article>`;
    }).join("");
    const next = new URLSearchParams(params); next.set("milestone", milestone); next.set("before_id", String(page.next_cursor));
    return (rows || empty(cursor !== null || history ? "No more matching reports." : "Unknown: no report for this revision.")) +
      (page.has_more && page.next_cursor !== null ? `<div><button type="button" class="ctx-link" data-delivery-more="${e(next)}">Load more ${history ? "history" : "reports"}</button><p role="status"></p></div>` : "");
  }
  if (stage !== null) return pageFor(deliveryStages.find(s => s === stage)!);
  return note(`Revision ${revision}. Latest report per target and environment across worktrees. Caller-reported evidence, not independent verification or release authorization. Later effects or reversals are not inferred.`) +
    deliveryStages.map(s => `<section class="ctx-delivery-stage"><h4>${s[0]!.toUpperCase() + s.slice(1)}</h4>${pageFor(s)}</section>`).join("");
}

function editReservationsHtml(params: URLSearchParams): string {
  const filters: Record<string, string | number> = Object.create(null);
  for (const [key, value] of params) {
    if (Object.hasOwn(filters, key)) throw new BusError("INVALID_INPUT", "Repeated reservation filter");
    if (key === "limit" || key === "before_id") {
      if (!/^[1-9][0-9]*$/.test(value)) throw new BusError("INVALID_INPUT", `Invalid ${key}`);
      filters[key] = Number(value);
    } else filters[key] = value;
  }
  const input = parseProjectInput(ReadEditReservations, filters);
  const { project, team, repo_id, before_id } = input;
  const page = bus.listEditReservations(input);
  const records = page.items.map(row => {
    if (row.project !== project || row.team !== (team ?? null) || row.repo_id !== repo_id) throw new BusError("INVALID_INPUT", "Reservation scope mismatch");
    const [first, ...rest] = row.paths;
    return `<article class="ctx-entry ctx-reservation"><h3>#${e(row.id)} / ${e(row.by_agent)}</h3>
      <dl class="ctx-fields">${field("State at read", row.state)}${field("Expires at", date(row.expires_at))}${row.released_at === null ? "" : field("Released at", date(row.released_at))}
      ${field("Linked task", row.task_id === null ? "None" : `#${row.task_id}`)}</dl>
      <p class="ctx-content">${e(first)}</p>${rest.length ? `<details><summary>${e(rest.length)} more ${rest.length === 1 ? "path" : "paths"}</summary><ul>${rest.map(path => `<li class="mono">${e(path)}</li>`).join("")}</ul></details>` : ""}</article>`;
  }).join("");
  return (before_id === undefined ? `<h2 class="ctx-section">Edit reservations</h2>${note("Advisory only. Reservations do not lock files or establish ownership.")}` : "") +
    note(`Repository: ${repo_id} / ${project} / ${team ?? "Unteamed"} / Read at ${date(page.as_of)}`) +
    (records || empty(before_id !== undefined ? "No further matching reservations on this page." : "No matching reservations in this scope.")) +
    (page.has_more && page.next_cursor !== null ? `<div class="ctx-reservation-more"><button type="button" class="ctx-link" data-reservation-cursor="${e(page.next_cursor)}">Load more reservations</button></div>` : "");
}

// These endpoints deliberately do not inherit the legacy wildcard/default scope.
export function contextResponse(url: URL, method = "GET"): { html: string } {
  if (method !== "GET") throw new BusError("INVALID_INPUT", "Context views are read-only; use GET");
  const params = url.searchParams;
  const scope = contextScope(params);
  const repo = params.get("repo_id") ? { repo_id: params.get("repo_id")! } : {};
  const limits = { limit: 30, preview_chars: 280, budget_chars: 12000 };
  switch (url.pathname) {
    case "/api/context/git-attention": return gitAttentionPage(url);
    case "/api/context/git-attention-task": return gitAttentionTaskPage(url);
    case "/api/context/git-attention-reservation": return gitAttentionReservationPage(url);
    case "/api/context/assessments": return assessmentReadPage(url);
    case "/api/context/assessment-changes": return assessmentChangesPage(url);
    case "/api/context/git-delivery": return { html: gitDeliveryHtml(params) };
    case "/api/context/edit-reservations": return { html: editReservationsHtml(params) };
    case "/api/context/questions": {
      const input = { ...scope, ...repo, area: params.get("area") || undefined };
      if (params.has("id")) return { html: renderQuestionDetail(bus.getQuestion({ ...input, question_id: Number(params.get("id")),
        before_event_id: params.has("before_event_id") ? Number(params.get("before_event_id")) : undefined, source_preview_chars: 16000 }), params.get("embedded") === "1") };
      return { html: renderQuestions(bus.listQuestions({ ...input, state: (params.get("question_state") || "open") as "open",
        query: params.get("query") || undefined, before_id: params.has("before_id") ? Number(params.get("before_id")) : undefined, limit: 30 })) };
    }
    case "/api/context/decisions": {
      const detail = params.has("id");
      const rows = bus.listDecisions({ ...scope, ...repo, area: params.get("area") || undefined, exact_scope: true,
        status: detail ? "all" : params.get("decision_status") as "active" | "superseded" | "all" || "active",
        query: detail ? undefined : params.get("query") || undefined,
        id: detail ? Number(params.get("id")) : undefined, before_id: params.has("before_id") ? Number(params.get("before_id")) : undefined,
        limit: detail ? 1 : 30, source_preview_chars: detail ? 16000 : 240 });
      return { html: renderDecisions(rows, detail) + (!detail && rows.length === 30 ? `<button class="ctx-link" data-context-cursor="${rows[0]!.id}">Older decisions</button>` : "") };
    }
    case "/api/context/goal-links": {
      const kind = params.get("kind");
      if (kind !== "question" && kind !== "decision") throw new BusError("INVALID_INPUT", "Unknown goal link kind");
      const cursor = `before_${kind}_id`;
      const input = parseProjectInput(getGoalStatusSchema, { ...scope, ...repo, goal_id: params.get("goal_id"),
        version: Number(params.get("version")), [cursor]: Number(params.get(cursor)) });
      return { html: renderGoalLinkPage(bus.getGoalStatus(input), kind) };
    }
    case "/api/context/goals": {
      const input = parseProjectInput(searchKnowledgeSchema, { ...scope, ...repo, ...limits, kind: "goal_status",
        query: params.get("query") ?? "", status: params.get("status") || undefined,
        ...(params.has("before_cursor") ? { before_cursor: Number(params.get("before_cursor")) } : {}) });
      return { html: renderKnowledgeSearch(bus.searchKnowledge(input), params.has("before_cursor"), "goals") };
    }
    case "/api/context/knowledge": {
      if (params.getAll("commit").length > 1) throw new BusError("INVALID_INPUT", "Specify a single cited commit");
      if (params.has("pinned") && (params.getAll("pinned").length !== 1 || params.get("pinned") !== "true"))
        throw new BusError("INVALID_INPUT", "Expected a single pinned=true filter");
      for (const k of ["order","rank_cursor","before_cursor"]) {
        if (params.getAll(k).length > 1) throw new BusError("INVALID_INPUT", "Duplicate search order or cursor");
      }
      const input = parseProjectInput(searchKnowledgeSchema, {
        ...scope, ...repo, ...limits, query: params.get("query") ?? "",
        ...(params.has("pinned") ? { pinned: true } : {}),
        ...(params.has("commit") ? { commit: params.get("commit") } : {}),
        ...(params.has("order") ? { order: params.get("order") } : {}),
        ...(params.has("rank_cursor") ? { rank_cursor: params.get("rank_cursor") } : {}),
        ...(params.has("before_cursor") ? { before_cursor: Number(params.get("before_cursor")) } : {}),
        ...(params.get("kind") ? { kind: params.get("kind") } : {}),
        ...(params.get("status") ? { status: params.get("status") } : {}),
        ...(params.get("path") ? { path: params.get("path") } : {}),
      });
      const result = bus.searchKnowledge(input);
      const continuation = params.has("rank_cursor") || params.has("before_cursor");
      if (input.pinned && !result.items.length && !result.required_chars && !continuation)
        return { html: empty("No pinned entries match these filters.") };
      return { html: renderKnowledgeSearch(result, continuation) };
    }
    case "/api/context/detail": {
      const input = parseProjectInput(getKnowledgeSchema, {
        ...scope, ...repo, key: params.get("key") ?? "",
        ...(params.has("version") ? { version: Number(params.get("version")) } : {}),
      });
      return { html: renderKnowledgeDetail(bus.getKnowledge(input)) };
    }
    case "/api/context/compare": {
      for (const k of params.keys()) {
        if (!["project","team","repo_id","key","version"].includes(k) || params.getAll(k).length !== 1 || !params.get(k))
          throw new BusError("INVALID_INPUT","Invalid revision comparison parameters.");
      }
      const version = Number(params.get("version"));
      if (!/^[1-9]\d*$/.test(params.get("version") ?? "") || !Number.isSafeInteger(version) || version < 2)
        throw new BusError("INVALID_INPUT","Choose a revision with a previous version.");
      const input = parseProjectInput(getKnowledgeSchema,{...scope,...repo,key:params.get("key"),version});
      const after = bus.getKnowledge(input);
      const before = bus.getKnowledge({...input,version:version-1});
      if (!after || !before) return {html:empty(`Revision ${!after ? version : version-1} was not found in this scope.`)};
      const changes = compareKnowledgeRevisions(before,after);
      return {html:`<h3>Changes from v${version-1} to v${version}</h3>` + (changes.length ? changes.map(change =>
        `<section class="ctx-change"><h4>${e(change.label)}</h4><dl><div><dt>Before (v${version-1})</dt><dd><pre class="ctx-content">${e(change.before)}</pre></dd></div>
        <div><dt>After (v${version})</dt><dd><pre class="ctx-content">${e(change.after)}</pre></dd></div></dl></section>`).join("") : empty("No field changes."))};
    }
    case "/api/context/brief":
      if (params.has("query")) {
        if (params.getAll("query").length !== 1) throw new BusError("INVALID_INPUT", "Specify a single brief query.");
        const query = params.get("query")!.trim();
        return { html: renderFocusedBrief(bus.focusedProjectBrief({ ...scope, ...repo, query })) };
      }
      return { html: renderProjectContext(bus.projectContext(parseProjectInput(projectContextSchema, { ...scope, ...repo, ...limits }))) };
    case "/api/context/changes": {
      const input = parseProjectInput(knowledgeChangesSchema, { ...scope, ...repo, ...limits, after_cursor: Number(params.get("after_cursor") ?? 0) });
      const result = bus.knowledgeChanges(input);
      return { html: renderKnowledgeSearch(result, input.after_cursor > 0, "changes") };
    }
    case "/api/context/git": {
      const input = parseProjectInput(gitOverviewSchema, {
        ...scope, ...repo, limit: 50,
        ...(params.has("before_cursor") ? { before_cursor: params.get("before_cursor") } : {}),
        ...(params.get("clone_id") ? { clone_id: params.get("clone_id") } : {}),
        ...(params.get("worktree_id") ? { worktree_id: params.get("worktree_id") } : {}),
      });
      const result = bus.gitOverview(input);
      const owners = new Map<number, ContextTaskOwner>();
      for (const row of result.observations) {
        if (row.task_id === null || owners.has(row.task_id)) continue;
        try {
          const task = bus.getTask(row.task_id);
          if (task.project === input.project && task.team === (input.team ?? null)) owners.set(task.id, task);
        } catch { /* Deleted or unavailable task ownership remains unknown. */ }
      }
      return { html: renderGitOverview(result, owners, input.before_cursor !== undefined) };
    }
    default: throw new BusError("INVALID_INPUT", "Unknown context view");
  }
}

export function contextCss(): string {
  return `
.ctx-toolbar,.ctx-results,.ctx-command,#ctxScopeNotice{font-family:system-ui,-apple-system,sans-serif;letter-spacing:0}
.ctx-toolbar{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,max(128px,16%)),1fr));align-items:end;gap:10px 8px;padding:12px 14px;border-bottom:1px solid var(--line);container-type:inline-size}
.ctx-toolbar button{text-align:center}
.ctx-toolbar .ctx-browse{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:4px 12px}
.ctx-toolbar .ctx-browse button{display:inline-flex;align-items:center;gap:6px;border:0;border-radius:0;background:none;padding:4px 0;min-height:30px;color:var(--muted)}
.ctx-toolbar .ctx-browse button:hover,.ctx-toolbar .ctx-browse button[aria-pressed=true]{color:var(--accent)}
.ctx-toolbar .ctx-browse button[aria-pressed=true]{box-shadow:inset 0 -2px var(--accent)}
.ctx-toolbar .advanced{grid-column:1/-1;color:var(--muted);font-size:13px}
.advanced summary{cursor:pointer;padding:6px 0}
.advanced summary:hover{color:var(--accent)}
.advanced>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,140px),1fr));gap:10px}
.ctx-toolbar .advanced:not(:has(input:enabled,select:enabled)){display:none}
@container (min-width:264px){.ctx-toolbar label:has([name=budget_chars]:enabled){grid-column:span 2}}
#ctxScopeNotice{padding:10px 16px;color:var(--text);background:var(--panel-2);border-inline-start:3px solid var(--accent)}
.ctx-toolbar label{display:grid;gap:4px;font-size:12px;color:var(--muted);min-width:0;overflow-wrap:anywhere}
.ctx-toolbar input,.ctx-toolbar select{width:100%;min-width:0;background:var(--panel-2);border:1px solid var(--line);border-radius:6px;color:var(--text);font:inherit;font-size:13px;height:34px;padding:5px 8px}
.ctx-toolbar input::placeholder{color:var(--muted);opacity:1}
.ctx-toolbar [type=submit],.ctx-goal-editor [type=submit]{border-color:var(--accent);color:var(--text);background:color-mix(in srgb,var(--accent) 15%,var(--panel));font-weight:600}
.ctx-toolbar [type=submit]:hover,.ctx-goal-editor [type=submit]:hover{background:color-mix(in srgb,var(--accent) 24%,var(--panel))}
.ctx-toolbar.ctx-library{grid-template-columns:minmax(0,1fr);gap:8px;padding:10px 16px}
.ctx-library .ctx-browse{gap:2px 18px}
.ctx-search,.ctx-filters{display:flex;gap:8px;align-items:end}
.ctx-search .ctx-keywords{position:relative;flex:1}
.ctx-keywords svg{position:absolute;inset-inline-start:10px;top:50%;transform:translateY(-50%);pointer-events:none}
.ctx-keywords input[type=search]{padding-inline-start:34px;background:var(--panel)}
.ctx-search button[type=submit]{min-width:72px}
.ctx-search button[type=button]{display:grid;place-items:center;width:34px;padding:0;color:var(--muted)}
.ctx-filters{flex-wrap:wrap}
.ctx-filters label{flex:1 1 136px}
.ctx-library .advanced summary{width:fit-content;padding:3px 0;min-height:26px}
.ctx-library .advanced[open] summary{margin-bottom:5px}
.ctx-command:not([hidden]),.ctx-answer{display:inline-flex;align-items:center;gap:6px}
#mainFoot #ctxNewGoal{margin-inline-start:auto;border-color:transparent;background:none;color:var(--muted);padding:0 4px;min-height:30px;font:13px system-ui}
#mainFoot #ctxNewGoal:hover{color:var(--accent);text-decoration:underline}
#mainHead #ctxNewQuestion{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,var(--panel))}
@media(max-width:374px){
  #mainHead #ctxNewQuestion svg{display:none}
  #mainHead #ctxNewQuestion{padding-inline:6px}
}
@container (max-width:580px){
  .ctx-library .ctx-browse{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 8px}
  .ctx-library .ctx-browse button{justify-content:center;font-size:12px;min-height:34px}
  .ctx-filters label{flex-basis:calc(50% - 4px)}
  .ctx-library input,.ctx-goal-editor :is(input,textarea,select){font-size:16px}
  .ctx-library input::placeholder{font-size:13px}
  .ctx-library :is(input,select),.ctx-search button{min-height:38px}
  .ctx-search button[type=button]{width:38px}
  .ctx-search button[type=submit]{min-width:0}
}
.ctx-toolbar[hidden],.ctx-toolbar [hidden]{display:none}
.ctx-toolbar button,.ctx-actions button,.ctx-goal-editor button,.ctx-command{align-self:end;background:var(--panel-2);border:1px solid var(--line);border-radius:6px;color:var(--text);padding:6px 10px;min-height:34px;font:inherit;font-size:13px;cursor:pointer;white-space:normal;overflow-wrap:anywhere;max-width:100%}
.ctx-toolbar button:hover,.ctx-actions button:hover,.ctx-goal-editor button:hover,.ctx-command:hover{border-color:var(--blue)}
body.context-view .view-head{flex-wrap:wrap;gap:8px}body.context-view .view-head .vt{margin-right:auto}body.context-view .view-head .ctx-command{flex-shrink:0;white-space:nowrap;overflow-wrap:normal}
.ctx-goal-editor button:disabled{opacity:.55;cursor:default}
.ctx-toolbar :focus-visible,.ctx-results :focus-visible,.ctx-command:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ctx-results{padding:12px 16px 20px;container-type:inline-size;overflow-wrap:anywhere;font-size:13px;line-height:1.5}
.ctx-results :is(ol,ul){padding-inline-start:20px}
.ctx-results summary{padding:5px 0;cursor:pointer;color:var(--blue);font-size:13px}
.ctx-entry{padding:12px 0;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
.ctx-results>.ctx-entry:first-child{padding-top:0}
.ctx-row,.ctx-facts{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:2px 12px}
.ctx-row>*{min-width:0;max-width:100%}
.ctx-facts{justify-content:start;gap:2px 16px}
.ctx-meta strong{color:var(--text);font-weight:600}
.ctx-entry .ctx-row h3{margin:0}
.ctx-entry h3 .ctx-link{color:var(--text);min-height:26px}
.ctx-entry h3 .ctx-link:hover{color:var(--accent)}
.ctx-record{padding-block:16px}
.ctx-record h3{margin:3px 0;font-weight:600}
.ctx-record h3 button.ctx-link{display:block;text-align:start;max-width:100%;white-space:normal}
.ctx-record .ctx-summary,.ctx-detail>.ctx-summary{max-width:80ch;margin:3px 0 8px}
.ctx-record .ctx-facts,.ctx-detail .ctx-facts{gap:4px 12px;align-items:center}
.ctx-facts>span{max-width:100%;min-width:0}
.ctx-facts svg,.ctx-answer svg{width:14px;height:14px;vertical-align:-2px}
.ctx-facts svg{margin-inline-end:5px}
.ctx-facts .ctx-pin{color:var(--accent);font-weight:600}
.ctx-state,.ctx-kind{text-transform:capitalize}
.ctx-state{display:inline-flex;align-items:center;gap:6px;font-weight:600}
.ctx-state::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.ctx-state:is([data-state=active],[data-state=answered]){color:var(--green)}
.ctx-state:is([data-state=open],[data-state=proposed]){color:var(--amber)}
.ctx-record time,.ctx-history time{font-variant-numeric:tabular-nums;color:var(--muted);font-size:12px}
.ctx-answer{min-height:32px;font-weight:600}
.ctx-task-links{display:grid;grid-template-columns:auto 1fr;gap:2px 8px;margin:4px 0 0;font-size:12px}
.ctx-task-links dt{color:var(--muted)}
.ctx-task-links dd{margin:0;font-variant-numeric:tabular-nums}
.ctx-results .ctx-history{list-style:none;padding:0}
.ctx-history li,.ctx-results>.ctx-decision{position:relative;padding-inline-start:20px}
.ctx-history li{padding-block-end:14px}
.ctx-history li::before,.ctx-results>.ctx-decision::before{content:"";position:absolute;inset-inline-start:0;top:6px;border:2px solid var(--muted);width:9px;height:9px;border-radius:50%;box-sizing:border-box}
.ctx-results>.ctx-decision{padding-block:0 18px;border:0}
.ctx-history li:not(:last-child)::after,.ctx-results>.ctx-decision:not(:last-of-type)::after{content:"";position:absolute;inset-inline-start:4px;top:16px;bottom:-4px;border-inline-start:1px solid var(--line)}
.ctx-history time{display:inline-block;margin-inline-start:6px}
.ctx-history p{margin:3px 0}
.ctx-reference{display:grid;grid-template-columns:minmax(0,1fr);margin-block-end:16px}
.ctx-reference .ctx-content{font:13px/1.6 var(--mono)}
.ctx-reference .ctx-fields{grid-template-columns:minmax(0,25%) minmax(0,1fr)}
@container (min-width:760px){
  .ctx-reference{grid-template-columns:minmax(0,1fr) minmax(300px,34%);gap:24px}
  .ctx-reference section+section{border-inline-start:1px solid var(--line);padding-inline-start:20px}
  .ctx-question-fields,.ctx-decision .ctx-fields{grid-template-columns:150px minmax(0,1fr) 150px minmax(0,1fr)}
}
@container (max-width:420px){
  .ctx-reference .ctx-fields{grid-template-columns:minmax(0,1fr)}
  .ctx-task-links{grid-template-columns:fit-content(55%) minmax(0,1fr)}
  .ctx-record h3 button.ctx-link{min-height:34px}
}
.ctx-results>button.ctx-link,.ctx-results :is([data-git-cursor],[data-reservation-cursor]){min-height:36px;margin-top:4px}
.ctx-results>.ctx-actions{margin-bottom:6px}
.ctx-entry h3,.ctx-detail h2{font-size:15px;line-height:1.4;margin:5px 0 8px;letter-spacing:0}
.ctx-link{border:0;background:transparent;color:var(--blue);text-align:left;padding:0;font:inherit;cursor:pointer;overflow-wrap:anywhere}
.ctx-link:hover{text-decoration:underline}.ctx-summary{white-space:pre-wrap;font-size:13px;line-height:1.5;margin:5px 0}
.ctx-recovery-inspects{display:flex;gap:0 16px;flex-wrap:wrap;margin:6px 0}
.ctx-recovery-inspects>div{min-width:0}.ctx-recovery-inspects>div:has([aria-expanded=true]){flex-basis:100%}
.ctx-recovery-inspects>div>button,[data-recovery-page]{min-height:32px}
.ctx-recovery-inspects>div>section{border-inline-start:2px solid var(--line);padding-inline-start:10px}
.ctx-recovery-item>ul{line-height:1.6;margin:6px 0}
.ctx-recovery-item>ul li::marker{color:var(--muted)}
.ctx-meta,.ctx-note{font-size:12px;color:var(--muted);line-height:1.5;overflow-wrap:anywhere}.ctx-note{padding:5px 0}
.ctx-empty{padding:8px 0;color:var(--muted);font-size:13px}.ctx-results>.ctx-empty:first-child{padding-top:16px;color:var(--text)}
.ctx-section{font-size:15px;font-weight:650;padding:16px 0 4px}.ctx-section:first-child{padding-top:0}
.ctx-fields{display:grid;grid-template-columns:minmax(100px,160px) minmax(0,1fr);gap:4px 14px;font-size:13px;line-height:1.5;margin:10px 0}
@container (min-width:740px){.ctx-question>.ctx-fields,.ctx-goal>.ctx-fields,.ctx-reservation>.ctx-fields{grid-template-columns:150px minmax(0,1fr) 150px minmax(0,1fr)}}
@container (max-width:420px){.ctx-fields{grid-template-columns:minmax(0,1fr);gap:1px}.ctx-fields dt{margin-top:4px;font-size:12px}}
.ctx-fields dt{color:var(--muted)}.ctx-fields dd{margin:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.ctx-check-run{display:flex;align-items:center;gap:6px;min-height:26px;width:fit-content;max-width:100%}.ctx-check-run svg{flex:none}
.ctx-detail{padding:12px 0;overflow-wrap:anywhere}.ctx-detail h2{font-size:19px}.ctx-detail h3{font-size:14px;margin:16px 0 5px}
.ctx-next{margin:12px 0;padding:4px 12px;border-inline-start:3px solid var(--accent);background:var(--panel-2)}
.ctx-next h3{margin:4px 0}.ctx-next p{font-size:14px}
.ctx-content{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 var(--mono);margin:0}
[data-goal-attempts]{padding:4px 0 8px;min-width:0;overflow-wrap:anywhere}[data-goal-attempts] summary{cursor:pointer;color:var(--blue);padding:5px 0}[data-goal-attempts] button{max-width:100%;white-space:normal}
.ctx-change{padding:10px 0;border-top:1px solid var(--line)}.ctx-change h4{margin:0;font-size:13px}.ctx-change dl{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:6px 0}.ctx-change dt{font-size:12px;color:var(--muted)}.ctx-change dd{margin:4px 0}
@container (max-width:620px){.ctx-change dl{grid-template-columns:minmax(0,1fr)}}
.ctx-actions{display:flex;gap:8px;flex-wrap:wrap}.ctx-status{font-size:12px;color:var(--green)}.ctx-warning{color:var(--amber)}
.ctx-conflicts{padding:16px 0;border-bottom:1px solid var(--line);font-size:12px;color:var(--amber);overflow-wrap:anywhere}
.ctx-git details{font-size:13px}.ctx-git summary{cursor:pointer}.ctx-git li{overflow-wrap:anywhere;line-height:1.7}
.ctx-delivery-disclosure{margin:5px 0;min-width:0;overflow-wrap:anywhere}.ctx-delivery-stage{border-top:1px solid var(--line);padding:10px 0}.ctx-delivery-stage h4{margin:0;font-size:14px}.ctx-delivery-report{padding:10px 0}.ctx-delivery-report+.ctx-delivery-report{border-top:1px solid var(--line)}.ctx-delivery-report h5{margin:0;font-size:13px}.ctx-delivery-report dl{margin:8px 0}.ctx-delivery-report ul{padding-left:18px}
.ctx-goal ul{padding-left:20px;font-size:13px;line-height:1.7;overflow-wrap:anywhere}.ctx-goal-check{padding:8px 0;border-bottom:1px solid var(--line)}.ctx-goal-check h4{font-size:13px;margin:6px 0}.ctx-evidence a{color:var(--blue);overflow-wrap:anywhere}
[data-goal-list] h4{margin:12px 0 4px;font-size:13px}[data-goal-link]{border-bottom:1px solid var(--line);font-size:13px}[data-goal-link] summary{padding:8px 0;color:var(--blue);cursor:pointer}[data-goal-more]{margin-top:8px}
.ctx-goal-editor{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:16px 0;max-width:780px;min-width:0}.ctx-goal-editor h2{font-size:18px}.ctx-goal-editor h3{font-size:14px;margin:12px 0 0}.ctx-goal-editor label{display:grid;gap:5px;min-width:0;font-size:13px}.ctx-goal-editor input,.ctx-goal-editor textarea,.ctx-goal-editor select{width:100%;min-width:0;box-sizing:border-box;padding:9px;border:1px solid var(--line);border-radius:6px;background:var(--panel-2);color:var(--text);font:inherit}.ctx-goal-editor .ctx-checkbox{display:flex;align-items:center;gap:8px}.ctx-goal-editor input[type=checkbox]{width:auto}.ctx-goal-editor .ctx-ref,.ctx-goal-editor .ctx-checkpoint{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:10px 0;border-bottom:1px solid var(--line)}.ctx-goal-editor .ctx-check{display:grid;gap:8px;padding:12px 0;border-bottom:1px solid var(--line)}.ctx-goal-editor button{min-height:36px;justify-self:start;max-width:100%;white-space:normal}.ctx-goal-editor [role=alert]{color:var(--red)}
.ctx-goal-editor textarea{resize:vertical;font-size:13px;line-height:1.5}
.ctx-goal-editor :is(.ctx-ref,.ctx-check,.ctx-checkpoint)>*{min-width:0}
@container (min-width:610px){
  .ctx-goal-editor .ctx-ref{grid-template-columns:1fr 2fr 1fr auto;align-items:end}
  .ctx-goal-editor .ctx-checkpoint{grid-template-columns:1fr 1fr auto;align-items:end}
}




`;
}

export function contextClientJs(): string {
  return assessmentClientScript + gitAttentionClientScript + String.raw`
var contextUi={key:null,request:0,loadedAt:0,loadedClock:0,busy:false,resultScope:null,goalDraft:null,questionDraft:null};
// Child reads never advance the page request counter or change its navigation scope.
function contextChildRead(node,path,p,success,failure){
  var request=contextUi.request,key=contextUi.key,token={};node.childRead=token;
  function current(){return node.childRead===token&&node.isConnected&&contextUi.key===key&&(path==='git-delivery'?ui.sel.view==='git':['knowledge','decisions','questions'].includes(ui.sel.view)&&contextUi.request===request);}
  api('/api/context/'+path+'?'+p).then(function(result){
    if(!current())return;if(result.error)throw new Error(result.error.message);success(result.html);
  }).catch(function(error){if(current())failure(error.message||String(error));});
}
function contextDelivery(button){
  var more=button.hasAttribute('data-delivery-more');
  var node=more?button.parentElement:document.getElementById(button.getAttribute('aria-controls'));
  if(more){if(button.disabled)return;button.disabled=true;node.lastElementChild.textContent='Loading more reports...';}
  else{
    var open=button.getAttribute('aria-expanded')!=='true';button.setAttribute('aria-expanded',String(open));node.hidden=!open;
    if(!open){node.childRead=null;node.replaceChildren();return;}node.textContent='Loading delivery evidence...';
  }
  contextChildRead(node,'git-delivery',new URLSearchParams(more?button.dataset.deliveryMore:button.dataset.deliveryOpen),function(html){
    if(more){node.insertAdjacentHTML('beforebegin',html);node.remove();}else node.innerHTML=html;
  },function(message){
    if(more)button.disabled=false;(more?node.lastElementChild:node).textContent='Unable to load delivery evidence: '+message;
  });
}
function contextCompare(button){
  var panel=document.getElementById(button.getAttribute('aria-controls')),open=button.getAttribute('aria-expanded')!=='true';
  button.setAttribute('aria-expanded',String(open));panel.hidden=!open;
  if(!open){panel.childRead=null;panel.replaceChildren();return;}
  panel.textContent='Loading comparison...';
  contextChildRead(panel,'compare',new URLSearchParams(button.dataset.compare),function(html){panel.innerHTML=html;},
    function(message){panel.textContent='Unable to compare revisions: '+message;});
}
function contextGoalMore(button){
  if(button.disabled)return;
  var kind=button.closest('[data-goal-list]').dataset.goalList,p=new URLSearchParams(button.closest('[data-goal-scope]').dataset.goalScope);
  p.set('kind',kind);p.set('before_'+kind+'_id',button.dataset.goalMore);
  var footer=button.parentElement,status=footer.querySelector('[role=status]');
  button.disabled=true;status.textContent=' Loading...';
  contextChildRead(button,'goal-links',p,function(html){
    footer.insertAdjacentHTML('beforebegin',html);footer.remove();
  },function(message){button.disabled=false;status.textContent=' '+message;});
}
function contextGoalExpand(row,button){
  var body=row.querySelector('[data-link-detail]'),p=new URLSearchParams(row.dataset.goalLink);
  if(!row.open){body.childRead=null;body.replaceChildren();return;}
  var path=row.closest('[data-goal-list]').dataset.goalList+'s';
  if(button&&button.hasAttribute('data-decision-id')){path='decisions';p.set('id',button.dataset.decisionId);}
  if(button&&button.dataset.questionEvents)p.set('before_event_id',button.dataset.questionEvents);
  body.textContent='Loading...';
  contextChildRead(body,path,p,function(html){if(row.open)body.innerHTML=html;},function(message){body.textContent=message;});
}
function contextQuestionCurrent(draft){var f=document.getElementById('ctxForm');return contextUi.questionDraft===draft&&contextUi.request===draft.request&&contextUi.key===draft.key&&JSON.stringify([ui.sel.view,ui.sel.project,ui.sel.team])===draft.selection&&['knowledge','decisions','questions'].includes(ui.sel.view)&&draft.form.isConnected&&f&&['project','team','repo_id','area'].every(function(k){return f.elements[k].value===draft.formScope[k];});}
function contextQuestionInstall(result,request,key){
  var box=document.getElementById('ctxResults');box.innerHTML=result.html;var base=document.getElementById('ctxForm');base.hidden=true;
  var form=document.getElementById('ctxQuestionEditor'),formScope={};['project','team','repo_id','area'].forEach(function(k){formScope[k]=base.elements[k].value;});
  var draft={form:form,formScope:formScope,scope:result.scope,action:result.action,question:result.question,target:result.target,canSubmit:result.can_submit,token:result.write_token,request:request,key:key,selection:JSON.stringify([ui.sel.view,ui.sel.project,ui.sel.team])};contextUi.questionDraft=draft;
  form.onsubmit=function(ev){ev.preventDefault();contextQuestionSave(draft);};
  form.onclick=function(ev){var b=ev.target.closest('button');if(!b)return;
    if(b.hasAttribute('data-question-discard')){contextUi.questionDraft=null;contextLoad();}
    if(b.hasAttribute('data-question-latest'))contextQuestionLatest(draft);
    if(b.hasAttribute('data-question-reload')&&draft.latest&&confirm('Discard this draft and load the latest question?'))contextQuestionInstall(draft.latest,draft.request,draft.key);
  };var first=form.querySelector('textarea,input:not([type=hidden])');if(first)first.focus();
}
function contextQuestionOpen(action,id){
  if((contextUi.questionDraft||contextUi.goalDraft)&&!confirm('Discard the current draft?'))return;
  var base=document.getElementById('ctxForm');if(!base||!contextValidScope(base))return;
  if(action==='open')contextApplyScope(contextParams());
  var p=new URLSearchParams();['project','team','repo_id','area'].forEach(function(k){var v=base.elements[k].value;if(v)p.set(k,v);});p.set('action',action);if(id)p.set('id',id);
  var request=++contextUi.request,key=contextUi.key,box=document.getElementById('ctxResults');contextUi.questionDraft=null;contextUi.goalDraft=null;box.textContent='Loading question form...';
  fetch('/api/context/question-form?'+p,{headers:{'x-agent-bus-ui':'read'},cache:'no-store'}).then(function(r){return r.json();}).then(function(result){
    if(request!==contextUi.request||key!==contextUi.key||!box.isConnected)return;if(result.error)throw new Error(result.error.message);contextQuestionInstall(result,request,key);
  }).catch(function(error){if(request===contextUi.request&&key===contextUi.key&&box.isConnected){base.hidden=false;box.textContent=error.message;}});
}
function contextQuestionLatest(draft){
  var p=new URLSearchParams(draft.scope);p.set('action',draft.action);if(draft.question)p.set('id',draft.question.id);
  fetch('/api/context/question-form?'+p,{headers:{'x-agent-bus-ui':'read'},cache:'no-store'}).then(function(r){return r.json();}).then(function(result){
    if(!contextQuestionCurrent(draft))return;if(result.error)throw new Error(result.error.message);draft.latest=result;
    draft.form.querySelector('#ctxQuestionLatest').textContent=result.question?'Latest: v'+result.question.version+' / '+result.question.state+'\n'+result.question.question+(result.target?'\nCurrent decision #'+result.target.id+': '+result.target.decision:''):'No matching saved question in this form.';
    draft.form.querySelector('[data-question-reload]').hidden=false;
  }).catch(function(error){if(contextQuestionCurrent(draft))draft.form.querySelector('#ctxQuestionNotice').textContent=error.message;});
}
function contextQuestionSave(draft){
  if(!contextQuestionCurrent(draft)||draft.saving||draft.conflict||!draft.canSubmit||!draft.form.reportValidity())return;
  var form=draft.form,body=Object.assign({},draft.scope,{action:draft.action});
  if(draft.action==='open'){
    ['key','question','decision_maker'].forEach(function(k){body[k]=form.elements[k].value;});
    ['task_id','duplicate_of'].forEach(function(k){var v=form.elements[k].value.trim();if(v)body[k]=Number(v);});if(form.elements.goal_id.value.trim())body.goal_id=form.elements.goal_id.value.trim();
    var blockers=form.elements.blocking_task_ids,raw=blockers.value.trim();
    if(raw){
      var parts=raw.split(',').map(function(s){return s.trim();}),ids=parts.map(Number),error='';
      if(parts.length>32)error='Enter at most 32 blocking task IDs.';
      else if(parts.some(function(s,i){return !/^\d+$/.test(s)||!Number.isSafeInteger(ids[i])||ids[i]<1;}))error='Enter positive whole task IDs separated by commas.';
      else if(new Set(ids).size!==ids.length)error='Each blocking task ID must appear only once.';
      if(error){
        blockers.closest('details').open=true;blockers.setCustomValidity(error);blockers.reportValidity();
        blockers.oninput=function(){blockers.setCustomValidity('');};return;
      }
      body.blocking_task_ids=ids;
    }
  }else{
    body.question_id=draft.question.id;body.expected_version=draft.question.version;body.takeover=!!(form.elements.takeover&&form.elements.takeover.checked);
    if(draft.action==='answer'){body.expected_decision_id=draft.target?draft.target.id:null;body.summary=form.elements.summary.value;body.answer=form.elements.answer.value;}
    else body.reason=form.elements.reason.value;
  }
  var notice=form.querySelector('#ctxQuestionNotice');notice.textContent='Saving...';notice.setAttribute('role','status');draft.saving=true;
  form.querySelectorAll('input,textarea,button').forEach(function(c){c.disabled=true;});
  fetch('/api/context/question-write',{method:'POST',headers:{'content-type':'application/json','x-agent-bus-ui':draft.token},body:JSON.stringify(body),cache:'no-store'}).then(function(r){return r.json().then(function(result){if(result.error){var error=new Error(result.error.message);error.status=r.status;throw error;}return result;});}).then(function(result){
    if(!contextQuestionCurrent(draft))return;contextUi.questionDraft=null;contextUi.resultScope=new URLSearchParams(draft.scope).toString();contextQuestionDetail(result.question.id);
  }).catch(function(error){if(!contextQuestionCurrent(draft))return;draft.conflict=error.status===409;notice.textContent=draft.conflict?'Question or answer changed. Your draft is preserved. Inspect the latest state.':error.message;notice.setAttribute('role','alert');form.querySelector('[data-question-latest]').hidden=!draft.conflict;}).finally(function(){draft.saving=false;form.querySelectorAll('input,textarea,button').forEach(function(c){c.disabled=false;});form.querySelector('[type=submit]').disabled=!!draft.conflict||!draft.canSubmit;});
}
function contextGoalCurrent(draft){var f=document.getElementById('ctxForm');return contextUi.goalDraft===draft&&contextUi.request===draft.request&&contextUi.key===draft.key&&JSON.stringify([ui.sel.view,ui.sel.project,ui.sel.team])===draft.selection&&['knowledge','decisions','questions'].includes(ui.sel.view)&&draft.form.isConnected&&f&&['project','team','repo_id'].every(function(k){return f.elements[k].value===draft.formScope[k];});}
function contextGoalInstall(result,request,key){
  var box=document.getElementById('ctxResults');box.innerHTML=result.html;document.getElementById('ctxForm').hidden=true;
  var form=document.getElementById('ctxGoalEditor'), goal=result.goal;
  var formScope={};['project','team','repo_id'].forEach(function(k){formScope[k]=document.getElementById('ctxForm').elements[k].value;});
  var draft={form:form,scope:result.scope,formScope:formScope,selection:JSON.stringify([ui.sel.view,ui.sel.project,ui.sel.team]),original:goal&&goal.data,record:goal&&goal.record,token:result.write_token,request:request,key:key,expected:goal&&goal.record?goal.record.version:0};contextUi.goalDraft=draft;
  form.elements.goal_id.readOnly=!!draft.record;
  form.onsubmit=function(ev){ev.preventDefault();contextGoalSave(draft);};
  form.onclick=function(ev){var button=ev.target.closest('button');if(!button)return;
    var add=function(template,target){target.appendChild(document.getElementById(template).content.cloneNode(true));};
    if(button.hasAttribute('data-goal-cancel')){contextUi.goalDraft=null;contextLoad();}
    if(button.hasAttribute('data-add-goal-ref'))add('ctxRefTemplate',document.getElementById('ctxGoalRefs'));
    if(button.hasAttribute('data-add-check-ref'))add('ctxRefTemplate',button.closest('.ctx-check').querySelector('[data-check-refs]'));
    if(button.hasAttribute('data-add-goal-check'))add('ctxCheckTemplate',document.getElementById('ctxGoalChecks'));
    if(button.hasAttribute('data-add-cursor'))add(button.dataset.addCursor==='thread'?'ctxThreadTemplate':'ctxTaskTemplate',document.getElementById('ctxGoalCursors'));
    if(button.hasAttribute('data-goal-remove'))button.parentElement.remove();
    if(button.hasAttribute('data-remove-check'))button.closest('.ctx-check').remove();
    if(button.hasAttribute('data-goal-latest'))contextGoalLatest(draft);
    if(button.hasAttribute('data-goal-reload')&&draft.latest&&confirm('Discard this draft and edit the latest revision?'))contextGoalInstall(draft.latest,draft.request,draft.key);
  };form.elements.title.focus();
}
function contextGoalOpen(edit){
  if((contextUi.goalDraft||contextUi.questionDraft)&&!confirm('Discard the current draft?'))return;
  var form=document.getElementById('ctxForm');if(!form||!contextValidScope(form))return;
  var p=new URLSearchParams(edit?contextUi.detailScope:contextParams());var clean=new URLSearchParams();
  if(!edit)contextApplyScope(p);
  ['project','team','repo_id'].forEach(function(k){if(p.get(k))clean.set(k,p.get(k));});
  if(edit)clean.set('goal_id',(p.get('key')||'').slice('__goal_status__/'.length));
  var request=++contextUi.request,key=contextUi.key,box=document.getElementById('ctxResults');contextUi.goalDraft=null;contextUi.questionDraft=null;box.textContent='Loading goal form...';
  fetch('/api/context/goal-form?'+clean,{headers:{'x-agent-bus-ui':'read'},cache:'no-store'}).then(function(r){return r.json();}).then(function(result){
    if(contextUi.request!==request||contextUi.key!==key||!box.isConnected)return;
    if(result.error)throw new Error(result.error.message);contextGoalInstall(result,request,key);
  }).catch(function(error){if(contextUi.request===request&&contextUi.key===key&&box.isConnected){form.hidden=false;box.textContent=error.message;}});
}
function contextGoalLatest(draft){
  var p=new URLSearchParams(draft.scope);p.set('goal_id',draft.form.elements.goal_id.value);
  fetch('/api/context/goal-form?'+p,{headers:{'x-agent-bus-ui':'read'},cache:'no-store'}).then(function(r){return r.json();}).then(function(result){
    if(!contextGoalCurrent(draft))return;if(result.error)throw new Error(result.error.message);
    draft.latest=result;document.getElementById('ctxGoalLatest').textContent='Latest revision v'+result.goal.record.version+'\n'+result.goal.data.summary;
    draft.form.querySelector('[data-goal-reload]').hidden=false;
  }).catch(function(error){if(contextGoalCurrent(draft))document.getElementById('ctxGoalNotice').textContent=error.message;});
}
function contextGoalSave(draft){
  if(!contextGoalCurrent(draft)||draft.saving||draft.conflict||!draft.form.reportValidity())return;
  var form=draft.form, read=function(name){return form.elements[name].value;}, original=draft.original||{}, data={state:read('state')};
  ['objective','summary','next_action'].forEach(function(k){data[k]=read(k).trim();});
  ['environment','source_revision','deployed_revision'].forEach(function(k){data[k]=read(k).trim()||null;});
  ['done','blockers','risks','waiting_on','pending_questions'].forEach(function(k){var old=original[k]||[],text=read(k);data[k]=text===old.join('\n')?old:text.split('\n').map(function(s){return s.trim();}).filter(Boolean);});
  data.task_ids=read('task_ids').trim()?read('task_ids').trim().split(/[\s,]+/).map(Number):[];
  var refs=function(target){return Array.from(target.children).map(function(row){var ref={source:row.querySelector('[name=source]').value,ref:row.querySelector('[name=ref]').value.trim()};var label=row.querySelector('[name=label]').value.trim();if(label)ref.label=label;return ref;});};
  data.evidence=refs(document.getElementById('ctxGoalRefs'));
  data.checks=Array.from(document.getElementById('ctxGoalChecks').children).map(function(row){return {label:row.querySelector('[name=check_label]').value.trim(),result:row.querySelector('[name=result]').value,revision:row.querySelector('[name=revision]').value.trim()||null,environment:row.querySelector('[name=check_environment]').value.trim()||null,evidence:refs(row.querySelector('[data-check-refs]'))};});
  data.coverage={threads:[],tasks:[]};Array.from(document.getElementById('ctxGoalCursors').children).forEach(function(row){var key=row.querySelector('[name=stream]').value.trim(),through=Number(row.querySelector('[name=through]').value);if(row.dataset.kind==='thread')data.coverage.threads.push({thread_id:key,through_message_id:through});else data.coverage.tasks.push({task_id:Number(key),through_event_id:through});});
  var body=Object.assign({},draft.scope,{goal_id:read('goal_id').trim(),title:read('title').trim(),expected_version:draft.expected,archived:form.elements.archived.checked,takeover:!!(form.elements.takeover&&form.elements.takeover.checked),data:data});
  var notice=document.getElementById('ctxGoalNotice');notice.textContent='Saving...';notice.setAttribute('role','status');draft.saving=true;
  form.querySelectorAll('input,select,textarea,button').forEach(function(c){c.disabled=true;});
  fetch('/api/context/goal-write',{method:'POST',headers:{'content-type':'application/json','x-agent-bus-ui':draft.token},body:JSON.stringify(body),cache:'no-store'}).then(function(r){return r.json().then(function(result){if(result.error){var error=new Error(result.error.message);error.status=r.status;throw error;}return result;});}).then(function(result){
    if(!contextGoalCurrent(draft))return;contextUi.goalDraft=null;contextUi.resultScope=new URLSearchParams(draft.scope).toString();contextUi.detailScope=null;contextDetail({knowledgeKey:result.record.key,repo:result.record.repo_id||'',version:0});
  }).catch(function(error){if(!contextGoalCurrent(draft))return;draft.conflict=error.status===409;notice.textContent=draft.conflict?'Version conflict. Your draft is preserved. Review the latest revision.':error.message;notice.setAttribute('role','alert');form.querySelector('[data-goal-latest]').hidden=!draft.conflict;}).finally(function(){if(contextGoalCurrent(draft)){draft.saving=false;form.querySelectorAll('input,select,textarea,button').forEach(function(c){c.disabled=false;});form.querySelector('[type=submit]').disabled=!!draft.conflict;}});
}
function contextFreshness(){document.querySelectorAll('[data-git-age]').forEach(function(node){if(node.dataset.gitClock===undefined)node.dataset.gitClock=String(contextUi.loadedClock);var stale=node.dataset.gitStale==='true'||Number(node.dataset.gitAge)+Math.max(0,performance.now()-Number(node.dataset.gitClock))>Number(node.dataset.gitThreshold);var unknown=node.dataset.gitStatus==='unknown';node.textContent=stale?'Stale / current state unknown':unknown?'Unknown':'Observed '+node.dataset.gitStatus;node.classList.toggle('ctx-warning',stale||node.dataset.gitStatus!=='clean');});document.querySelectorAll('[data-goal-age]').forEach(function(node){if(node.dataset.goalClock===undefined)node.dataset.goalClock=String(contextUi.loadedClock);var stale=node.dataset.goalStale==='true'||Number(node.dataset.goalAge)+Math.max(0,performance.now()-Number(node.dataset.goalClock))>300000;node.textContent=stale?'Stale / recheck current evidence':'Recently updated / not independently verified';node.classList.toggle('ctx-warning',stale);});}
function renderContextView(){
  var key=JSON.stringify([ui.sel.view,ui.sel.project,ui.sel.team]);
  if(contextUi.key===key&&document.getElementById('ctxForm')){contextFreshness();return;}
  contextUi.key=key;contextUi.request++;contextUi.busy=false;contextUi.goalDraft=null;contextUi.questionDraft=null;
  contextUi.resultScope=null;contextUi.detailScope=null;
  var git=ui.sel.view==='git';
  var direct=document.documentElement.dataset.busV2==='true';
  var title={git:'Git tracking',decisions:'Decision log',questions:'Questions for owners',knowledge:'Saved knowledge'}[ui.sel.view];
  document.getElementById('mainHead').innerHTML='<div class="view-head"><h2 class="vt">'+title+'</h2>'+(git?'<span class="vsub">read-only</span>':
    '<button type="button" id="ctxNewGoal" class="ctx-command" onclick="contextGoalOpen(false)">${icons["list-checks"]}New goal</button>'+
    '<button type="button" id="ctxNewQuestion" class="ctx-command" onclick="contextQuestionOpen(\'open\')" hidden>${icons["message-square-text"]}New question</button>')+'</div>';
  document.getElementById('mainFoot').innerHTML='<span class="count" id="ctxStamp">Not loaded</span>';
  var option=function(v,label){return '<option value="'+esc(v)+'">'+esc(label||v)+'</option>';};
  var choice=function(v){return option(v,v.charAt(0).toUpperCase()+v.slice(1).replace(/_/g,' '));};
  var scopeFields=
    '<label>Project<input name="project" required list="ctxProjects" placeholder="Choose a project" autocomplete="off"></label><datalist id="ctxProjects">'+(ui.scopes.projects||[]).filter(function(p){return p.project&&p.project!=='*'&&p.project!=='__null__';}).map(function(p){return option(p.project);}).join('')+'</datalist>'+
    '<label>Team<input name="team" list="ctxTeams" placeholder="Unteamed only" autocomplete="off"></label><datalist id="ctxTeams"></datalist><label>Repository<input name="repo_id" placeholder="All repositories" autocomplete="off"></label>';
  var submit='<button type="submit">Apply</button>';
  var toolbar=git?scopeFields+'<label>Git view<select name="mode"><option value="git">Worktrees</option><option value="edit-reservations">Edit reservations</option></select></label><label>Clone<input name="clone_id" autocomplete="off"></label><label>Worktree<input name="worktree_id" autocomplete="off"></label><label hidden>Reservation state<select name="state" disabled><option value="active">Active</option><option value="expired">Expired</option><option value="released">Released</option><option value="all">All states</option></select></label>'+submit:
    '<div class="ctx-search">'+
      '<label class="ctx-keywords">${icons.search}<input name="query" type="search" aria-label="Search"></label>'+
      '<label class="ctx-keywords" hidden>${icons.search}<input type="search" name="brief_query" aria-label="Search brief" disabled maxlength="500" autocomplete="off" placeholder="Keywords, path or task ID"></label>'+
      submit+'<button type="button" id="ctxClear">${icons.x}</button></div>'+
    '<div class="ctx-filters">'+
      '<label>View<select name="mode" aria-label="View"><option value="knowledge">Entries</option><option value="goals">Goal status</option><option value="decisions">Decisions</option><option value="questions">Owner questions</option><option value="brief">Project brief</option><option value="changes">Revisions</option><option value="assessment-changes">Assessment changes</option></select></label>'+
      '<label>Kind<select name="kind" aria-label="Kind"><option value="">All kinds</option>'+${JSON.stringify(KNOWLEDGE_KINDS)}.map(choice).join('')+'</select></label>'+
      '<label>Status<select name="status" aria-label="Status"><option value="">Current entries</option>'+${JSON.stringify(KNOWLEDGE_STATUSES)}.map(choice).join('')+'</select></label>'+
      '<label hidden>Decision status<select name="decision_status" aria-label="Decision status" disabled><option value="active">Active</option><option value="superseded">Superseded</option><option value="all">All history</option></select></label>'+
      '<label hidden>Question state<select name="question_state" aria-label="Question state" disabled><option value="open">Open</option><option value="answered">Answered</option><option value="cancelled">Cancelled</option><option value="all">All history</option></select></label>'+
      scopeFields+'<label hidden>Area<input name="area" disabled></label></div>'+
    '<details class="advanced"><summary>More filters</summary><div>'+
    '<label>Path<input name="path" autocomplete="off"></label>'+
    '<label>Cited commit<input name="commit" pattern="[0-9a-fA-F]{7,64}" title="Exact commit reference: 7 to 64 hexadecimal characters" autocomplete="off" spellcheck="false" autocapitalize="none"></label>'+
    '<label>Search order<select name="order"><option value="recent">Recent</option><option value="relevance">Relevance</option></select></label>'+
    '</div></details>';
  document.getElementById('mainBody').innerHTML='<form id="ctxForm" aria-label="'+title+'" class="ctx-toolbar'+(git?'':' ctx-library')+'">'+toolbar+
    '</form><p id="ctxScopeNotice" class="ctx-meta" hidden></p><div class="ctx-results" id="ctxResults" aria-live="polite"></div>';
  var form=document.getElementById('ctxForm');
  if(git){
    form.elements.mode.insertAdjacentHTML('beforeend','<option value="git-attention">Recovery review</option>');
    form.elements.mode.setAttribute('aria-label','Git view');
    form.querySelector('[type=submit]').insertAdjacentHTML('beforebegin','<label hidden>Review section<select name="section" aria-label="Review section" disabled><option value="worktrees">Worktrees</option><option value="expired_reservations">Expired reservations</option><option value="completed_tasks">Tasks recorded completed</option></select></label><label hidden>Target ref<input name="target_ref" maxlength="300" autocomplete="off" disabled></label><label hidden>Stale after (ms)<input name="stale_after_ms" type="number" min="1000" max="604800000" value="300000" disabled></label><label hidden>Page size<input name="limit" type="number" min="1" max="50" value="20" disabled></label><label hidden>Page budget (characters)<input name="budget_chars" type="number" min="512" max="64000" value="12000" disabled></label>');
  }
  if(ui.sel.view==='knowledge'){
    form.elements.mode.add(new Option('Pinned entries','pinned'),1);
    var browse=document.createElement('div');
    browse.className='ctx-browse';browse.setAttribute('role','group');browse.setAttribute('aria-label','Browse memory');
    browse.innerHTML='<button type="button" data-browse="knowledge">${icons["book-open"]}Entries</button>'+
      '<button type="button" data-browse="pinned">${icons.layers}Pinned</button>'+
      '<button type="button" data-browse="brief">${icons["list-checks"]}Project brief</button>'+
      '<button type="button" data-browse="changes">${icons.history}Revisions</button>';
    browse.onclick=function(ev){
      var button=ev.target.closest('button');if(!button)return;
      form.elements.mode.value=button.dataset.browse;
      form.elements.mode.dispatchEvent(new Event('change'));
    };
    form.prepend(browse);
  }
  form.elements.project.value=ui.sel.project&&ui.sel.project!=='*'&&ui.sel.project!=='__null__'?ui.sel.project:'';
  form.elements.team.value=ui.sel.team&&ui.sel.team!=='__null__'&&ui.sel.team!=='*'?ui.sel.team:'';
  function updateTeams(){
    var project=(ui.scopes.projects||[]).find(function(row){return row.project===form.elements.project.value;});
    document.getElementById('ctxTeams').innerHTML=(project&&project.teams||[]).filter(function(t){return t.team&&t.team!=='*'&&t.team!=='__null__';}).map(function(t){return option(t.team);}).join('');
  }
  updateTeams();
  form.elements.project.addEventListener('input',updateTeams);
  form.elements.project.addEventListener('change',function(){
    var team=form.elements.team;
    var project=(ui.scopes.projects||[]).find(function(row){return row.project===form.elements.project.value;});
    if(project&&team.value&&!(project.teams||[]).some(function(t){return t.team===team.value;})){
      team.value='';
      team.dispatchEvent(new Event('input',{bubbles:true}));
    }
  });
  var clear=document.getElementById('ctxClear');
  var filterTimer,gitFilters;
  if(direct){
    // Keep the header scope in FormData for paging and evidence reads.
    ['project','team'].forEach(function(k){
      form.elements[k].readOnly=true;
      form.elements[k].closest('label').hidden=true;
    });
    form.querySelector('[type=submit]').hidden=true;
    if(!form.elements.project.value){
      form.hidden=true;
      document.querySelectorAll('#ctxNewGoal,#ctxNewQuestion').forEach(function(b){b.hidden=true;});
      document.getElementById('ctxResults').textContent='Choose a project above to see '+title.toLowerCase()+'.';
      return;
    }
  }
  if(git){
    clear=document.createElement('button');
    clear.type='button';clear.textContent='Clear filters';clear.title='Keep the project, team, repository and area';
    form.appendChild(clear);
    if(direct){
      gitFilters=document.createElement('button');
      gitFilters.type='button';
      gitFilters.setAttribute('aria-expanded','false');
      gitFilters.onclick=function(){
        gitFilters.setAttribute('aria-expanded',String(gitFilters.getAttribute('aria-expanded')!=='true'));
        showGitFilters();
      };
      form.prepend(form.elements.mode.closest('label'),gitFilters);
      showGitFilters();
    }
  }else{
    var more=form.querySelector('.advanced');
    var extras=['path','commit','order'].map(function(k){return form.elements[k];});
    extras.forEach(function(field){field.oninvalid=function(){more.open=true;};});
    var countFilters=function(){
      var count=extras.filter(function(f){return !f.disabled&&(f.tagName==='SELECT'?f.selectedIndex>0:!!f.value);}).length;
      more.firstElementChild.textContent='More filters'+(count?' ('+count+')':'');
    };
    more.addEventListener('input',countFilters);
  }
  clear.onclick=function(){
    ['query','brief_query','order','commit','decision_status','question_state','path','kind','status','clone_id','worktree_id','state','section','stale_after_ms','limit','budget_chars'].forEach(function(k){
      var field=form.elements[k];if(!field||field.disabled)return;
      if(field.tagName==='SELECT')field.selectedIndex=0;else field.value=field.defaultValue;
    });
    if(!git){requireKeywords();countFilters();updateRepositoryHint();}
    if(direct){
      form.elements.repo_id.value='';
      if(git){form.elements.target_ref.value='';showGitFilters();}
      else form.elements.area.value='';
      invalidate();loadFilters();return;
    }
    invalidate();contextLoad();
  };
  form.onsubmit=function(ev){
    ev.preventDefault();
    if(direct)loadFilters();else contextLoad(null,true);
  };
  function showGitFilters(){
    var overview=form.elements.mode.value==='git';
    var expanded=!overview||gitFilters.getAttribute('aria-expanded')==='true';
    var count=['repo_id','clone_id','worktree_id'].filter(function(k){return form.elements[k].value;}).length;
    gitFilters.hidden=!overview;
    form.classList.toggle('git-summary',overview&&!expanded);
    gitFilters.textContent='Filters'+(count?' ('+count+')':'');
    clear.hidden=!expanded;
    clear.title='Clear filters';
    form.elements.repo_id.closest('label').hidden=!expanded;
    ['clone_id','worktree_id'].forEach(function(k){form.elements[k].closest('label').hidden=!overview||!expanded;});
  }
  function loadFilters(){
    clearTimeout(filterTimer);
    if(!form.isConnected||form.hidden||key!==contextUi.key)return;
    var mode=form.elements.mode.value;
    if(mode==='git-attention'&&(!form.elements.repo_id.value.trim()||!form.elements.target_ref.value.trim())){
      results.textContent='Select an exact repository and target ref for recovery review.';return;
    }
    if(mode==='edit-reservations'&&!form.elements.repo_id.value.trim()){
      results.textContent='Select a repository to view edit reservations.';return;
    }
    if(!form.checkValidity()){
      results.textContent=form.querySelector(':invalid')?.validationMessage||'Check the highlighted filters.';return;
    }
    contextLoad();
  }
  function updateRepositoryHint(){
    var mode=form.elements.mode.value;
    var exact=mode==='questions'||(mode==='brief'&&form.elements.brief_query.value.trim());
    form.elements.repo_id.placeholder=exact?'Project-level only':'All repositories';
  }
  function requireKeywords(){var ranked=['knowledge','pinned'].includes(form.elements.mode.value)&&form.elements.order.value==='relevance';var q=form.elements.query;q.required=ranked;q.setCustomValidity(ranked&&!q.value.trim()?'Enter keywords for relevance order.':'');}
  function invalidate(){
    contextUi.request++;contextUi.busy=false;contextUi.goalDraft=null;contextUi.questionDraft=null;contextUi.resultScope=null;contextUi.detailScope=null;
    document.getElementById('ctxStamp').textContent='Not loaded';document.getElementById('ctxScopeNotice').hidden=true;
    var box=document.getElementById('ctxResults');
    clearTimeout(filterTimer);
    var message=direct?'Loading...':form.elements.mode.value==='brief'?'':'Apply the selected scope.';
    if(box.textContent!==message)box.textContent=message;
  }
  ['project','team','repo_id','area','query','brief_query','order','commit','decision_status','question_state','path','kind','status','clone_id','worktree_id','state','section','target_ref','stale_after_ms','limit','budget_chars'].forEach(function(k){
    var field=form.elements[k];
    if(field)field.addEventListener(direct&&field.tagName==='SELECT'?'change':'input',function(){
      if(k==='query'||k==='order')requireKeywords();
      if(form.elements.mode.value==='brief'){
        if(['project','team','repo_id'].includes(k))form.elements.brief_query.value='';
        updateRepositoryHint();
      }
      invalidate();
      if(direct){
        if(git)showGitFilters();
        if(this.tagName==='SELECT')loadFilters();
        else filterTimer=setTimeout(loadFilters,300);
      }
    });
  });
  function configureMode(){
    var mode=form.elements.mode.value;
    var filters={knowledge:['query','path','kind','status','commit','order'],goals:['query','status'],brief:['brief_query'],
      decisions:['query','area','decision_status'],questions:['query','area','question_state']};
    form.querySelectorAll('[data-browse]').forEach(function(b){b.setAttribute('aria-pressed',String(b.dataset.browse===mode));});
    var entries=mode==='knowledge'||mode==='pinned';
    var active=entries?filters.knowledge:filters[mode]||[];
    if(!entries){form.elements.commit.value='';form.elements.order.value='recent';}
    if(mode!=='brief')form.elements.brief_query.value='';
    clear.title=mode==='brief'?'Clear search':'Clear filters';
    clear.setAttribute('aria-label',clear.title);
    form.elements.query.placeholder=mode==='questions'?'Question or key':mode==='decisions'?'Decision or source':mode==='goals'?'Search goals':'Search entries';
    updateRepositoryHint();
    form.elements.area.placeholder='No area';
    requireKeywords();
    var commands=['questions','decisions'].includes(mode)?document.getElementById('mainFoot'):document.querySelector('#mainHead .view-head');
    commands.appendChild(document.getElementById('ctxNewGoal'));
    document.getElementById('ctxNewQuestion').hidden=mode!=='questions';
    clear.hidden=!active.length;
    ['query','brief_query','path','kind','status','commit','order','area','decision_status','question_state'].forEach(function(n){
      var field=form.elements[n];field.disabled=!active.includes(n);field.closest('label').hidden=field.disabled;
    });
    countFilters();
  }
  if(['decisions','questions'].includes(ui.sel.view)){
    form.elements.mode.value=ui.sel.view;
    form.elements.mode.closest('label').hidden=true;
  }
  if(!git){
    configureMode();
    form.elements.mode.onchange=function(){invalidate();configureMode();contextLoad();};
    if(!direct)['kind','status','decision_status','question_state'].forEach(function(k){
      form.elements[k].onchange=function(){if(form.elements.project.value&&form.checkValidity())contextLoad();};
    });
  }
  else form.elements.mode.onchange=function(){
    invalidate();var reservations=form.elements.mode.value==='edit-reservations',recovery=form.elements.mode.value==='git-attention';
    ['clone_id','worktree_id','state'].forEach(function(k){var show=k==='state'?reservations:!reservations&&!recovery;form.elements[k].disabled=!show;form.elements[k].closest('label').hidden=!show;});
    ['section','target_ref','stale_after_ms','limit','budget_chars'].forEach(function(k){form.elements[k].disabled=!recovery;form.elements[k].closest('label').hidden=!recovery;});
    form.elements.target_ref.required=recovery;
    form.elements.repo_id.required=reservations||recovery;form.elements.repo_id.placeholder=reservations||recovery?'Required repository':'All repositories';
    if(direct){showGitFilters();loadFilters();return;}
    if(recovery&&(!form.elements.repo_id.value||!form.elements.target_ref.value)){document.getElementById('ctxResults').textContent='Select an exact repository and target ref for recovery review.';return;}
    if(reservations&&!form.elements.repo_id.value){document.getElementById('ctxResults').textContent='Select a repository to view edit reservations.';return;}
    contextLoad();
  };
  var results=document.getElementById('ctxResults');
  results.addEventListener('toggle',function(ev){if(ev.target.matches('[data-goal-link]'))contextGoalExpand(ev.target);},true);
  results.onclick=function(ev){
    var button=ev.target.closest('button');if(!button)return;
    if(button.hasAttribute('data-recovery-page')){if(!contextUi.busy){var pageParams=new URLSearchParams(button.dataset.recoveryPage);if(pageParams.has('budget_chars'))form.elements.budget_chars.value=pageParams.get('budget_chars');recoveryLoad(pageParams);}return;}
    if(button.hasAttribute('data-recovery-inspect')){recoveryInspect(button);return;}
    if(button.hasAttribute('data-assessment-changes-page')){contextFetch('assessment-changes',new URLSearchParams(button.dataset.assessmentChangesPage));return;}
    if(button.hasAttribute('data-assessment-load')||button.hasAttribute('data-assessment-form')||button.hasAttribute('data-assessment-page')){kaAction(button);return;}
    if(button.hasAttribute('data-goal-more'))contextGoalMore(button);
    else if(button.closest('[data-goal-link]'))contextGoalExpand(button.closest('[data-goal-link]'),button);
    else if(button.hasAttribute('data-goal-edit'))contextGoalOpen(true);
    else if(button.hasAttribute('data-brief-question')){
      form.elements.mode.value='questions';form.elements.area.value=button.dataset.area;form.elements.repo_id.value=button.dataset.repo;
      form.elements.query.value='';form.elements.question_state.value='open';configureMode();
      contextQuestionDetail(button.dataset.briefQuestion,null,contextParams());
    }
    else if(button.hasAttribute('data-question-action'))contextQuestionOpen(button.dataset.questionAction,button.dataset.questionTarget);
    else if(button.hasAttribute('data-decision-id'))contextDecisionDetail(button.dataset.decisionId);
    else if(button.hasAttribute('data-question-id'))contextQuestionDetail(button.dataset.questionId,button.dataset.questionEvents);
    else if(button.hasAttribute('data-compare'))contextCompare(button);
    else if(button.hasAttribute('data-knowledge-key'))contextDetail(button.dataset);
    else if(button.hasAttribute('data-git-cursor'))contextGitMore(button.dataset.gitCursor);
    else if(button.hasAttribute('data-delivery-open')||button.hasAttribute('data-delivery-more'))contextDelivery(button);
    else if(button.hasAttribute('data-reservation-cursor'))contextGitMore(button.dataset.reservationCursor,true);
    else if(button.hasAttribute('data-context-cursor'))contextLoad(button.dataset.contextCursor);
    else if(button.hasAttribute('data-context-back')){
      contextLoad();
      var first=form.querySelector('input[type=search]:enabled')||form.elements.mode;
      first.focus();
    }
  };
  var resume=contextUi.resumeMode;
  contextUi.resumeMode=null;
  if(resume&&resume!==form.elements.mode.value&&Array.from(form.elements.mode.options).some(function(o){return o.value===resume;})){
    form.elements.mode.value=resume;
    form.elements.mode.onchange();
  }else if(form.elements.project.value)contextLoad();else results.innerHTML='<p class="ctx-empty">Choose a project to see '+(git?'Git reports':title.toLowerCase())+'. Select a team or leave Team blank for unteamed records only.</p>';
}
function contextParams(){
  var form=document.getElementById('ctxForm'),p=new URLSearchParams();
  if(form.elements.mode.value==='pinned')p.set('pinned','true');
  new FormData(form).forEach(function(value,key){
    if(key==='brief_query'){key='query';value=value.trim();}
    if(value&&key!=='mode'&&!(key==='order'&&value==='recent'))p.set(key,String(value));
  });
  return p;
}
function contextFetch(path,p,append){
  var seq=++contextUi.request,key=contextUi.key;contextUi.busy=true;
  var box=document.getElementById('ctxResults');
  var more=append?box.querySelector('[data-git-cursor],[data-reservation-cursor]'):null;
  if(more&&path==='edit-reservations')document.getElementById('ctxStamp').textContent='Loading more reservations...';
  if(append){if(more)more.disabled=true;var oldError=box.querySelector('.ctx-load-error');if(oldError)oldError.remove();}else box.textContent='Loading...';
  return api('/api/context/'+path+'?'+p.toString()).then(function(result){
    if(seq!==contextUi.request||key!==contextUi.key||!box.isConnected||!['knowledge','decisions','questions','git'].includes(ui.sel.view))return false;
    if(result.error)throw new Error(result.error.message||'Unable to load context');
    if(append){if(more)more.parentElement.remove();box.insertAdjacentHTML('beforeend',result.html);}else box.innerHTML=result.html;
    if(path==='detail')box.querySelectorAll('[data-goal-attempts]').forEach(function(panel){
      var task=JSON.parse(panel.dataset.goalAttempts);
      mountWorkAttempts(task,()=>seq===contextUi.request&&key===contextUi.key&&panel.isConnected&&['knowledge','decisions','questions'].includes(ui.sel.view),panel,
        ()=>{panel.closest('li').textContent='Task #'+task.id+' unavailable in this scope.';});
    });
    contextUi.loadedAt=Date.now();contextUi.loadedClock=performance.now();contextUi.resultScope=p.toString();contextFreshness();
    var worktrees=path==='git'?box.querySelectorAll('.ctx-git').length:0;
    document.getElementById('ctxStamp').textContent='Loaded '+(path==='git'?worktrees+(worktrees===1?' worktree at ':' worktrees at '):'')+new Date(contextUi.loadedAt).toLocaleTimeString();return true;
  }).catch(function(error){if(seq===contextUi.request&&key===contextUi.key&&box.isConnected&&['knowledge','decisions','questions','git'].includes(ui.sel.view)){if(append){var message=document.createElement('p');message.className='ctx-load-error ctx-warning';message.textContent=error.message||String(error);box.appendChild(message);}else{document.getElementById('ctxForm').hidden=false;box.textContent=error.message||String(error);}document.getElementById('ctxStamp').textContent='Load failed';}return false;}).finally(function(){if(more)more.disabled=false;if(seq===contextUi.request)contextUi.busy=false;});
}
function contextGitMore(cursor,reservations){if(contextUi.busy||ui.sel.view!=='git'||!contextUi.resultScope)return;var p=new URLSearchParams(contextUi.resultScope);p.set(reservations?'before_id':'before_cursor',cursor);contextFetch(reservations?'edit-reservations':'git',p,true);}
function contextValidScope(form){
  return ['project','team'].every(function(key){
    var field=form.elements[key],v=field.value;
    field.setCustomValidity(v==='*'||v==='__null__'||(v&&!v.trim())?'Select an exact '+key+'.':'');
    field.oninput=function(){field.setCustomValidity('');};
    return field.reportValidity();
  });
}
function contextApplyScope(p,submitted){
  // Visiting a context page must not narrow the shell's All teams selection.
  var team=ui.sel.team==='__null__'||ui.sel.team==='*'?null:ui.sel.team||null;
  if(submitted||ui.sel.project!==p.get('project')||team!==p.get('team')){
    ui.sel.project=p.get('project');ui.sel.team=p.get('team')||'__null__';
    contextUi.key=JSON.stringify([ui.sel.view,ui.sel.project,ui.sel.team]);
    writeHash();
    renderSidebar();
  }
  var notice=document.getElementById('ctxScopeNotice');
  notice.hidden=!!ui.sel.team&&ui.sel.team!=='*';
  notice.textContent=notice.hidden?'':'Unteamed only. Choose a team to see its records.';
}
function contextLoad(cursor,submitted){
  var form=document.getElementById('ctxForm');if(!form||!contextValidScope(form)||!form.reportValidity())return;
  form.hidden=false;
  contextUi.goalDraft=null;
  contextUi.questionDraft=null;
  var p=contextParams();var path=form.elements.mode.value;
  if(path==='pinned')path='knowledge';
  contextApplyScope(p,submitted);
  if(cursor){
    var applied=new URLSearchParams(contextUi.resultScope);
    var cursorKey=['decisions','questions'].includes(path)?'before_id':path==='changes'?'after_cursor':p.get('order')==='relevance'?'rank_cursor':'before_cursor';
    applied.delete(cursorKey);
    if(applied.toString()===p.toString())p.set(cursorKey,cursor);
  }
  contextUi.detailScope=null;
  if(path==='git-attention')recoveryLoad(p);else contextFetch(path,p);
}
function contextShowDetail(loaded){
  if(!loaded)return;
  document.getElementById('ctxForm').hidden=true;
  var box=document.getElementById('ctxResults');
  box.insertAdjacentHTML('afterbegin','<div class="ctx-actions"><button type="button" data-context-back>Back to results</button></div>');
  box.querySelector('[data-context-back]').focus();
}
function contextQuestionDetail(id,cursor,scope){
  var p=new URLSearchParams(scope||contextUi.resultScope||'');p.delete('before_id');p.delete('query');p.delete('before_event_id');p.set('id',id);if(cursor)p.set('before_event_id',cursor);
  contextFetch('questions',p).then(contextShowDetail);
}
function contextDecisionDetail(id){
  if((contextUi.questionDraft||contextUi.goalDraft)&&!confirm('Discard the current draft to inspect this decision?'))return;
  contextUi.questionDraft=null;contextUi.goalDraft=null;
  var p=new URLSearchParams(contextUi.resultScope||'');p.delete('before_id');p.delete('query');p.set('id',id);
  contextFetch('decisions',p).then(contextShowDetail);
}
function contextDetail(data){
  var params=new URLSearchParams(contextUi.detailScope||contextUi.resultScope||'');
  var p=new URLSearchParams();p.set('project',params.get('project')||'');if(params.get('team'))p.set('team',params.get('team'));
  if(data.repo)p.set('repo_id',data.repo);p.set('key',data.knowledgeKey);if(Number(data.version)>0)p.set('version',data.version);
  contextUi.detailScope=p.toString();
  contextFetch('detail',p).then(function(loaded){if(loaded){
    contextShowDetail(loaded);
    if(data.assessmentId){var panel=document.querySelector('#ctxResults .ctx-assessments');if(panel){var target=new URLSearchParams(panel.dataset.assessmentScope);target.set('assessment_id',data.assessmentId);var button=panel.querySelector('[data-assessment-load]');button.dataset.assessmentPage=target.toString();kaAction(button);delete button.dataset.assessmentPage;}}
  }});
}
`;
}
