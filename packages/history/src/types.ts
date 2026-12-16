import type { AuditRecord, SessionLogEntry, SessionSummary } from "@freefall/protocol";

/** Text transform applied to every string before it is stored (FR-17, NFR-07). */
export type Redactor = (text: string) => string;

/** Retention settings for one workspace. */
export interface RetentionSettings {
  /** Days to keep the session text log. `0` means "off": nothing is stored. */
  historyDays: number;
  /** Days to keep audit records. `0` or less keeps them indefinitely. */
  auditDays: number;
  /** Days to keep safety-flagged review material (counted from the flag time). */
  flaggedDays: number;
}

/** Retention applied when a workspace has no explicit setting. */
export const DEFAULT_RETENTION: Readonly<RetentionSettings> = Object.freeze({
  historyDays: 30,
  auditDays: 365,
  flaggedDays: 180,
});

/** Resolves the retention settings of a workspace (typically from its Policy). */
export type RetentionResolver = (workspaceId: string) => RetentionSettings | Promise<RetentionSettings>;

/** Review copy kept when safety checks flagged a concern (BRD: Privacy). */
export interface SafetyFlag {
  flaggedAt: number;
  /** Redacted, content-light reason, e.g. "injection_alert". */
  reason: string;
  /** Redacted text summary of what was on screen. Never a frame. */
  screenSummary?: string;
  reviewedAt?: number;
  reviewedBy?: string;
}

/** A session row as persisted by a storage backend. */
export interface StoredSession {
  summary: SessionSummary;
  /** Time of the latest entry or summary update; drives retention. */
  lastActivityAt: number;
  /** The user deleted the session; only kept because it is safety-flagged. */
  userDeleted: boolean;
  safety?: SafetyFlag;
}

export interface SessionQuery {
  userId?: string;
  workspaceId?: string;
  /** Include sessions the user deleted but that are retained for safety review. Default false. */
  includeUserDeleted?: boolean;
  flaggedOnly?: boolean;
}

/** An audit record together with its hash-chain link. */
export interface ChainedAudit {
  /** 1-based sequence within the workspace chain. */
  seq: number;
  prevHash: string;
  hash: string;
  record: AuditRecord;
}

export interface AuditFilter {
  workspaceId?: string;
  userId?: string;
  kind?: string;
  /** Inclusive lower bound on `record.at`. */
  from?: number;
  /** Inclusive upper bound on `record.at`. */
  to?: number;
  /** Only entries with `seq` greater than this (requires workspaceId to be meaningful). */
  afterSeq?: number;
  limit?: number;
}

/**
 * Persistence interface. Implementations hold text only and must never store
 * frames or audio. Results are copies; callers may mutate them freely.
 */
export interface HistoryStorage {
  saveSession(session: StoredSession): Promise<void>;
  getSession(sessionId: string): Promise<StoredSession | undefined>;
  /** Newest first (by `summary.startedAt`, then session id). */
  listSessions(query: SessionQuery): Promise<StoredSession[]>;
  /** Delete sessions and their entries; returns the number of entries removed. */
  deleteSessions(sessionIds: string[]): Promise<number>;
  appendEntry(entry: SessionLogEntry): Promise<void>;
  /** Entries of a session in insertion order. */
  getEntries(sessionId: string): Promise<SessionLogEntry[]>;
  /** Remove entries of a session with `at < cutoff`; returns the count. */
  deleteEntriesBefore(sessionId: string, cutoff: number): Promise<number>;
  /** Workspaces that have sessions or audit records. */
  listWorkspaceIds(): Promise<string[]>;

  appendAudit(entry: ChainedAudit): Promise<void>;
  lastAudit(workspaceId: string): Promise<ChainedAudit | undefined>;
  /** Ordered by workspace then `seq`. */
  listAudit(filter: AuditFilter): Promise<ChainedAudit[]>;
  /** Delete records with `at < cutoff`, always keeping the newest record as chain anchor. */
  deleteAuditBefore(workspaceId: string, cutoff: number): Promise<number>;
  /** Upsert entries by (workspaceId, seq); used to re-chain after pseudonymisation. */
  rewriteAudit(entries: ChainedAudit[]): Promise<void>;
  close(): Promise<void>;
}

/** Error raised for invalid history operations. */
export class HistoryError extends Error {
  constructor(
    public readonly code: "not_found" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "HistoryError";
  }
}
