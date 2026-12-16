import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SPAN_NAMES } from "@freefall/protocol";
import type { TelemetrySpan } from "@freefall/protocol";
import {
  ConsoleExporter,
  JsonFileExporter,
  MetricsRegistry,
  OtlpHttpExporter,
  PrometheusExporter,
  TASK_OUTCOME_SPAN,
  Telemetry,
  TelemetryContentError,
  assertContentFree,
  buildOtlpTracesPayload,
  defaultSlos,
  evaluateSlos,
  renderPrometheus,
  renderReportJson,
  renderReportMarkdown,
} from "../src/index.ts";

const span = (name: string, durationMs: number, extra: Partial<TelemetrySpan> = {}): TelemetrySpan => ({
  traceId: "t1",
  spanId: "s1",
  name,
  startedAt: 1_700_000_000_000,
  durationMs,
  durations: {},
  status: "ok",
  attributes: {},
  ...extra,
});

describe("content rejection", () => {
  it("accepts enums, ids, numbers and booleans", () => {
    expect(assertContentFree({ app: "com.apple.mail", actionType: "click", count: 3, cached: true })).toEqual({
      app: "com.apple.mail",
      actionType: "click",
      count: 3,
      cached: true,
    });
  });

  it("rejects unknown keys and free text", () => {
    expect(() => assertContentFree({ windowTitle: "Inbox" })).toThrow(TelemetryContentError);
    expect(() => assertContentFree({ app: "Dear John, please wire the money" })).toThrow(TelemetryContentError);
    expect(() => assertContentFree({ actionType: "typing my password" })).toThrow(TelemetryContentError);
    expect(() => assertContentFree({ count: "3" })).toThrow(TelemetryContentError);
    expect(() => assertContentFree({ __proto__x: 1, constructor: "x" })).toThrow(TelemetryContentError);
  });

  it("drop mode strips offending attributes and never exports them", () => {
    const t = new Telemetry({ onViolation: "drop" });
    t.record(span("guard.check", 5, { attributes: { verdict: "allow", note: "secret screen text" } }));
    expect(t.rejectedCount).toBe(1);
    expect(JSON.stringify(t.registry.snapshot())).not.toContain("secret");
  });

  it("throw mode fails fast; bad names are rejected", () => {
    const t = new Telemetry({ onViolation: "throw" });
    expect(() => t.record(span("guard.check", 5, { attributes: { text: "hello world" } }))).toThrow(TelemetryContentError);
    const d = new Telemetry();
    d.record(span("Some Free Text Name", 5));
    expect(d.rejectedCount).toBe(1);
    expect(d.registry.snapshot()).toHaveLength(0);
  });
});

describe("Telemetry timers", () => {
  it("measures with the monotonic clock, supports children and ignores double end", async () => {
    let now = 0;
    const lines: string[] = [];
    const t = new Telemetry({
      monotonic: () => now,
      clock: { now: () => 1_700_000_000_000 },
      exporters: [new ConsoleExporter((l) => lines.push(l))],
      workspaceId: "w1",
      onViolation: "throw",
    });
    const root = t.startSpan(SPAN_NAMES.voiceToFirstAction, { app: "com.apple.mail" });
    now = 100;
    const kid = root.child(SPAN_NAMES.planner);
    now = 400;
    kid.end("ok", { durations: { ttft: 90 } });
    now = 700;
    const done = root.end();
    expect(done?.durationMs).toBe(700);
    expect(root.end()).toBeUndefined();
    const stop = t.start(SPAN_NAMES.guard);
    now = 725;
    stop("ok");
    expect(t.registry.summary(SPAN_NAMES.planner + "/ttft")?.max).toBe(90);
    expect(t.registry.summary(SPAN_NAMES.guard, { workspaceId: "w1" })?.count).toBe(1);
    await t.flush();
    expect(lines.some((l) => l.startsWith("[span] latency.voice_to_first_action 700.0ms"))).toBe(true);
    expect(lines.some((l) => l.startsWith("[metric]"))).toBe(true);
  });

  it("aggregates per app/provider dimensions", () => {
    const t = new Telemetry();
    t.recordDuration(SPAN_NAMES.planner, 300, { provider: "mock", app: "com.a" });
    t.recordDuration(SPAN_NAMES.planner, 900, { provider: "other", app: "com.b" });
    expect(t.registry.summary(SPAN_NAMES.planner, { provider: "mock" })?.max).toBe(300);
    expect(t.registry.summary(SPAN_NAMES.planner)?.count).toBe(2);
  });
});

describe("SLO evaluation", () => {
  function fill(reg: MetricsRegistry, v2f: number, a2a: number, takeover: number, ok: number, bad: number): void {
    for (let i = 0; i < 200; i++) {
      reg.observe(span(SPAN_NAMES.voiceToFirstAction, v2f + (i % 10)));
      reg.observe(span(SPAN_NAMES.actionToAction, a2a));
      reg.observe(span(SPAN_NAMES.takeoverStop, takeover));
    }
    for (let i = 0; i < ok; i++) reg.observe(span(TASK_OUTCOME_SPAN, 1, { attributes: { outcome: "success" } }));
    for (let i = 0; i < bad; i++) reg.observe(span(TASK_OUTCOME_SPAN, 1, { attributes: { outcome: "failure" } }));
  }

  it("passes when within BRD targets", () => {
    const reg = new MetricsRegistry();
    fill(reg, 600, 200, 30, 90, 10);
    const report = evaluateSlos(reg, { now: 0 });
    expect(report.ok).toBe(true);
    expect(report.passed).toBe(5);
    expect(renderReportMarkdown(report)).toContain("PASS");
    expect(JSON.parse(renderReportJson(report)).results).toHaveLength(5);
  });

  it("fails each breached target and honours profiles", () => {
    const reg = new MetricsRegistry();
    fill(reg, 1500, 400, 80, 75, 25);
    const report = evaluateSlos(reg);
    const failed = report.results.filter((r) => r.status === "fail").map((r) => r.slo.id);
    expect(failed).toEqual(["voice_to_first_action_p50", "action_to_action_p50", "takeover_stop_p99", "task_success_rate"]);
    expect(renderReportMarkdown(report)).toContain("FAIL");
    expect(evaluateSlos(reg, { profile: "beta" }).results.find((r) => r.slo.id === "task_success_rate")?.status).toBe("pass");
  });

  it("reports no_data without failing, and filters by dimension", () => {
    const reg = new MetricsRegistry();
    reg.observe(span(SPAN_NAMES.takeoverStop, 10, { workspaceId: "w1" }));
    const r = evaluateSlos(reg, { filter: { workspaceId: "w2" }, slos: defaultSlos() });
    expect(r.noData).toBe(5);
    expect(r.ok).toBe(true);
    expect(evaluateSlos(reg, { filter: { workspaceId: "w1" } }).passed).toBe(1);
  });
});

describe("exporters", () => {
  const reg = new MetricsRegistry();
  reg.observe(span(SPAN_NAMES.guard, 12, { workspaceId: 'w"1', attributes: { app: "com.a", outcome: "success" }, durations: { model: 8 } }));
  const metrics = reg.snapshot();

  it("renders Prometheus text exposition with escaped labels", () => {
    const text = renderPrometheus(metrics);
    expect(text).toContain("# TYPE freefall_guard_check_ms summary");
    expect(text).toContain('freefall_guard_check_ms{quantile="0.95",workspace="w\\"1",app="com.a"}');
    expect(text).toContain("freefall_guard_check_ms_count");
    expect(text).toContain("freefall_guard_check_ms_outcome_total");
  });

  it("builds OTLP trace payloads with hex ids and nano timestamps", () => {
    const p = buildOtlpTracesPayload([span("guard.check", 12.5, { parentSpanId: "p", attributes: { count: 2, cached: true, ratio: 0.5 } as never })], { serviceName: "gw" });
    const s = p.resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect(s.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(s.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(s.parentSpanId).toMatch(/^[0-9a-f]{16}$/);
    expect(s.startTimeUnixNano).toBe("1700000000000000000");
    expect(s.endTimeUnixNano).toBe("1700000000012500000");
    expect(s.attributes).toContainEqual({ key: "count", value: { intValue: "2" } });
    expect(s.attributes).toContainEqual({ key: "ratio", value: { doubleValue: 0.5 } });
  });

  it("posts OTLP via an injected fetch", async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      return { ok: true, status: 200 };
    }) as unknown as typeof fetch;
    await new OtlpHttpExporter({ endpoint: "http://c:4318/", fetch: fake }).export({ spans: [span("a.b", 1)], metrics, resource: { serviceName: "x" }, timestamp: 1 });
    expect(calls).toEqual(["http://c:4318/v1/traces", "http://c:4318/v1/metrics"]);
    const bad = (async () => ({ ok: false, status: 500 })) as unknown as typeof fetch;
    await expect(new OtlpHttpExporter({ endpoint: "http://c", fetch: bad }).export({ spans: [span("a.b", 1)], metrics: [], resource: { serviceName: "x" }, timestamp: 1 })).rejects.toThrow(/500/);
  });

  it("writes JSON lines and serves Prometheus via flush", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ff-telemetry-"));
    const file = join(dir, "sub", "out.jsonl");
    const prom = new PrometheusExporter();
    const t = new Telemetry({ exporters: [new JsonFileExporter(file), prom], resource: { serviceName: "t" } });
    t.recordDuration(SPAN_NAMES.reconnect, 800);
    await t.flush();
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    expect(JSON.parse(lines[0]!).spans[0].name).toBe(SPAN_NAMES.reconnect);
    expect(prom.render()).toContain("freefall_transport_reconnect_ms_count");
  });
});
