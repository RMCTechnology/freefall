/**
 * DDSketch-style streaming quantile sketch with a guaranteed relative error.
 *
 * Values are mapped to logarithmic buckets of ratio `gamma = (1 + a) / (1 - a)`, so any
 * estimated quantile of a non-negative sample is within `a` (relative) of the true value.
 * Sketches with the same accuracy merge losslessly, which lets each process aggregate
 * locally and roll up per workspace/app/provider later.
 */

/** Serialised form of a {@link QuantileSketch}. */
export interface SketchState {
  readonly relativeAccuracy: number;
  readonly count: number;
  readonly zeroCount: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  /** Pairs of `[bucketIndex, count]`. */
  readonly buckets: ReadonlyArray<readonly [number, number]>;
}

/** Default relative accuracy (1%). */
export const DEFAULT_RELATIVE_ACCURACY = 0.01;

/** Mergeable streaming quantile estimator for non-negative values (durations). */
export class QuantileSketch {
  readonly relativeAccuracy: number;
  private readonly gamma: number;
  private readonly logGamma: number;
  private readonly buckets = new Map<number, number>();
  private zeroCount = 0;
  private total = 0;
  private sumValue = 0;
  private minValue = Number.POSITIVE_INFINITY;
  private maxValue = Number.NEGATIVE_INFINITY;

  constructor(relativeAccuracy: number = DEFAULT_RELATIVE_ACCURACY) {
    if (!(relativeAccuracy > 0 && relativeAccuracy < 1)) {
      throw new RangeError("relativeAccuracy must be in (0, 1)");
    }
    this.relativeAccuracy = relativeAccuracy;
    this.gamma = (1 + relativeAccuracy) / (1 - relativeAccuracy);
    this.logGamma = Math.log(this.gamma);
  }

  /** Number of recorded values. */
  get count(): number {
    return this.total;
  }
  /** Sum of recorded values. */
  get sum(): number {
    return this.sumValue;
  }
  /** Smallest recorded value, or `undefined` when empty. */
  get min(): number | undefined {
    return this.total === 0 ? undefined : this.minValue;
  }
  /** Largest recorded value, or `undefined` when empty. */
  get max(): number | undefined {
    return this.total === 0 ? undefined : this.maxValue;
  }

  /** Record one non-negative, finite value (optionally with an integer weight). */
  add(value: number, weight = 1): void {
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`invalid sample: ${value}`);
    if (!Number.isInteger(weight) || weight < 1) throw new RangeError("weight must be a positive integer");
    if (value < MIN_INDEXABLE) {
      this.zeroCount += weight;
    } else {
      const index = Math.ceil(Math.log(value) / this.logGamma);
      this.buckets.set(index, (this.buckets.get(index) ?? 0) + weight);
    }
    this.total += weight;
    this.sumValue += value * weight;
    if (value < this.minValue) this.minValue = value;
    if (value > this.maxValue) this.maxValue = value;
  }

  /** Estimate the `q`-quantile (0..1); `undefined` when empty. */
  quantile(q: number): number | undefined {
    if (this.total === 0) return undefined;
    if (!(q >= 0 && q <= 1)) throw new RangeError("q must be within [0, 1]");
    if (q === 0) return this.minValue;
    if (q === 1) return this.maxValue;
    const rank = q * (this.total - 1);
    if (rank < this.zeroCount) return 0;
    let seen = this.zeroCount;
    const keys = [...this.buckets.keys()].sort((a, b) => a - b);
    for (const key of keys) {
      seen += this.buckets.get(key) ?? 0;
      if (seen > rank) {
        const estimate = (2 * Math.pow(this.gamma, key)) / (this.gamma + 1);
        return Math.min(this.maxValue, Math.max(this.minValue, estimate));
      }
    }
    return this.maxValue;
  }

  /** Merge another sketch (same accuracy) into this one. */
  merge(other: QuantileSketch): this {
    if (Math.abs(other.relativeAccuracy - this.relativeAccuracy) > 1e-12) {
      throw new Error("cannot merge sketches with different relative accuracy");
    }
    if (other.total === 0) return this;
    for (const [k, c] of other.buckets) this.buckets.set(k, (this.buckets.get(k) ?? 0) + c);
    this.zeroCount += other.zeroCount;
    this.total += other.total;
    this.sumValue += other.sumValue;
    this.minValue = Math.min(this.minValue, other.minValue);
    this.maxValue = Math.max(this.maxValue, other.maxValue);
    return this;
  }

  /** Independent copy. */
  clone(): QuantileSketch {
    return new QuantileSketch(this.relativeAccuracy).merge(this);
  }

  /** Serialise to a plain JSON-safe object. */
  toJSON(): SketchState {
    return {
      relativeAccuracy: this.relativeAccuracy,
      count: this.total,
      zeroCount: this.zeroCount,
      sum: this.sumValue,
      min: this.total === 0 ? 0 : this.minValue,
      max: this.total === 0 ? 0 : this.maxValue,
      buckets: [...this.buckets.entries()].sort((a, b) => a[0] - b[0]),
    };
  }

  /** Rebuild a sketch from {@link SketchState}. */
  static fromJSON(state: SketchState): QuantileSketch {
    const s = new QuantileSketch(state.relativeAccuracy);
    for (const [k, c] of state.buckets) s.buckets.set(k, c);
    s.zeroCount = state.zeroCount;
    s.total = state.count;
    s.sumValue = state.sum;
    if (state.count > 0) {
      s.minValue = state.min;
      s.maxValue = state.max;
    }
    return s;
  }
}

/** Values below this are counted in the zero bucket (log of tiny values is unstable). */
const MIN_INDEXABLE = 1e-9;
