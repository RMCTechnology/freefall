/** SLO evaluation against BRD targets (NFR-01..04, success metrics) and report generation. */
import {
  ACTION_TO_ACTION_P50_MS,
  SPAN_NAMES,
  TAKEOVER_STOP_MS,
  VOICE_TO_FIRST_ACTION_P50_MS,
  VOICE_TO_FIRST_ACTION_P95_MS,
} from "@freefall/protocol";
import { TASK_OUTCOME_SPAN } from "./registry.ts";
import type { Dimensions, MetricsRegistry } from "./registry.ts";

/** What an SLO measures. */
export type SloStat = "p50" | "p95" | "p99" | "max" | "success_rate";

/** One service-level objective. */
export interface SloDefinition {
  readonly id: string;
  readonly description: string;
  readonly brdRef: string;
  readonly span: string;
  readonly stat: SloStat;
  /** `max`: measured value must be <= target. `min`: measured value must be >= target. */
  readonly bound: "max" | "min";
  readonly target: number;
  readonly unit: "ms" | "ratio";
}

/** Release profile for the success-rate target (BRD success metrics). */
export type SloProfile = "beta" | "launch";

/** Task success targets per profile. */
export const TASK_SUCCESS_TARGETS: Readonly<Record<SloProfile, number>> = { beta: 0.7, launch: 0.85 };

/** Build the BRD SLO set. */
export function defaultSlos(profile: SloProfile = "launch"): SloDefinition[] {
  return [
    { id: "voice_to_first_action_p50", description: "Voice end-of-phrase to first action, median", brdRef: "NFR-01", span: SPAN_NAMES.voiceToFirstAction, stat: "p50", bound: "max", target: VOICE_TO_FIRST_ACTION_P50_MS, unit: "ms" },
    { id: "voice_to_first_action_p95", description: "Voice end-of-phrase to first action, p95", brdRef: "NFR-01", span: SPAN_NAMES.voiceToFirstAction, stat: "p95", bound: "max", target: VOICE_TO_FIRST_ACTION_P95_MS, unit: "ms" },
    { id: "action_to_action_p50", description: "Step-to-step latency, median", brdRef: "NFR-02", span: SPAN_NAMES.actionToAction, stat: "p50", bound: "max", target: ACTION_TO_ACTION_P50_MS, unit: "ms" },
    { id: "takeover_stop_p99", description: "Physical takeover to agent input halted, p99", brdRef: "NFR-04", span: SPAN_NAMES.takeoverStop, stat: "p99", bound: "max", target: TAKEOVER_STOP_MS, unit: "ms" },
    { id: "task_success_rate", description: `Task success rate (${profile} target)`, brdRef: "Success metrics", span: TASK_OUTCOME_SPAN, stat: "success_rate", bound: "min", target: TASK_SUCCESS_TARGETS[profile], unit: "ratio" },
  ];
}

/** Outcome of evaluating one SLO. */
export interface SloResult {
  readonly slo: SloDefinition;
  readonly status: "pass" | "fail" | "no_data";
  readonly measured?: number;
  readonly samples: number;
  /** Headroom: positive when passing (target - measured for `max`, measured - target for `min`). */
  readonly margin?: number;
}

/** Evaluation report. */
export interface SloReport {
  readonly generatedAt: number;
  readonly filter: Dimensions;
  readonly results: readonly SloResult[];
  readonly passed: number;
  readonly failed: number;
  readonly noData: number;
  /** True when nothing failed (no-data SLOs do not fail the report). */
  readonly ok: boolean;
}

/** Evaluation options. */
export interface EvaluateOptions {
  readonly slos?: readonly SloDefinition[];
  readonly profile?: SloProfile;
  readonly filter?: Dimensions;
  /** Minimum samples before an SLO is judged (default 1). */
  readonly minSamples?: number;
  readonly now?: number;
}

/** Evaluate SLOs against the registry. */
export function evaluateSlos(registry: MetricsRegistry, opts: EvaluateOptions = {}): SloReport {
  const filter = opts.filter ?? {};
  const min = opts.minSamples ?? 1;
  const results = (opts.slos ?? defaultSlos(opts.profile)).map((slo): SloResult => {
    let measured: number | undefined;
    let samples = 0;
    if (slo.stat === "success_rate") {
      const r = registry.successRate(filter);
      measured = r?.rate;
      samples = r?.total ?? 0;
    } else {
      const s = registry.summary(slo.span, filter);
      samples = s?.count ?? 0;
      measured = s ? (slo.stat === "max" ? s.max : s.quantiles[slo.stat]) : undefined;
    }
    if (measured === undefined || samples < min) return { slo, status: "no_data", samples };
    const pass = slo.bound === "max" ? measured <= slo.target : measured >= slo.target;
    const margin = slo.bound === "max" ? slo.target - measured : measured - slo.target;
    return { slo, status: pass ? "pass" : "fail", measured, samples, margin };
  });
  const failed = results.filter((r) => r.status === "fail").length;
  const noData = results.filter((r) => r.status === "no_data").length;
  return {
    generatedAt: opts.now ?? Date.now(),
    filter,
    results,
    passed: results.length - failed - noData,
    failed,
    noData,
    ok: failed === 0,
  };
}

const fmt = (v: number, unit: "ms" | "ratio"): string => (unit === "ms" ? `${v.toFixed(1)} ms` : `${(v * 100).toFixed(1)}%`);

/** Render a report as Markdown. */
export function renderReportMarkdown(report: SloReport): string {
  const dims = Object.entries(report.filter).map(([k, v]) => `${k}=${v}`).join(", ");
  const lines = [
    "# Freefall SLO report",
    "",
    `Generated: ${new Date(report.generatedAt).toISOString()}${dims ? ` (${dims})` : ""}`,
    `Result: ${report.ok ? "PASS" : "FAIL"} (${report.passed} passed, ${report.failed} failed, ${report.noData} no data)`,
    "",
    "| SLO | BRD | Target | Measured | Samples | Status |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of report.results) {
    const op = r.slo.bound === "max" ? "<=" : ">=";
    lines.push(
      `| ${r.slo.description} | ${r.slo.brdRef} | ${op} ${fmt(r.slo.target, r.slo.unit)} | ${r.measured === undefined ? "n/a" : fmt(r.measured, r.slo.unit)} | ${r.samples} | ${r.status.toUpperCase()} |`,
    );
  }
  return lines.join("\n") + "\n";
}

/** Render a report as stable JSON. */
export function renderReportJson(report: SloReport): string {
  return JSON.stringify(report, null, 2);
}
