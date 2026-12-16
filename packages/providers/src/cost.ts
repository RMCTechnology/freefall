/**
 * Cost accounting hooks: token usage -> cost, from a configurable price table.
 *
 * Billing subscribes with `CostMeter.onRecord()` (or reads `totals()`) to
 * compute cost of goods per active hour. Prices are configuration, never
 * hard-coded: load them with `parsePriceTable()` / `priceTableFromEnv()`.
 */
import { z } from "zod";
import type { ModelKind } from "@freefall/protocol";
import type { ChatUsage } from "./types.ts";

/** Price of one model, per million tokens, in `currency`. */
export const ModelPrice = z.object({
  inputPerMTok: z.number().nonnegative(),
  outputPerMTok: z.number().nonnegative(),
  /** Price of cache-read input tokens; defaults to `inputPerMTok`. */
  cachedInputPerMTok: z.number().nonnegative().optional(),
  /** Price of cache-write input tokens; defaults to `inputPerMTok`. */
  cacheWritePerMTok: z.number().nonnegative().optional(),
  /** ISO 4217 currency code. */
  currency: z.string().regex(/^[A-Z]{3}$/).default("GBP"),
});
export type ModelPrice = z.infer<typeof ModelPrice>;

/**
 * Price table keyed by `provider/model`; `provider/*` is a per-provider
 * wildcard. Example: `{"anthropic/some-model": {"inputPerMTok": 2.4, "outputPerMTok": 12, "currency": "GBP"}}`.
 */
export const PriceTable = z.record(z.string().regex(/^[^/\s]+\/[^\s]+$/, "provider/model"), ModelPrice);
export type PriceTable = z.infer<typeof PriceTable>;

/** Validate a price table (throws a zod error on bad input). */
export function parsePriceTable(input: unknown): PriceTable {
  return PriceTable.parse(input);
}

/** Read a JSON price table from an environment variable (default `FREEFALL_PRICE_TABLE`). Empty when unset. */
export function priceTableFromEnv(env: Record<string, string | undefined> = process.env, name = "FREEFALL_PRICE_TABLE"): PriceTable {
  const raw = env[name];
  if (!raw) return {};
  return parsePriceTable(JSON.parse(raw));
}

/** Look up the price of a model: exact `provider/model`, then `provider/*`. */
export function priceFor(table: PriceTable, provider: string, model: string): ModelPrice | undefined {
  return table[`${provider}/${model}`] ?? table[`${provider}/*`];
}

/** Cost of one usage record in the price's currency. */
export function costOf(usage: ChatUsage, price: ModelPrice): number {
  const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  const cacheWrite = Math.min(usage.cacheWriteInputTokens ?? 0, usage.inputTokens - cached);
  const fresh = Math.max(0, usage.inputTokens - cached - cacheWrite);
  const cost =
    fresh * price.inputPerMTok +
    cached * (price.cachedInputPerMTok ?? price.inputPerMTok) +
    cacheWrite * (price.cacheWritePerMTok ?? price.inputPerMTok) +
    usage.outputTokens * price.outputPerMTok;
  return cost / 1_000_000;
}

/** Context attached to a usage record by the router. */
export interface UsageContext {
  workspaceId?: string;
  sessionId?: string;
  /** Which model component consumed the tokens. */
  kind?: ModelKind;
  labels?: Record<string, string>;
}

/** One metered model call (an attempt; failed attempts are recorded too, since providers may bill them). */
export interface CostRecord extends UsageContext {
  /** Epoch ms. */
  at: number;
  provider: string;
  model: string;
  usage: ChatUsage;
  outcome: "done" | "error" | "cancelled";
  /** Null when the model has no price configured. */
  cost: number | null;
  currency: string | null;
  ttftMs: number | null;
}

/** Aggregated totals. */
export interface CostTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Cost per currency. */
  cost: Record<string, number>;
  /** Calls whose model had no price (cost unknown). */
  unpricedCalls: number;
}

function emptyTotals(): CostTotals {
  return { calls: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cost: {}, unpricedCalls: 0 };
}

/** Options for `CostMeter`. */
export interface CostMeterOptions {
  prices?: PriceTable;
  now?: () => number;
}

/**
 * Converts usage into cost and fans records out to listeners. Keeps only
 * per-workspace aggregates in memory (no per-call history, no content).
 */
export class CostMeter {
  #prices: PriceTable;
  readonly #now: () => number;
  readonly #listeners = new Set<(record: CostRecord) => void>();
  readonly #byWorkspace = new Map<string, CostTotals>();
  readonly #all = emptyTotals();

  constructor(options: CostMeterOptions = {}) {
    this.#prices = options.prices ?? {};
    this.#now = options.now ?? Date.now;
  }

  /** Replace the price table (e.g. after a config reload). */
  setPrices(prices: PriceTable): void {
    this.#prices = prices;
  }

  /** Price lookup for one model. */
  price(provider: string, model: string): ModelPrice | undefined {
    return priceFor(this.#prices, provider, model);
  }

  /** Record one call and notify listeners. Returns the priced record. */
  record(entry: Omit<CostRecord, "at" | "cost" | "currency">): CostRecord {
    const price = this.price(entry.provider, entry.model);
    const record: CostRecord = {
      ...entry,
      at: this.#now(),
      cost: price ? costOf(entry.usage, price) : null,
      currency: price ? price.currency : null,
    };
    this.#accumulate(this.#all, record);
    if (record.workspaceId) {
      let totals = this.#byWorkspace.get(record.workspaceId);
      if (!totals) {
        totals = emptyTotals();
        this.#byWorkspace.set(record.workspaceId, totals);
      }
      this.#accumulate(totals, record);
    }
    for (const listener of this.#listeners) {
      try {
        listener(record);
      } catch {
        // A faulty listener must never break model streaming.
      }
    }
    return record;
  }

  /** Subscribe to records; returns an unsubscribe function. */
  onRecord(listener: (record: CostRecord) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Totals for one workspace, or for the whole process. */
  totals(workspaceId?: string): CostTotals {
    const source = workspaceId === undefined ? this.#all : this.#byWorkspace.get(workspaceId);
    return source ? { ...source, cost: { ...source.cost } } : emptyTotals();
  }

  /** Reset aggregates (e.g. after billing has read a period). */
  reset(workspaceId?: string): void {
    if (workspaceId === undefined) {
      this.#byWorkspace.clear();
      Object.assign(this.#all, emptyTotals());
    } else {
      this.#byWorkspace.delete(workspaceId);
    }
  }

  #accumulate(totals: CostTotals, record: CostRecord): void {
    totals.calls++;
    totals.inputTokens += record.usage.inputTokens;
    totals.outputTokens += record.usage.outputTokens;
    totals.cachedInputTokens += record.usage.cachedInputTokens ?? 0;
    if (record.cost === null || record.currency === null) totals.unpricedCalls++;
    else totals.cost[record.currency] = (totals.cost[record.currency] ?? 0) + record.cost;
  }
}

/** Cost per active hour given a total cost and active minutes (0 when no activity). */
export function costPerActiveHour(totalCost: number, activeMinutes: number): number {
  return activeMinutes > 0 ? (totalCost / activeMinutes) * 60 : 0;
}
