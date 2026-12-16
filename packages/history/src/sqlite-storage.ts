import { DatabaseSync } from "node:sqlite";
import type { AuditRecord, SessionLogEntry } from "@freefall/protocol";
import type { AuditFilter, ChainedAudit, HistoryStorage, SafetyFlag, SessionQuery, StoredSession } from "./types.ts";

type Row = Record<string, unknown>;

/**
 * SQLite-backed {@link HistoryStorage} using Node's built-in `node:sqlite`.
 * Pass a file path, or `":memory:"`. Only text is stored. Tables are created
 * on open.
 */
export class SqliteHistoryStorage implements HistoryStorage {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        last_activity_at INTEGER NOT NULL,
        user_deleted INTEGER NOT NULL DEFAULT 0,
        summary_json TEXT NOT NULL,
        safety_json TEXT
      );
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id, started_at);
      CREATE INDEX IF NOT EXISTS sessions_ws ON sessions(workspace_id, last_activity_at);
      CREATE TABLE IF NOT EXISTS entries (
        rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        entry_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS entries_session ON entries(session_id, at);
      CREATE TABLE IF NOT EXISTS audit (
        workspace_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at INTEGER NOT NULL,
        user_id TEXT,
        kind TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL,
        record_json TEXT NOT NULL,
        PRIMARY KEY (workspace_id, seq)
      );
      CREATE INDEX IF NOT EXISTS audit_user ON audit(user_id);
      CREATE INDEX IF NOT EXISTS audit_at ON audit(workspace_id, at);
    `);
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private toSession(row: Row): StoredSession {
    const s: StoredSession = {
      summary: JSON.parse(row.summary_json as string),
      lastActivityAt: row.last_activity_at as number,
      userDeleted: row.user_deleted === 1,
    };
    if (row.safety_json) s.safety = JSON.parse(row.safety_json as string) as SafetyFlag;
    return s;
  }

  private toAudit(row: Row): ChainedAudit {
    return {
      seq: row.seq as number,
      prevHash: row.prev_hash as string,
      hash: row.hash as string,
      record: JSON.parse(row.record_json as string) as AuditRecord,
    };
  }

  async saveSession(s: StoredSession): Promise<void> {
    const m = s.summary;
    this.db
      .prepare(
        `INSERT INTO sessions (session_id, workspace_id, user_id, started_at, last_activity_at, user_deleted, summary_json, safety_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET workspace_id=excluded.workspace_id, user_id=excluded.user_id,
           started_at=excluded.started_at, last_activity_at=excluded.last_activity_at, user_deleted=excluded.user_deleted,
           summary_json=excluded.summary_json, safety_json=excluded.safety_json`,
      )
      .run(m.sessionId, m.workspaceId, m.userId, m.startedAt, s.lastActivityAt, s.userDeleted ? 1 : 0, JSON.stringify(m), s.safety ? JSON.stringify(s.safety) : null);
  }

  async getSession(sessionId: string): Promise<StoredSession | undefined> {
    const row = this.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionId) as Row | undefined;
    return row ? this.toSession(row) : undefined;
  }

  async listSessions(q: SessionQuery): Promise<StoredSession[]> {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.userId !== undefined) (where.push("user_id = ?"), args.push(q.userId));
    if (q.workspaceId !== undefined) (where.push("workspace_id = ?"), args.push(q.workspaceId));
    if (!q.includeUserDeleted) where.push("user_deleted = 0");
    if (q.flaggedOnly) where.push("safety_json IS NOT NULL");
    const sql = `SELECT * FROM sessions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY started_at DESC, session_id ASC`;
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) => this.toSession(r));
  }

  async deleteSessions(ids: string[]): Promise<number> {
    return this.tx(() => {
      let removed = 0;
      const delEntries = this.db.prepare("DELETE FROM entries WHERE session_id = ?");
      const delSession = this.db.prepare("DELETE FROM sessions WHERE session_id = ?");
      for (const id of ids) {
        removed += Number(delEntries.run(id).changes);
        delSession.run(id);
      }
      return removed;
    });
  }

  async appendEntry(e: SessionLogEntry): Promise<void> {
    this.db.prepare("INSERT INTO entries (session_id, at, entry_json) VALUES (?, ?, ?)").run(e.sessionId, e.at, JSON.stringify(e));
  }

  async getEntries(sessionId: string): Promise<SessionLogEntry[]> {
    const rows = this.db.prepare("SELECT entry_json FROM entries WHERE session_id = ? ORDER BY rowid").all(sessionId) as Row[];
    return rows.map((r) => JSON.parse(r.entry_json as string) as SessionLogEntry);
  }

  async deleteEntriesBefore(sessionId: string, cutoff: number): Promise<number> {
    return Number(this.db.prepare("DELETE FROM entries WHERE session_id = ? AND at < ?").run(sessionId, cutoff).changes);
  }

  async listWorkspaceIds(): Promise<string[]> {
    const rows = this.db
      .prepare("SELECT workspace_id FROM sessions UNION SELECT workspace_id FROM audit ORDER BY workspace_id")
      .all() as Row[];
    return rows.map((r) => r.workspace_id as string);
  }

  async appendAudit(e: ChainedAudit): Promise<void> {
    const r = e.record;
    this.db
      .prepare("INSERT INTO audit (workspace_id, seq, at, user_id, kind, prev_hash, hash, record_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(r.workspaceId, e.seq, r.at, r.userId ?? null, r.kind, e.prevHash, e.hash, JSON.stringify(r));
  }

  async lastAudit(workspaceId: string): Promise<ChainedAudit | undefined> {
    const row = this.db.prepare("SELECT * FROM audit WHERE workspace_id = ? ORDER BY seq DESC LIMIT 1").get(workspaceId) as Row | undefined;
    return row ? this.toAudit(row) : undefined;
  }

  async listAudit(f: AuditFilter): Promise<ChainedAudit[]> {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (f.workspaceId !== undefined) (where.push("workspace_id = ?"), args.push(f.workspaceId));
    if (f.userId !== undefined) (where.push("user_id = ?"), args.push(f.userId));
    if (f.kind !== undefined) (where.push("kind = ?"), args.push(f.kind));
    if (f.from !== undefined) (where.push("at >= ?"), args.push(f.from));
    if (f.to !== undefined) (where.push("at <= ?"), args.push(f.to));
    if (f.afterSeq !== undefined) (where.push("seq > ?"), args.push(f.afterSeq));
    let sql = `SELECT * FROM audit ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY workspace_id, seq`;
    if (f.limit !== undefined) (sql += " LIMIT ?", args.push(f.limit));
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) => this.toAudit(r));
  }

  async deleteAuditBefore(workspaceId: string, cutoff: number): Promise<number> {
    return Number(
      this.db
        .prepare("DELETE FROM audit WHERE workspace_id = ? AND at < ? AND seq < (SELECT MAX(seq) FROM audit WHERE workspace_id = ?)")
        .run(workspaceId, cutoff, workspaceId).changes,
    );
  }

  async rewriteAudit(entries: ChainedAudit[]): Promise<void> {
    this.tx(() => {
      const stmt = this.db.prepare(
        "INSERT OR REPLACE INTO audit (workspace_id, seq, at, user_id, kind, prev_hash, hash, record_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const e of entries) {
        const r = e.record;
        stmt.run(r.workspaceId, e.seq, r.at, r.userId ?? null, r.kind, e.prevHash, e.hash, JSON.stringify(r));
      }
    });
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
