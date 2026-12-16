/**
 * Settle detection (FR-08), platform-independent part.
 *
 * A small, clock-free state machine: the caller feeds timestamped
 * observation events (AX change notifications, frame-diff scores, DOM
 * mutations, network activity, busy indicators) and polls; the detector
 * reports "settled" once nothing has changed for a quiet window, no busy
 * signal is active and the network is idle, or "timeout" after a maximum
 * wait. Shared by the gateway and the tests; the macOS client implements the
 * same rules natively.
 */
import { SETTLE_QUIET_MS, SETTLE_TIMEOUT_MS, type SettleSignal } from "@freefall/protocol";

/** One observation fed to the detector. `at` is epoch ms. */
export type SettleEvent =
  /** An AX notification or diff arrived. */
  | { type: "ax.change"; at: number }
  /** A DOM mutation batch arrived. */
  | { type: "dom.mutation"; at: number }
  /** A frame-diff score; ratios below `frameChangeThreshold` are noise (caret blink). */
  | { type: "frame"; at: number; changeRatio: number }
  /** Number of in-flight network requests in the page (from the extension). */
  | { type: "network"; at: number; inflight: number }
  /** A loading indicator appeared/disappeared; `source` distinguishes several (e.g. a ref). */
  | { type: "busy"; at: number; busy: boolean; source?: string | undefined };

/** Detector configuration. */
export interface SettleConfig {
  /** Quiet period that means "settled" (default {@link SETTLE_QUIET_MS}). */
  quietMs: number;
  /** Give up and report `timeout` after this long (default {@link SETTLE_TIMEOUT_MS}). */
  maxWaitMs: number;
  /** Never settle earlier than this after start (lets the first change arrive; default 0). */
  minWaitMs: number;
  /** Frame change ratios at or above this count as change (default 0.01). */
  frameChangeThreshold: number;
  /** Signal reported when no change was observed at all (default `ax`). */
  defaultSignal: Exclude<SettleSignal, "timeout">;
}

/** Defaults derived from the protocol limits. */
export const DEFAULT_SETTLE_CONFIG: Readonly<SettleConfig> = {
  quietMs: SETTLE_QUIET_MS,
  maxWaitMs: SETTLE_TIMEOUT_MS,
  minWaitMs: 0,
  frameChangeThreshold: 0.01,
  defaultSignal: "ax",
};

/** Detector phase. */
export type SettlePhase = "idle" | "waiting" | "settled" | "timeout";

/** Final outcome of one wait. */
export interface SettleOutcome {
  phase: "settled" | "timeout";
  /** Matches `observation.settled.signal`. */
  signal: SettleSignal;
  /** When the screen counted as settled (or the timeout fired). */
  settledAt: number;
  /** `settledAt - startedAt`. */
  durationMs: number;
  /** Change events observed during the wait. */
  changeCount: number;
  actionId?: string | undefined;
}

/**
 * Settle state machine: `idle → waiting → settled | timeout`. Call
 * {@link SettleDetector.start} when an action is dispatched, feed events with
 * {@link SettleDetector.observe}, and call {@link SettleDetector.poll} at
 * {@link SettleDetector.nextDeadline} (e.g. from a timer).
 */
export class SettleDetector {
  private readonly config: SettleConfig;
  private _phase: SettlePhase = "idle";
  private startedAt = 0;
  private lastChangeAt = 0;
  private lastSignal: Exclude<SettleSignal, "timeout"> | undefined;
  private changeCount = 0;
  private inflight = 0;
  private networkIdleSince = 0;
  private readonly busy = new Set<string>();
  private busyClearedAt = 0;
  private actionId: string | undefined;
  private _outcome: SettleOutcome | undefined;

  constructor(config: Partial<SettleConfig> = {}) {
    this.config = { ...DEFAULT_SETTLE_CONFIG, ...config };
    if (this.config.quietMs < 0 || this.config.maxWaitMs <= 0) throw new RangeError("invalid settle configuration");
  }

  /** Current phase. */
  get phase(): SettlePhase {
    return this._phase;
  }

  /** Outcome of the last completed wait, if any. */
  get outcome(): SettleOutcome | undefined {
    return this._outcome;
  }

  /** Begin waiting (resets any previous wait). */
  start(at: number, options: { actionId?: string | undefined } = {}): void {
    this._phase = "waiting";
    this.startedAt = at;
    this.lastChangeAt = at;
    this.lastSignal = undefined;
    this.changeCount = 0;
    this.inflight = 0;
    this.networkIdleSince = at;
    this.busy.clear();
    this.busyClearedAt = at;
    this.actionId = options.actionId;
    this._outcome = undefined;
  }

  /** Abandon the current wait without an outcome. */
  cancel(): void {
    this._phase = "idle";
    this._outcome = undefined;
  }

  /**
   * Feed an event, then evaluate at `event.at`. Events before `start` or
   * after completion are ignored. Returns the outcome if this event completed the wait.
   */
  observe(event: SettleEvent): SettleOutcome | undefined {
    if (this._phase !== "waiting" || event.at < this.startedAt) return undefined;
    // Evaluate time-based completion before applying the event: the screen may have settled already.
    const before = this.evaluate(event.at, true);
    if (before !== undefined) return before;
    switch (event.type) {
      case "ax.change":
        this.markChange(event.at, "ax");
        break;
      case "dom.mutation":
        this.markChange(event.at, "dom");
        break;
      case "frame":
        if (event.changeRatio >= this.config.frameChangeThreshold) this.markChange(event.at, "frames");
        break;
      case "network": {
        const wasBusy = this.inflight > 0;
        this.inflight = Math.max(0, Math.floor(event.inflight));
        if (this.inflight > 0) this.markChange(event.at, "dom");
        else if (wasBusy) this.networkIdleSince = event.at;
        break;
      }
      case "busy": {
        const key = event.source ?? "default";
        if (event.busy) {
          this.busy.add(key);
          this.markChange(event.at, this.lastSignal ?? this.config.defaultSignal);
        } else if (this.busy.delete(key) && this.busy.size === 0) {
          this.busyClearedAt = event.at;
        }
        break;
      }
    }
    return this.evaluate(event.at, false);
  }

  /** Evaluate at `now` (call from a timer at {@link nextDeadline}). */
  poll(now: number): SettleOutcome | undefined {
    if (this._phase !== "waiting") return undefined;
    return this.evaluate(now, false);
  }

  /**
   * Next time at which {@link poll} could change the phase, or undefined when
   * not waiting. Always ≤ the timeout deadline.
   */
  nextDeadline(): number | undefined {
    if (this._phase !== "waiting") return undefined;
    const timeoutAt = this.startedAt + this.config.maxWaitMs;
    if (this.busy.size > 0 || this.inflight > 0) return timeoutAt;
    return Math.min(timeoutAt, this.quietCandidate());
  }

  private markChange(at: number, signal: Exclude<SettleSignal, "timeout">): void {
    this.lastChangeAt = Math.max(this.lastChangeAt, at);
    this.lastSignal = signal;
    this.changeCount++;
  }

  /** Earliest time all quiet conditions hold, assuming nothing else happens. */
  private quietCandidate(): number {
    const q = this.config.quietMs;
    return Math.max(this.lastChangeAt + q, this.startedAt + this.config.minWaitMs, this.networkIdleSince + q, this.busyClearedAt + q);
  }

  private evaluate(now: number, strictlyBefore: boolean): SettleOutcome | undefined {
    const timeoutAt = this.startedAt + this.config.maxWaitMs;
    if (this.busy.size === 0 && this.inflight === 0) {
      const candidate = this.quietCandidate();
      // When evaluating ahead of a new event, the quiet window must have fully elapsed before it.
      if (candidate <= timeoutAt && (strictlyBefore ? candidate < now : candidate <= now)) {
        return this.finish("settled", this.lastSignal ?? this.config.defaultSignal, candidate);
      }
    }
    if (now >= timeoutAt) return this.finish("timeout", "timeout", timeoutAt);
    return undefined;
  }

  private finish(phase: "settled" | "timeout", signal: SettleSignal, at: number): SettleOutcome {
    this._phase = phase;
    this._outcome = { phase, signal, settledAt: at, durationMs: at - this.startedAt, changeCount: this.changeCount, actionId: this.actionId };
    return this._outcome;
  }
}
