/** Per-dimension latency/outcome aggregation backed by mergeable quantile sketches. */
import type { TelemetrySpan } from "@freefall/protocol";
import { DEFAULT_RELATIVE_ACCURACY, QuantileSketch } from "./sketch.ts";

/** Aggregation dimensions (all optional). */
export interface Dimensions {
  readonly workspaceId?: string;
  readonly app?: string;
  readonly provider?: string;
}

/** Quantiles reported in summaries. */
export interface QuantileSummary {
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
}

/** Aggregated view of one metric (one series, or several merged). */
export interface MetricSummary {
  readonly name: string;
  readonly dims: Dimensions;
  readonly count: number;
  readonly errors: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  readonly quantiles: QuantileSummary;
  /** Count of spans per `outcome` attribute value. */
  readonly outcomes: Readonly<Record<string, number>>;
}

interface Series {
  name: string;
  dims: Dimensions;
  sketch: QuantileSketch;
  errors: number;
  outcomes: Record<string, number>;
}

/** Name of the span that carries a task outcome (`attributes.outcome`). */
export const TASK_OUTCOME_SPAN = "task.outcome";

const keyOf = (name: string, d: Dimensions): string =>
  `${name}\u0000${d.workspaceId ?? ""}\u0000${d.app ?? ""}\u0000${d.provider ?? ""}`;

/** Collects spans into per workspace/app/provider sketches. */
export class MetricsRegistry {
  private readonly series = new Map<string, Series>();
  constructor(private readonly accuracy: number = DEFAULT_RELATIVE_ACCURACY) {}

  /** Dimensions of a span. */
  static dimensionsOf(span: TelemetrySpan): Dimensions {
    const app = span.attributes["app"];
    const provider = span.attributes["provider"];
    return {
      ...(span.workspaceId !== undefined ? { workspaceId: span.workspaceId } : {}),
      ...(typeof app === "string" ? { app } : {}),
      ...(typeof provider === "string" ? { provider } : {}),
    };
  }

  /** Record a span's duration, each named sub-duration (as `name/sub`) and its outcome. */
  observe(span: TelemetrySpan): void {
    const dims = MetricsRegistry.dimensionsOf(span);
    const main = this.get(span.name, dims);
    main.sketch.add(span.durationMs);
    if (span.status === "error") main.errors += 1;
    const outcome = span.attributes["outcome"];
    if (typeof outcome === "string") main.outcomes[outcome] = (main.outcomes[outcome] ?? 0) + 1;
    for (const [sub, ms] of Object.entries(span.durations)) this.get(`${span.name}/${sub}`, dims).sketch.add(ms);
  }

  /** Merge another registry into this one (same accuracy). */
  merge(other: MetricsRegistry): this {
    for (const s of other.series.values()) {
      const mine = this.get(s.name, s.dims);
      mine.sketch.merge(s.sketch);
      mine.errors += s.errors;
      for (const [k, v] of Object.entries(s.outcomes)) mine.outcomes[k] = (mine.outcomes[k] ?? 0) + v;
    }
    return this;
  }

  /** Summary of `name`, merging every series whose dimensions match `filter`. */
  summary(name: string, filter: Dimensions = {}): MetricSummary | undefined {
    const merged = new QuantileSketch(this.accuracy);
    let errors = 0;
    const outcomes: Record<string, number> = {};
    for (const s of this.series.values()) {
      if (s.name !== name || !matches(s.dims, filter)) continue;
      merged.merge(s.sketch);
      errors += s.errors;
      for (const [k, v] of Object.entries(s.outcomes)) outcomes[k] = (outcomes[k] ?? 0) + v;
    }
    return merged.count === 0 ? undefined : summarise(name, filter, merged, errors, outcomes);
  }

  /** One summary per series (the exporter input). */
  snapshot(): MetricSummary[] {
    return [...this.series.values()]
      .filter((s) => s.sketch.count > 0)
      .map((s) => summarise(s.name, s.dims, s.sketch, s.errors, s.outcomes))
      .sort((a, b) => keyOf(a.name, a.dims).localeCompare(keyOf(b.name, b.dims)));
  }

  /** Task success rate (`success` outcomes / all outcomes) over matching series. */
  successRate(filter: Dimensions = {}): { rate: number; total: number } | undefined {
    const s = this.summary(TASK_OUTCOME_SPAN, filter);
    if (!s) return undefined;
    const total = Object.values(s.outcomes).reduce((a, b) => a + b, 0);
    if (total === 0) return undefined;
    return { rate: (s.outcomes["success"] ?? 0) / total, total };
  }

  /** Drop all data. */
  reset(): void {
    this.series.clear();
  }

  private get(name: string, dims: Dimensions): Series {
    const k = keyOf(name, dims);
    let s = this.series.get(k);
    if (!s) {
      s = { name, dims, sketch: new QuantileSketch(this.accuracy), errors: 0, outcomes: {} };
      this.series.set(k, s);
    }
    return s;
  }
}

function matches(dims: Dimensions, filter: Dimensions): boolean {
  return (
    (filter.workspaceId === undefined || dims.workspaceId === filter.workspaceId) &&
    (filter.app === undefined || dims.app === filter.app) &&
    (filter.provider === undefined || dims.provider === filter.provider)
  );
}

function summarise(
  name: string,
  dims: Dimensions,
  sk: QuantileSketch,
  errors: number,
  outcomes: Record<string, number>,
): MetricSummary {
  return {
    name,
    dims,
    count: sk.count,
    errors,
    sum: sk.sum,
    min: sk.min ?? 0,
    max: sk.max ?? 0,
    mean: sk.count === 0 ? 0 : sk.sum / sk.count,
    quantiles: { p50: sk.quantile(0.5) ?? 0, p95: sk.quantile(0.95) ?? 0, p99: sk.quantile(0.99) ?? 0 },
    outcomes: { ...outcomes },
  };
}
