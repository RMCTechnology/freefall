/**
 * Per-tab network activity from `chrome.webRequest` (observation only, no
 * blocking). Feeds the content script's settle detector with edge-triggered
 * in-flight counts. Long-lived requests (long polling, streaming responses)
 * stop counting after {@link LONG_REQUEST_MS} so they cannot block settling.
 */

/** Requests older than this no longer count as in flight. */
export const LONG_REQUEST_MS = 2500;

/** Timer hooks (injectable for tests). */
export interface NetworkClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemClock: NetworkClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface TabState {
  requests: Map<string, number>;
  reported: number;
  timer?: unknown;
}

/** Tracks in-flight requests per tab and reports changes of the effective count. */
export class NetworkTracker {
  readonly #tabs = new Map<number, TabState>();
  readonly #onChange: (tabId: number, inflight: number) => void;
  readonly #clock: NetworkClock;

  constructor(onChange: (tabId: number, inflight: number) => void, clock: NetworkClock = systemClock) {
    this.#onChange = onChange;
    this.#clock = clock;
  }

  /** A request started. */
  started(tabId: number, requestId: string, at: number = this.#clock.now()): void {
    if (tabId < 0) return;
    this.#state(tabId).requests.set(requestId, at);
    this.#update(tabId);
  }

  /** A request completed, failed or was redirected away. */
  finished(tabId: number, requestId: string): void {
    const state = this.#tabs.get(tabId);
    if (state === undefined || !state.requests.delete(requestId)) return;
    this.#update(tabId);
  }

  /** Forgets a tab (closed, or navigated to a new document). */
  reset(tabId: number): void {
    const state = this.#tabs.get(tabId);
    if (state?.timer !== undefined) this.#clock.clearTimeout(state.timer);
    this.#tabs.delete(tabId);
  }

  /** Effective in-flight count for a tab. */
  inflight(tabId: number, at: number = this.#clock.now()): number {
    const state = this.#tabs.get(tabId);
    if (state === undefined) return 0;
    let n = 0;
    for (const startedAt of state.requests.values()) if (at - startedAt < LONG_REQUEST_MS) n++;
    return n;
  }

  #state(tabId: number): TabState {
    let state = this.#tabs.get(tabId);
    if (state === undefined) {
      state = { requests: new Map(), reported: 0 };
      this.#tabs.set(tabId, state);
    }
    return state;
  }

  #update(tabId: number): void {
    const state = this.#tabs.get(tabId);
    if (state === undefined) return;
    const now = this.#clock.now();
    const count = this.inflight(tabId, now);
    // Edge-triggered: only idle <-> busy transitions are reported.
    if ((count === 0) !== (state.reported === 0)) {
      state.reported = count;
      this.#onChange(tabId, count);
    } else {
      state.reported = count;
    }
    if (state.timer !== undefined) this.#clock.clearTimeout(state.timer);
    state.timer = undefined;
    // Drop entries that turned long-lived and re-evaluate when the next one expires.
    let nextExpiry = Number.POSITIVE_INFINITY;
    for (const [id, startedAt] of state.requests) {
      const expiry = startedAt + LONG_REQUEST_MS;
      if (expiry <= now) state.requests.delete(id);
      else nextExpiry = Math.min(nextExpiry, expiry);
    }
    if (Number.isFinite(nextExpiry)) {
      state.timer = this.#clock.setTimeout(() => this.#update(tabId), nextExpiry - now);
    }
  }
}
