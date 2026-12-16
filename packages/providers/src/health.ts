/**
 * Per-endpoint health tracking with a simple circuit breaker.
 *
 * After `failureThreshold` consecutive provider-side failures an endpoint is
 * "open" for `cooldownMs`; the router then tries it last. After the cooldown
 * one trial request is let through ("half-open"); success closes the circuit.
 */
import type { ModelRef } from "@freefall/protocol";
import type { ChatError } from "./types.ts";

/** Health state of one endpoint. */
export interface EndpointHealth {
  key: string;
  state: "closed" | "open" | "half_open";
  consecutiveFailures: number;
  totalSuccesses: number;
  totalFailures: number;
  lastError?: { code: ChatError["code"]; message: string; at: number };
  /** Exponentially weighted moving average of time-to-first-token (ms). */
  ttftEwmaMs?: number;
  openedAt?: number;
}

/** Options for `HealthTracker`. */
export interface HealthTrackerOptions {
  /** Consecutive failures that open the circuit. Default 3. */
  failureThreshold?: number;
  /** How long an open circuit stays open. Default 30 s. */
  cooldownMs?: number;
  /** Wall clock (ms). */
  now?: () => number;
}

/** Stable key for a model endpoint. */
export function endpointKey(ref: Pick<ModelRef, "provider" | "model" | "endpoint">): string {
  return `${ref.provider}|${ref.model}|${ref.endpoint ?? ""}`;
}

/** Only provider-side failures count against health; caller errors and cancellations do not. */
export function countsAsHealthFailure(error: ChatError): boolean {
  return error.code !== "cancelled" && error.code !== "bad_request" && error.kind !== "cancelled" && error.kind !== "config";
}

/** Tracks endpoint health across requests (shared by all sessions in a process). */
export class HealthTracker {
  readonly #entries = new Map<string, EndpointHealth>();
  readonly #threshold: number;
  readonly #cooldownMs: number;
  readonly #now: () => number;

  constructor(options: HealthTrackerOptions = {}) {
    this.#threshold = options.failureThreshold ?? 3;
    this.#cooldownMs = options.cooldownMs ?? 30_000;
    this.#now = options.now ?? Date.now;
  }

  #entry(key: string): EndpointHealth {
    let entry = this.#entries.get(key);
    if (!entry) {
      entry = { key, state: "closed", consecutiveFailures: 0, totalSuccesses: 0, totalFailures: 0 };
      this.#entries.set(key, entry);
    }
    return entry;
  }

  /** True if requests should be sent to this endpoint now (closed, or open past its cooldown). */
  isAvailable(key: string): boolean {
    const entry = this.#entries.get(key);
    if (!entry || entry.state === "closed") return true;
    if (entry.state === "open" && entry.openedAt !== undefined && this.#now() - entry.openedAt >= this.#cooldownMs) {
      entry.state = "half_open";
      return true;
    }
    return entry.state === "half_open";
  }

  /** Record a successful stream. */
  recordSuccess(key: string, ttftMs?: number | null): void {
    const entry = this.#entry(key);
    entry.state = "closed";
    entry.consecutiveFailures = 0;
    entry.totalSuccesses++;
    delete entry.openedAt;
    if (typeof ttftMs === "number") entry.ttftEwmaMs = entry.ttftEwmaMs === undefined ? ttftMs : entry.ttftEwmaMs * 0.8 + ttftMs * 0.2;
  }

  /** Record a failure. Ignores failures that are not the provider's fault. */
  recordFailure(key: string, error: ChatError): void {
    if (!countsAsHealthFailure(error)) return;
    const entry = this.#entry(key);
    entry.consecutiveFailures++;
    entry.totalFailures++;
    entry.lastError = { code: error.code, message: error.message, at: this.#now() };
    if (entry.state === "half_open" || entry.consecutiveFailures >= this.#threshold) {
      entry.state = "open";
      entry.openedAt = this.#now();
    }
  }

  /** Current health of one endpoint (closed if never seen). */
  get(key: string): EndpointHealth {
    const entry = this.#entries.get(key);
    return entry ? { ...entry } : { key, state: "closed", consecutiveFailures: 0, totalSuccesses: 0, totalFailures: 0 };
  }

  /** All tracked endpoints. */
  snapshot(): EndpointHealth[] {
    return [...this.#entries.values()].map((e) => ({ ...e }));
  }
}
