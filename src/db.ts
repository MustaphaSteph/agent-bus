import Database from "better-sqlite3";
import { coordinationSchema } from "./core/coordination.js";
import { createHash } from "node:crypto";
import { parseMemoryProposal } from "./core/memory-proposal.js";
import { buildMemoryLesson } from "./core/memory-publication.js";
import { workAttemptDDL } from "./core/work-attempt.js";
import { threadDigestIndexes } from "./core/thread-digest.js";
import { dbPath } from "./util/paths.js";
import { historySearchIndexes } from "./core/history-search.js";
import { receiverCheckDDL } from "./core/receiver-check.js";

let cached: Database.Database | null = null;

export function getDb(): Database.Database {
  if (cached) return cached;
  const db = new Database(dbPath());
  db.function("memory_review_digest", { deterministic:true }, (bytes:Buffer) => createHash("sha256").update(bytes).digest("hex"));
  // Pre-binding publications can only be vouched for by reconstructing the retained, receipt-bound draft.
  db.function("memory_legacy_lesson_matches", {deterministic:true},
    (json:string,eventId:number,id:number,taskId:number,fingerprint:string,title:string,summary:string,content:string,paths:string,evidence:string)=>{
      try {
        const lesson=buildMemoryLesson(parseMemoryProposal(JSON.parse(json),eventId),{id,task_id:taskId});
        return Number(createHash("sha256").update(lesson.identity).digest("hex")===fingerprint &&
          lesson.title===title && lesson.summary===summary && lesson.content===content &&
          JSON.stringify(lesson.paths)===paths && JSON.stringify(lesson.evidence)===evidence);
      } catch { return 0; }
    });
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  cached = db;
  return db;
}

export function closeDb(): void {
  if (cached) {
    cached.close();
    cached = null;
  }
}

interface ColumnInfo {
  name: string;
}

function tableColumns(db: Database.Database, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as ColumnInfo[];
  return new Set(rows.map((r) => r.name));
}

const TASK_CORE_INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS idx_tasks_state_claimed
    ON tasks(state, claimed_by);
  CREATE INDEX IF NOT EXISTS idx_tasks_requested_by
    ON tasks(requested_by);
  CREATE INDEX IF NOT EXISTS idx_tasks_thread
    ON tasks(thread_id);
  CREATE INDEX IF NOT EXISTS idx_tasks_blocked_on
    ON tasks(blocked_on_task_id);
`;

function taskSchemaSql(db: Database.Database): string {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'")
    .get() as { sql: string } | undefined;
  return row?.sql ?? "";
}

function rebuildTasksTableForBacklog(db: Database.Database): void {
  const schema = taskSchemaSql(db);
  if (schema.includes("'backlog'") && schema.includes("milestone")) return;
  const previousForeignKeys = db.pragma("foreign_keys", { simple: true }) as number;
  db.pragma("foreign_keys = OFF");
  let committed = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec(`
      DROP TABLE IF EXISTS tasks_new;
      CREATE TABLE tasks_new (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        title               TEXT NOT NULL,
        description         TEXT,
        thread_id           TEXT NOT NULL,
        requested_by        TEXT NOT NULL REFERENCES agents(name),
        claimed_by          TEXT REFERENCES agents(name),
        state               TEXT NOT NULL CHECK (state IN ('backlog','open','claimed','working','blocked','completed','failed','canceled')),
        milestone           TEXT,
        priority            INTEGER NOT NULL DEFAULT 0,
        cwd                 TEXT,
        blocked_reason      TEXT,
        blocked_on_task_id  INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
        result              TEXT,
        created_at          INTEGER NOT NULL,
        updated_at          INTEGER NOT NULL,
        claimed_at          INTEGER,
        finished_at         INTEGER,
        project             TEXT,
        area                TEXT,
        team                TEXT,
        required_capability TEXT,
        mode                TEXT NOT NULL DEFAULT 'edit_files',
        expected_output     TEXT,
        deadline_at         INTEGER,
        checkin_at          INTEGER,
        final_answer        TEXT,
        manager_reviewed    INTEGER NOT NULL DEFAULT 0,
        file_scope          TEXT NOT NULL DEFAULT '[]',
        ack_required        INTEGER NOT NULL DEFAULT 0,
        acknowledged_at     INTEGER,
        acknowledged_by     TEXT,
        review_required     INTEGER NOT NULL DEFAULT 0,
        independent_review  INTEGER NOT NULL DEFAULT 0,
        review_state        TEXT NOT NULL DEFAULT 'none',
        reviewed_by         TEXT,
        review_notes        TEXT,
        changed_files       TEXT NOT NULL DEFAULT '[]',
        edit_scope          TEXT NOT NULL DEFAULT '[]',
        read_scope          TEXT NOT NULL DEFAULT '[]',
        pending_assignee    TEXT,
        phase               TEXT,
        session_id          TEXT
      );
      INSERT INTO tasks_new (
        id, title, description, thread_id, requested_by, claimed_by, state,
        milestone, priority, cwd, blocked_reason, blocked_on_task_id, result,
        created_at, updated_at, claimed_at, finished_at, project, area, team,
        required_capability, mode, expected_output, deadline_at, checkin_at,
        final_answer, manager_reviewed, file_scope, ack_required,
        acknowledged_at, acknowledged_by, review_required, independent_review,
        review_state, reviewed_by, review_notes, changed_files, edit_scope,
        read_scope, pending_assignee, phase, session_id
      )
      SELECT
        id, title, description, thread_id, requested_by, claimed_by, state,
        milestone, priority, cwd, blocked_reason, blocked_on_task_id, result,
        created_at, updated_at, claimed_at, finished_at, project, area, team,
        required_capability, mode, expected_output, deadline_at, checkin_at,
        final_answer, manager_reviewed, file_scope, ack_required,
        acknowledged_at, acknowledged_by, review_required, independent_review,
        review_state, reviewed_by, review_notes, changed_files, edit_scope,
        read_scope, pending_assignee, phase, session_id
      FROM tasks;
      DROP TABLE tasks;
      ALTER TABLE tasks_new RENAME TO tasks;
      ${TASK_CORE_INDEXES_SQL}
    `);
    const violations = db.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) {
      throw new Error(`tasks migration failed foreign_key_check (${violations.length} violation${violations.length === 1 ? "" : "s"})`);
    }
    db.exec("COMMIT");
    committed = true;
  } finally {
    if (!committed) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failures when SQLite has already unwound the transaction.
      }
    }
    if (previousForeignKeys) db.pragma("foreign_keys = ON");
  }
}

import { pulseSchema } from "./core/project-pulse.js";
function migrate(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS wake_receipts (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    reply_id INTEGER REFERENCES messages(id) ON DELETE SET NULL
  )`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      name           TEXT PRIMARY KEY,
      capabilities   TEXT NOT NULL DEFAULT '[]',
      registered_at  INTEGER NOT NULL,
      last_seen      INTEGER NOT NULL,
      paused         INTEGER NOT NULL DEFAULT 0,
      project        TEXT,
      area           TEXT,
      team           TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      from_agent    TEXT NOT NULL,
      to_agent      TEXT NOT NULL,
      kind          TEXT NOT NULL CHECK (kind IN ('msg','ask','reply')),
      content       TEXT NOT NULL,
      reply_to      INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      status        TEXT NOT NULL CHECK (status IN ('pending','delivered','answered')),
      created_at    INTEGER NOT NULL,
      delivered_at  INTEGER,
      replied_at    INTEGER,
      thread_id     TEXT,
      claim_deadline INTEGER,
      claimed_by    TEXT,
      channel       TEXT,
      project       TEXT,
      area          TEXT,
      team          TEXT,
      priority      TEXT NOT NULL DEFAULT 'normal'
    );

    CREATE INDEX IF NOT EXISTS idx_messages_to_status
      ON messages(to_agent, status, id);
    CREATE INDEX IF NOT EXISTS idx_messages_reply_to
      ON messages(reply_to);

    CREATE TABLE IF NOT EXISTS local_human_requests (
      request_id TEXT PRIMARY KEY,
      digest TEXT NOT NULL,
      result_ids TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_attachments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      bytes BLOB NOT NULL CHECK (length(bytes) BETWEEN 1 AND 5242880)
    );
    CREATE TABLE IF NOT EXISTS local_message_attachments (
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      attachment_id TEXT NOT NULL REFERENCES local_attachments(id),
      PRIMARY KEY (message_id, attachment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_local_attachment_refs ON local_message_attachments(attachment_id);
    CREATE TRIGGER IF NOT EXISTS local_attachment_cleanup AFTER DELETE ON local_message_attachments
    BEGIN
      DELETE FROM local_attachments WHERE id=OLD.attachment_id AND NOT EXISTS
        (SELECT 1 FROM local_message_attachments WHERE attachment_id=OLD.attachment_id);
    END;

    CREATE TABLE IF NOT EXISTS subscriptions (
      channel        TEXT NOT NULL,
      agent          TEXT NOT NULL REFERENCES agents(name) ON DELETE CASCADE,
      subscribed_at  INTEGER NOT NULL,
      PRIMARY KEY (channel, agent)
    );

    CREATE INDEX IF NOT EXISTS idx_subscriptions_channel
      ON subscriptions(channel);

    CREATE TABLE IF NOT EXISTS tasks (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      title               TEXT NOT NULL,
      description         TEXT,
      thread_id           TEXT NOT NULL,
      requested_by        TEXT NOT NULL REFERENCES agents(name),
      claimed_by          TEXT REFERENCES agents(name),
      state               TEXT NOT NULL CHECK (state IN ('backlog','open','claimed','working','blocked','completed','failed','canceled')),
      milestone           TEXT,
      priority            INTEGER NOT NULL DEFAULT 0,
      cwd                 TEXT,
      blocked_reason      TEXT,
      blocked_on_task_id  INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
      result              TEXT,
      created_at          INTEGER NOT NULL,
      updated_at          INTEGER NOT NULL,
      claimed_at          INTEGER,
      finished_at         INTEGER,
      project             TEXT,
      area                TEXT,
      team                TEXT
    );

    ${TASK_CORE_INDEXES_SQL}
  `);

  const messageCols = tableColumns(db, "messages");
  if (!messageCols.has("work_json") || !messageCols.has("assignment_notice")) db.transaction(() => {
    const current = tableColumns(db, "messages");
    if (!current.has("work_json")) db.exec("ALTER TABLE messages ADD COLUMN work_json TEXT");
    if (!current.has("assignment_notice")) db.exec("ALTER TABLE messages ADD COLUMN assignment_notice INTEGER");
  }).immediate();
  if (!messageCols.has("thread_id")) {
    db.exec(`ALTER TABLE messages ADD COLUMN thread_id TEXT`);
  }
  if (!messageCols.has("claim_deadline")) {
    db.exec(`ALTER TABLE messages ADD COLUMN claim_deadline INTEGER`);
  }
  if (!messageCols.has("claimed_by")) {
    db.exec(`ALTER TABLE messages ADD COLUMN claimed_by TEXT`);
  }
  if (!messageCols.has("channel")) {
    db.exec(`ALTER TABLE messages ADD COLUMN channel TEXT`);
  }
  if (!messageCols.has("project")) {
    db.exec(`ALTER TABLE messages ADD COLUMN project TEXT`);
  }
  if (!messageCols.has("area")) {
    db.exec(`ALTER TABLE messages ADD COLUMN area TEXT`);
  }
  if (!messageCols.has("team")) {
    db.exec(`ALTER TABLE messages ADD COLUMN team TEXT`);
  }
  if (!messageCols.has("priority")) {
    db.exec(`ALTER TABLE messages ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'`);
  }
  // Per-message claim receipts and lease start. Re-check inside the write lock so
  // concurrent first-run processes cannot both ALTER the same column.
  if (!messageCols.has("claim_token") || !messageCols.has("claimed_at")) db.transaction(() => {
    const current = tableColumns(db, "messages");
    if (!current.has("claim_token")) db.exec("ALTER TABLE messages ADD COLUMN claim_token TEXT");
    if (!current.has("claimed_at")) db.exec("ALTER TABLE messages ADD COLUMN claimed_at INTEGER");
  }).immediate();
  // ack_and_wait retry records: one row per (agent, request_id), pruned after an hour.
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbox_requests (
      agent TEXT NOT NULL,
      request_id TEXT NOT NULL,
      message_ids TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (agent, request_id)
    );
    CREATE INDEX IF NOT EXISTS idx_inbox_requests_created ON inbox_requests(created_at);
    -- Releases before per-message receipts re-lease by changing only the deadline. Their new
    -- lease must not revive an earlier receipt, so drop the token such an update leaves behind.
    CREATE TRIGGER IF NOT EXISTS message_claim_receipt_fence AFTER UPDATE OF claim_deadline ON messages
      WHEN NEW.claim_deadline IS NOT OLD.claim_deadline AND OLD.claim_token IS NOT NULL AND NEW.claim_token IS OLD.claim_token
      BEGIN UPDATE messages SET claim_token = NULL, claimed_at = NULL WHERE id = NEW.id; END;
  `);

  const agentCols = tableColumns(db, "agents");
  if (!agentCols.has("project")) {
    db.exec(`ALTER TABLE agents ADD COLUMN project TEXT`);
  }
  if (!agentCols.has("area")) {
    db.exec(`ALTER TABLE agents ADD COLUMN area TEXT`);
  }
  if (!agentCols.has("team")) {
    db.exec(`ALTER TABLE agents ADD COLUMN team TEXT`);
  }
  if (!agentCols.has("role")) {
    db.exec(`ALTER TABLE agents ADD COLUMN role TEXT`);
  }
  if (!agentCols.has("routing_weight")) {
    db.exec(`ALTER TABLE agents ADD COLUMN routing_weight INTEGER NOT NULL DEFAULT 0`);
  }
  if (!agentCols.has("status")) {
    db.exec(`ALTER TABLE agents ADD COLUMN status TEXT NOT NULL DEFAULT 'idle'`);
  }
  if (!agentCols.has("session_id")) {
    db.exec(`ALTER TABLE agents ADD COLUMN session_id TEXT`);
  }
  if (!agentCols.has("removed_at")) {
    db.exec(`ALTER TABLE agents ADD COLUMN removed_at INTEGER`);
  }
  if (!agentCols.has("bus_version")) {
    db.exec(`ALTER TABLE agents ADD COLUMN bus_version TEXT`);
  }
  if (!agentCols.has("listening_until")) {
    db.exec(`ALTER TABLE agents ADD COLUMN listening_until INTEGER`);
  }

  db.transaction(() => {
    const receiptCols = tableColumns(db, "wake_receipts");
    // Old receipts cannot establish continuity with any current session.
    if (!receiptCols.has("binding_agent")) db.exec("ALTER TABLE wake_receipts ADD COLUMN binding_agent TEXT");
    if (!receiptCols.has("binding_generation")) db.exec("ALTER TABLE wake_receipts ADD COLUMN binding_generation INTEGER");
    // Keep generations independently of agent rows so delete/reinsert cannot revive a receipt.
    db.exec(`
      CREATE TABLE IF NOT EXISTS wake_agent_bindings (
        agent TEXT PRIMARY KEY,
        generation INTEGER NOT NULL CHECK(typeof(generation)='integer' AND generation BETWEEN 1 AND 9007199254740991)
      );
      INSERT INTO wake_agent_bindings(agent,generation) SELECT name,1 FROM agents WHERE true
        ON CONFLICT(agent) DO NOTHING;
      CREATE TRIGGER IF NOT EXISTS wake_binding_inserted AFTER INSERT ON agents BEGIN
        INSERT INTO wake_agent_bindings(agent,generation) VALUES(NEW.name,1)
          ON CONFLICT(agent) DO UPDATE SET generation=generation+1;
      END;
      DROP TRIGGER IF EXISTS wake_binding_changed;
      CREATE TRIGGER wake_binding_changed AFTER UPDATE OF session_id,project,team,area,paused,removed_at ON agents
      WHEN OLD.session_id IS NOT NEW.session_id OR OLD.project IS NOT NEW.project OR OLD.team IS NOT NEW.team
        OR OLD.area IS NOT NEW.area OR OLD.paused IS NOT NEW.paused OR OLD.removed_at IS NOT NEW.removed_at
      BEGIN
        UPDATE wake_agent_bindings SET generation=generation+1 WHERE agent=OLD.name;
        UPDATE agents SET listening_until=NULL WHERE name=NEW.name;
      END;
      CREATE TRIGGER IF NOT EXISTS wake_binding_deleted AFTER DELETE ON agents
      BEGIN UPDATE wake_agent_bindings SET generation=generation+1 WHERE agent=OLD.name; END;
    `);
    db.exec(receiverCheckDDL);
  }).immediate();


  const taskCols = tableColumns(db, "tasks");
  db.exec(`
    CREATE TABLE IF NOT EXISTS approved_plan_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, team TEXT NOT NULL,
      repo_id TEXT NOT NULL, approval_json TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS approved_plan_scope ON approved_plan_revisions(project,team,repo_id,id);
    CREATE TRIGGER IF NOT EXISTS approved_plan_no_update BEFORE UPDATE ON approved_plan_revisions
      BEGIN SELECT RAISE(ABORT,'Approved plan history is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS approved_plan_no_delete BEFORE DELETE ON approved_plan_revisions
      BEGIN SELECT RAISE(ABORT,'Approved plan history is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS approved_plan_no_replace BEFORE INSERT ON approved_plan_revisions
      WHEN EXISTS(SELECT 1 FROM approved_plan_revisions WHERE id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'Approved plan history is immutable'); END;
    CREATE TABLE IF NOT EXISTS approved_plan_tasks (
      task_id INTEGER PRIMARY KEY REFERENCES tasks(id), approval_id INTEGER NOT NULL REFERENCES approved_plan_revisions(id),
      needs_reconciliation INTEGER NOT NULL CHECK(needs_reconciliation IN (0,1)), reason TEXT, reconciled_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS approved_plan_attempts (
      attempt_id INTEGER PRIMARY KEY, approval_id INTEGER NOT NULL REFERENCES approved_plan_revisions(id)
    );
    CREATE TRIGGER IF NOT EXISTS approved_plan_attempt_no_update BEFORE UPDATE ON approved_plan_attempts
      BEGIN SELECT RAISE(ABORT,'Attempt plan binding is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS approved_plan_attempt_no_delete BEFORE DELETE ON approved_plan_attempts
      BEGIN SELECT RAISE(ABORT,'Attempt plan binding is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS approved_plan_attempt_no_replace BEFORE INSERT ON approved_plan_attempts
      WHEN EXISTS(SELECT 1 FROM approved_plan_attempts WHERE attempt_id=NEW.attempt_id)
      BEGIN SELECT RAISE(ABORT,'Attempt plan binding is immutable'); END;
  `);
  if (!taskCols.has("project")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN project TEXT`);
  }
  if (!taskCols.has("area")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN area TEXT`);
  }
  if (!taskCols.has("team")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN team TEXT`);
  }
  if (!taskCols.has("milestone")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN milestone TEXT`);
  }
  if (!taskCols.has("required_capability")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN required_capability TEXT`);
  }
  if (!taskCols.has("mode")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN mode TEXT NOT NULL DEFAULT 'edit_files'`);
  }
  if (!taskCols.has("expected_output")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN expected_output TEXT`);
  }
  if (!taskCols.has("deadline_at")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN deadline_at INTEGER`);
  }
  if (!taskCols.has("checkin_at")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN checkin_at INTEGER`);
  }
  if (!taskCols.has("final_answer")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN final_answer TEXT`);
  }
  if (!taskCols.has("manager_reviewed")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN manager_reviewed INTEGER NOT NULL DEFAULT 0`);
  }
  if (!taskCols.has("file_scope")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN file_scope TEXT NOT NULL DEFAULT '[]'`);
  }
  if (!taskCols.has("ack_required")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN ack_required INTEGER NOT NULL DEFAULT 0`);
  }
  if (!taskCols.has("acknowledged_at")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN acknowledged_at INTEGER`);
  }
  if (!taskCols.has("acknowledged_by")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN acknowledged_by TEXT`);
  }
  if (!taskCols.has("review_required")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN review_required INTEGER NOT NULL DEFAULT 0`);
  }
  if (!taskCols.has("independent_review")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN independent_review INTEGER NOT NULL DEFAULT 0`);
  }
  if (!taskCols.has("review_state")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN review_state TEXT NOT NULL DEFAULT 'none'`);
  }
  if (!taskCols.has("reviewed_by")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN reviewed_by TEXT`);
  }
  if (!taskCols.has("review_notes")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN review_notes TEXT`);
  }
  if (!taskCols.has("changed_files")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN changed_files TEXT NOT NULL DEFAULT '[]'`);
  }
  if (!taskCols.has("edit_scope")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN edit_scope TEXT NOT NULL DEFAULT '[]'`);
  }
  if (!taskCols.has("read_scope")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN read_scope TEXT NOT NULL DEFAULT '[]'`);
  }
  if (!taskCols.has("pending_assignee")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN pending_assignee TEXT`);
  }
  if (!taskCols.has("phase")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN phase TEXT`);
  }
  if (!taskCols.has("session_id")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN session_id TEXT`);
  }
  rebuildTasksTableForBacklog(db);
  if (!tableColumns(db, "tasks").has("pull_request_json")) db.exec("ALTER TABLE tasks ADD COLUMN pull_request_json TEXT");
  // Re-check inside the write lock: two sessions can open an older bus at once.
  if (!tableColumns(db, "tasks").has("brief_state_json")) db.transaction(() => {
    const current = tableColumns(db, "tasks");
    if (!current.has("brief_json")) db.exec("ALTER TABLE tasks ADD COLUMN brief_json TEXT");
    if (!current.has("brief_state_json")) db.exec("ALTER TABLE tasks ADD COLUMN brief_state_json TEXT");
  }).immediate();

  db.exec(`
    CREATE TABLE IF NOT EXISTS decisions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      by_agent        TEXT NOT NULL REFERENCES agents(name),
      decision        TEXT NOT NULL,
      rationale       TEXT,
      implemented     INTEGER NOT NULL DEFAULT 0,
      project         TEXT,
      area            TEXT,
      team            TEXT,
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memories (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      by_agent        TEXT NOT NULL REFERENCES agents(name),
      agent           TEXT,
      kind            TEXT NOT NULL,
      content         TEXT NOT NULL,
      project         TEXT,
      area            TEXT,
      team            TEXT,
      task_id         INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
      thread_id       TEXT,
      pinned          INTEGER NOT NULL DEFAULT 0,
      supersedes_id   INTEGER REFERENCES memories(id) ON DELETE SET NULL,
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS test_results (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      by_agent        TEXT NOT NULL REFERENCES agents(name),
      task_id         INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
      command         TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('passed','failed','skipped')),
      output_summary  TEXT,
      project         TEXT,
      area            TEXT,
      team            TEXT,
      created_at      INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id         INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      by_agent        TEXT NOT NULL REFERENCES agents(name),
      event_type      TEXT NOT NULL CHECK (event_type IN ('note','phase','progress','log','result','cancel')),
      message         TEXT NOT NULL,
      phase           TEXT,
      metadata        TEXT NOT NULL DEFAULT '{}',
      project         TEXT,
      area            TEXT,
      team            TEXT,
      created_at      INTEGER NOT NULL
    );
  `);

  const memoryCols = tableColumns(db, "memories");
  const testResultCols = tableColumns(db, "test_results");
  const taskEventCols = tableColumns(db, "task_events");
  db.transaction(() => {
    const decisionCols = tableColumns(db, "decisions");
    for (const [column, type] of [["team", "TEXT"], ["source_json", "TEXT"], ["supersedes_id", "INTEGER REFERENCES decisions(id)"], ["task_id", "INTEGER"], ["goal_id", "TEXT"], ["repo_id", "TEXT"]] as const) {
      if (!decisionCols.has(column)) db.exec(`ALTER TABLE decisions ADD COLUMN ${column} ${type}`);
    }
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_decisions_supersedes ON decisions(supersedes_id) WHERE supersedes_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_decisions_goal_links ON decisions(project,team,repo_id,goal_id,id) WHERE goal_id IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS decisions_no_rewrite BEFORE UPDATE OF by_agent,decision,rationale,implemented,source_json,supersedes_id,task_id,goal_id,repo_id,created_at,updated_at,project,area ON decisions
      BEGIN SELECT RAISE(ABORT, 'decision evidence is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS decisions_no_delete BEFORE DELETE ON decisions
      BEGIN SELECT RAISE(ABORT, 'decision evidence is append-only'); END;
    `);
  }).immediate();
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope_key TEXT NOT NULL,
      project TEXT NOT NULL, area TEXT, team TEXT, repo_id TEXT,
      key TEXT NOT NULL, question TEXT NOT NULL, decision_maker TEXT NOT NULL,
      requested_by TEXT NOT NULL REFERENCES agents(name), source_json TEXT NOT NULL,
      task_id INTEGER REFERENCES tasks(id), goal_id TEXT,
      state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','answered','cancelled')),
      version INTEGER NOT NULL DEFAULT 1,
      decision_id INTEGER REFERENCES decisions(id), reason TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      CHECK(state != 'answered' OR decision_id IS NOT NULL),
      UNIQUE(scope_key, key)
    );
    CREATE TABLE IF NOT EXISTS owner_question_keys (
      scope_key TEXT NOT NULL, key TEXT NOT NULL,
      question_id INTEGER NOT NULL REFERENCES owner_questions(id),
      question TEXT NOT NULL, source_json TEXT NOT NULL,
      PRIMARY KEY(scope_key, key)
    );
    CREATE TABLE IF NOT EXISTS owner_question_followers (
      question_id INTEGER NOT NULL REFERENCES owner_questions(id),
      agent TEXT NOT NULL REFERENCES agents(name), created_at INTEGER NOT NULL,
      PRIMARY KEY(question_id, agent)
    );
    CREATE TABLE IF NOT EXISTS owner_question_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id INTEGER NOT NULL REFERENCES owner_questions(id),
      version INTEGER NOT NULL, by_agent TEXT NOT NULL REFERENCES agents(name),
      kind TEXT NOT NULL CHECK(kind IN ('opened','followed','duplicate_linked','answered','cancelled','reopened','answer_superseded')),
      decision_id INTEGER REFERENCES decisions(id), key TEXT, reason TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_owner_questions_scope ON owner_questions(scope_key, state, id);
    CREATE INDEX IF NOT EXISTS idx_question_brief_open ON owner_questions(project, team, id) WHERE state='open';
    CREATE INDEX IF NOT EXISTS idx_question_repo_brief_open ON owner_questions(project, team, repo_id, id) WHERE state='open';
    CREATE INDEX IF NOT EXISTS idx_question_goal_links ON owner_questions(project,team,repo_id,goal_id,id) WHERE state='open' AND goal_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS owner_question_blockers (
      question_id INTEGER NOT NULL REFERENCES owner_questions(id),
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      PRIMARY KEY(question_id,task_id)
    );
    CREATE INDEX IF NOT EXISTS idx_question_blockers_task ON owner_question_blockers(task_id,question_id);
    CREATE TRIGGER IF NOT EXISTS owner_question_blockers_no_update BEFORE UPDATE ON owner_question_blockers
      BEGIN SELECT RAISE(ABORT, 'question dependencies are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS owner_question_blockers_no_delete BEFORE DELETE ON owner_question_blockers
      BEGIN SELECT RAISE(ABORT, 'question dependencies are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS owner_question_blockers_closed BEFORE INSERT ON owner_question_blockers
      WHEN EXISTS (SELECT 1 FROM owner_question_events WHERE question_id=NEW.question_id)
      BEGIN SELECT RAISE(ABORT, 'question dependencies are immutable'); END;
    CREATE INDEX IF NOT EXISTS idx_owner_questions_decision ON owner_questions(decision_id, state);
    CREATE INDEX IF NOT EXISTS idx_owner_question_events ON owner_question_events(question_id, id);
    CREATE TRIGGER IF NOT EXISTS owner_questions_no_rewrite
      BEFORE UPDATE OF scope_key, project, area, team, repo_id, key, question, decision_maker, requested_by, source_json, task_id, goal_id, created_at ON owner_questions
      BEGIN SELECT RAISE(ABORT, 'question evidence is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS owner_questions_no_delete BEFORE DELETE ON owner_questions
      BEGIN SELECT RAISE(ABORT, 'question evidence is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS owner_question_keys_no_rewrite BEFORE UPDATE ON owner_question_keys
      BEGIN SELECT RAISE(ABORT, 'question evidence is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS owner_question_keys_no_delete BEFORE DELETE ON owner_question_keys
      BEGIN SELECT RAISE(ABORT, 'question evidence is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS owner_question_events_no_rewrite BEFORE UPDATE ON owner_question_events
      BEGIN SELECT RAISE(ABORT, 'question evidence is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS owner_question_events_no_delete BEFORE DELETE ON owner_question_events
      BEGIN SELECT RAISE(ABORT, 'question evidence is append-only'); END;
  `);
  db.transaction(() => {
    if (!tableColumns(db, "owner_question_events").has("operator_override")) {
      db.exec("ALTER TABLE owner_question_events ADD COLUMN operator_override INTEGER NOT NULL DEFAULT 0");
    }
  }).immediate();
  if (!memoryCols.has("team")) {
    db.exec(`ALTER TABLE memories ADD COLUMN team TEXT`);
  }
  if (!testResultCols.has("team")) {
    db.exec(`ALTER TABLE test_results ADD COLUMN team TEXT`);
  }
  if (!testResultCols.has("git_ref")) {
    db.exec(`ALTER TABLE test_results ADD COLUMN git_ref TEXT`);
  }
  if (!testResultCols.has("cwd")) {
    db.exec(`ALTER TABLE test_results ADD COLUMN cwd TEXT`);
  }
  if (!taskEventCols.has("team")) {
    db.exec(`ALTER TABLE task_events ADD COLUMN team TEXT`);
  }
  if (!memoryCols.has("pinned")) {
    db.exec(`ALTER TABLE memories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`);
  }
  if (!memoryCols.has("supersedes_id")) {
    db.exec(`ALTER TABLE memories ADD COLUMN supersedes_id INTEGER REFERENCES memories(id) ON DELETE SET NULL`);
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_memory_replacement_scope ON memories(supersedes_id,project,team,area) WHERE supersedes_id IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS memory_require_scoped_predecessor BEFORE INSERT ON memories
      WHEN NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM memories m WHERE m.id=NEW.supersedes_id AND m.project IS NEW.project
        AND m.team IS NEW.team AND m.area IS NEW.area)
      BEGIN SELECT RAISE(ABORT,'No memory to supersede in the exact project, team and area.'); END;
    CREATE INDEX IF NOT EXISTS idx_messages_thread
      ON messages(thread_id);
    CREATE INDEX IF NOT EXISTS idx_messages_claim
      ON messages(claim_deadline);
    CREATE INDEX IF NOT EXISTS idx_messages_project
      ON messages(project);
    CREATE INDEX IF NOT EXISTS idx_messages_area
      ON messages(area);
    CREATE INDEX IF NOT EXISTS idx_messages_team
      ON messages(team);
    CREATE INDEX IF NOT EXISTS idx_messages_priority
      ON messages(priority);
    CREATE INDEX IF NOT EXISTS idx_agents_project
      ON agents(project);
    CREATE INDEX IF NOT EXISTS idx_agents_area
      ON agents(area);
    CREATE INDEX IF NOT EXISTS idx_agents_team
      ON agents(team);
    CREATE INDEX IF NOT EXISTS idx_agents_role
      ON agents(role);
    CREATE INDEX IF NOT EXISTS idx_agents_status
      ON agents(status);
    CREATE INDEX IF NOT EXISTS idx_agents_session
      ON agents(session_id);
    CREATE INDEX IF NOT EXISTS idx_agents_removed
      ON agents(removed_at);
    CREATE INDEX IF NOT EXISTS idx_tasks_project
      ON tasks(project);
    CREATE INDEX IF NOT EXISTS idx_tasks_area
      ON tasks(area);
    CREATE INDEX IF NOT EXISTS idx_tasks_team
      ON tasks(team);
    CREATE INDEX IF NOT EXISTS idx_tasks_required_capability
      ON tasks(required_capability);
    CREATE INDEX IF NOT EXISTS idx_tasks_mode
      ON tasks(mode);
    CREATE INDEX IF NOT EXISTS idx_tasks_manager_reviewed
      ON tasks(manager_reviewed);
    CREATE INDEX IF NOT EXISTS idx_tasks_review_state
      ON tasks(review_state);
    CREATE INDEX IF NOT EXISTS idx_tasks_ack_required
      ON tasks(ack_required);
    CREATE INDEX IF NOT EXISTS idx_tasks_pending_assignee
      ON tasks(pending_assignee);
    CREATE INDEX IF NOT EXISTS idx_tasks_phase
      ON tasks(phase);
    CREATE INDEX IF NOT EXISTS idx_tasks_session
      ON tasks(session_id);
    CREATE INDEX IF NOT EXISTS idx_decisions_scope
      ON decisions(project, area);
    ${historySearchIndexes.join(";")};
    CREATE INDEX IF NOT EXISTS idx_decisions_team
      ON decisions(team);
    ${threadDigestIndexes.join(";")};
    CREATE INDEX IF NOT EXISTS idx_memories_scope
      ON memories(project, area);
    CREATE INDEX IF NOT EXISTS idx_memories_team
      ON memories(team);
    CREATE INDEX IF NOT EXISTS idx_memories_agent
      ON memories(agent);
    CREATE INDEX IF NOT EXISTS idx_memories_kind
      ON memories(kind);
    CREATE INDEX IF NOT EXISTS idx_memories_task
      ON memories(task_id);
    CREATE INDEX IF NOT EXISTS idx_memories_thread
      ON memories(thread_id);
    CREATE INDEX IF NOT EXISTS idx_memories_pinned
      ON memories(pinned)
      WHERE pinned = 1;
    CREATE INDEX IF NOT EXISTS idx_test_results_scope
      ON test_results(project, area);
    CREATE INDEX IF NOT EXISTS idx_test_results_team
      ON test_results(team);
    CREATE INDEX IF NOT EXISTS idx_test_results_task
      ON test_results(task_id);
    CREATE INDEX IF NOT EXISTS idx_task_events_task
      ON task_events(task_id, id);
    CREATE INDEX IF NOT EXISTS idx_task_events_scope
      ON task_events(project, area);
    CREATE INDEX IF NOT EXISTS idx_task_events_team
      ON task_events(team);
    CREATE INDEX IF NOT EXISTS idx_task_events_type
      ON task_events(event_type);
  `);
  migrateProjectContext(db);
  db.exec(coordinationSchema);
  db.exec(`
    CREATE TABLE IF NOT EXISTS autonomy_policy(
      project TEXT NOT NULL,team TEXT NOT NULL,level INTEGER NOT NULL CHECK(level BETWEEN 0 AND 5),
      coordinator TEXT,PRIMARY KEY(project,team));
    CREATE TABLE IF NOT EXISTS autonomy_groups(
      id INTEGER PRIMARY KEY,project TEXT NOT NULL,team TEXT NOT NULL,normalized TEXT NOT NULL,
      title TEXT NOT NULL,task_id INTEGER REFERENCES tasks(id),UNIQUE(project,team,normalized));
    CREATE TABLE IF NOT EXISTS autonomy_signals(
      id INTEGER PRIMARY KEY,project TEXT NOT NULL,team TEXT NOT NULL,source TEXT NOT NULL,
      external_id TEXT NOT NULL,url TEXT,group_id INTEGER NOT NULL REFERENCES autonomy_groups(id),
      UNIQUE(project,team,source,external_id));
    CREATE INDEX IF NOT EXISTS autonomy_group_reports ON autonomy_signals(group_id,id);
    CREATE TABLE IF NOT EXISTS autonomy_receipts(
      id INTEGER PRIMARY KEY,project TEXT NOT NULL,team TEXT NOT NULL,task_id INTEGER NOT NULL REFERENCES tasks(id),
      revision TEXT NOT NULL,recipe TEXT NOT NULL,digest TEXT NOT NULL,passed INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,summary TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS autonomy_recent ON autonomy_receipts(project,team,id);
    CREATE TABLE IF NOT EXISTS autonomy_lessons(
      id INTEGER PRIMARY KEY,project TEXT NOT NULL,team TEXT NOT NULL,recipe TEXT NOT NULL,title TEXT NOT NULL,
      count INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',UNIQUE(project,team,recipe));
  `);
  migrateKnowledgeAssessments(db);
  // Attempt triggers reference columns added by older task/session migrations.
  db.transaction(() => {
    for (const ddl of workAttemptDDL) db.exec(ddl);
    if (!tableColumns(db,"execution_attempts").has("git_observation_id"))
      db.exec("ALTER TABLE execution_attempts ADD COLUMN git_observation_id INTEGER REFERENCES git_observations(id)");
    if (!tableColumns(db,"execution_attempts").has("edit_reservation"))
      db.exec("ALTER TABLE execution_attempts ADD COLUMN edit_reservation TEXT");
    db.exec(`CREATE TRIGGER IF NOT EXISTS execution_reservation_immutable BEFORE UPDATE OF edit_reservation ON execution_attempts
      WHEN OLD.edit_reservation IS NOT NEW.edit_reservation
      BEGIN SELECT RAISE(ABORT,'Attempt reservation citation is immutable'); END;
      CREATE TABLE IF NOT EXISTS task_edit_bindings(
        task_id INTEGER PRIMARY KEY, project TEXT NOT NULL, team TEXT, area TEXT, repo_id TEXT NOT NULL,
        holder TEXT NOT NULL, reservation_id INTEGER NOT NULL, accepted_version INTEGER NOT NULL,
        paths TEXT NOT NULL, bound_at INTEGER NOT NULL)`);
    if (!tableColumns(db,"execution_attempts").has("edit_guard_epoch"))
      db.exec("ALTER TABLE execution_attempts ADD COLUMN edit_guard_epoch INTEGER");
    if (!tableColumns(db,"task_edit_bindings").has("epoch"))
      db.exec("ALTER TABLE task_edit_bindings ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0");
    if (!tableColumns(db,"task_edit_bindings").has("invalidated"))
      db.exec("ALTER TABLE task_edit_bindings ADD COLUMN invalidated INTEGER NOT NULL DEFAULT 0");
    db.exec(`CREATE TRIGGER IF NOT EXISTS execution_guard_epoch_immutable BEFORE UPDATE OF edit_guard_epoch ON execution_attempts
      WHEN OLD.edit_guard_epoch IS NOT NEW.edit_guard_epoch
      BEGIN SELECT RAISE(ABORT,'Attempt reservation citation is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS task_edit_binding_fence AFTER UPDATE OF project,team,area,claimed_by,mode,edit_scope,state ON tasks
      WHEN OLD.project IS NOT NEW.project OR OLD.team IS NOT NEW.team OR OLD.area IS NOT NEW.area
        OR OLD.claimed_by IS NOT NEW.claimed_by OR OLD.mode IS NOT NEW.mode
        OR (OLD.state IS NOT NEW.state AND NEW.state IN ('open','backlog','completed','failed','canceled'))
        OR (OLD.edit_scope IS NOT NEW.edit_scope AND CASE
          WHEN json_valid(OLD.edit_scope) AND json_valid(NEW.edit_scope) THEN
            (SELECT json_group_array(value) FROM (SELECT value FROM json_each(OLD.edit_scope) ORDER BY value))
            IS NOT (SELECT json_group_array(value) FROM (SELECT value FROM json_each(NEW.edit_scope) ORDER BY value))
          ELSE 1 END)
      BEGIN UPDATE task_edit_bindings SET invalidated=1,epoch=epoch+1 WHERE task_id=NEW.id; END;`);
  }).immediate();
  db.transaction(() => {
    // Command-started workers were removed before release. Drop their triggers on
    // shared tables if a source build created them; any old worker rows are left untouched.
    db.exec(`
    DROP TRIGGER IF EXISTS worker_dispatch_attempt_insert;
    DROP TRIGGER IF EXISTS worker_dispatch_attempt_restart;
    DROP TRIGGER IF EXISTS worker_dispatch_task_completion;
    DROP TRIGGER IF EXISTS worker_enrollment_attempt_fence;
    CREATE TRIGGER IF NOT EXISTS approved_plan_attempt_gate BEFORE INSERT ON execution_attempts
      WHEN NEW.state='running' AND EXISTS(SELECT 1 FROM approved_plan_tasks WHERE task_id=NEW.task_id AND needs_reconciliation=1)
      BEGIN SELECT RAISE(ABORT,'PLAN_RECONCILIATION_REQUIRED'); END;
    CREATE TRIGGER IF NOT EXISTS approved_plan_attempt_revive_gate BEFORE UPDATE OF state ON execution_attempts
      WHEN NEW.state='running' AND EXISTS(SELECT 1 FROM approved_plan_tasks WHERE task_id=NEW.task_id AND needs_reconciliation=1)
      BEGIN SELECT RAISE(ABORT,'PLAN_RECONCILIATION_REQUIRED'); END;
    DROP TRIGGER IF EXISTS approved_plan_task_finish_gate;
    CREATE TRIGGER approved_plan_task_finish_gate BEFORE UPDATE OF state ON tasks
      WHEN NEW.state='completed' AND OLD.state!='completed' AND EXISTS(SELECT 1 FROM approved_plan_tasks p JOIN approved_plan_revisions a ON a.id=p.approval_id
        WHERE p.task_id=NEW.id AND (p.needs_reconciliation=1 OR NEW.project IS NOT a.project OR COALESCE(NEW.team,'')!=a.team))
      BEGIN SELECT RAISE(ABORT,'PLAN_RECONCILIATION_REQUIRED'); END;
  `);
  }).immediate();
  db.transaction(() => migrateMemoryJobs(db)).immediate();
  db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS git_delivery_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, team TEXT NOT NULL, repo_id TEXT NOT NULL,
      by_agent TEXT NOT NULL, request_id TEXT NOT NULL, request_hash TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
      observation_id INTEGER NOT NULL REFERENCES git_observations(id), revision TEXT NOT NULL,
      clone_id TEXT NOT NULL, worktree_id TEXT NOT NULL, source_observed_at INTEGER NOT NULL, task_id INTEGER,
      source_dirty INTEGER NOT NULL CHECK(source_dirty IN (0,1)), source_paths_truncated INTEGER NOT NULL CHECK(source_paths_truncated IN (0,1)),
      target_ref TEXT NOT NULL, environment TEXT NOT NULL, milestone TEXT NOT NULL, outcome TEXT NOT NULL,
      result_revision TEXT, integration_method TEXT, summary TEXT NOT NULL, evidence TEXT NOT NULL,
      observed_at INTEGER NOT NULL, recorded_at INTEGER NOT NULL,
      UNIQUE(project,team,repo_id,by_agent,request_id),
      UNIQUE(project,team,repo_id,revision,target_ref,environment,milestone,version)
    );
    CREATE INDEX IF NOT EXISTS ix_git_delivery_page ON git_delivery_reports(project,team,repo_id,revision,id DESC);
    -- REPLACE may delete a conflicting row without firing DELETE triggers.
    CREATE TRIGGER IF NOT EXISTS git_delivery_no_replace BEFORE INSERT ON git_delivery_reports
      WHEN EXISTS (SELECT 1 FROM git_delivery_reports WHERE id=NEW.id)
        OR EXISTS (SELECT 1 FROM git_delivery_reports WHERE project=NEW.project AND team=NEW.team AND repo_id=NEW.repo_id
          AND by_agent=NEW.by_agent AND request_id=NEW.request_id)
        OR EXISTS (SELECT 1 FROM git_delivery_reports WHERE project=NEW.project AND team=NEW.team AND repo_id=NEW.repo_id
          AND revision=NEW.revision AND target_ref=NEW.target_ref AND environment=NEW.environment
          AND milestone=NEW.milestone AND version=NEW.version)
      BEGIN SELECT RAISE(ABORT,'Git delivery reports are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS git_delivery_no_update BEFORE UPDATE ON git_delivery_reports
      BEGIN SELECT RAISE(ABORT,'Git delivery reports are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS git_delivery_no_delete BEFORE DELETE ON git_delivery_reports
      BEGIN SELECT RAISE(ABORT,'Git delivery reports are append-only'); END;
  `)).immediate();
  db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS edit_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, team TEXT NOT NULL DEFAULT '', repo_id TEXT NOT NULL,
      by_agent TEXT NOT NULL, request_id TEXT NOT NULL, paths TEXT NOT NULL, task_id INTEGER,
      initial_ttl INTEGER NOT NULL, allow_conflicts INTEGER NOT NULL CHECK(allow_conflicts IN (0,1)),
      version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, released_at INTEGER, UNIQUE(project,team,repo_id,by_agent,request_id)
    );
    CREATE INDEX IF NOT EXISTS ix_edit_reservations_page ON edit_reservations(project,team,repo_id,id DESC);
    CREATE INDEX IF NOT EXISTS ix_edit_reservations_live ON edit_reservations(project,repo_id,expires_at) WHERE released_at IS NULL;
    CREATE INDEX IF NOT EXISTS ix_git_attention_observations ON git_observations(project,team,repo_id,id DESC);
    CREATE INDEX IF NOT EXISTS ix_git_attention_task_reports
      ON git_observations(project,team,repo_id,task_id,observed_at DESC,id DESC) WHERE task_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS ix_git_attention_completed_tasks ON tasks(project,team,id DESC) WHERE state='completed';
    ${pulseSchema("recorded_at")}
  `)).immediate();
}

function migrateMemoryJobs(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_review_approvals (
      task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      reviewer TEXT NOT NULL, independent_review INTEGER NOT NULL,
      project TEXT, area TEXT, team TEXT
    );
    CREATE TABLE IF NOT EXISTS memory_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      source_event_id INTEGER NOT NULL UNIQUE REFERENCES task_events(id) ON DELETE CASCADE,
      milestone TEXT NOT NULL CHECK(milestone IN ('completed','review_approved')),
      project TEXT, area TEXT, team TEXT,
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','claimed','proposed')),
      version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
      claimed_by TEXT, claimed_session TEXT, claim_expires_at INTEGER, claim_hash TEXT,
      proposal_json TEXT, submitted_at INTEGER,
      CHECK ((state='claimed') = (claim_hash IS NOT NULL)),
      CHECK ((state='claimed') = (claim_expires_at IS NOT NULL)),
      CHECK ((state='claimed') = (claimed_session IS NOT NULL)),
      CHECK ((state='proposed') = (proposal_json IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_memory_jobs_scope ON memory_jobs(project,area,team,id);
    CREATE INDEX IF NOT EXISTS idx_memory_jobs_scope_state ON memory_jobs(project,area,team,state,id);
    CREATE INDEX IF NOT EXISTS idx_memory_jobs_claimant ON memory_jobs(claimed_by) WHERE state='claimed';
    CREATE TABLE IF NOT EXISTS memory_job_reviews (
      job_id INTEGER PRIMARY KEY REFERENCES memory_jobs(id) ON DELETE CASCADE,
      decision TEXT NOT NULL CHECK(decision IN ('keep','dismiss')),
      actor TEXT NOT NULL CHECK(actor='local_operator'),
      reviewed_at INTEGER NOT NULL,
      source_version INTEGER NOT NULL CHECK(source_version > 0)
    );
    CREATE TRIGGER IF NOT EXISTS memory_job_review_no_replace BEFORE INSERT ON memory_job_reviews
      WHEN EXISTS(SELECT 1 FROM memory_job_reviews WHERE job_id=NEW.job_id)
      BEGIN SELECT RAISE(ABORT,'Memory job already reviewed'); END;
    CREATE TRIGGER IF NOT EXISTS memory_job_review_no_update BEFORE UPDATE ON memory_job_reviews
      BEGIN SELECT RAISE(ABORT,'Memory job review is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS memory_job_review_no_delete BEFORE DELETE ON memory_job_reviews
      WHEN EXISTS(SELECT 1 FROM memory_jobs WHERE id=OLD.job_id)
      BEGIN SELECT RAISE(ABORT,'Memory job review is immutable'); END;
    CREATE TABLE IF NOT EXISTS memory_job_adoptions (
      job_id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, source_event_id INTEGER NOT NULL,
      job_version INTEGER NOT NULL, review_version INTEGER NOT NULL, review_binding TEXT NOT NULL, reviewed_at INTEGER NOT NULL,
      project TEXT NOT NULL, team TEXT NOT NULL, area TEXT, key TEXT NOT NULL, version INTEGER NOT NULL,
      revision_id INTEGER NOT NULL UNIQUE REFERENCES knowledge_revisions(id), published_at INTEGER NOT NULL,
      actor TEXT NOT NULL CHECK(actor='local_operator'), fingerprint TEXT NOT NULL,
      UNIQUE(project,team,key,version)
    );
    CREATE INDEX IF NOT EXISTS memory_adoption_content ON memory_job_adoptions(project,team,fingerprint);
    CREATE TRIGGER IF NOT EXISTS memory_adoption_no_update BEFORE UPDATE ON memory_job_adoptions
      BEGIN SELECT RAISE(ABORT,'Memory adoption is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS memory_adoption_no_delete BEFORE DELETE ON memory_job_adoptions
      BEGIN SELECT RAISE(ABORT,'Memory adoption is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS memory_adoption_no_replace BEFORE INSERT ON memory_job_adoptions
      WHEN EXISTS(SELECT 1 FROM memory_job_adoptions WHERE job_id=NEW.job_id OR revision_id=NEW.revision_id
        OR (project=NEW.project AND team=NEW.team AND key=NEW.key AND version=NEW.version))
      BEGIN SELECT RAISE(ABORT,'Memory adoption already exists'); END;
  `);
  if (!tableColumns(db,"memory_jobs").has("submitted_at")) db.exec("ALTER TABLE memory_jobs ADD COLUMN submitted_at INTEGER");
  // No old receipt proves what text or lineage the operator actually saw.
  if (!tableColumns(db,"memory_job_reviews").has("binding")) db.exec("ALTER TABLE memory_job_reviews ADD COLUMN binding TEXT");
  if (!tableColumns(db,"memory_job_adoptions").has("revision_binding"))
    db.exec("ALTER TABLE memory_job_adoptions ADD COLUMN revision_binding TEXT");
  const bound = ["id","task_id","source_event_id","milestone","project","area","team","claimed_by","submitted_at","state","version","proposal_json"];
  db.exec(`CREATE TRIGGER IF NOT EXISTS memory_job_review_guard BEFORE UPDATE OF ${bound.join(",")} ON memory_jobs
    WHEN EXISTS(SELECT 1 FROM memory_job_reviews WHERE job_id=OLD.id)
      AND (${bound.map(col=>"OLD."+col+" IS NOT NEW."+col).join(" OR ")})
    BEGIN SELECT RAISE(ABORT,'Reviewed memory job is immutable'); END`);
  const revoke = "UPDATE memory_jobs SET state='pending',version=version+1,claimed_by=NULL,claimed_session=NULL,claim_expires_at=NULL,claim_hash=NULL WHERE state='claimed'";
  // A pre-fence claim cannot prove continuity across earlier registrations.
  // Invalidate it once; never invent submission timestamps for old proposals.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='memory_job_binding_changed'").get()) db.exec(revoke);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS memory_job_binding_changed AFTER UPDATE OF session_id,project,area,team,removed_at,paused ON agents
    WHEN OLD.session_id IS NOT NEW.session_id OR OLD.project IS NOT NEW.project OR OLD.area IS NOT NEW.area OR OLD.team IS NOT NEW.team
      OR OLD.removed_at IS NOT NEW.removed_at OR OLD.paused IS NOT NEW.paused
    BEGIN ${revoke} AND claimed_by=OLD.name; END;
    CREATE TRIGGER IF NOT EXISTS memory_job_binding_deleted AFTER DELETE ON agents BEGIN ${revoke} AND claimed_by=OLD.name; END;
  `);
}

function migrateKnowledgeAssessments(db: Database.Database): void {
  db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_assessments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      knowledge_id INTEGER NOT NULL REFERENCES knowledge_revisions(id),
      project TEXT NOT NULL, team TEXT NOT NULL DEFAULT '', repo_id TEXT NOT NULL DEFAULT '',
      key TEXT NOT NULL, knowledge_version INTEGER NOT NULL CHECK(knowledge_version > 0),
      by_agent TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('agent_reported','local_operator')),
      assessment_version INTEGER NOT NULL CHECK(assessment_version > 0),
      request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
      verdict TEXT NOT NULL CHECK(verdict IN ('supported','disputed','stale','inconclusive')),
      method TEXT NOT NULL CHECK(method IN ('source_inspection','test_execution','review','provider_observation','other')),
      summary TEXT NOT NULL, evidence TEXT NOT NULL,
      observed_at INTEGER NOT NULL, recorded_at INTEGER NOT NULL,
      UNIQUE(knowledge_id,by_agent,origin,assessment_version),
      UNIQUE(by_agent,origin,request_id)
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_assessment_scope ON knowledge_assessments(project,team,id);
    CREATE INDEX IF NOT EXISTS idx_knowledge_assessment_repo ON knowledge_assessments(project,team,repo_id,id);
    CREATE INDEX IF NOT EXISTS idx_knowledge_assessment_target ON knowledge_assessments(knowledge_id,id);
    CREATE TRIGGER IF NOT EXISTS knowledge_assessment_source BEFORE INSERT ON knowledge_assessments
      WHEN NOT EXISTS(SELECT 1 FROM knowledge_revisions k WHERE k.id=NEW.knowledge_id
        AND k.project=NEW.project AND k.team=NEW.team AND k.repo_id=NEW.repo_id
        AND k.key=NEW.key AND k.version=NEW.knowledge_version)
      BEGIN SELECT RAISE(ABORT,'knowledge assessment source mismatch'); END;
    CREATE TRIGGER IF NOT EXISTS knowledge_assessment_no_update BEFORE UPDATE ON knowledge_assessments
      BEGIN SELECT RAISE(ABORT,'knowledge assessments are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS knowledge_assessment_no_delete BEFORE DELETE ON knowledge_assessments
      BEGIN SELECT RAISE(ABORT,'knowledge assessments are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS knowledge_assessment_no_replace BEFORE INSERT ON knowledge_assessments
      WHEN EXISTS(SELECT 1 FROM knowledge_assessments WHERE id=NEW.id)
        OR EXISTS(SELECT 1 FROM knowledge_assessments WHERE knowledge_id=NEW.knowledge_id
          AND by_agent=NEW.by_agent AND origin=NEW.origin AND assessment_version=NEW.assessment_version)
        OR EXISTS(SELECT 1 FROM knowledge_assessments WHERE by_agent=NEW.by_agent AND origin=NEW.origin AND request_id=NEW.request_id)
      BEGIN SELECT RAISE(ABORT,'knowledge assessments are append-only'); END;
  `)).immediate();
}

function migrateProjectContext(db: Database.Database): void {
  // These are historical snapshots. Agent/task deletion must not rewrite them.
  db.transaction(() => {
    const hasFts = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'knowledge_fts'").get();
    const existing = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='knowledge_revisions'").get() as { sql: string } | undefined;
    const addGoalKind = !!existing && !existing.sql.includes("'goal_status'");
    if (addGoalKind) db.exec(`
      DROP TRIGGER IF EXISTS knowledge_fts_insert;
      DROP TRIGGER IF EXISTS knowledge_no_update;
      DROP TRIGGER IF EXISTS knowledge_no_delete;
      DROP TRIGGER IF EXISTS knowledge_no_replace;
      DROP TABLE IF EXISTS knowledge_fts;
      DROP INDEX IF EXISTS idx_knowledge_scope_changes;
      ALTER TABLE knowledge_revisions RENAME TO knowledge_revisions_before_goals;
    `);
    db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      team TEXT NOT NULL DEFAULT '',
      repo_id TEXT NOT NULL DEFAULT '',
      key TEXT NOT NULL,
      version INTEGER NOT NULL CHECK(version > 0),
      kind TEXT NOT NULL CHECK(kind IN ('plan','decision','file','lesson','risk','handoff','goal_status')),
      status TEXT NOT NULL CHECK(status IN ('proposed','active','archived')),
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      content TEXT NOT NULL,
      paths TEXT NOT NULL,
      evidence TEXT NOT NULL,
      pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),
      by_agent TEXT NOT NULL,
      task_id INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE(project, team, repo_id, key, version)
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_scope_changes
      ON knowledge_revisions(project, team, id);
    CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
      key, title, summary, content, content='knowledge_revisions', content_rowid='id'
    );
    CREATE TRIGGER IF NOT EXISTS knowledge_fts_insert AFTER INSERT ON knowledge_revisions BEGIN
      INSERT INTO knowledge_fts(rowid, key, title, summary, content)
        VALUES (new.id, new.key, new.title, new.summary, new.content);
    END;
    CREATE TABLE IF NOT EXISTS git_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      team TEXT NOT NULL DEFAULT '',
      repo_id TEXT NOT NULL,
      clone_id TEXT NOT NULL,
      worktree_id TEXT NOT NULL,
      task_id INTEGER,
      by_agent TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      recorded_at INTEGER NOT NULL,
      observation TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_git_observation_latest
      ON git_observations(project, team, repo_id, clone_id, worktree_id, observed_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_git_observation_repo
      ON git_observations(project, repo_id);
    DROP TRIGGER IF EXISTS knowledge_no_update;
    CREATE TRIGGER knowledge_no_update BEFORE UPDATE ON knowledge_revisions
      WHEN OLD.id IS NOT NEW.id OR OLD.project IS NOT NEW.project OR OLD.team IS NOT NEW.team
        OR OLD.repo_id IS NOT NEW.repo_id OR OLD.key IS NOT NEW.key OR OLD.version IS NOT NEW.version
        OR OLD.kind IS NOT NEW.kind OR OLD.status IS NOT NEW.status OR OLD.title IS NOT NEW.title
        OR OLD.summary IS NOT NEW.summary OR OLD.content IS NOT NEW.content OR OLD.paths IS NOT NEW.paths
        OR OLD.evidence IS NOT NEW.evidence OR OLD.pinned IS NOT NEW.pinned OR OLD.by_agent IS NOT NEW.by_agent
        OR OLD.task_id IS NOT NEW.task_id OR OLD.created_at IS NOT NEW.created_at
      BEGIN SELECT RAISE(ABORT, 'knowledge revisions are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS knowledge_no_delete BEFORE DELETE ON knowledge_revisions
      BEGIN SELECT RAISE(ABORT, 'knowledge revisions are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS knowledge_no_replace BEFORE INSERT ON knowledge_revisions
      WHEN EXISTS(SELECT 1 FROM knowledge_revisions WHERE id=NEW.id)
        OR EXISTS(SELECT 1 FROM knowledge_revisions WHERE project=NEW.project AND team=NEW.team
          AND repo_id=NEW.repo_id AND key=NEW.key AND version=NEW.version)
      BEGIN SELECT RAISE(ABORT, 'knowledge revisions are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS git_observation_no_update BEFORE UPDATE ON git_observations
      BEGIN SELECT RAISE(ABORT, 'git observations are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS git_observation_no_delete BEFORE DELETE ON git_observations
      BEGIN SELECT RAISE(ABORT, 'git observations are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS git_observation_no_replace BEFORE INSERT ON git_observations
      WHEN EXISTS (SELECT 1 FROM git_observations WHERE id=NEW.id)
      BEGIN SELECT RAISE(ABORT, 'git observations are append-only'); END;
    `);
    if (addGoalKind) db.exec(`
      INSERT INTO knowledge_revisions (id,project,team,repo_id,key,version,kind,status,title,summary,content,paths,evidence,pinned,by_agent,task_id,created_at)
      SELECT id,project,team,repo_id,key,version,kind,status,title,summary,content,paths,evidence,pinned,by_agent,task_id,created_at
      FROM knowledge_revisions_before_goals;
      DROP TABLE knowledge_revisions_before_goals;
    `);
    if (!hasFts || addGoalKind) db.exec("INSERT INTO knowledge_fts(knowledge_fts) VALUES ('rebuild')");
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_goal_authorship (
        revision_id INTEGER PRIMARY KEY REFERENCES knowledge_revisions(id),
        takeover INTEGER NOT NULL CHECK(takeover IN (0,1))
      );
      CREATE TRIGGER IF NOT EXISTS local_goal_authorship_no_update BEFORE UPDATE ON local_goal_authorship
        BEGIN SELECT RAISE(ABORT, 'goal authorship is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS local_goal_authorship_no_delete BEFORE DELETE ON local_goal_authorship
        BEGIN SELECT RAISE(ABORT, 'goal authorship is append-only'); END;
    `);
  }).immediate();
}
