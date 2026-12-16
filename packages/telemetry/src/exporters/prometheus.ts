import type { MetricSummary } from "../registry.ts";
import type { Exporter, ExportBatch } from "./types.ts";

const escapeLabel = (v: string): string => v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
const metricName = (name: string): string => "freefall_" + name.replace(/[^a-zA-Z0-9_]/g, "_") + "_ms";

function labels(m: MetricSummary, extra: Record<string, string> = {}): string {
  const all: Record<string, string> = { ...extra };
  for (const [k, v] of Object.entries(m.dims)) if (v !== undefined) all[k === "workspaceId" ? "workspace" : k] = v;
  const parts = Object.entries(all).map(([k, v]) => `${k}="${escapeLabel(v)}"`);
  return parts.length ? `{${parts.join(",")}}` : "";
}

/** Render metrics in Prometheus text exposition format (summary type, milliseconds). */
export function renderPrometheus(metrics: readonly MetricSummary[]): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const m of metrics) {
    const n = metricName(m.name);
    if (!seen.has(n)) {
      seen.add(n);
      lines.push(`# HELP ${n} Latency in milliseconds for ${m.name}`, `# TYPE ${n} summary`);
    }
    for (const [q, v] of [["0.5", m.quantiles.p50], ["0.95", m.quantiles.p95], ["0.99", m.quantiles.p99]] as const) {
      lines.push(`${n}${labels(m, { quantile: q })} ${v}`);
    }
    lines.push(`${n}_sum${labels(m)} ${m.sum}`, `${n}_count${labels(m)} ${m.count}`);
    if (m.errors > 0) lines.push(`${n}_errors_total${labels(m)} ${m.errors}`);
    for (const [o, c] of Object.entries(m.outcomes)) lines.push(`${n}_outcome_total${labels(m, { outcome: o })} ${c}`);
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}

/** Keeps the latest exposition text for a `/metrics` endpoint to serve. */
export class PrometheusExporter implements Exporter {
  readonly name = "prometheus";
  private text = "";
  async export(batch: ExportBatch): Promise<void> {
    this.text = renderPrometheus(batch.metrics);
  }
  /** Latest exposition body. */
  render(): string {
    return this.text;
  }
}
