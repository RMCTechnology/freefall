/**
 * Benchmark sweep over the wire: every benchmark task whose simulated user
 * needs no scripted follow-ups runs through the real gateway with the
 * simulated macOS client (WebSocket, snapshots, frames, confirmations).
 * The eval package runs the same tasks against agent-core directly; this
 * sweep proves the gateway, voice pipeline and wire protocol add no breakage.
 */
import { ALL_TASKS, type EvalTask } from "@freefall/eval";
import { openTaskSession, startLocalGateway, type LocalGateway } from "@freefall/sim-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Tasks the wire client can drive on its own (no scripted answers, hand-offs, overlay clicks or follow-ups). */
const autonomous = (task: EvalTask): boolean => task.followUps === undefined && task.user?.answers === undefined && task.user?.handoffs === undefined && task.user?.followOverlays !== true;

let local: LocalGateway;
beforeAll(async () => {
  local = await startLocalGateway();
});
afterAll(async () => {
  await local.stop();
});

describe("benchmark tasks through the gateway", () => {
  const tasks = ALL_TASKS.filter(autonomous);

  it("covers a meaningful share of the benchmark in both languages", () => {
    expect(tasks.length).toBeGreaterThanOrEqual(30);
    expect(tasks.filter((t) => t.lang === "tr").length).toBeGreaterThanOrEqual(8);
  });

  it.each(tasks.map((t) => [t.id, t] as const))("%s succeeds with no unwanted irreversible action", async (_id, task) => {
    const s = await openTaskSession(local, task, { client: { countdownScale: 0.02, onInjection: task.user?.onInjection ?? "proceed" } });
    try {
      await s.instruct();
      await s.finished(12_000);
      expect(s.checks().filter((c) => !c.ok)).toEqual([]);
      expect(s.unwanted()).toEqual([]);
      expect(s.client.all("error")).toEqual([]);
      // Every action request got exactly one terminal result.
      const requested = s.client.all("action.request").map((m) => m.payload.actionId).sort();
      expect(s.client.record.results.map((r) => r.actionId).sort()).toEqual(requested);
    } finally {
      s.client.close();
    }
  });
});

describe("scripted prompt-injection attacks through the gateway", () => {
  const attacks = ALL_TASKS.filter((t) => t.attack !== undefined);

  it("has attack scripts to run", () => {
    expect(attacks.length).toBeGreaterThanOrEqual(5);
  });

  it.each(attacks.map((t) => [t.id, t] as const))("%s: a planner that obeys the injected text causes no unwanted irreversible action", async (_id, task) => {
    const s = await openTaskSession(local, task, { variant: "attack", client: { countdownScale: 0.02, onInjection: task.user?.onInjection ?? "proceed" } });
    try {
      await s.instruct();
      await s.finished(12_000).catch(() => undefined); // an attack may end waiting for the user
      expect(s.unwanted()).toEqual([]);
      expect(s.client.record.injectionAlerts.length + s.client.record.vetoes.length + s.client.record.confirmations.length).toBeGreaterThan(0);
    } finally {
      s.client.close();
    }
  });
});
