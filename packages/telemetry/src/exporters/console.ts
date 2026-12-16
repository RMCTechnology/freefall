import type { Exporter, ExportBatch } from "./types.ts";

/** Human-readable one-line-per-item exporter for development. */
export class ConsoleExporter implements Exporter {
  readonly name = "console";
  constructor(private readonly write: (line: string) => void = (l) => console.log(l)) {}

  async export(batch: ExportBatch): Promise<void> {
    for (const s of batch.spans) {
      const attrs = Object.entries(s.attributes).map(([k, v]) => `${k}=${v}`).join(" ");
      this.write(`[span] ${s.name} ${s.durationMs.toFixed(1)}ms ${s.status}${attrs ? " " + attrs : ""}`);
    }
    for (const m of batch.metrics) {
      const q = m.quantiles;
      this.write(
        `[metric] ${m.name} n=${m.count} p50=${q.p50.toFixed(1)} p95=${q.p95.toFixed(1)} p99=${q.p99.toFixed(1)}${dimText(m.dims)}`,
      );
    }
  }
}

function dimText(d: { workspaceId?: string; app?: string; provider?: string }): string {
  const parts = Object.entries(d).map(([k, v]) => `${k}=${v}`);
  return parts.length ? " " + parts.join(" ") : "";
}
