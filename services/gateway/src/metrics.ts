/**
 * Gateway counters and gauges, rendered in the Prometheus text exposition
 * format together with the latency summaries of `@freefall/telemetry`
 * (`GET /metrics`). Content-free: names, counts and enum labels only.
 */
import { renderPrometheus, type MetricsRegistry } from "@freefall/telemetry";

/** Counter names (all prefixed with `freefall_gateway_` when rendered). */
export const COUNTERS = {
  connections: "connections_total",
  sessionsStarted: "sessions_started_total",
  sessionsResumed: "sessions_resumed_total",
  sessionsEnded: "sessions_ended_total",
  resumeFailed: "resume_failed_total",
  handshakeRejected: "handshake_rejected_total",
  messagesIn: "messages_in_total",
  messagesOut: "messages_out_total",
  mediaIn: "media_frames_in_total",
  mediaOut: "media_frames_out_total",
  mediaDropped: "media_frames_dropped_total",
  inboundRejected: "messages_rejected_total",
  socketsDroppedSlow: "sockets_dropped_slow_total",
  httpRequests: "http_requests_total",
  /** Finished agent tasks by `outcome` (success, failure, aborted). */
  tasks: "tasks_total",
} as const;

type Labels = Record<string, string>;

function key(name: string, labels: Labels | undefined): string {
  if (labels === undefined) return name;
  const parts = Object.keys(labels)
    .sort()
    .map((k) => `${k}="${String(labels[k]).replace(/["\\\n]/g, "_")}"`);
  return parts.length === 0 ? name : `${name}{${parts.join(",")}}`;
}

/** In-process metric store for the gateway. */
export class GatewayMetrics {
  readonly #counters = new Map<string, { name: string; series: string; value: number }>();
  readonly #gauges = new Map<string, () => number>();

  /** Increment a counter (optionally labelled). */
  inc(name: string, labels?: Labels, by = 1): void {
    const series = key(name, labels);
    const entry = this.#counters.get(series);
    if (entry !== undefined) entry.value += by;
    else this.#counters.set(series, { name, series, value: by });
  }

  /** Current value of a counter series. */
  get(name: string, labels?: Labels): number {
    return this.#counters.get(key(name, labels))?.value ?? 0;
  }

  /** Register a gauge read at render time. */
  gauge(name: string, read: () => number): void {
    this.#gauges.set(name, read);
  }

  /** Prometheus text exposition, including telemetry latency summaries when a registry is given. */
  render(registry?: MetricsRegistry): string {
    const lines: string[] = [];
    const typed = new Set<string>();
    const sorted = [...this.#counters.values()].sort((a, b) => a.series.localeCompare(b.series));
    for (const c of sorted) {
      const full = `freefall_gateway_${c.name}`;
      if (!typed.has(full)) {
        typed.add(full);
        lines.push(`# TYPE ${full} counter`);
      }
      lines.push(`freefall_gateway_${c.series} ${c.value}`);
    }
    for (const [name, read] of [...this.#gauges.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      let value = 0;
      try {
        value = read();
      } catch {
        value = Number.NaN;
      }
      lines.push(`# TYPE freefall_gateway_${name} gauge`, `freefall_gateway_${name} ${value}`);
    }
    let out = lines.join("\n");
    if (registry !== undefined) {
      const latency = renderPrometheus(registry.snapshot());
      if (latency.trim().length > 0) out += `\n${latency.trimEnd()}`;
    }
    return `${out}\n`;
  }
}
