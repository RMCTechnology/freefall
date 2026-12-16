import type { SessionLogEntry } from "@freefall/protocol";
import type { AuditFilter, ChainedAudit, HistoryStorage, SessionQuery, StoredSession } from "./types.ts";

const clone = <T>(v: T): T => structuredClone(v);

function matchesAudit(e: ChainedAudit, f: AuditFilter): boolean {
  const r = e.record;
  if (f.workspaceId !== undefined && r.workspaceId !== f.workspaceId) return false;
  if (f.userId !== undefined && r.userId !== f.userId) return false;
  if (f.kind !== undefined && r.kind !== f.kind) return false;
  if (f.from !== undefined && r.at < f.from) return false;
  if (f.to !== undefined && r.at > f.to) return false;
  if (f.afterSeq !== undefined && e.seq <= f.afterSeq) return false;
  return true;
}

/** In-memory {@link HistoryStorage}; for tests and ephemeral deployments. */
export class InMemoryHistoryStorage implements HistoryStorage {
  private readonly sessions = new Map<string, StoredSession>();
  private readonly entries = new Map<string, SessionLogEntry[]>();
  private readonly audit = new Map<string, ChainedAudit[]>();

  async saveSession(session: StoredSession): Promise<void> {
    this.sessions.set(session.summary.sessionId, clone(session));
  }

  async getSession(sessionId: string): Promise<StoredSession | undefined> {
    const s = this.sessions.get(sessionId);
    return s ? clone(s) : undefined;
  }

  async listSessions(q: SessionQuery): Promise<StoredSession[]> {
    return [...this.sessions.values()]
      .filter(
        (s) =>
          (q.userId === undefined || s.summary.userId === q.userId) &&
          (q.workspaceId === undefined || s.summary.workspaceId === q.workspaceId) &&
          (q.includeUserDeleted || !s.userDeleted) &&
          (!q.flaggedOnly || s.safety !== undefined),
      )
      .sort((a, b) => b.summary.startedAt - a.summary.startedAt || a.summary.sessionId.localeCompare(b.summary.sessionId))
      .map(clone);
  }

  async deleteSessions(ids: string[]): Promise<number> {
    let removed = 0;
    for (const id of ids) {
      this.sessions.delete(id);
      removed += this.entries.get(id)?.length ?? 0;
      this.entries.delete(id);
    }
    return removed;
  }

  async appendEntry(entry: SessionLogEntry): Promise<void> {
    const list = this.entries.get(entry.sessionId) ?? [];
    list.push(clone(entry));
    this.entries.set(entry.sessionId, list);
  }

  async getEntries(sessionId: string): Promise<SessionLogEntry[]> {
    return clone(this.entries.get(sessionId) ?? []);
  }

  async deleteEntriesBefore(sessionId: string, cutoff: number): Promise<number> {
    const list = this.entries.get(sessionId);
    if (!list) return 0;
    const kept = list.filter((e) => e.at >= cutoff);
    this.entries.set(sessionId, kept);
    return list.length - kept.length;
  }

  async listWorkspaceIds(): Promise<string[]> {
    const ids = new Set<string>(this.audit.keys());
    for (const s of this.sessions.values()) ids.add(s.summary.workspaceId);
    return [...ids].sort();
  }

  async appendAudit(entry: ChainedAudit): Promise<void> {
    const ws = entry.record.workspaceId;
    const list = this.audit.get(ws) ?? [];
    const last = list[list.length - 1];
    if (last && entry.seq <= last.seq) throw new Error(`audit seq ${entry.seq} not greater than ${last.seq}`);
    list.push(clone(entry));
    this.audit.set(ws, list);
  }

  async lastAudit(workspaceId: string): Promise<ChainedAudit | undefined> {
    const list = this.audit.get(workspaceId);
    const last = list?.[list.length - 1];
    return last ? clone(last) : undefined;
  }

  async listAudit(f: AuditFilter): Promise<ChainedAudit[]> {
    const lists = f.workspaceId !== undefined ? [this.audit.get(f.workspaceId) ?? []] : [...this.audit.keys()].sort().map((k) => this.audit.get(k)!);
    const out: ChainedAudit[] = [];
    for (const list of lists) {
      for (const e of list) {
        if (!matchesAudit(e, f)) continue;
        out.push(clone(e));
        if (f.limit !== undefined && out.length >= f.limit) return out;
      }
    }
    return out;
  }

  async deleteAuditBefore(workspaceId: string, cutoff: number): Promise<number> {
    const list = this.audit.get(workspaceId);
    if (!list || list.length === 0) return 0;
    const last = list[list.length - 1]!;
    const kept = list.filter((e) => e.record.at >= cutoff || e === last);
    this.audit.set(workspaceId, kept);
    return list.length - kept.length;
  }

  async rewriteAudit(entries: ChainedAudit[]): Promise<void> {
    for (const e of entries) {
      const ws = e.record.workspaceId;
      const list = this.audit.get(ws) ?? [];
      const idx = list.findIndex((x) => x.seq === e.seq);
      if (idx >= 0) list[idx] = clone(e);
      else {
        list.push(clone(e));
        list.sort((a, b) => a.seq - b.seq);
      }
      this.audit.set(ws, list);
    }
  }

  async close(): Promise<void> {}
}
