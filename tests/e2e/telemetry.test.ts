/**
 * Every span the agent runtime emits must pass the telemetry attribute allowlist (NFR-12). Attributes that are
 * not allowlisted are dropped and the gateway logs `telemetry.rejected` once per span: found by the load test,
 * where it flooded the log with thousands of warnings a minute and left planner, guard and action spans
 * without their token counts, stop reasons and flags.
 */
import { taskById } from "@freefall/eval";
import type { LogFields, Logger } from "@freefall/gateway";
import { openTaskSession, startLocalGateway } from "@freefall/sim-client";
import { describe, expect, it } from "vitest";

class CapturingLogger implements Logger {
  readonly warnings: { event: string; fields: LogFields | undefined }[] = [];
  debug(): void {}
  info(): void {}
  warn(event: string, fields?: LogFields): void {
    this.warnings.push({ event, fields });
  }
  error(event: string, fields?: LogFields): void {
    this.warnings.push({ event, fields });
  }
  child(): Logger {
    return this;
  }
}

describe("telemetry attributes", () => {
  it("a full task through the gateway produces no rejected telemetry attributes", async () => {
    const logger = new CapturingLogger();
    const local = await startLocalGateway({ overrides: { logger } });
    try {
      const task = taskById("office-01")!;
      const s = await openTaskSession(local, task, { client: { countdownScale: 0.02 } });
      await s.instruct();
      await s.finished(10_000);
      // Barge-in produces the barge-in span, whose outcome values were once rejected too.
      await s.client.stop();
      expect(logger.warnings.filter((w) => w.event === "telemetry.rejected")).toEqual([]);
    } finally {
      await local.stop();
    }
  });
});
