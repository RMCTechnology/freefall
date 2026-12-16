import { randomBytes } from "node:crypto";
import type { AuditRecord, SessionLogEntry, SessionSummary } from "@freefall/protocol";
import type { AuditLog } from "./audit-log.ts";
import type { SessionHistory } from "./session-history.ts";
import type { ChainedAudit, HistoryStorage, SafetyFlag } from "./types.ts";

/** GDPR data-subject export (Art. 15/20): everything stored about one user. */
export interface UserDataExport {
  format: "freefall.user-data/1";
  generatedAt: number;
  userId: string;
  sessions: { summary: SessionSummary; userDeleted: boolean; safety?: SafetyFlag; entries: SessionLogEntry[] }[];
  audit: (AuditRecord & { _chain: { seq: number; hash: string } })[];
}

export interface ErasureOptions {
  /** Limit to one workspace. */
  workspaceId?: string;
  /**
   * What to do with audit records of the user. `pseudonymize` (default)
   * replaces the user id by a random pseudonym and re-chains the log;
   * `retain` leaves them untouched (legal-obligation retention).
   */
  auditMode?: "pseudonymize" | "retain";
}

export interface ErasureResult {
  sessionsDeleted: number;
  entriesDeleted: number;
  auditRecordsPseudonymized: number;
  auditRecordsRetained: number;
  /** Pseudonym that replaced the user id in audit records, when applicable. */
  pseudonym?: string;
}

/** Data-subject export and erasure across history and audit storage. */
export class PrivacyService {
  constructor(
    private readonly deps: { storage: HistoryStorage; history: SessionHistory; audit: AuditLog; now: () => number },
  ) {}

  /** Collect all stored data of a user, including sessions hidden by user deletion. */
  async exportUserData(userId: string, options: { workspaceId?: string } = {}): Promise<UserDataExport> {
    const { storage } = this.deps;
    const sessions = await storage.listSessions({ userId, includeUserDeleted: true, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}) });
    const out: UserDataExport = { format: "freefall.user-data/1", generatedAt: this.deps.now(), userId, sessions: [], audit: [] };
    for (const s of sessions) {
      out.sessions.push({
        summary: s.summary,
        userDeleted: s.userDeleted,
        ...(s.safety ? { safety: s.safety } : {}),
        entries: await storage.getEntries(s.summary.sessionId),
      });
    }
    let afterSeq = 0;
    const workspaces = options.workspaceId ? [options.workspaceId] : await storage.listWorkspaceIds();
    for (const workspaceId of workspaces) {
      afterSeq = 0;
      for (;;) {
        const batch: ChainedAudit[] = await storage.listAudit({ workspaceId, userId, afterSeq, limit: 500 });
        if (batch.length === 0) break;
        for (const e of batch) out.audit.push({ ...e.record, _chain: { seq: e.seq, hash: e.hash } });
        afterSeq = batch[batch.length - 1]!.seq;
      }
    }
    return out;
  }

  /** Serialise {@link exportUserData} as pretty JSON. */
  async exportUserDataJson(userId: string, options: { workspaceId?: string } = {}): Promise<string> {
    return JSON.stringify(await this.exportUserData(userId, options), null, 2);
  }

  /** Erase everything stored about a user (Art. 17), including safety-flagged copies. */
  async eraseUser(userId: string, options: ErasureOptions = {}): Promise<ErasureResult> {
    const { storage, audit, history } = this.deps;
    const mode = options.auditMode ?? "pseudonymize";
    history.discardPending(userId);
    const sessions = await storage.listSessions({ userId, includeUserDeleted: true, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}) });
    const workspaces = new Set(sessions.map((s) => s.summary.workspaceId));
    const entriesDeleted = await storage.deleteSessions(sessions.map((s) => s.summary.sessionId));

    const result: ErasureResult = { sessionsDeleted: sessions.length, entriesDeleted, auditRecordsPseudonymized: 0, auditRecordsRetained: 0 };
    const auditWorkspaces = options.workspaceId ? [options.workspaceId] : await storage.listWorkspaceIds();
    if (mode === "pseudonymize") {
      const pseudonym = `erased-${randomBytes(8).toString("hex")}`;
      const changed = await audit.pseudonymizeUser(userId, pseudonym, options.workspaceId);
      for (const [ws, n] of changed) {
        result.auditRecordsPseudonymized += n;
        workspaces.add(ws);
      }
      if (result.auditRecordsPseudonymized > 0) result.pseudonym = pseudonym;
    } else {
      for (const ws of auditWorkspaces) {
        result.auditRecordsRetained += (await storage.listAudit({ workspaceId: ws, userId })).length;
      }
    }
    for (const workspaceId of workspaces) {
      await audit.record({
        workspaceId,
        kind: "history.deleted",
        actor: "system",
        summary: "Data subject erasure executed",
        at: this.deps.now(),
        metadata: {
          reason: "gdpr_erasure",
          sessions: result.sessionsDeleted,
          auditMode: mode,
          ...(result.pseudonym ? { pseudonym: result.pseudonym } : {}),
        },
      });
    }
    return result;
  }
}
