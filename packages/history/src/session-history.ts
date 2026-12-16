import {
  SessionLogEntry,
  SessionSummary,
  systemClock,
  type Clock,
  type HistoryStore,
  type SessionLogKind,
} from "@freefall/protocol";
import type { AuditLog } from "./audit-log.ts";
import { defaultRedactor } from "./redaction.ts";
import {
  DEFAULT_RETENTION,
  HistoryError,
  type HistoryStorage,
  type Redactor,
  type RetentionResolver,
  type SafetyFlag,
  type StoredSession,
} from "./types.ts";

const DAY_MS = 86_400_000;
const MAX_TEXT = 4000;
const MAX_TITLE = 200;

export interface SessionHistoryOptions {
  storage: HistoryStorage;
  /** Applied to all text before storage. Defaults to {@link defaultRedactor}. */
  redact?: Redactor;
  /** Per-workspace retention. Defaults to {@link DEFAULT_RETENTION} for every workspace. */
  retention?: RetentionResolver;
  clock?: Clock;
  /** When set, deletions and purges are recorded as `history.deleted` audit records. */
  audit?: AuditLog;
  /** Entry kinds that automatically flag the session for safety review. Default veto + injection_alert. */
  autoFlagKinds?: readonly SessionLogKind[];
  /** Max sessions buffered in memory while history is off (default 200). */
  pendingSessionLimit?: number;
  /** Max entries buffered per such session (default 200). */
  pendingEntryLimit?: number;
}

export interface FlagInput {
  reason: string;
  /** Text summary of the screen at the time (never a frame). */
  screenSummary?: string;
  at?: number;
}

/** Review package for a safety-flagged session. */
export interface SafetyReview {
  session: SessionSummary;
  safety: SafetyFlag;
  /** Instructions, agent speech and notes. */
  transcript: SessionLogEntry[];
  /** Plans, actions, outcomes, confirmations, vetoes, alerts and takeovers. */
  actionLog: SessionLogEntry[];
}

export interface PurgeCounts {
  sessions: number;
  entries: number;
}

interface Pending {
  userId: string;
  workspaceId: string;
  summary?: SessionSummary;
  entries: SessionLogEntry[];
}

const TRANSCRIPT_KINDS = new Set<SessionLogKind>(["instruction", "agent_say", "note"]);

/**
 * The user-facing session text log (FR-17): append, list, view, delete,
 * retention and safety-flagged review copies. Implements the shared
 * {@link HistoryStore} port.
 *
 * Retention `historyDays = 0` ("off") stores nothing. Entries are held in a
 * bounded in-memory buffer only so a safety flag raised mid-session can still
 * persist the review copy; the buffer is dropped when the session ends.
 */
export class SessionHistory implements HistoryStore {
  private readonly storage: HistoryStorage;
  private readonly redact: Redactor;
  private readonly retention: RetentionResolver;
  private readonly clock: Clock;
  private readonly audit: AuditLog | undefined;
  private readonly autoFlag: ReadonlySet<SessionLogKind>;
  private readonly pendingSessions = new Map<string, Pending>();
  private readonly pendingSessionLimit: number;
  private readonly pendingEntryLimit: number;
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(options: SessionHistoryOptions) {
    this.storage = options.storage;
    this.redact = options.redact ?? defaultRedactor;
    this.retention = options.retention ?? (() => ({ ...DEFAULT_RETENTION }));
    this.clock = options.clock ?? systemClock;
    this.audit = options.audit;
    this.autoFlag = new Set(options.autoFlagKinds ?? ["veto", "injection_alert"]);
    this.pendingSessionLimit = options.pendingSessionLimit ?? 200;
    this.pendingEntryLimit = options.pendingEntryLimit ?? 200;
  }

  /** Serialise mutations per session. */
  private serial<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(sessionId) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.queues.set(sessionId, run);
    void run.finally(() => {
      if (this.queues.get(sessionId) === run) this.queues.delete(sessionId);
    }).catch(() => undefined);
    return run;
  }

  private cleanText(text: string, max: number): string {
    const r = this.redact(text);
    return r.length > max ? r.slice(0, max) : r;
  }

  private cleanEntry(entry: SessionLogEntry): SessionLogEntry {
    const parsed = SessionLogEntry.parse({ ...entry, text: entry.text.slice(0, MAX_TEXT * 2) });
    return { ...parsed, text: this.cleanText(parsed.text, MAX_TEXT) };
  }

  private cleanSummary(summary: SessionSummary): SessionSummary {
    const parsed = SessionSummary.parse({ ...summary, title: summary.title.slice(0, MAX_TITLE * 2) });
    return { ...parsed, title: this.cleanText(parsed.title, MAX_TITLE) };
  }

  private stubSummary(entry: SessionLogEntry): SessionSummary {
    return {
      sessionId: entry.sessionId,
      workspaceId: entry.workspaceId,
      userId: entry.userId,
      startedAt: entry.at,
      activeMinutes: 0,
      title: "",
      actionCount: 0,
      outcome: "in_progress",
    };
  }

  private bufferPending(sessionId: string, init: Pick<Pending, "userId" | "workspaceId">): Pending {
    let p = this.pendingSessions.get(sessionId);
    if (!p) {
      p = { ...init, entries: [] };
      this.pendingSessions.set(sessionId, p);
      if (this.pendingSessions.size > this.pendingSessionLimit) {
        const oldest = this.pendingSessions.keys().next().value;
        if (oldest !== undefined) this.pendingSessions.delete(oldest);
      }
    }
    return p;
  }

  /** Append one log entry (redacted first). Honours the workspace retention setting. */
  async append(entry: SessionLogEntry): Promise<void> {
    const clean = this.cleanEntry(entry);
    await this.serial(clean.sessionId, async () => {
      const settings = await this.retention(clean.workspaceId);
      const stored = await this.storage.getSession(clean.sessionId);
      if (settings.historyDays <= 0 && !stored?.safety) {
        const p = this.bufferPending(clean.sessionId, { userId: clean.userId, workspaceId: clean.workspaceId });
        p.entries.push(clean);
        if (p.entries.length > this.pendingEntryLimit) p.entries.shift();
      } else {
        const session = stored ?? { summary: this.stubSummary(clean), lastActivityAt: clean.at, userDeleted: false };
        session.lastActivityAt = Math.max(session.lastActivityAt, clean.at);
        await this.storage.saveSession(session);
        await this.storage.appendEntry(clean);
      }
      if (this.autoFlag.has(clean.kind)) {
        await this.flagLocked(clean.sessionId, { reason: clean.kind, at: clean.at });
      }
    });
  }

  /** Create or update the session summary row. */
  async upsertSession(summary: SessionSummary): Promise<void> {
    const clean = this.cleanSummary(summary);
    await this.serial(clean.sessionId, async () => {
      const settings = await this.retention(clean.workspaceId);
      const stored = await this.storage.getSession(clean.sessionId);
      if (settings.historyDays <= 0 && !stored?.safety) {
        if (clean.outcome === "in_progress") {
          this.bufferPending(clean.sessionId, { userId: clean.userId, workspaceId: clean.workspaceId }).summary = clean;
        } else {
          this.pendingSessions.delete(clean.sessionId);
        }
        return;
      }
      const activity = clean.endedAt ?? clean.startedAt;
      await this.storage.saveSession({
        summary: clean,
        lastActivityAt: Math.max(stored?.lastActivityAt ?? 0, activity),
        userDeleted: stored?.userDeleted ?? false,
        ...(stored?.safety ? { safety: stored.safety } : {}),
      });
      if (clean.outcome !== "in_progress") this.pendingSessions.delete(clean.sessionId);
    });
  }

  /** The user's sessions, newest first. `cursor` is an opaque offset. */
  async listSessions(userId: string, options: { cursor?: string; limit?: number } = {}): Promise<{ sessions: SessionSummary[]; nextCursor?: string }> {
    const all = await this.storage.listSessions({ userId });
    const offset = options.cursor !== undefined ? Number.parseInt(options.cursor, 10) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new HistoryError("invalid", "invalid cursor");
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const page = all.slice(offset, offset + limit);
    const out: { sessions: SessionSummary[]; nextCursor?: string } = { sessions: page.map((s) => s.summary) };
    if (offset + limit < all.length) out.nextCursor = String(offset + limit);
    return out;
  }

  /** The text log of one of the user's sessions; empty when unknown or owned by someone else. */
  async getLog(userId: string, sessionId: string): Promise<SessionLogEntry[]> {
    const s = await this.storage.getSession(sessionId);
    if (!s || s.summary.userId !== userId || s.userDeleted) return [];
    return this.storage.getEntries(sessionId);
  }

  /**
   * User deletion. A safety-flagged session disappears from the user's view
   * but its review copy is retained until the flagged retention expires.
   */
  async deleteSession(userId: string, sessionId: string, options: { workspaceId?: string } = {}): Promise<void> {
    await this.serial(sessionId, async () => {
      const s = await this.storage.getSession(sessionId);
      const pending = this.pendingSessions.get(sessionId);
      if (pending !== undefined && pending.userId === userId && (options.workspaceId === undefined || pending.workspaceId === options.workspaceId)) {
        this.pendingSessions.delete(sessionId);
      }
      if (!s || s.summary.userId !== userId || s.userDeleted) return;
      // Workspace isolation: a caller authenticated for one workspace never deletes another's records.
      if (options.workspaceId !== undefined && s.summary.workspaceId !== options.workspaceId) return;
      await this.removeForUser([s]);
    });
  }

  /** Delete every session of the user (same flagged-retention rule as {@link deleteSession}). */
  async deleteAll(userId: string, options: { workspaceId?: string } = {}): Promise<void> {
    const inScope = (workspaceId: string): boolean => options.workspaceId === undefined || workspaceId === options.workspaceId;
    for (const [id, p] of this.pendingSessions) if (p.userId === userId && inScope(p.workspaceId)) this.pendingSessions.delete(id);
    const sessions = await this.storage.listSessions({ userId, ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}) });
    await this.removeForUser(sessions);
  }

  private async removeForUser(sessions: StoredSession[]): Promise<void> {
    const toDelete: StoredSession[] = [];
    let hidden = 0;
    for (const s of sessions) {
      if (s.safety) {
        await this.storage.saveSession({ ...s, userDeleted: true });
        hidden++;
      } else toDelete.push(s);
    }
    const entries = await this.storage.deleteSessions(toDelete.map((s) => s.summary.sessionId));
    const byWs = new Map<string, { userId: string; sessions: number; entries: number }>();
    for (const s of toDelete) {
      const cur = byWs.get(s.summary.workspaceId) ?? { userId: s.summary.userId, sessions: 0, entries: 0 };
      cur.sessions++;
      byWs.set(s.summary.workspaceId, cur);
    }
    if (this.audit) {
      for (const [workspaceId, c] of byWs) {
        await this.audit.record({
          workspaceId,
          userId: c.userId,
          kind: "history.deleted",
          actor: "user",
          summary: `User deleted ${c.sessions} session(s)`,
          metadata: { sessions: c.sessions, entries: entries, retainedForSafetyReview: hidden },
        });
      }
    }
  }

  /** Drop any in-memory buffered data of a user (used by erasure). */
  discardPending(userId: string): void {
    for (const [id, p] of this.pendingSessions) if (p.userId === userId) this.pendingSessions.delete(id);
  }

  // ------------------------------------------------------------------
  // Safety-flagged retention
  // ------------------------------------------------------------------

  /**
   * Flag a session for safety review. The transcript, screen summary and
   * action log are kept under the separate flagged retention, even when the
   * workspace history is off.
   */
  async flagSession(sessionId: string, input: FlagInput): Promise<SafetyFlag> {
    return this.serial(sessionId, () => this.flagLocked(sessionId, input));
  }

  private async flagLocked(sessionId: string, input: FlagInput): Promise<SafetyFlag> {
    let stored = await this.storage.getSession(sessionId);
    const at = input.at ?? this.clock.now();
    if (!stored) {
      const pending = this.pendingSessions.get(sessionId);
      const base = pending?.summary ?? (pending?.entries[0] ? this.stubSummary(pending.entries[0]) : undefined);
      if (!pending || !base) throw new HistoryError("not_found", `unknown session ${sessionId}`);
      stored = { summary: base, lastActivityAt: pending.entries.at(-1)?.at ?? base.startedAt, userDeleted: false };
      await this.storage.saveSession(stored);
      for (const e of pending.entries) await this.storage.appendEntry(e);
      this.pendingSessions.delete(sessionId);
    }
    const previous = stored.safety;
    const screenSummary = input.screenSummary !== undefined ? this.cleanText(input.screenSummary, MAX_TEXT) : previous?.screenSummary;
    const safety: SafetyFlag = {
      flaggedAt: previous?.flaggedAt ?? at,
      reason: previous && previous.reason !== input.reason ? this.cleanText(`${previous.reason}; ${input.reason}`, 500) : this.cleanText(input.reason, 500),
      ...(screenSummary !== undefined ? { screenSummary } : {}),
      ...(previous?.reviewedAt !== undefined ? { reviewedAt: previous.reviewedAt } : {}),
      ...(previous?.reviewedBy !== undefined ? { reviewedBy: previous.reviewedBy } : {}),
    };
    await this.storage.saveSession({ ...stored, safety });
    return safety;
  }

  /** Flagged sessions of a workspace (including ones the user deleted), newest first. */
  async listFlagged(workspaceId: string, options: { unreviewedOnly?: boolean } = {}): Promise<{ session: SessionSummary; safety: SafetyFlag }[]> {
    const rows = await this.storage.listSessions({ workspaceId, flaggedOnly: true, includeUserDeleted: true });
    return rows
      .filter((s) => !options.unreviewedOnly || s.safety!.reviewedAt === undefined)
      .map((s) => ({ session: s.summary, safety: s.safety! }));
  }

  /** The transcript, screen summary and action log of a flagged session. */
  async getSafetyReview(workspaceId: string, sessionId: string): Promise<SafetyReview | undefined> {
    const s = await this.storage.getSession(sessionId);
    if (!s || !s.safety || s.summary.workspaceId !== workspaceId) return undefined;
    const entries = await this.storage.getEntries(sessionId);
    return {
      session: s.summary,
      safety: s.safety,
      transcript: entries.filter((e) => TRANSCRIPT_KINDS.has(e.kind)),
      actionLog: entries.filter((e) => !TRANSCRIPT_KINDS.has(e.kind)),
    };
  }

  /** Record that a reviewer looked at a flagged session. */
  async markReviewed(sessionId: string, reviewer: string, at: number = this.clock.now()): Promise<void> {
    await this.serial(sessionId, async () => {
      const s = await this.storage.getSession(sessionId);
      if (!s?.safety) throw new HistoryError("not_found", `session ${sessionId} is not flagged`);
      await this.storage.saveSession({ ...s, safety: { ...s.safety, reviewedAt: at, reviewedBy: this.redact(reviewer) } });
    });
  }

  // ------------------------------------------------------------------
  // Retention
  // ------------------------------------------------------------------

  /**
   * Port method: remove log entries older than `olderThan` from unflagged
   * sessions (sessions whose last activity is older are removed entirely).
   * Returns the number of entries removed.
   */
  async purgeExpired(workspaceId: string, olderThan: number): Promise<number> {
    return (await this.purgeBefore(workspaceId, olderThan)).entries;
  }

  private async purgeBefore(workspaceId: string, cutoff: number): Promise<PurgeCounts> {
    const sessions = await this.storage.listSessions({ workspaceId, includeUserDeleted: true });
    const expired: string[] = [];
    let entries = 0;
    for (const s of sessions) {
      if (s.safety) continue;
      if (s.lastActivityAt < cutoff) expired.push(s.summary.sessionId);
      else entries += await this.storage.deleteEntriesBefore(s.summary.sessionId, cutoff);
    }
    entries += await this.storage.deleteSessions(expired);
    return { sessions: expired.length, entries };
  }

  /**
   * Apply the workspace retention: unflagged history older than
   * `historyDays` (everything when off) and flagged material older than
   * `flaggedDays` since flagging. Records an audit entry when something was removed.
   */
  async purgeWorkspace(workspaceId: string, now: number = this.clock.now()): Promise<PurgeCounts> {
    const settings = await this.retention(workspaceId);
    const cutoff = settings.historyDays <= 0 ? Number.POSITIVE_INFINITY : now - settings.historyDays * DAY_MS;
    const counts = await this.purgeBefore(workspaceId, cutoff);
    const flagCutoff = now - settings.flaggedDays * DAY_MS;
    const flagged = await this.storage.listSessions({ workspaceId, flaggedOnly: true, includeUserDeleted: true });
    const expiredFlagged = flagged.filter((s) => s.safety!.flaggedAt < flagCutoff).map((s) => s.summary.sessionId);
    counts.entries += await this.storage.deleteSessions(expiredFlagged);
    counts.sessions += expiredFlagged.length;
    if (this.audit && counts.sessions + counts.entries > 0) {
      await this.audit.record({
        workspaceId,
        kind: "history.deleted",
        actor: "system",
        summary: `Retention purge removed ${counts.sessions} session(s)`,
        at: now,
        metadata: { sessions: counts.sessions, entries: counts.entries, flaggedSessions: expiredFlagged.length },
      });
    }
    return counts;
  }
}
