import { randomUUID } from "node:crypto";
import { AuditRecord, type AuditKind, systemClock, type AuditSink, type Clock } from "@freefall/protocol";
import { chainRecord, verifyChain, type ChainVerification } from "./chain.ts";
import { auditCsvHeader, auditToCsvRow, auditToJsonlLine } from "./export.ts";
import { redactDeep } from "./redaction.ts";
import { defaultRedactor } from "./redaction.ts";
import type { ChainedAudit, HistoryStorage, Redactor } from "./types.ts";

const EXPORT_BATCH = 500;
const DAY_MS = 86_400_000;

export interface AuditLogOptions {
  storage: HistoryStorage;
  /** Applied to `summary` and all string metadata values. Defaults to {@link defaultRedactor}. */
  redact?: Redactor;
  clock?: Clock;
}

/** Input accepted by {@link AuditLog.record}: an AuditRecord without id/at. */
export type AuditInput = Omit<AuditRecord, "id" | "at" | "metadata"> & { id?: string; at?: number; metadata?: AuditRecord["metadata"] };

/**
 * Append-only, hash-chained audit log (FR-20). Each workspace has its own
 * chain: every entry commits to the previous entry's hash, so edits, deletions
 * in the middle and re-ordering are detectable with {@link AuditLog.verify}.
 */
export class AuditLog implements AuditSink {
  private readonly storage: HistoryStorage;
  private readonly redact: Redactor;
  private readonly clock: Clock;
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(options: AuditLogOptions) {
    this.storage = options.storage;
    this.redact = options.redact ?? defaultRedactor;
    this.clock = options.clock ?? systemClock;
  }

  /** Serialise operations per workspace so seq/prevHash stay consistent. */
  private serial<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(workspaceId) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.queues.set(workspaceId, run);
    return run;
  }

  private sanitize(record: AuditRecord): AuditRecord {
    const parsed = AuditRecord.parse(record);
    const redacted = redactDeep(parsed, this.redact);
    redacted.summary = redacted.summary.slice(0, 500);
    return AuditRecord.parse(redacted);
  }

  /** Append a complete record to its workspace chain. */
  append(record: AuditRecord): Promise<void> {
    const clean = this.sanitize(record);
    return this.serial(clean.workspaceId, async () => {
      const last = await this.storage.lastAudit(clean.workspaceId);
      await this.storage.appendAudit(chainRecord(last, clean));
    });
  }

  /** Convenience: fill `id` and `at` and append. Returns the stored record. */
  async record(input: AuditInput): Promise<AuditRecord> {
    const record = AuditRecord.parse({ ...input, id: input.id ?? randomUUID(), at: input.at ?? this.clock.now(), metadata: input.metadata ?? {} });
    await this.append(record);
    return record;
  }

  /** Paginated query; `cursor` is opaque. */
  async query(
    workspaceId: string,
    q: { from?: number; to?: number; kind?: string; userId?: string; cursor?: string; limit: number },
  ): Promise<{ records: AuditRecord[]; nextCursor?: string }> {
    const afterSeq = q.cursor !== undefined ? Number.parseInt(q.cursor, 10) : undefined;
    if (afterSeq !== undefined && !Number.isFinite(afterSeq)) throw new Error("invalid cursor");
    const rows = await this.storage.listAudit({
      workspaceId,
      ...(q.userId !== undefined ? { userId: q.userId } : {}),
      ...(q.kind !== undefined ? { kind: q.kind } : {}),
      ...(q.from !== undefined ? { from: q.from } : {}),
      ...(q.to !== undefined ? { to: q.to } : {}),
      ...(afterSeq !== undefined ? { afterSeq } : {}),
      limit: q.limit + 1,
    });
    const page = rows.slice(0, q.limit);
    const out: { records: AuditRecord[]; nextCursor?: string } = { records: page.map((e) => e.record) };
    if (rows.length > q.limit) out.nextCursor = String(page[page.length - 1]!.seq);
    return out;
  }

  /**
   * Stream the export (JSONL or CSV, with chain fields) filtered by
   * workspace, optional user, kind and inclusive date range. When
   * `exportedBy` is given an `audit.exported` record is appended first, so the
   * export itself is audited.
   */
  async *export(
    workspaceId: string,
    q: { from?: number; to?: number; format: "jsonl" | "csv"; userId?: string; kind?: string; exportedBy?: string },
  ): AsyncIterable<string> {
    if (q.exportedBy !== undefined) {
      await this.record({
        workspaceId,
        userId: q.exportedBy,
        kind: "audit.exported",
        actor: "admin",
        summary: `Audit export (${q.format})`,
        metadata: {
          format: q.format,
          ...(q.from !== undefined ? { from: q.from } : {}),
          ...(q.to !== undefined ? { to: q.to } : {}),
          ...(q.userId !== undefined ? { filterUserId: q.userId } : {}),
        },
      });
    }
    if (q.format === "csv") yield auditCsvHeader();
    let afterSeq = 0;
    for (;;) {
      const batch = await this.storage.listAudit({
        workspaceId,
        afterSeq,
        limit: EXPORT_BATCH,
        ...(q.userId !== undefined ? { userId: q.userId } : {}),
        ...(q.kind !== undefined ? { kind: q.kind } : {}),
        ...(q.from !== undefined ? { from: q.from } : {}),
        ...(q.to !== undefined ? { to: q.to } : {}),
      });
      if (batch.length === 0) return;
      for (const e of batch) yield q.format === "csv" ? auditToCsvRow(e) : auditToJsonlLine(e);
      afterSeq = batch[batch.length - 1]!.seq;
    }
  }

  /** Collect {@link AuditLog.export} into one string. */
  async exportToString(workspaceId: string, q: Parameters<AuditLog["export"]>[1]): Promise<string> {
    let out = "";
    for await (const chunk of this.export(workspaceId, q)) out += chunk;
    return out;
  }

  /** Verify the stored chain of a workspace (the oldest remaining entry is the anchor). */
  async verify(workspaceId: string): Promise<ChainVerification> {
    return this.serial(workspaceId, async () => {
      const all: ChainedAudit[] = [];
      let afterSeq = 0;
      for (;;) {
        const batch = await this.storage.listAudit({ workspaceId, afterSeq, limit: 1000 });
        if (batch.length === 0) break;
        all.push(...batch);
        afterSeq = batch[batch.length - 1]!.seq;
      }
      return verifyChain(all);
    });
  }

  /**
   * Retention purge: drop records older than `auditDays`. The newest record
   * is always kept so the chain keeps its anchor. `auditDays <= 0` keeps all.
   */
  purge(workspaceId: string, auditDays: number, now: number = this.clock.now()): Promise<number> {
    if (auditDays <= 0) return Promise.resolve(0);
    return this.serial(workspaceId, () => this.storage.deleteAuditBefore(workspaceId, now - auditDays * DAY_MS));
  }

  /**
   * Replace `userId` with `pseudonym` in every record of that user and
   * recompute the hashes from the first modified record onward (GDPR
   * erasure that preserves chain integrity). Returns the number of records
   * changed per workspace.
   */
  async pseudonymizeUser(userId: string, pseudonym: string, workspaceId?: string): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    const workspaces = workspaceId !== undefined ? [workspaceId] : await this.storage.listWorkspaceIds();
    for (const ws of workspaces) {
      await this.serial(ws, async () => {
        const all: ChainedAudit[] = [];
        let afterSeq = 0;
        for (;;) {
          const batch = await this.storage.listAudit({ workspaceId: ws, afterSeq, limit: 1000 });
          if (batch.length === 0) break;
          all.push(...batch);
          afterSeq = batch[batch.length - 1]!.seq;
        }
        const first = all.findIndex((e) => e.record.userId === userId);
        if (first < 0) return;
        let changed = 0;
        const rewritten: ChainedAudit[] = [];
        let prev: ChainedAudit | undefined = first > 0 ? all[first - 1] : undefined;
        for (let i = first; i < all.length; i++) {
          const src = all[i]!;
          const record = { ...src.record };
          if (record.userId === userId) {
            record.userId = pseudonym;
            changed++;
          }
          // The first entry of the surviving chain keeps its original seq and prevHash.
          const link: ChainedAudit | undefined = prev ?? { seq: src.seq - 1, prevHash: "", hash: src.prevHash, record };
          const next = chainRecord(link, record);
          rewritten.push(next);
          prev = next;
        }
        await this.storage.rewriteAudit(rewritten);
        result.set(ws, changed);
      });
    }
    return result;
  }
}

/** Audit kinds are re-exported for convenience of callers building records. */
export type { AuditKind };
