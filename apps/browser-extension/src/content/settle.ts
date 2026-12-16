/**
 * Settle detection (FR-08): the page is settled when the network is idle,
 * the DOM has been quiet for `quietMs` and the document finished loading.
 *
 * Network activity comes from two sources: in-flight counts pushed by the
 * background worker (`chrome.webRequest`) and resource-timing entries observed
 * in the page (covers browsers with limited webRequest support).
 */
import { SETTLE_QUIET_MS, SETTLE_TIMEOUT_MS } from "../shared/limits.ts";

/** Timer functions (injectable for tests). */
export interface SettleClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Default clock based on the global timers. */
export const systemSettleClock: SettleClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Options for {@link SettleDetector.waitForSettle}. */
export interface WaitForSettleOptions {
  /** Required quiet period (default {@link SETTLE_QUIET_MS}). */
  quietMs?: number;
  /** Give up after this long (default {@link SETTLE_TIMEOUT_MS}). */
  timeoutMs?: number;
  /** Measure `durationMs` from this time (default: now). */
  since?: number;
  /** Aborts the wait; the promise rejects with the signal's reason. */
  signal?: AbortSignal;
}

/** Outcome of {@link SettleDetector.waitForSettle}. */
export interface SettleOutcome {
  /** False when the timeout elapsed first. */
  settled: boolean;
  /** `dom` when quiet was reached, `timeout` otherwise (protocol `SettleSignal`). */
  signal: "dom" | "timeout";
  settledAt: number;
  durationMs: number;
}

/** Tracks page activity and resolves when the page settles. */
export class SettleDetector {
  readonly #clock: SettleClock;
  #lastActivityAt: number;
  #inflight = 0;
  #documentReady = true;
  readonly #waiters = new Set<() => void>();

  constructor(clock: SettleClock = systemSettleClock) {
    this.#clock = clock;
    this.#lastActivityAt = clock.now();
  }

  /** Time of the most recent DOM or network activity. */
  get lastActivityAt(): number {
    return this.#lastActivityAt;
  }

  /** Requests currently in flight (as last reported). */
  get inflight(): number {
    return this.#inflight;
  }

  /** A DOM mutation (or value/scroll change) happened. */
  noteMutation(at: number = this.#clock.now()): void {
    this.#activity(at);
  }

  /** A network resource finished loading (resource timing). */
  noteResource(at: number = this.#clock.now()): void {
    this.#activity(at);
  }

  /** The number of in-flight requests changed (background webRequest tracking). */
  noteNetwork(inflight: number, at: number = this.#clock.now()): void {
    this.#inflight = Math.max(0, inflight);
    this.#activity(at);
  }

  /** Document load state (`readyState === "complete"`). */
  setDocumentReady(ready: boolean, at: number = this.#clock.now()): void {
    this.#documentReady = ready;
    this.#activity(at);
  }

  /** True when the page is settled at `at`. */
  isSettled(at: number = this.#clock.now(), quietMs: number = SETTLE_QUIET_MS): boolean {
    return this.#inflight === 0 && this.#documentReady && at - this.#lastActivityAt >= quietMs;
  }

  /** Resolves when the page settles or the timeout elapses (never rejects unless aborted). */
  waitForSettle(options: WaitForSettleOptions = {}): Promise<SettleOutcome> {
    const quietMs = options.quietMs ?? SETTLE_QUIET_MS;
    const timeoutMs = options.timeoutMs ?? SETTLE_TIMEOUT_MS;
    const start = options.since ?? this.#clock.now();
    const deadline = this.#clock.now() + timeoutMs;
    const signal = options.signal;

    return new Promise<SettleOutcome>((resolve, reject) => {
      let timer: unknown;
      const finish = (settled: boolean): void => {
        cleanup();
        const now = this.#clock.now();
        resolve({ settled, signal: settled ? "dom" : "timeout", settledAt: now, durationMs: Math.max(0, now - start) });
      };
      const cleanup = (): void => {
        if (timer !== undefined) this.#clock.clearTimeout(timer);
        timer = undefined;
        this.#waiters.delete(check);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = (): void => {
        cleanup();
        reject(signal?.reason ?? new Error("aborted"));
      };
      const check = (): void => {
        const now = this.#clock.now();
        if (this.isSettled(now, quietMs)) return finish(true);
        if (now >= deadline) return finish(false);
        if (timer !== undefined) this.#clock.clearTimeout(timer);
        const quietLeft = this.#lastActivityAt + quietMs - now;
        // When blocked on network/load, re-check periodically; activity also re-checks.
        const wait = this.#inflight > 0 || !this.#documentReady ? quietMs : Math.max(1, quietLeft);
        timer = this.#clock.setTimeout(check, Math.min(wait, Math.max(1, deadline - now)));
      };
      if (signal?.aborted) {
        reject(signal.reason ?? new Error("aborted"));
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#waiters.add(check);
      check();
    });
  }

  #activity(at: number): void {
    if (at > this.#lastActivityAt) this.#lastActivityAt = at;
    // Pending waits re-arm their timers against the new activity time.
    for (const waiter of [...this.#waiters]) waiter();
  }
}
