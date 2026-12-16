/**
 * @freefall/history
 *
 * Session text log (FR-17), safety-flagged review retention, hash-chained
 * audit log with JSONL/CSV export (FR-20), retention purge, GDPR export and
 * erasure. Text only: frames and audio are never stored (NFR-07).
 *
 * Quick start:
 * ```ts
 * const h = createHistoryService({ storage: new SqliteHistoryStorage("history.db") });
 * await h.history.append(entry);          // HistoryStore port
 * await h.audit.record({ ... });          // AuditSink port
 * ```
 */
import { systemClock, type Clock } from "@freefall/protocol";
import { AuditLog } from "./audit-log.ts";
import { PrivacyService } from "./privacy.ts";
import { defaultRedactor } from "./redaction.ts";
import { RetentionRegistry, runRetentionPurge, startPurgeJob, type PurgeSummary } from "./retention.ts";
import { SessionHistory } from "./session-history.ts";
import { InMemoryHistoryStorage } from "./memory-storage.ts";
import type { HistoryStorage, Redactor, RetentionResolver } from "./types.ts";

export * from "./types.ts";
export * from "./redaction.ts";
export * from "./chain.ts";
export * from "./export.ts";
export * from "./memory-storage.ts";
export * from "./sqlite-storage.ts";
export * from "./audit-log.ts";
export * from "./session-history.ts";
export * from "./retention.ts";
export * from "./privacy.ts";

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/history" as const;

export interface HistoryServiceOptions {
  /** Defaults to in-memory storage. */
  storage?: HistoryStorage;
  /** Redaction hook applied before storage. Defaults to {@link defaultRedactor}. */
  redact?: Redactor;
  /** Custom retention resolver; by default the returned `retention` registry is used. */
  retention?: RetentionResolver;
  clock?: Clock;
}

export interface HistoryService {
  storage: HistoryStorage;
  /** Implements the `HistoryStore` port. */
  history: SessionHistory;
  /** Implements the `AuditSink` port. */
  audit: AuditLog;
  privacy: PrivacyService;
  /** Per-workspace retention settings (used unless a custom resolver was given). */
  retention: RetentionRegistry;
  /** Run the purge across all workspaces now. */
  purgeNow(now?: number): Promise<PurgeSummary>;
  /** Start the periodic purge; returns a stop function. Default interval: one hour. */
  startPurgeJob(intervalMs?: number, hooks?: { onResult?: (s: PurgeSummary) => void; onError?: (e: unknown) => void }): () => void;
}

/** Wire storage, history, audit, privacy and the purge job together. */
export function createHistoryService(options: HistoryServiceOptions = {}): HistoryService {
  const storage = options.storage ?? new InMemoryHistoryStorage();
  const redact = options.redact ?? defaultRedactor;
  const clock = options.clock ?? systemClock;
  const registry = new RetentionRegistry();
  const resolver = options.retention ?? registry.resolver;
  const audit = new AuditLog({ storage, redact, clock });
  const history = new SessionHistory({ storage, redact, clock, retention: resolver, audit });
  const privacy = new PrivacyService({ storage, history, audit, now: () => clock.now() });
  const purgeNow = (now: number = clock.now()): Promise<PurgeSummary> =>
    runRetentionPurge({ storage, history, audit, retention: resolver }, now);
  return {
    storage,
    history,
    audit,
    privacy,
    retention: registry,
    purgeNow,
    startPurgeJob: (intervalMs = 3_600_000, hooks = {}) =>
      startPurgeJob({ run: purgeNow, intervalMs, now: () => clock.now(), ...hooks }),
  };
}
