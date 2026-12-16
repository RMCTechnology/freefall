# @freefall/telemetry

Content-free latency and outcome telemetry (BRD NFR-12). Implements the `TelemetrySink` port. By design no screen content, audio, transcripts or typed text can enter a span: attributes are validated against an allow-shape and violations are dropped (or thrown, with `ViolationMode: "throw"`).

| Module | Purpose |
| --- | --- |
| `telemetry.ts` | `Telemetry`: span API (`SPAN_NAMES` from `@freefall/protocol` such as voice end to first action, guard check, dispatch, settle), task outcomes |
| `attributes.ts` | Allowed attribute keys and value checks (content-free enforcement) |
| `sketch.ts`, `registry.ts` | Mergeable quantile sketches and `MetricsRegistry` (p50/p95/p99 per metric and dimension) |
| `slo.ts` | `evaluateSlos` against the BRD targets (`beta` and `launch` profiles), `renderReportMarkdown` |
| `exporters/` | Console, JSON file, OTLP and Prometheus exporters |

The gateway exposes the registry at `/metrics` (set `FREEFALL_METRICS_TOKEN` outside development) and can export with `FREEFALL_OTLP_ENDPOINT` or `FREEFALL_TELEMETRY_FILE`. The macOS client does not yet export per-step telemetry beyond takeover latency statistics.

```sh
pnpm --filter @freefall/telemetry test
```
