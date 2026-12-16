/**
 * @freefall/telemetry
 *
 * Content-free latency and outcome telemetry: span API, mergeable quantile sketches,
 * SLO evaluation against BRD targets, and console / JSON file / OTLP / Prometheus exporters.
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/telemetry" as const;

export * from "./sketch.ts";
export * from "./attributes.ts";
export * from "./registry.ts";
export * from "./telemetry.ts";
export * from "./slo.ts";
export * from "./exporters/index.ts";
