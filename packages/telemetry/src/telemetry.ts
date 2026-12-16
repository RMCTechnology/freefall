/** Span recorder implementing the protocol's {@link TelemetrySink}. */
import { randomUUID } from "node:crypto";
import { systemClock } from "@freefall/protocol";
import type { Attributes, Clock, TelemetrySink, TelemetrySpan } from "@freefall/protocol";
import { TelemetrySpan as TelemetrySpanSchema } from "@freefall/protocol";
import { ATTRIBUTE_ALLOWLIST, NAME_TOKEN, TelemetryContentError, filterAttributes } from "./attributes.ts";
import type { AttributeSpec, AttributeViolation } from "./attributes.ts";
import { MetricsRegistry } from "./registry.ts";
import type { Exporter, TelemetryResource } from "./exporters/types.ts";

/** How content violations are handled. `drop` strips offending attributes (production); `throw` fails fast (tests/dev). */
export type ViolationMode = "drop" | "throw";

/** Constructor options for {@link Telemetry}. */
export interface TelemetryOptions {
  readonly clock?: Clock;
  /** Monotonic milliseconds for durations; defaults to `performance.now()`. */
  readonly monotonic?: () => number;
  readonly registry?: MetricsRegistry;
  readonly exporters?: readonly Exporter[];
  readonly resource?: TelemetryResource;
  readonly sessionId?: string;
  readonly workspaceId?: string;
  readonly onViolation?: ViolationMode;
  readonly allowlist?: Readonly<Record<string, AttributeSpec>>;
  /** Called with rejected attributes in `drop` mode. */
  readonly onRejected?: (violations: readonly AttributeViolation[]) => void;
  /** Max spans buffered between flushes (oldest dropped). */
  readonly maxBuffered?: number;
  readonly newId?: () => string;
}

/** In-flight span handle. */
export interface ActiveSpan {
  readonly traceId: string;
  readonly spanId: string;
  /** Start a child span within the same trace. */
  child(name: string, attributes?: Attributes): ActiveSpan;
  /** Finish and record the span; later calls are no-ops. */
  end(status?: "ok" | "error", extra?: { durations?: Record<string, number>; attributes?: Attributes }): TelemetrySpan | undefined;
}

/** Records content-free spans, aggregates them, and flushes to exporters. */
export class Telemetry implements TelemetrySink {
  readonly registry: MetricsRegistry;
  private readonly clock: Clock;
  private readonly mono: () => number;
  private readonly exporters: readonly Exporter[];
  private readonly resource: TelemetryResource;
  private readonly buffer: TelemetrySpan[] = [];
  private readonly newId: () => string;
  private rejected = 0;

  constructor(private readonly opts: TelemetryOptions = {}) {
    this.clock = opts.clock ?? systemClock;
    this.mono = opts.monotonic ?? (() => performance.now());
    this.registry = opts.registry ?? new MetricsRegistry();
    this.exporters = opts.exporters ?? [];
    this.resource = opts.resource ?? { serviceName: "freefall" };
    this.newId = opts.newId ?? (() => randomUUID().replace(/-/g, ""));
  }

  /** Number of attributes/spans rejected so far (drop mode). */
  get rejectedCount(): number {
    return this.rejected;
  }

  /** Record a finished span after validating its shape and content. */
  record(span: TelemetrySpan): void {
    const attrs = this.screen(span.attributes);
    if (!NAME_TOKEN.test(span.name) || Object.keys(span.durations).some((k) => !NAME_TOKEN.test(k))) {
      this.reject([{ key: "name", reason: "bad_value" }]);
      return;
    }
    const clean = TelemetrySpanSchema.parse({
      ...span,
      attributes: attrs,
      sessionId: span.sessionId ?? this.opts.sessionId,
      workspaceId: span.workspaceId ?? this.opts.workspaceId,
    });
    this.registry.observe(clean);
    this.buffer.push(clean);
    const max = this.opts.maxBuffered ?? 10_000;
    if (this.buffer.length > max) this.buffer.splice(0, this.buffer.length - max);
  }

  /** Timer convenience matching {@link TelemetrySink.start}. */
  start(name: string, attributes?: Attributes): NonNullable<ReturnType<TelemetrySink["start"]>> {
    const span = this.startSpan(name, attributes);
    return (status, extra) => void span.end(status, extra);
  }

  /** Start a span (optionally as a child of `parent`). */
  startSpan(name: string, attributes?: Attributes, parent?: { traceId: string; spanId: string }): ActiveSpan {
    const traceId = parent?.traceId ?? this.newId();
    const spanId = this.newId().slice(0, 16);
    const startedAt = this.clock.now();
    const t0 = this.mono();
    let done: TelemetrySpan | undefined;
    const self: ActiveSpan = {
      traceId,
      spanId,
      child: (n, a) => this.startSpan(n, a, { traceId, spanId }),
      end: (status = "ok", extra) => {
        if (done) return undefined;
        const span: TelemetrySpan = {
          traceId,
          spanId,
          ...(parent ? { parentSpanId: parent.spanId } : {}),
          name,
          startedAt,
          durationMs: Math.max(0, this.mono() - t0),
          durations: extra?.durations ?? {},
          status,
          attributes: { ...attributes, ...extra?.attributes },
        };
        done = span;
        this.record(span);
        return span;
      },
    };
    return self;
  }

  /** Record an externally measured duration (e.g. a client-reported takeover stop time). */
  recordDuration(name: string, durationMs: number, attributes?: Attributes, status: "ok" | "error" = "ok"): void {
    this.record({
      traceId: this.newId(),
      spanId: this.newId().slice(0, 16),
      name,
      startedAt: Math.max(0, Math.round(this.clock.now() - durationMs)),
      durationMs,
      durations: {},
      status,
      attributes: attributes ?? {},
    });
  }

  /** Export buffered spans plus the current aggregate snapshot to every exporter. */
  async flush(): Promise<void> {
    const spans = this.buffer.splice(0, this.buffer.length);
    const batch = { spans, metrics: this.registry.snapshot(), resource: this.resource, timestamp: this.clock.now() };
    await Promise.allSettled(this.exporters.map((e) => e.export(batch)));
  }

  private screen(attributes: Readonly<Record<string, unknown>>): Attributes {
    const { accepted, violations } = filterAttributes(attributes, this.opts.allowlist ?? ATTRIBUTE_ALLOWLIST);
    if (violations.length > 0) this.reject(violations);
    return accepted;
  }

  private reject(violations: readonly AttributeViolation[]): void {
    if (this.opts.onViolation === "throw") throw new TelemetryContentError(violations);
    this.rejected += violations.length;
    this.opts.onRejected?.(violations);
  }
}
