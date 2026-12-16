/** OTLP/HTTP JSON payload builders and a thin exporter (fetch is injectable; no network in tests). */
import { createHash } from "node:crypto";
import type { TelemetrySpan } from "@freefall/protocol";
import type { MetricSummary } from "../registry.ts";
import type { Exporter, ExportBatch, TelemetryResource } from "./types.ts";

/** OTLP AnyValue subset. */
export type OtlpAnyValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
/** OTLP KeyValue. */
export interface OtlpKeyValue {
  key: string;
  value: OtlpAnyValue;
}

const hex = (id: string, bytes: number): string =>
  createHash("sha256").update(id).digest("hex").slice(0, bytes * 2);

/** Deterministic 32-hex trace id for an opaque id. */
export const toOtlpTraceId = (id: string): string => (/^[0-9a-f]{32}$/.test(id) ? id : hex(id, 16));
/** Deterministic 16-hex span id for an opaque id. */
export const toOtlpSpanId = (id: string): string => (/^[0-9a-f]{16}$/.test(id) ? id : hex(id, 8));

const nanos = (ms: number): string => (BigInt(Math.round(ms * 1000)) * 1000n).toString();

function kv(key: string, v: string | number | boolean): OtlpKeyValue {
  if (typeof v === "string") return { key, value: { stringValue: v } };
  if (typeof v === "boolean") return { key, value: { boolValue: v } };
  return Number.isInteger(v) ? { key, value: { intValue: String(v) } } : { key, value: { doubleValue: v } };
}

function resourceOf(r: TelemetryResource) {
  const attributes = [kv("service.name", r.serviceName)];
  if (r.serviceVersion) attributes.push(kv("service.version", r.serviceVersion));
  if (r.environment) attributes.push(kv("deployment.environment", r.environment));
  return { attributes };
}

const SCOPE = { name: "@freefall/telemetry" };

/** Build an `ExportTraceServiceRequest` JSON body. */
export function buildOtlpTracesPayload(spans: readonly TelemetrySpan[], resource: TelemetryResource) {
  return {
    resourceSpans: [
      {
        resource: resourceOf(resource),
        scopeSpans: [
          {
            scope: SCOPE,
            spans: spans.map((s) => {
              const attributes = Object.entries(s.attributes).map(([k, v]) => kv(k, v));
              for (const [k, v] of Object.entries(s.durations)) attributes.push(kv(`duration_ms.${k}`, v));
              if (s.sessionId) attributes.push(kv("freefall.session_id", s.sessionId));
              if (s.workspaceId) attributes.push(kv("freefall.workspace_id", s.workspaceId));
              return {
                traceId: toOtlpTraceId(s.traceId),
                spanId: toOtlpSpanId(s.spanId),
                ...(s.parentSpanId ? { parentSpanId: toOtlpSpanId(s.parentSpanId) } : {}),
                name: s.name,
                kind: 1,
                startTimeUnixNano: nanos(s.startedAt),
                endTimeUnixNano: nanos(s.startedAt + s.durationMs),
                attributes,
                status: { code: s.status === "ok" ? 1 : 2 },
              };
            }),
          },
        ],
      },
    ],
  };
}

/** Build an `ExportMetricsServiceRequest` JSON body using Summary data points (p50/p95/p99). */
export function buildOtlpMetricsPayload(metrics: readonly MetricSummary[], resource: TelemetryResource, timestamp: number) {
  const byName = new Map<string, MetricSummary[]>();
  for (const m of metrics) byName.set(m.name, [...(byName.get(m.name) ?? []), m]);
  return {
    resourceMetrics: [
      {
        resource: resourceOf(resource),
        scopeMetrics: [
          {
            scope: SCOPE,
            metrics: [...byName.entries()].map(([name, list]) => ({
              name: `freefall.${name}`,
              unit: "ms",
              summary: {
                dataPoints: list.map((m) => ({
                  attributes: Object.entries(m.dims).map(([k, v]) => kv(k, v as string)),
                  timeUnixNano: nanos(timestamp),
                  count: String(m.count),
                  sum: m.sum,
                  quantileValues: [
                    { quantile: 0.5, value: m.quantiles.p50 },
                    { quantile: 0.95, value: m.quantiles.p95 },
                    { quantile: 0.99, value: m.quantiles.p99 },
                  ],
                })),
              },
            })),
          },
        ],
      },
    ],
  };
}

/** Options for {@link OtlpHttpExporter}. */
export interface OtlpHttpOptions {
  /** Base endpoint, e.g. `http://collector:4318` (`/v1/traces` and `/v1/metrics` are appended). */
  readonly endpoint: string;
  /** Extra headers (e.g. authorization read from env by the caller). */
  readonly headers?: Record<string, string>;
  readonly fetch?: typeof fetch;
}

/** POSTs OTLP/HTTP JSON to a collector. */
export class OtlpHttpExporter implements Exporter {
  readonly name = "otlp-http";
  constructor(private readonly opts: OtlpHttpOptions) {}

  async export(batch: ExportBatch): Promise<void> {
    const f = this.opts.fetch ?? fetch;
    const base = this.opts.endpoint.replace(/\/+$/, "");
    const post = async (path: string, body: unknown): Promise<void> => {
      const res = await f(base + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.opts.headers },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`OTLP export to ${path} failed with HTTP ${res.status}`);
    };
    if (batch.spans.length > 0) await post("/v1/traces", buildOtlpTracesPayload(batch.spans, batch.resource));
    if (batch.metrics.length > 0) {
      await post("/v1/metrics", buildOtlpMetricsPayload(batch.metrics, batch.resource, batch.timestamp));
    }
  }
}
