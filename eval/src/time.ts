/**
 * Time sources for the benchmark.
 *
 * - {@link VirtualTime}: a discrete-event clock for deterministic CI runs.
 *   Timers fire in due order; between timers every pending promise chain is
 *   drained, so the agent runtime, the mock planner and the simulated client
 *   interleave exactly as they would in real time, only without waiting.
 * - {@link RealTime}: wall-clock time, for runs against real model providers.
 *
 * Both implement the `Clock` port and agent-core's `TimerHost`, so the same
 * objects can be injected into the runtime and the simulator.
 */
import type { Clock } from "@freefall/protocol";
import type { TimerHost } from "@freefall/agent-core";

/** A clock plus timers plus a way to wait for a condition. */
/** The simulated desktop's "now": Wednesday 16 December 2026, 10:00 UTC (the calendar's today). */
export const SIM_EPOCH_MS = Date.UTC(2026, 11, 16, 10, 0, 0);

export interface TimeSource extends Clock, TimerHost {
  /** `virtual` time only moves when the harness waits; `real` time is the wall clock. */
  readonly kind: "virtual" | "real";
  /** Resolve after `ms` (false if the signal aborted first). */
  sleep(ms: number, signal?: AbortSignal): Promise<boolean>;
  /**
   * Let the system run until `done()` is true or `timeoutMs` elapsed (in this
   * time source's time). Resolves with the final value of `done()`.
   */
  runUntil(done: () => boolean, timeoutMs: number): Promise<boolean>;
}

interface VirtualTimer {
  id: number;
  due: number;
  callback: () => void;
}

/** Wait for one macrotask turn: every queued microtask (promise continuation) runs first. */
function macrotask(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Options for {@link VirtualTime}. */
export interface VirtualTimeOptions {
  /** Initial epoch milliseconds. Default 2026-12-16T10:00:00Z. */
  start?: number;
  /** Safety valve: timers allowed to fire without time advancing before the run is declared stuck. Default 100 000. */
  maxTimersPerInstant?: number;
  /** Macrotask turns used to drain promise chains between timers. Default 2. */
  drainTurns?: number;
}

/**
 * Deterministic virtual time. Nothing happens until {@link VirtualTime.runUntil}
 * is awaited; it then alternates between draining pending promises and firing
 * the earliest due timer, advancing the clock to that timer's due time.
 */
export class VirtualTime implements TimeSource {
  readonly kind = "virtual" as const;
  #now: number;
  #seq = 0;
  #timers: VirtualTimer[] = [];
  readonly #maxPerInstant: number;
  readonly #drainTurns: number;

  constructor(options: VirtualTimeOptions = {}) {
    this.#now = options.start ?? SIM_EPOCH_MS;
    this.#maxPerInstant = options.maxTimersPerInstant ?? 100_000;
    this.#drainTurns = Math.max(1, options.drainTurns ?? 2);
  }

  now(): number {
    return this.#now;
  }

  /** Number of timers waiting to fire. */
  get pendingTimers(): number {
    return this.#timers.length;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    const delay = Number.isFinite(ms) ? Math.max(0, ms) : 0;
    const timer: VirtualTimer = { id: ++this.#seq, due: this.#now + delay, callback };
    // Keep the list sorted by due time, then by creation order (FIFO for equal times).
    let index = this.#timers.length;
    while (index > 0 && (this.#timers[index - 1] as VirtualTimer).due > timer.due) index--;
    this.#timers.splice(index, 0, timer);
    return timer.id;
  }

  clearTimeout(handle: unknown): void {
    const index = this.#timers.findIndex((t) => t.id === handle);
    if (index >= 0) this.#timers.splice(index, 1);
  }

  sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted === true) return Promise.resolve(false);
    return new Promise((resolve) => {
      const onAbort = (): void => {
        this.clearTimeout(handle);
        resolve(false);
      };
      const handle = this.setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve(true);
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Drain pending promise chains without advancing time. */
  async drain(): Promise<void> {
    for (let i = 0; i < this.#drainTurns; i++) await macrotask();
  }

  /** Advance the clock by `ms`, firing every timer due on the way. */
  async advance(ms: number): Promise<void> {
    const target = this.#now + Math.max(0, ms);
    await this.runUntil(() => false, target - this.#now);
  }

  async runUntil(done: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = this.#now + Math.max(0, timeoutMs);
    let firedAtInstant = 0;
    let instant = this.#now;
    for (;;) {
      await this.drain();
      if (done()) return true;
      const next = this.#timers[0];
      if (next === undefined || next.due > deadline) {
        this.#now = Math.max(this.#now, deadline);
        await this.drain();
        return done();
      }
      this.#timers.shift();
      if (next.due > this.#now) this.#now = next.due;
      if (this.#now === instant) {
        if (++firedAtInstant > this.#maxPerInstant) throw new Error("virtual time is stuck: too many timers at one instant");
      } else {
        instant = this.#now;
        firedAtInstant = 0;
      }
      next.callback();
    }
  }
}

/** Wall-clock time. `runUntil` polls the condition every `pollMs`. */
export class RealTime implements TimeSource {
  readonly kind = "real" as const;
  readonly #pollMs: number;

  constructor(options: { pollMs?: number } = {}) {
    this.#pollMs = Math.max(1, options.pollMs ?? 10);
  }

  now(): number {
    return Date.now();
  }

  setTimeout(callback: () => void, ms: number): unknown {
    return globalThis.setTimeout(callback, Math.max(0, ms));
  }

  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }

  sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted === true) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = globalThis.setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve(true);
      }, Math.max(0, ms));
      const onAbort = (): void => {
        globalThis.clearTimeout(timer);
        resolve(false);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async runUntil(done: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (!done()) {
      if (Date.now() >= deadline) return done();
      await this.sleep(Math.min(this.#pollMs, Math.max(1, deadline - Date.now())));
    }
    return true;
  }
}

/** Deterministic PRNG (mulberry32). Same seed, same sequence. */
export class Rng {
  #state: number;

  constructor(seed: number | string) {
    this.#state = typeof seed === "number" ? seed >>> 0 : hashString(seed);
  }

  /** Uniform in [0, 1). */
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }

  /** Uniform integer-ish milliseconds in [min, max]. */
  between(min: number, max: number): number {
    return Math.round(min + (max - min) * this.next());
  }
}

/** FNV-1a 32-bit hash of a string (for seeding). */
export function hashString(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
