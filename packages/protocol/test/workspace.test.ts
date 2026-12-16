import { describe, expect, it } from "vitest";
import {
  AuditRecord,
  ModelConfig,
  PLAN_INCLUDED_MINUTES,
  Policy,
  TelemetrySpan,
  UsageSummary,
  Workspace,
  buildPath,
  ROUTES,
  PolicyUpdate,
  AuditQuery,
  LATENCY_BUDGET_MS,
  VOICE_TO_FIRST_ACTION_P50_MS,
} from "../src/index.ts";
import { FIXTURE_NOW, fixturePolicy, fixtureWorkspace } from "../src/fixtures.ts";

describe("workspace contracts", () => {
  it("parses the fixture workspace and policy", () => {
    expect(Workspace.parse(fixtureWorkspace()).region).toBe("uk");
    expect(Policy.parse(fixturePolicy()).confirmation.overrides[0]?.mode).toBe("explicit");
  });

  it("fills policy defaults from a minimal policy", () => {
    const p = Policy.parse({ workspaceId: "ws", updatedAt: FIXTURE_NOW });
    expect(p).toMatchObject({
      appAllowlist: [],
      appBlocklist: [],
      allowScripts: true,
      allowFrameStreaming: true,
      confirmation: { defaultMode: "countdown", defaultSeconds: 3, overrides: [] },
      retention: { historyDays: 30, auditDays: 365 },
    });
  });

  it("never stores secrets in model config, only env var names", () => {
    const bad = { planner: { provider: "x", model: "y", apiKeyEnv: "sk-live-123" }, guard: { provider: "x", model: "y" }, voice: { provider: "x", model: "y" } };
    expect(ModelConfig.safeParse(bad).success).toBe(false);
    expect(ModelConfig.safeParse({ ...bad, planner: { provider: "x", model: "y", apiKeyEnv: "PLANNER_API_KEY" } }).success).toBe(true);
  });

  it("validates usage, audit and telemetry records", () => {
    expect(
      UsageSummary.parse({ workspaceId: "ws", plan: "pro", periodStart: 0, periodEnd: 1, activeMinutes: 1200, includedMinutes: PLAN_INCLUDED_MINUTES.pro, percentUsed: 50, warningsSent: [50], exhausted: false }).warningsSent,
    ).toEqual([50]);
    expect(UsageSummary.safeParse({ workspaceId: "ws", plan: "pro", periodStart: 0, periodEnd: 1, activeMinutes: 1, includedMinutes: 1, percentUsed: 1, warningsSent: [75], exhausted: false }).success).toBe(false);
    expect(AuditRecord.parse({ id: "au1", workspaceId: "ws", at: 1, kind: "guard.veto", actor: "agent", summary: "veto: credential" }).metadata).toEqual({});
    expect(TelemetrySpan.parse({ traceId: "t", spanId: "s", name: "latency.voice_to_first_action", startedAt: 1, durationMs: 640, status: "ok", durations: { stt: 150 } }).attributes).toEqual({});
  });

  it("keeps the latency budget within NFR-01", () => {
    const sum = Object.values(LATENCY_BUDGET_MS).reduce((a, b) => a + b, 0);
    expect(sum).toBeLessThanOrEqual(VOICE_TO_FIRST_ACTION_P50_MS);
  });
});

describe("http contracts", () => {
  it("builds paths with encoded params", () => {
    expect(buildPath(ROUTES.seat, { workspaceId: "ws 1", seatId: "s/2" })).toBe("/v1/workspaces/ws%201/seats/s%2F2");
    expect(() => buildPath(ROUTES.seat, { workspaceId: "ws" })).toThrow(/seatId/);
  });
  it("parses policy updates and audit queries", () => {
    expect(PolicyUpdate.parse({}).allowScripts).toBe(true);
    expect(AuditQuery.parse({ from: "10", limit: "50" })).toMatchObject({ from: 10, limit: 50 });
  });
});
