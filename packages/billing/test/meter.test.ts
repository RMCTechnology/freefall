import { describe, expect, it } from "vitest";
import { billedMinutesFor, billingPeriod, SessionMeter, splitByPeriod } from "../src/index.ts";
import type { MeterEvent } from "../src/index.ts";

const T0 = Date.UTC(2027, 0, 10, 9, 0, 0);
const s = (n: number) => T0 + n * 1000;

function run(events: MeterEvent[]): number {
  const m = new SessionMeter();
  let ms = 0;
  for (const e of events) for (const seg of m.apply(e)) ms += seg.endMs - seg.startMs;
  return ms;
}

describe("SessionMeter", () => {
  it("bills listening time until stop", () => {
    expect(run([{ type: "start", at: s(0) }, { type: "stop", at: s(90) }])).toBe(90_000);
  });

  it("does not bill idle, awaiting confirmation or paused time", () => {
    const ms = run([
      { type: "start", at: s(0) },
      { type: "state", at: s(10), state: "idle" },
      { type: "state", at: s(40), state: "acting" },
      { type: "state", at: s(50), state: "awaiting_confirmation" },
      { type: "state", at: s(80), state: "acting" },
      { type: "pause", at: s(90) },
      { type: "resume", at: s(150) },
      { type: "stop", at: s(160) },
    ]);
    // 0-10, 40-50, 80-90, 150-160
    expect(ms).toBe(40_000);
  });

  it("does not bill takeover time even if agent state stays billable", () => {
    const ms = run([
      { type: "start", at: s(0) },
      { type: "takeover", at: s(20) },
      { type: "state", at: s(30), state: "acting" },
      { type: "takeover_end", at: s(60) },
      { type: "stop", at: s(70) },
    ]);
    expect(ms).toBe(30_000);
  });

  it("does not bill disconnected time and ignores overlapping flags", () => {
    const ms = run([
      { type: "start", at: s(0) },
      { type: "disconnect", at: s(10) },
      { type: "pause", at: s(15) },
      { type: "reconnect", at: s(20) }, // still paused
      { type: "resume", at: s(40) },
      { type: "stop", at: s(50) },
    ]);
    expect(ms).toBe(20_000);
  });

  it("clamps out-of-order timestamps and ignores events after stop or before start", () => {
    const m = new SessionMeter();
    expect(m.apply({ type: "pause", at: s(0) })).toEqual([]);
    m.apply({ type: "start", at: s(10) });
    const seg = m.apply({ type: "stop", at: s(5) });
    expect(seg).toEqual([]);
    expect(m.apply({ type: "start", at: s(100) })).toEqual([]);
    expect(m.isStopped).toBe(true);
  });

  it("flush persists accrued time without changing state", () => {
    const m = new SessionMeter();
    m.apply({ type: "start", at: s(0) });
    expect(m.flush(s(30))).toEqual([{ startMs: s(0), endMs: s(30) }]);
    expect(m.flush(s(30))).toEqual([]);
    expect(m.apply({ type: "stop", at: s(45) })).toEqual([{ startMs: s(30), endMs: s(45) }]);
    expect(m.closedActiveMs).toBe(45_000);
  });
});

describe("rounding", () => {
  it("rounds up per session, with a free sub-second floor", () => {
    expect(billedMinutesFor(0)).toBe(0);
    expect(billedMinutesFor(999)).toBe(0);
    expect(billedMinutesFor(1000)).toBe(1);
    expect(billedMinutesFor(60_000)).toBe(1);
    expect(billedMinutesFor(60_001)).toBe(2);
  });
});

describe("billing periods", () => {
  it("computes monthly UTC periods with an anchor day", () => {
    expect(billingPeriod(Date.UTC(2027, 0, 31, 23, 59))).toEqual({ start: Date.UTC(2027, 0, 1), end: Date.UTC(2027, 1, 1) });
    expect(billingPeriod(Date.UTC(2027, 0, 10), 15)).toEqual({ start: Date.UTC(2026, 11, 15), end: Date.UTC(2027, 0, 15) });
  });

  it("splits a span at the rollover", () => {
    const parts = splitByPeriod(Date.UTC(2027, 0, 31, 23, 59), Date.UTC(2027, 1, 1, 0, 1));
    expect(parts.map((p) => p.endMs - p.startMs)).toEqual([60_000, 60_000]);
    expect(parts[1]?.period.start).toBe(Date.UTC(2027, 1, 1));
  });
});
