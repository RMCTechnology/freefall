import { SETTLE_QUIET_MS, SETTLE_TIMEOUT_MS } from "@freefall/protocol";
import { describe, expect, it } from "vitest";
import { SettleDetector } from "../src/content/settle.ts";
import { FakeClock } from "./helpers/clock.ts";

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("SettleDetector", () => {
  it("settles after the quiet period with no activity", async () => {
    const clock = new FakeClock();
    const detector = new SettleDetector(clock);
    let outcome: unknown;
    void detector.waitForSettle({ since: clock.now() }).then((o) => (outcome = o));
    clock.advance(SETTLE_QUIET_MS - 1);
    await flush();
    expect(outcome).toBeUndefined();
    clock.advance(1);
    await flush();
    expect(outcome).toEqual({ settled: true, signal: "dom", settledAt: 1_000 + SETTLE_QUIET_MS, durationMs: SETTLE_QUIET_MS });
    expect(clock.pending).toBe(0);
  });

  it("restarts the quiet period on every mutation", async () => {
    const clock = new FakeClock();
    const detector = new SettleDetector(clock);
    let settledAt = 0;
    const start = clock.now();
    void detector.waitForSettle({ since: start }).then((o) => (settledAt = o.settledAt));
    for (let i = 0; i < 5; i++) {
      clock.advance(100);
      detector.noteMutation();
    }
    clock.advance(SETTLE_QUIET_MS);
    await flush();
    expect(settledAt).toBe(start + 500 + SETTLE_QUIET_MS);
  });

  it("waits for in-flight requests and document load", async () => {
    const clock = new FakeClock();
    const detector = new SettleDetector(clock);
    detector.setDocumentReady(false);
    detector.noteNetwork(2);
    let done = false;
    void detector.waitForSettle().then(() => (done = true));
    clock.advance(1_000);
    await flush();
    expect(done).toBe(false);
    detector.noteNetwork(0);
    clock.advance(SETTLE_QUIET_MS);
    await flush();
    expect(done).toBe(false);
    detector.setDocumentReady(true);
    clock.advance(SETTLE_QUIET_MS);
    await flush();
    expect(done).toBe(true);
  });

  it("reports a timeout when the page never settles", async () => {
    const clock = new FakeClock();
    const detector = new SettleDetector(clock);
    detector.noteNetwork(1);
    let outcome: { settled: boolean; signal: string; durationMs: number } | undefined;
    void detector.waitForSettle().then((o) => (outcome = o));
    clock.advance(SETTLE_TIMEOUT_MS);
    await flush();
    expect(outcome).toMatchObject({ settled: false, signal: "timeout", durationMs: SETTLE_TIMEOUT_MS });
  });

  it("treats resource completions as activity and supports aborting", async () => {
    const clock = new FakeClock();
    const detector = new SettleDetector(clock);
    clock.advance(500);
    detector.noteResource();
    expect(detector.isSettled()).toBe(false);
    clock.advance(SETTLE_QUIET_MS);
    expect(detector.isSettled()).toBe(true);

    detector.noteMutation();
    const controller = new AbortController();
    const wait = detector.waitForSettle({ signal: controller.signal });
    controller.abort(new Error("cancelled"));
    await expect(wait).rejects.toThrow("cancelled");
    expect(clock.pending).toBe(0);
  });
});
