import { MockProvider, type ChatRequest } from "@freefall/providers";
import { describe, expect, it } from "vitest";
import { RoutingPlanner, type SessionHolder } from "../src/harness.ts";
import { runLevel } from "../src/run.ts";
import { renderMarkdown } from "../src/report.ts";
import { Samples } from "../src/stats.ts";

const request = (sessionId: string, text: string): ChatRequest => ({ messages: [{ role: "user", content: text }], labels: { sessionId } }) as ChatRequest;

async function drain(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of stream) void _;
}

describe("Samples", () => {
  it("interpolates percentiles", () => {
    const s = new Samples();
    for (const v of [10, 20, 30, 40, 50]) s.add(v);
    expect(s.percentile(50)).toBe(30);
    expect(s.percentile(95)).toBeCloseTo(48);
    expect(Number.isNaN(new Samples().percentile(50))).toBe(true);
  });
});

describe("RoutingPlanner", () => {
  const holder = (marker: string): SessionHolder => ({ marker, provider: new MockProvider({ script: [{ steps: [{ type: "text", text: "ok" }] }] }), calls: [] });

  it("serves each session from its own provider and flags a prompt that carries another session's marker", async () => {
    const planner = new RoutingPlanner(true);
    const a = holder("LTMK-1-1");
    const b = holder("LTMK-2-1");
    planner.register("sess_a", a);
    planner.register("sess_b", b);
    await drain(planner.stream(request("sess_a", "please do LTMK-1-1")));
    await drain(planner.stream(request("sess_b", "please do LTMK-2-1")));
    expect(planner.violations).toEqual([]);
    expect(planner.ownMarkerSeen).toBe(2);
    expect(a.calls).toHaveLength(1);
    expect(b.calls).toHaveLength(1);
    expect(a.calls[0]?.lastContent).toBeDefined();

    await drain(planner.stream(request("sess_a", "LTMK-1-1 and also LTMK-2-1")));
    expect(planner.violations).toEqual([{ sessionId: "sess_a", expected: "LTMK-1-1", seen: ["LTMK-2-1"] }]);
  });

  it("counts calls for an unknown session instead of answering them", async () => {
    const planner = new RoutingPlanner(false);
    await drain(planner.stream(request("sess_x", "hello")));
    expect(planner.orphanCalls).toBe(1);
  });
});

describe("runLevel", () => {
  it("runs concurrent sessions through the real gateway with correct outcomes and no leakage", async () => {
    const result = await runLevel({
      clients: 4,
      durationS: 3,
      ttftMs: 20,
      interTokenMs: 2,
      voiceRatio: 0.5,
      dropRatio: 0.5,
      bargeRatio: 0.3,
      scanPrompts: true,
      scanMessages: true,
      storage: "memory",
      seed: 7,
      taskTimeoutMs: 15_000,
    });
    expect(result.tasks.total).toBeGreaterThanOrEqual(4);
    expect(result.failures).toEqual([]);
    expect(result.leaks).toMatchObject({ violationsInPrompts: 0, clientLeaks: 0, orphanPlannerCalls: 0 });
    expect(result.leaks.ownMarkerInPrompts).toBeGreaterThan(0);
    expect(result.leaks.ownMarkerMessages).toBeGreaterThan(0);
    expect(result.liveSessionsAfterDrain).toBe(0);
    expect(result.latency.actionToNext.n).toBeGreaterThan(0);
    expect(result.latency.actionToNextOverhead.p50).toBeLessThan(result.latency.actionToNext.p50);
    expect(renderMarkdown([result])).toContain("## 4 concurrent clients");
  }, 60_000);
});
