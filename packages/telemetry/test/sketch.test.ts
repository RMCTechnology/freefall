import { describe, expect, it } from "vitest";
import { QuantileSketch } from "../src/index.ts";

function lcg(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const exact = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))]!;

describe("QuantileSketch", () => {
  it("estimates quantiles within the relative accuracy bound", () => {
    const rnd = lcg(42);
    const data = Array.from({ length: 20000 }, () => 50 + -Math.log(1 - rnd()) * 400);
    const sk = new QuantileSketch(0.01);
    data.forEach((v) => sk.add(v));
    const sorted = [...data].sort((a, b) => a - b);
    for (const q of [0.5, 0.95, 0.99]) {
      const est = sk.quantile(q)!;
      expect(Math.abs(est - exact(sorted, q)) / exact(sorted, q)).toBeLessThan(0.02);
    }
    expect(sk.count).toBe(20000);
  });

  it("merging equals building from the union", () => {
    const rnd = lcg(7);
    const a = new QuantileSketch(), b = new QuantileSketch(), all = new QuantileSketch();
    for (let i = 0; i < 5000; i++) {
      const v = rnd() * 1000;
      (i % 2 ? a : b).add(v);
      all.add(v);
    }
    const merged = a.clone().merge(b);
    for (const q of [0.1, 0.5, 0.95, 0.99]) expect(merged.quantile(q)).toBeCloseTo(all.quantile(q)!, 9);
    expect(merged.count).toBe(all.count);
  });

  it("round-trips through JSON and handles zeros and empties", () => {
    const sk = new QuantileSketch();
    expect(sk.quantile(0.5)).toBeUndefined();
    [0, 0, 5, 10].forEach((v) => sk.add(v));
    expect(sk.quantile(0.1)).toBe(0);
    const copy = QuantileSketch.fromJSON(JSON.parse(JSON.stringify(sk)));
    expect(copy.quantile(0.99)).toBe(sk.quantile(0.99));
    expect(copy.max).toBe(10);
  });

  it("rejects invalid input and mismatched merges", () => {
    const sk = new QuantileSketch();
    expect(() => sk.add(-1)).toThrow();
    expect(() => sk.add(NaN)).toThrow();
    expect(() => sk.merge(new QuantileSketch(0.05))).toThrow();
    expect(() => new QuantileSketch(1)).toThrow();
  });
});
