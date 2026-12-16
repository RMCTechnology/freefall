import { describe, expect, it } from "vitest";
import { CostMeter, costOf, costPerActiveHour, parsePriceTable, priceFor, priceTableFromEnv } from "../src/index.ts";

const prices = parsePriceTable({
  "anthropic/fast-model": { inputPerMTok: 0.8, outputPerMTok: 4, cachedInputPerMTok: 0.08, cacheWritePerMTok: 1, currency: "GBP" },
  "openai-compatible/*": { inputPerMTok: 0.2, outputPerMTok: 0.6, currency: "EUR" },
});

describe("cost accounting", () => {
  it("looks up exact and wildcard prices", () => {
    expect(priceFor(prices, "anthropic", "fast-model")?.inputPerMTok).toBe(0.8);
    expect(priceFor(prices, "openai-compatible", "Qwen/Qwen3-32B")?.currency).toBe("EUR");
    expect(priceFor(prices, "anthropic", "other")).toBeUndefined();
  });

  it("prices fresh, cached and cache-write input separately", () => {
    const price = priceFor(prices, "anthropic", "fast-model")!;
    const cost = costOf({ inputTokens: 2_000_000, cachedInputTokens: 1_000_000, cacheWriteInputTokens: 500_000, outputTokens: 100_000 }, price);
    // 0.5M fresh * 0.8 + 1M cached * 0.08 + 0.5M write * 1 + 0.1M out * 4
    expect(cost).toBeCloseTo(0.4 + 0.08 + 0.5 + 0.4, 10);
  });

  it("validates price tables and reads them from the environment", () => {
    expect(() => parsePriceTable({ "no-slash": { inputPerMTok: 1, outputPerMTok: 1 } })).toThrow();
    expect(() => parsePriceTable({ "a/b": { inputPerMTok: -1, outputPerMTok: 1 } })).toThrow();
    expect(priceTableFromEnv({})).toEqual({});
    const table = priceTableFromEnv({ FREEFALL_PRICE_TABLE: '{"mock/*":{"inputPerMTok":0,"outputPerMTok":0}}' });
    expect(table["mock/*"]?.currency).toBe("GBP");
  });

  it("records usage per workspace, notifies listeners and isolates listener failures", () => {
    const meter = new CostMeter({ prices, now: () => 1000 });
    const seen: number[] = [];
    meter.onRecord(() => {
      throw new Error("listener bug");
    });
    const unsubscribe = meter.onRecord((r) => seen.push(r.cost ?? -1));
    const record = meter.record({ workspaceId: "ws_a", kind: "planner", provider: "anthropic", model: "fast-model", usage: { inputTokens: 1_000_000, outputTokens: 0 }, outcome: "done", ttftMs: 120 });
    expect(record).toMatchObject({ at: 1000, cost: 0.8, currency: "GBP" });
    meter.record({ workspaceId: "ws_a", provider: "unknown", model: "x", usage: { inputTokens: 10, outputTokens: 5 }, outcome: "error", ttftMs: null });
    meter.record({ workspaceId: "ws_b", provider: "openai-compatible", model: "q", usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 }, outcome: "done", ttftMs: 80 });
    unsubscribe();
    meter.record({ workspaceId: "ws_b", provider: "openai-compatible", model: "q", usage: { inputTokens: 0, outputTokens: 0 }, outcome: "done", ttftMs: 1 });

    expect(seen).toEqual([0.8, -1, 0.8]);
    expect(meter.totals("ws_a")).toMatchObject({ calls: 2, inputTokens: 1_000_010, outputTokens: 5, unpricedCalls: 1, cost: { GBP: 0.8 } });
    expect(meter.totals("ws_b").cost.EUR).toBeCloseTo(0.8);
    expect(meter.totals().calls).toBe(4);
    meter.reset("ws_a");
    expect(meter.totals("ws_a").calls).toBe(0);
  });

  it("computes cost per active hour", () => {
    expect(costPerActiveHour(0.4, 30)).toBeCloseTo(0.8);
    expect(costPerActiveHour(1, 0)).toBe(0);
  });
});
