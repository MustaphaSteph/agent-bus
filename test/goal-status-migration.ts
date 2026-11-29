import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "agent-bus-goal-migration-"));
const previous = process.env.AGENT_BUS_DIR;
process.env.AGENT_BUS_DIR = dir;
const old = new Database(join(dir, "bus.db"));
old.exec(`CREATE TABLE knowledge_revisions (
 id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, team TEXT NOT NULL DEFAULT '', repo_id TEXT NOT NULL DEFAULT '',
 key TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), kind TEXT NOT NULL CHECK(kind IN ('plan','decision','file','lesson','risk','handoff')),
 status TEXT NOT NULL CHECK(status IN ('proposed','active','archived')), title TEXT NOT NULL, summary TEXT NOT NULL,
 content TEXT NOT NULL, paths TEXT NOT NULL, evidence TEXT NOT NULL, pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),
 by_agent TEXT NOT NULL, task_id INTEGER, created_at INTEGER NOT NULL, UNIQUE(project,team,repo_id,key,version));
 CREATE INDEX idx_knowledge_scope_changes ON knowledge_revisions(project,team,id);
 CREATE VIRTUAL TABLE knowledge_fts USING fts5(key,title,summary,content,content='knowledge_revisions',content_rowid='id');
 CREATE TRIGGER knowledge_fts_insert AFTER INSERT ON knowledge_revisions BEGIN INSERT INTO knowledge_fts(rowid,key,title,summary,content) VALUES(new.id,new.key,new.title,new.summary,new.content); END;
 CREATE TRIGGER knowledge_no_update BEFORE UPDATE ON knowledge_revisions BEGIN SELECT RAISE(ABORT,'knowledge revisions are append-only'); END;
 CREATE TRIGGER knowledge_no_delete BEFORE DELETE ON knowledge_revisions BEGIN SELECT RAISE(ABORT,'knowledge revisions are append-only'); END;`);
for (const [id, version, word] of [[7, 1, "historicalword"], [12, 2, "currentword"]] as const) {
  old.prepare("INSERT INTO knowledge_revisions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, "p", "t", "r", "legacy", version, "plan", "active", word, word, word, "[]", "[]", 1, "prior-author", null, 123);
}
const before = old.prepare("SELECT * FROM knowledge_revisions ORDER BY id").all(); old.close();
const { getDb, closeDb } = await import("../src/db.js");
const bus = await import("../src/bus.js");
try {
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = getDb();
    assert.deepEqual(db.prepare("SELECT * FROM knowledge_revisions ORDER BY id").all(), before);
    assert.deepEqual(db.prepare("SELECT rowid FROM knowledge_fts WHERE knowledge_fts MATCH 'historicalword'").all(), [{ rowid: 7 }]);
    assert.deepEqual(db.prepare("SELECT rowid FROM knowledge_fts WHERE knowledge_fts MATCH 'currentword'").all(), [{ rowid: 12 }]);
    assert.throws(() => db.prepare("UPDATE knowledge_revisions SET title='changed'").run(), /append-only/);
    assert.throws(() => db.prepare("DELETE FROM knowledge_revisions").run(), /append-only/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='knowledge_revisions_before_goals'").get().n, 0);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    closeDb();
  }
  bus.register({ name: "owner", project: "p", team: "t" });
  const result = bus.writeGoalStatus({ project: "p", team: "t", goal_id: "new", by_agent: "owner", title: "New status", expected_version: 0,
    data: { owner: "owner", objective: "Preserve history", summary: "Migration ready", state: "active", next_action: "Verify" } });
  assert(result.record!.id > 12);
  assert.equal(bus.searchKnowledge({ project: "p", team: "t", kind: "goal_status" }).items.length, 1);
  assert.equal(bus.getKnowledge({ project: "p", team: "t", repo_id: "r", key: "legacy", version: 1 })?.content, "historicalword");
  console.log("PASS goal-kind migration: legacy IDs/revisions/content/FTS retained, append-only protections, idempotent reopen and subsequent writes");
} finally { closeDb(); rmSync(dir, { recursive: true, force: true }); if (previous === undefined) delete process.env.AGENT_BUS_DIR; else process.env.AGENT_BUS_DIR = previous; }
