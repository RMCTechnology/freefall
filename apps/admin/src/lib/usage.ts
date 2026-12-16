/** Usage, quota-warning and margin helpers (FR-19). */
import type { AuditRecord, PlanTier, UsageSummary } from "@freefall/protocol";

/** Visual/semantic level of a quota bar. */
export type QuotaLevel = "ok" | "warn50" | "warn90" | "exhausted";

/** Level from percent of included minutes: 50 and 90 percent are warnings, 100 is the hard stop. */
export function quotaLevel(percentUsed: number, exhausted = false): QuotaLevel {
  if (exhausted || percentUsed >= 100) return "exhausted";
  if (percentUsed >= 90) return "warn90";
  if (percentUsed >= 50) return "warn50";
  return "ok";
}

/** Format fractional minutes as hours with one decimal. */
export function hours(minutes: number): string {
  return (minutes / 60).toFixed(1);
}

/** Per-day activity derived from audit `session.ended` records. */
export interface DayUsage {
  /** UTC date, `YYYY-MM-DD`. */
  day: string;
  sessions: number;
  actions: number;
}

/** Group `session.ended` audit records by UTC day, newest first. */
export function usageByDay(records: readonly AuditRecord[]): DayUsage[] {
  const map = new Map<string, DayUsage>();
  for (const r of records) {
    if (r.kind !== "session.ended") continue;
    const day = new Date(r.at).toISOString().slice(0, 10);
    const row = map.get(day) ?? { day, sessions: 0, actions: 0 };
    row.sessions += 1;
    const actions = r.metadata["actionCount"];
    if (typeof actions === "number") row.actions += actions;
    map.set(day, row);
  }
  return [...map.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** Inputs of the gross-margin estimate. */
export interface MarginInputs {
  seats: number;
  activeMinutes: number;
  plan: PlanTier;
  pricePerSeatPence: number;
  cogsPerActiveHourPence: number;
}

/** Margin result; `ratio` is undefined when there is no revenue. */
export interface MarginEstimate {
  revenuePence: number;
  cogsPence: number;
  ratio: number | undefined;
  band: "below_beta" | "beta" | "launch" | "n/a";
}

/** Gross-margin targets from the BRD success metrics. */
export const MARGIN_BANDS = { beta: 0.4, launch: 0.6 } as const;

/** Estimate monthly gross margin: seat revenue against blended cost of goods per active hour. */
export function estimateMargin(i: MarginInputs): MarginEstimate {
  const revenuePence = i.seats * i.pricePerSeatPence;
  const cogsPence = (i.activeMinutes / 60) * i.cogsPerActiveHourPence;
  if (revenuePence <= 0) return { revenuePence, cogsPence, ratio: undefined, band: "n/a" };
  const ratio = (revenuePence - cogsPence) / revenuePence;
  const band = ratio >= MARGIN_BANDS.launch ? "launch" : ratio >= MARGIN_BANDS.beta ? "beta" : "below_beta";
  return { revenuePence, cogsPence, ratio, band };
}

/** Seats counted for billing: everything not suspended. */
export function seatCounts(seats: readonly { status: "active" | "invited" | "suspended" }[]): { active: number; invited: number; suspended: number } {
  const c = { active: 0, invited: 0, suspended: 0 };
  for (const s of seats) c[s.status] += 1;
  return c;
}

/** Pooled summary helper kept for tests and views. */
export function isNearQuota(u: Pick<UsageSummary, "percentUsed" | "exhausted">): boolean {
  return quotaLevel(u.percentUsed, u.exhausted) !== "ok";
}
