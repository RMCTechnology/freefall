import type { TelemetrySpan } from "@freefall/protocol";
import type { MetricSummary } from "../registry.ts";

/** OTLP-style resource description. */
export interface TelemetryResource {
  readonly serviceName: string;
  readonly serviceVersion?: string;
  readonly environment?: string;
}

/** One flush: spans recorded since the last flush plus the current aggregate snapshot. */
export interface ExportBatch {
  readonly spans: readonly TelemetrySpan[];
  readonly metrics: readonly MetricSummary[];
  readonly resource: TelemetryResource;
  /** Epoch ms of the flush. */
  readonly timestamp: number;
}

/** A telemetry destination. */
export interface Exporter {
  readonly name: string;
  export(batch: ExportBatch): Promise<void>;
}
