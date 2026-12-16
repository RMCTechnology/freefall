import { describe, expect, it } from "vitest";
import { SETTLE_QUIET_MS, SETTLE_TIMEOUT_MS } from "@freefall/protocol";
import { SettleDetector } from "../src/index.ts";

const T0 = 1_000_000;

describe("SettleDetector", () => {
  it("settles after the quiet window following the last AX change", () => {
    const d = new SettleDetector();
    expect(d.phase).toBe("idle");
    d.start(T0, { actionId: "a1" });
    expect(d.observe({ type: "ax.change", at: T0 + 20 })).toBeUndefined();
    expect(d.observe({ type: "ax.change", at: T0 + 60 })).toBeUndefined();
    expect(d.nextDeadline()).toBe(T0 + 60 + SETTLE_QUIET_MS);
    expect(d.poll(T0 + 100)).toBeUndefined();
    const out = d.poll(T0 + 200);
    expect(out).toEqual({ phase: "settled", signal: "ax", settledAt: T0 + 60 + SETTLE_QUIET_MS, durationMs: 60 + SETTLE_QUIET_MS, changeCount: 2, actionId: "a1" });
    expect(d.phase).toBe("settled");
    expect(d.observe({ type: "ax.change", at: T0 + 300 })).toBeUndefined();
  });

  it("settles on a later event if the quiet window already elapsed before it", () => {
    const d = new SettleDetector({ quietMs: 100 });
    d.start(T0);
    d.observe({ type: "ax.change", at: T0 + 10 });
    const out = d.observe({ type: "ax.change", at: T0 + 500 });
    expect(out).toMatchObject({ phase: "settled", settledAt: T0 + 110, changeCount: 1 });
  });

  it("ignores frame noise below the threshold and reports the frame signal", () => {
    const d = new SettleDetector({ quietMs: 100, defaultSignal: "frames" });
    d.start(T0);
    d.observe({ type: "frame", at: T0 + 50, changeRatio: 0.4 });
    d.observe({ type: "frame", at: T0 + 100, changeRatio: 0.002 }); // caret blink
    const out = d.poll(T0 + 150);
    expect(out).toMatchObject({ phase: "settled", signal: "frames", settledAt: T0 + 150, changeCount: 1 });
  });

  it("waits for network idle and busy indicators", () => {
    const d = new SettleDetector({ quietMs: 100 });
    d.start(T0);
    d.observe({ type: "network", at: T0 + 10, inflight: 2 });
    d.observe({ type: "busy", at: T0 + 20, busy: true, source: "e88" });
    expect(d.poll(T0 + 500)).toBeUndefined();
    expect(d.nextDeadline()).toBe(T0 + SETTLE_TIMEOUT_MS);
    d.observe({ type: "network", at: T0 + 600, inflight: 0 });
    expect(d.poll(T0 + 800)).toBeUndefined(); // still busy
    d.observe({ type: "busy", at: T0 + 900, busy: false, source: "e88" });
    expect(d.nextDeadline()).toBe(T0 + 1000);
    const out = d.poll(T0 + 1000);
    expect(out).toMatchObject({ phase: "settled", signal: "dom", settledAt: T0 + 1000 });
  });

  it("times out at the max wait while the screen keeps changing", () => {
    const d = new SettleDetector({ quietMs: 100, maxWaitMs: 1000 });
    d.start(T0);
    let out;
    for (let t = 50; t <= 1200 && out === undefined; t += 50) out = d.observe({ type: "dom.mutation", at: T0 + t });
    expect(out).toEqual({ phase: "timeout", signal: "timeout", settledAt: T0 + 1000, durationMs: 1000, changeCount: 19, actionId: undefined });
    expect(d.phase).toBe("timeout");
  });

  it("honours a minimum wait and reports the default signal when nothing changed", () => {
    const d = new SettleDetector({ quietMs: 50, minWaitMs: 200 });
    d.start(T0);
    expect(d.poll(T0 + 100)).toBeUndefined();
    expect(d.poll(T0 + 200)).toMatchObject({ phase: "settled", signal: "ax", durationMs: 200, changeCount: 0 });
  });

  it("can be cancelled and restarted", () => {
    const d = new SettleDetector();
    d.start(T0);
    d.cancel();
    expect(d.phase).toBe("idle");
    expect(d.poll(T0 + 10_000)).toBeUndefined();
    expect(d.nextDeadline()).toBeUndefined();
    d.start(T0 + 10_000);
    expect(d.observe({ type: "ax.change", at: T0 + 5 })).toBeUndefined(); // before start: ignored
    expect(d.poll(T0 + 10_000 + SETTLE_QUIET_MS)).toMatchObject({ phase: "settled", changeCount: 0 });
  });

  it("validates configuration", () => {
    expect(() => new SettleDetector({ maxWaitMs: 0 })).toThrow(RangeError);
  });
});
