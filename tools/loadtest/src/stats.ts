/** Small statistics helpers (no dependencies). */

/** Collects numbers and reports percentiles. */
export class Samples {
  readonly values: number[] = [];

  add(value: number): void {
    if (Number.isFinite(value)) this.values.push(value);
  }

  get count(): number {
    return this.values.length;
  }

  /** Percentile by linear interpolation; `p` in 0..100. NaN when empty. */
  percentile(p: number): number {
    if (this.values.length === 0) return Number.NaN;
    const sorted = [...this.values].sort((a, b) => a - b);
    const rank = (p / 100) * (sorted.length - 1);
    const lo = Math.floor(rank);
    const hi = Math.ceil(rank);
    const a = sorted[lo] as number;
    const b = sorted[hi] as number;
    return a + (b - a) * (rank - lo);
  }

  get max(): number {
    return this.values.length === 0 ? Number.NaN : Math.max(...this.values);
  }

  get mean(): number {
    return this.values.length === 0 ? Number.NaN : this.values.reduce((s, v) => s + v, 0) / this.values.length;
  }

  summary(): Summary {
    return { n: this.count, p50: this.percentile(50), p95: this.percentile(95), p99: this.percentile(99), max: this.max, mean: this.mean };
  }
}

export interface Summary {
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
}

/** Seeded PRNG (mulberry32) so a run's behaviour mix is reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}
