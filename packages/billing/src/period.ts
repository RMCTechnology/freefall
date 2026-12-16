/** A monthly billing period, half-open `[start, end)` in epoch ms (UTC). */
export interface BillingPeriod {
  start: number;
  end: number;
}

/**
 * Monthly billing period containing `at`. Periods start on `anchorDay`
 * (1-28, UTC midnight) of each month; days above 28 are clamped so every
 * month has the anchor.
 */
export function billingPeriod(at: number, anchorDay = 1): BillingPeriod {
  const day = Math.min(28, Math.max(1, Math.floor(anchorDay)));
  const d = new Date(at);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth();
  if (at < Date.UTC(y, m, day)) m -= 1;
  return { start: Date.UTC(y, m, day), end: Date.UTC(y, m + 1, day) };
}

/** Split `[startMs, endMs)` at billing period boundaries. */
export function splitByPeriod(startMs: number, endMs: number, anchorDay = 1): Array<{ period: BillingPeriod; startMs: number; endMs: number }> {
  const out: Array<{ period: BillingPeriod; startMs: number; endMs: number }> = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const period = billingPeriod(cursor, anchorDay);
    const segEnd = Math.min(endMs, period.end);
    out.push({ period, startMs: cursor, endMs: segEnd });
    cursor = segEnd;
  }
  return out;
}
