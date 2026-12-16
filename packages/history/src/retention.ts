import type { Policy } from "@freefall/protocol";
import type { AuditLog } from "./audit-log.ts";
import type { SessionHistory } from "./session-history.ts";
import { DEFAULT_RETENTION, type HistoryStorage, type RetentionResolver, type RetentionSettings } from "./types.ts";

/** Mutable per-workspace retention settings; use `resolver` as the {@link RetentionResolver}. */
export class RetentionRegistry {
  private readonly settings = new Map<string, RetentionSettings>();

  constructor(private readonly defaults: RetentionSettings = { ...DEFAULT_RETENTION }) {}

  /** Override some or all settings of a workspace. */
  set(workspaceId: string, partial: Partial<RetentionSettings>): void {
    this.settings.set(workspaceId, { ...this.get(workspaceId), ...partial });
  }

  /** Apply `policy.retention` (history/audit days) of a workspace policy. */
  setFromPolicy(policy: Pick<Policy, "workspaceId" | "retention">): void {
    this.set(policy.workspaceId, { historyDays: policy.retention.historyDays, auditDays: policy.retention.auditDays });
  }

  get(workspaceId: string): RetentionSettings {
    return { ...(this.settings.get(workspaceId) ?? this.defaults) };
  }

  /** Bound resolver to pass to {@link SessionHistory}. */
  readonly resolver: RetentionResolver = (workspaceId) => this.get(workspaceId);
}

export interface PurgeSummary {
  workspaces: number;
  sessions: number;
  entries: number;
  auditRecords: number;
}

/** Run the retention purge across every workspace known to the storage. */
export async function runRetentionPurge(
  deps: { storage: HistoryStorage; history: SessionHistory; audit: AuditLog; retention: RetentionResolver },
  now: number,
): Promise<PurgeSummary> {
  const out: PurgeSummary = { workspaces: 0, sessions: 0, entries: 0, auditRecords: 0 };
  for (const ws of await deps.storage.listWorkspaceIds()) {
    const settings = await deps.retention(ws);
    const h = await deps.history.purgeWorkspace(ws, now);
    out.auditRecords += await deps.audit.purge(ws, settings.auditDays, now);
    out.workspaces++;
    out.sessions += h.sessions;
    out.entries += h.entries;
  }
  return out;
}

/**
 * Start a periodic purge job. Returns a stop function. The timer is unref'd so
 * it never keeps the process alive; failures go to `onError` and the job continues.
 */
export function startPurgeJob(options: {
  run: (now: number) => Promise<PurgeSummary>;
  intervalMs: number;
  now: () => number;
  onResult?: (summary: PurgeSummary) => void;
  onError?: (err: unknown) => void;
}): () => void {
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      options.onResult?.(await options.run(options.now()));
    } catch (err) {
      options.onError?.(err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), options.intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
