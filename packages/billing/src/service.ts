import { systemClock, USAGE_THRESHOLDS } from "@freefall/protocol";
import type { AgentStateValue, Clock, UsageMeter, UsageSummary, UsageThreshold } from "@freefall/protocol";
import { priceCostEvent, marginReport } from "./cogs.ts";
import type { CostEvent, MarginReport, RateCard } from "./cogs.ts";
import { SessionMeter } from "./meter.ts";
import type { MeterEvent, MeterSegment } from "./meter.ts";
import { billingPeriod, splitByPeriod } from "./period.ts";
import type { BillingPeriod } from "./period.ts";
import { includedMinutes, PLANS } from "./plans.ts";
import type { AccountDirectory, BillingAccount } from "./plans.ts";
import type { UsageStore } from "./store.ts";

/** Error for unknown workspaces and misuse of the service. */
export class BillingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BillingError";
  }
}

/** Service tunables. */
export interface UsageServiceOptions {
  store: UsageStore;
  accounts: AccountDirectory;
  clock?: Clock;
  /** Time a session may finish its current action after the hard cap is hit. Default 30 s. */
  graceMs?: number;
  /** Heartbeat mode: longest gap credited between two `recordActivity` calls. Default 30 s. */
  heartbeatMaxGapMs?: number;
  /** Provider price list for COGS tracking. Required to call `recordCost` with non-raw events. */
  rates?: RateCard;
}

/** Live quota decision for a running session. */
export interface QuotaStatus {
  state: "ok" | "warning" | "grace" | "blocked";
  percentUsed: number;
  /** New sessions may start. */
  allowNewSession: boolean;
  /** The agent may begin another action. */
  allowNewAction: boolean;
  /** An in-flight action may complete (true during the grace window). */
  allowFinishCurrent: boolean;
  /** When the grace window ends, if the cap has been reached. */
  graceEndsAt?: number;
}

interface Tracker {
  workspaceId: string;
  userId: string;
  account: BillingAccount;
  meter: SessionMeter;
}

/**
 * Usage metering service: implements the protocol `UsageMeter`, adds
 * event-driven session metering, quotas with 50/90/100% warnings, a hard stop
 * with grace, and cost-of-goods accounting.
 *
 * Quota scope: Personal/Pro are per seat; Business/Enterprise are pooled per
 * workspace; Developer is unlimited (usage-billed). Warnings fire once per
 * (scope, billing period) and are persisted so restarts do not repeat them.
 */
export class UsageService implements UsageMeter {
  private readonly store: UsageStore;
  private readonly accounts: AccountDirectory;
  private readonly clock: Clock;
  private readonly graceMs: number;
  private readonly heartbeatMaxGapMs: number;
  private readonly rates: RateCard | undefined;
  private readonly sessions = new Map<string, Tracker>();
  private readonly heartbeats = new Map<string, { workspaceId: string; userId: string; last: number }>();

  constructor(options: UsageServiceOptions) {
    this.store = options.store;
    this.accounts = options.accounts;
    this.clock = options.clock ?? systemClock;
    this.graceMs = options.graceMs ?? 30_000;
    this.heartbeatMaxGapMs = options.heartbeatMaxGapMs ?? 30_000;
    this.rates = options.rates;
  }

  /* ---------------------------- session events --------------------------- */

  /** Begin metering a session. The session starts in the `listening` state. */
  async startSession(input: { workspaceId: string; userId: string; sessionId: string; at?: number }): Promise<void> {
    const account = await this.requireAccount(input.workspaceId);
    const meter = new SessionMeter();
    meter.apply({ type: "start", at: input.at ?? this.clock.now() });
    this.sessions.set(input.sessionId, { workspaceId: input.workspaceId, userId: input.userId, account, meter });
  }

  /** Apply a meter event (pause, takeover, reconnect, stop, ...). Returns newly crossed thresholds. */
  async applyEvent(sessionId: string, event: MeterEvent): Promise<UsageThreshold[]> {
    const t = this.sessions.get(sessionId);
    if (!t) return [];
    const segs = t.meter.apply(event);
    // Most events (state changes between active states) accrue nothing: no write, and no usage change that could
    // cross a threshold. Skipping the aggregate matters for pooled plans, where it scans every session of the
    // workspace and period, synchronously, on every agent state change.
    let crossed: UsageThreshold[] = [];
    if (segs.length > 0) {
      await this.persist(t, sessionId, segs);
      crossed = await this.evaluate(t.account, t.workspaceId, t.userId, event.at);
    }
    if (t.meter.isStopped) this.sessions.delete(sessionId);
    return crossed;
  }

  /** Convenience: forward an agent state change. */
  stateChanged(sessionId: string, state: AgentStateValue, at = this.clock.now()): Promise<UsageThreshold[]> {
    return this.applyEvent(sessionId, { type: "state", at, state });
  }

  /** End a session and persist its remaining time. */
  stopSession(sessionId: string, at = this.clock.now()): Promise<UsageThreshold[]> {
    this.heartbeats.delete(sessionId);
    return this.applyEvent(sessionId, { type: "stop", at });
  }

  /* ---------------------------- UsageMeter port -------------------------- */

  async checkQuota(workspaceId: string, userId: string): Promise<{ allowed: boolean; summary: UsageSummary }> {
    const account = await this.requireAccount(workspaceId);
    const seat = PLANS[account.plan].quotaScope === "seat" ? userId : undefined;
    const summary = await this.summary(workspaceId, seat);
    return { allowed: !summary.exhausted, summary };
  }

  /**
   * Record activity at `at`. For sessions started with `startSession` this
   * flushes accrued active time (call it periodically). For other sessions it
   * runs in heartbeat mode: the gap since the previous call is credited, capped
   * at `heartbeatMaxGapMs`.
   */
  async recordActivity(input: { workspaceId: string; userId: string; sessionId: string; at: number }): Promise<UsageThreshold[]> {
    const tracked = this.sessions.get(input.sessionId);
    if (tracked) {
      await this.persist(tracked, input.sessionId, tracked.meter.flush(input.at));
      return this.evaluate(tracked.account, tracked.workspaceId, tracked.userId, input.at);
    }
    const account = await this.requireAccount(input.workspaceId);
    const hb = this.heartbeats.get(input.sessionId);
    this.heartbeats.set(input.sessionId, { workspaceId: input.workspaceId, userId: input.userId, last: Math.max(input.at, hb?.last ?? 0) });
    if (!hb || input.at <= hb.last) return [];
    const credit = Math.min(input.at - hb.last, this.heartbeatMaxGapMs);
    const t: Tracker = { workspaceId: input.workspaceId, userId: input.userId, account, meter: new SessionMeter() };
    await this.persist(t, input.sessionId, [{ startMs: input.at - credit, endMs: input.at }]);
    return this.evaluate(account, input.workspaceId, input.userId, input.at);
  }

  async summary(workspaceId: string, seatId?: string): Promise<UsageSummary> {
    const account = await this.requireAccount(workspaceId);
    return this.buildSummary(account, seatId, this.clock.now());
  }

  /* ------------------------------- quotas -------------------------------- */

  /** Quota decision for a user right now (or at `at`), including the hard-stop grace window. */
  async quotaStatus(workspaceId: string, userId: string, at = this.clock.now()): Promise<QuotaStatus> {
    const account = await this.requireAccount(workspaceId);
    const scope = PLANS[account.plan].quotaScope;
    const s = await this.buildSummary(account, scope === "seat" ? userId : undefined, at);
    if (!s.exhausted) {
      return {
        state: s.warningsSent.some((w) => w >= 50) ? "warning" : "ok",
        percentUsed: s.percentUsed,
        allowNewSession: true,
        allowNewAction: true,
        allowFinishCurrent: true,
      };
    }
    const key = this.scopeKey(account, userId);
    const hit = (await this.store.listWarnings({ workspaceId, scope: key, periodStart: s.periodStart })).find((w) => w.threshold === 100);
    const graceEndsAt = (hit?.at ?? at) + this.graceMs;
    const inGrace = at < graceEndsAt;
    return {
      state: inGrace ? "grace" : "blocked",
      percentUsed: s.percentUsed,
      allowNewSession: false,
      allowNewAction: false,
      allowFinishCurrent: inGrace,
      graceEndsAt,
    };
  }

  /* --------------------------------- COGS -------------------------------- */

  /** Record a provider cost for a session; it is attributed to the billing period containing `at`. */
  async recordCost(event: CostEvent): Promise<void> {
    if (event.kind !== "raw" && !this.rates) throw new BillingError("rates are required to price provider usage events");
    const account = await this.requireAccount(event.workspaceId);
    const micro = priceCostEvent(event, this.rates ?? EMPTY_RATES);
    await this.store.addSessionUsage({
      workspaceId: event.workspaceId,
      seatId: event.userId,
      sessionId: event.sessionId,
      periodStart: billingPeriod(event.at, account.periodAnchorDay).start,
      activeMs: 0,
      cogsMicroPence: micro,
    });
  }

  /** Gross margin report for the workspace in the period containing `at` (default now). */
  async margin(workspaceId: string, at = this.clock.now()): Promise<MarginReport> {
    const account = await this.requireAccount(workspaceId);
    const agg = await this.store.aggregate({ workspaceId, periodStart: billingPeriod(at, account.periodAnchorDay).start });
    return marginReport({ account, activeMinutes: agg.billedMinutes, cogsMicroPence: agg.cogsMicroPence });
  }

  /* ------------------------------- internals ----------------------------- */

  private async requireAccount(workspaceId: string): Promise<BillingAccount> {
    const a = await this.accounts.getAccount(workspaceId);
    if (!a) throw new BillingError(`unknown workspace: ${workspaceId}`);
    return a;
  }

  private scopeKey(account: BillingAccount, userId: string): string {
    return PLANS[account.plan].quotaScope === "seat" ? userId : "workspace";
  }

  private async persist(t: Tracker, sessionId: string, segs: MeterSegment[]): Promise<void> {
    for (const seg of segs) {
      for (const part of splitByPeriod(seg.startMs, seg.endMs, t.account.periodAnchorDay)) {
        await this.store.addSessionUsage({
          workspaceId: t.workspaceId,
          seatId: t.userId,
          sessionId,
          periodStart: part.period.start,
          activeMs: part.endMs - part.startMs,
          cogsMicroPence: 0,
        });
      }
    }
  }

  private async buildSummary(account: BillingAccount, seatId: string | undefined, at: number): Promise<UsageSummary> {
    const plan = PLANS[account.plan];
    const period: BillingPeriod = billingPeriod(at, account.periodAnchorDay);
    const agg = await this.store.aggregate({ workspaceId: account.workspaceId, periodStart: period.start, ...(seatId !== undefined ? { seatId } : {}) });
    let included = includedMinutes(account);
    if (plan.quotaScope === "seat" && seatId === undefined) included *= Math.max(1, account.seats);
    const percent = included > 0 ? (agg.billedMinutes / included) * 100 : 0;
    const warnKey = plan.quotaScope === "seat" ? (seatId ?? "") : "workspace";
    const warnings = plan.quotaScope === "none" ? [] : await this.store.listWarnings({ workspaceId: account.workspaceId, scope: warnKey, periodStart: period.start });
    return {
      workspaceId: account.workspaceId,
      ...(seatId !== undefined ? { seatId } : {}),
      // The protocol summary only knows the four tiers; the usage-based developer plan reports as `personal`.
      plan: account.plan === "developer" ? "personal" : account.plan,
      periodStart: period.start,
      periodEnd: period.end,
      activeMinutes: agg.activeMs / 60_000,
      includedMinutes: included,
      percentUsed: percent,
      warningsSent: warnings.map((w) => w.threshold as UsageThreshold),
      exhausted: plan.quotaScope !== "none" && included > 0 && percent >= 100,
    };
  }

  /** Persist and return thresholds newly crossed in the period containing `at`. */
  private async evaluate(account: BillingAccount, workspaceId: string, userId: string, at: number): Promise<UsageThreshold[]> {
    const plan = PLANS[account.plan];
    if (plan.quotaScope === "none") return [];
    const period = billingPeriod(at, account.periodAnchorDay);
    const seat = plan.quotaScope === "seat" ? userId : undefined;
    const agg = await this.store.aggregate({ workspaceId, periodStart: period.start, ...(seat !== undefined ? { seatId: seat } : {}) });
    const included = includedMinutes(account);
    if (included <= 0) return [];
    const percent = (agg.billedMinutes / included) * 100;
    const crossed: UsageThreshold[] = [];
    for (const t of USAGE_THRESHOLDS) {
      if (percent < t) continue;
      if (await this.store.recordWarning({ workspaceId, scope: this.scopeKey(account, userId), periodStart: period.start, threshold: t, at })) crossed.push(t);
    }
    return crossed;
  }
}

const EMPTY_RATES: RateCard = {
  llm: {},
  defaultLlm: { inputPer1MPence: 0, outputPer1MPence: 0 },
  sttPerMinutePence: 0,
  ttsPer1kCharsPence: 0,
  visionPerFramePence: 0,
};
