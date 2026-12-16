import type { AgentStateValue } from "@freefall/protocol";

/**
 * Metering rules (FR-19)
 * ----------------------
 * A session is "active" (billable) only while ALL of these hold:
 *  - the transport is connected (disconnected time between a drop and a reconnect is free),
 *  - the session is not paused,
 *  - the user is not in manual takeover,
 *  - the agent state is one of `BILLABLE_AGENT_STATES`
 *    (listening-to-act, thinking/planning, acting, speaking, teaching).
 * Idle, awaiting-confirmation and awaiting-user time is not billed.
 *
 * Rounding: elapsed active time is accumulated exactly in milliseconds per
 * session per billing period. Billed minutes are then rounded UP to whole
 * minutes per (session, period) so reconnects and pauses never round twice.
 * A (session, period) total below `MIN_BILLABLE_MS` is free, which prevents
 * accidental wake-ups from costing a full minute.
 */

/** Agent states that count as active. */
export const BILLABLE_AGENT_STATES: ReadonlySet<AgentStateValue> = new Set<AgentStateValue>([
  "listening",
  "thinking",
  "acting",
  "speaking",
  "teaching",
]);

/** Active time below this per (session, period) is not billed. */
export const MIN_BILLABLE_MS = 1_000;
/** Billing granularity. */
export const MINUTE_MS = 60_000;

/** Billed whole minutes for an accumulated active duration (see rounding rules above). */
export function billedMinutesFor(activeMs: number): number {
  if (activeMs < MIN_BILLABLE_MS) return 0;
  return Math.ceil(activeMs / MINUTE_MS);
}

/** Input events of the pure meter. `at` is epoch ms. */
export type MeterEvent =
  | { type: "start"; at: number }
  | { type: "state"; at: number; state: AgentStateValue }
  | { type: "pause"; at: number }
  | { type: "resume"; at: number }
  | { type: "takeover"; at: number }
  | { type: "takeover_end"; at: number }
  | { type: "disconnect"; at: number }
  | { type: "reconnect"; at: number }
  | { type: "stop"; at: number };

/** A closed billable time span. */
export interface MeterSegment {
  startMs: number;
  endMs: number;
}

/**
 * Pure, deterministic, event-driven meter for one session. It owns no clock:
 * every transition carries its own timestamp. Out-of-order timestamps are
 * clamped to the latest seen time; events after `stop` are ignored.
 */
export class SessionMeter {
  private agentState: AgentStateValue = "listening";
  private paused = false;
  private takeover = false;
  private connected = true;
  private started = false;
  private stopped = false;
  private openSince: number | undefined;
  private lastAt = 0;
  private totalMs = 0;

  constructor(private readonly billable: ReadonlySet<AgentStateValue> = BILLABLE_AGENT_STATES) {}

  /** True while time is accruing. */
  get isActive(): boolean {
    return this.openSince !== undefined;
  }

  /** True once `stop` was applied. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /** Total active ms closed so far (excludes any open span). */
  get closedActiveMs(): number {
    return this.totalMs;
  }

  /** Apply an event and return the billable segments it closed (0 or 1). */
  apply(event: MeterEvent): MeterSegment[] {
    if (this.stopped) return [];
    if (event.type !== "start" && !this.started) return [];
    const at = Math.max(event.at, this.lastAt);
    this.lastAt = at;
    const closed: MeterSegment[] = [];
    const close = (): void => {
      if (this.openSince !== undefined) {
        if (at > this.openSince) {
          closed.push({ startMs: this.openSince, endMs: at });
          this.totalMs += at - this.openSince;
        }
        this.openSince = undefined;
      }
    };
    switch (event.type) {
      case "start":
        if (this.started) return [];
        this.started = true;
        break;
      case "state":
        this.agentState = event.state;
        break;
      case "pause":
        this.paused = true;
        break;
      case "resume":
        this.paused = false;
        break;
      case "takeover":
        this.takeover = true;
        break;
      case "takeover_end":
        this.takeover = false;
        break;
      case "disconnect":
        this.connected = false;
        break;
      case "reconnect":
        this.connected = true;
        break;
      case "stop":
        close();
        this.stopped = true;
        return closed;
    }
    const shouldRun = this.connected && !this.paused && !this.takeover && this.billable.has(this.agentState);
    if (shouldRun && this.openSince === undefined) this.openSince = at;
    else if (!shouldRun) close();
    return closed;
  }

  /**
   * Close the open span at `at` and immediately reopen it, so accrued time can
   * be persisted mid-session without changing state.
   */
  flush(at: number): MeterSegment[] {
    if (this.stopped || this.openSince === undefined) {
      this.lastAt = Math.max(this.lastAt, at);
      return [];
    }
    const t = Math.max(at, this.lastAt);
    this.lastAt = t;
    const seg: MeterSegment[] = t > this.openSince ? [{ startMs: this.openSince, endMs: t }] : [];
    if (seg.length) this.totalMs += t - this.openSince;
    this.openSince = t;
    return seg;
  }
}
