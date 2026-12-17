import { DatabaseSync } from "node:sqlite";
import { billedMinutesFor, MIN_BILLABLE_MS, MINUTE_MS } from "./meter.ts";

/** Usage accrued by one session within one billing period. */
export interface SessionUsageDelta {
  workspaceId: string;
  seatId: string;
  sessionId: string;
  periodStart: number;
  activeMs: number;
  cogsMicroPence: number;
}

/** Aggregated usage for a workspace (or one seat) in a period. */
export interface UsageAggregate {
  /** Exact active milliseconds. */
  activeMs: number;
  /** Sum of per-session rounded-up minutes (what is billed). */
  billedMinutes: number;
  cogsMicroPence: number;
  sessions: number;
}

/** A threshold notification record. */
export interface WarningRecord {
  threshold: number;
  at: number;
}

/** Persistence for usage, cost and warning state. Implementations must be atomic per call. */
export interface UsageStore {
  /** Add to the (session, period) row, creating it if needed. */
  addSessionUsage(delta: SessionUsageDelta): Promise<void>;
  /** Aggregate a workspace, or a single seat when `seatId` is given. */
  aggregate(query: { workspaceId: string; periodStart: number; seatId?: string }): Promise<UsageAggregate>;
  /** Record a threshold once per (workspace, scope, period). Returns true only for the first writer. */
  recordWarning(w: { workspaceId: string; scope: string; periodStart: number; threshold: number; at: number }): Promise<boolean>;
  listWarnings(query: { workspaceId: string; scope: string; periodStart: number }): Promise<WarningRecord[]>;
  close?(): void | Promise<void>;
}

/** In-memory store for tests and ephemeral deployments. */
export class InMemoryUsageStore implements UsageStore {
  private readonly rows = new Map<string, SessionUsageDelta>();
  private readonly warnings = new Map<string, WarningRecord>();

  async addSessionUsage(d: SessionUsageDelta): Promise<void> {
    const key = `${d.workspaceId}\u0000${d.sessionId}\u0000${d.periodStart}`;
    const cur = this.rows.get(key);
    if (cur) {
      cur.activeMs += d.activeMs;
      cur.cogsMicroPence += d.cogsMicroPence;
    } else {
      this.rows.set(key, { ...d });
    }
  }

  async aggregate(q: { workspaceId: string; periodStart: number; seatId?: string }): Promise<UsageAggregate> {
    const agg: UsageAggregate = { activeMs: 0, billedMinutes: 0, cogsMicroPence: 0, sessions: 0 };
    for (const r of this.rows.values()) {
      if (r.workspaceId !== q.workspaceId || r.periodStart !== q.periodStart) continue;
      if (q.seatId !== undefined && r.seatId !== q.seatId) continue;
      agg.activeMs += r.activeMs;
      agg.billedMinutes += billedMinutesFor(r.activeMs);
      agg.cogsMicroPence += r.cogsMicroPence;
      agg.sessions += 1;
    }
    return agg;
  }

  async recordWarning(w: { workspaceId: string; scope: string; periodStart: number; threshold: number; at: number }): Promise<boolean> {
    const key = `${w.workspaceId}\u0000${w.scope}\u0000${w.periodStart}\u0000${w.threshold}`;
    if (this.warnings.has(key)) return false;
    this.warnings.set(key, { threshold: w.threshold, at: w.at });
    return true;
  }

  async listWarnings(q: { workspaceId: string; scope: string; periodStart: number }): Promise<WarningRecord[]> {
    const prefix = `${q.workspaceId}\u0000${q.scope}\u0000${q.periodStart}\u0000`;
    return [...this.warnings.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v).sort((a, b) => a.threshold - b.threshold);
  }
}

/**
 * SQLite store on `node:sqlite` (Node 22.5+). Pass a file path, or ":memory:".
 * Only counters and ids are stored; never screen content or audio.
 */
export class SqliteUsageStore implements UsageStore {
  private readonly db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS session_usage (
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        period_start INTEGER NOT NULL,
        seat_id TEXT NOT NULL,
        active_ms INTEGER NOT NULL DEFAULT 0,
        cogs_micro_pence INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (workspace_id, session_id, period_start)
      );
      CREATE INDEX IF NOT EXISTS idx_session_usage_period ON session_usage (workspace_id, period_start, seat_id);
      CREATE TABLE IF NOT EXISTS usage_warning (
        workspace_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        period_start INTEGER NOT NULL,
        threshold INTEGER NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (workspace_id, scope, period_start, threshold)
      );
    `);
  }

  async addSessionUsage(d: SessionUsageDelta): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO session_usage (workspace_id, session_id, period_start, seat_id, active_ms, cogs_micro_pence)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, session_id, period_start) DO UPDATE SET
           active_ms = active_ms + excluded.active_ms,
           cogs_micro_pence = cogs_micro_pence + excluded.cogs_micro_pence`,
      )
      .run(d.workspaceId, d.sessionId, d.periodStart, d.seatId, Math.round(d.activeMs), Math.round(d.cogsMicroPence));
  }

  async aggregate(q: { workspaceId: string; periodStart: number; seatId?: string }): Promise<UsageAggregate> {
    const seatClause = q.seatId !== undefined ? "AND seat_id = ?" : "";
    const params: Array<string | number> = [q.workspaceId, q.periodStart];
    if (q.seatId !== undefined) params.push(q.seatId);
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(active_ms), 0) AS active_ms,
                COALESCE(SUM(CASE WHEN active_ms < ${MIN_BILLABLE_MS} THEN 0 ELSE (active_ms + ${MINUTE_MS - 1}) / ${MINUTE_MS} END), 0) AS billed,
                COALESCE(SUM(cogs_micro_pence), 0) AS cogs,
                COUNT(*) AS sessions
         FROM session_usage WHERE workspace_id = ? AND period_start = ? ${seatClause}`,
      )
      .get(...params) as { active_ms: number; billed: number; cogs: number; sessions: number };
    return { activeMs: Number(row.active_ms), billedMinutes: Number(row.billed), cogsMicroPence: Number(row.cogs), sessions: Number(row.sessions) };
  }

  async recordWarning(w: { workspaceId: string; scope: string; periodStart: number; threshold: number; at: number }): Promise<boolean> {
    const res = this.db
      .prepare(`INSERT OR IGNORE INTO usage_warning (workspace_id, scope, period_start, threshold, at) VALUES (?, ?, ?, ?, ?)`)
      .run(w.workspaceId, w.scope, w.periodStart, w.threshold, w.at);
    return Number(res.changes) > 0;
  }

  async listWarnings(q: { workspaceId: string; scope: string; periodStart: number }): Promise<WarningRecord[]> {
    const rows = this.db
      .prepare(`SELECT threshold, at FROM usage_warning WHERE workspace_id = ? AND scope = ? AND period_start = ? ORDER BY threshold`)
      .all(q.workspaceId, q.scope, q.periodStart) as Array<{ threshold: number; at: number }>;
    return rows.map((r) => ({ threshold: Number(r.threshold), at: Number(r.at) }));
  }

  close(): void {
    this.db.close();
  }
}
