import { describe, expect, it } from "vitest";
import { LONG_REQUEST_MS, NetworkTracker } from "../src/background/network.ts";
import { FakeClock } from "./helpers/clock.ts";

describe("NetworkTracker", () => {
  it("reports idle/busy transitions only", () => {
    const clock = new FakeClock();
    const events: Array<[number, number]> = [];
    const tracker = new NetworkTracker((tab, n) => events.push([tab, n]), clock);
    tracker.started(1, "a");
    tracker.started(1, "b");
    tracker.finished(1, "a");
    tracker.finished(1, "b");
    tracker.finished(1, "unknown");
    tracker.started(-1, "ignored");
    expect(events).toEqual([
      [1, 1],
      [1, 0],
    ]);
  });

  it("stops counting long-lived requests", () => {
    const clock = new FakeClock();
    const events: Array<[number, number]> = [];
    const tracker = new NetworkTracker((tab, n) => events.push([tab, n]), clock);
    tracker.started(3, "poll");
    clock.advance(LONG_REQUEST_MS);
    expect(events).toEqual([
      [3, 1],
      [3, 0],
    ]);
    expect(tracker.inflight(3)).toBe(0);
    tracker.reset(3);
    expect(clock.pending).toBe(0);
  });
});
