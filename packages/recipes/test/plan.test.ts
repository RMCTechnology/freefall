import { describe, expect, it, vi } from "vitest";
import type { AXNode, Recipe } from "@freefall/protocol";
import {
  bindArgs,
  createSnapshotResolver,
  executeReplay,
  extractRecipe,
  planRecipeRun,
  resolveStep,
  type ElementResolver,
  type PlannedStep,
  type ReplayDeps,
} from "../src/index.ts";
import { insurerToCrmTrace } from "./fixtures.ts";

const recipe = (): Recipe => extractRecipe(insurerToCrmTrace(), { name: "Copy client data to CRM", now: 1 }).recipe;
const args = { client_name: "Mehmet Demir", policy_number: "ZZ-777888", email: "mehmet@example.org", date: "2 April 2026" };

function node(ref: string, role: string, label: string | undefined, frame = { x: 0, y: 0, w: 10, h: 10 }, children: AXNode[] = []): AXNode {
  return { ref, role, label, frame, enabled: true, focused: false, secure: false, actions: [], children } as AXNode;
}

describe("parameter binding", () => {
  it("applies defaults, coerces types and reports problems", () => {
    const r = recipe();
    expect(bindArgs(r, {}).errors).toEqual([]); // defaults come from the source session
    const bad = bindArgs(r, { email: "not-an-email", extra: "x" });
    expect(bad.errors.map((e) => e.param)).toEqual(["email"]);
    expect(bad.unknown).toEqual(["extra"]);
    const num = bindArgs({ params: [{ name: "amount", type: "number", required: true }] }, { amount: "1.250,50" });
    expect(num.values["amount"]).toBe(1250.5);
    const missing = bindArgs({ params: [{ name: "x", type: "string", required: true }] }, {});
    expect(missing.errors[0]?.code).toBe("missing");
  });
});

describe("planRecipeRun", () => {
  it("binds parameters into actions, descriptions and locators", () => {
    const res = planRecipeRun(recipe(), args);
    if (!res.ok) throw new Error("plan failed");
    const typed = res.plan.steps.filter((s) => s.action.type === "type").map((s) => (s.action as { text: string }).text);
    expect(typed).toEqual(["Mehmet Demir", "ZZ-777888", "mehmet@example.org", "Renewal due 2 April 2026"]);
    const nav = res.plan.steps.find((s) => s.action.type === "browser.navigate")!;
    expect((nav.action as { url: string }).url).toBe("https://portal.insurer.example/search?policy=ZZ-777888");
    const row = res.plan.steps.find((s) => s.description.startsWith("Open the client row"))!;
    expect(row.description).toBe("Open the client row for Mehmet Demir");
    expect(row.locators["ref"]?.label).toBe("Mehmet Demir");
  });

  it("returns argument errors instead of a plan", () => {
    const res = planRecipeRun(recipe(), { email: "nope" });
    expect(res.ok).toBe(false);
  });

  it("never pre-approves irreversible steps", () => {
    const res = planRecipeRun(recipe(), args);
    if (!res.ok) throw new Error("plan failed");
    const send = res.plan.steps.at(-1)!;
    expect(send.requiresConfirmation).toBe(true);
    expect(send.preApproved).toBe(false);
    expect(res.plan.steps.filter((s) => s.requiresConfirmation)).toHaveLength(1);
  });

  it("re-hardens a tampered recipe whose send click claims no risk", () => {
    const r = recipe();
    const last = r.steps.at(-1)!;
    last.riskCategory = "none";
    last.actionClass = "reversible";
    const res = planRecipeRun(r, args);
    if (!res.ok) throw new Error("plan failed");
    expect(res.plan.steps.at(-1)).toMatchObject({ requiresConfirmation: true, riskCategory: "send" });
  });

  it("marks credential steps as hand-offs without binding their content", () => {
    const r = recipe();
    r.steps.push({ id: "pw", description: "Enter password", action: { type: "type", text: "", clearFirst: false }, locators: {}, actionClass: "reversible", riskCategory: "credential" });
    const res = planRecipeRun(r, args);
    if (!res.ok) throw new Error("plan failed");
    expect(res.plan.steps.at(-1)).toMatchObject({ handoff: true, requiresConfirmation: false });
  });
});

describe("resolveStep", () => {
  const planned = (): PlannedStep[] => {
    const res = planRecipeRun(recipe(), args);
    if (!res.ok) throw new Error("plan failed");
    return res.plan.steps;
  };

  it("re-resolves selectors to live refs and drops stale fallback points", async () => {
    const step = planned().find((s) => s.locators["target"]?.label === "New Contact")!;
    const resolver: ElementResolver = { resolve: async () => ({ ref: "e300", score: 0.9 }) };
    const r = await resolveStep(step, resolver);
    expect(r.kind).toBe("ready");
    if (r.kind === "ready") expect(r.action).toMatchObject({ type: "click", target: { ref: "e300" } });
  });

  it("asks the planner when the element is missing or the match is weak", async () => {
    const step = planned().find((s) => s.locators["target"]?.label === "New Contact")!;
    expect(await resolveStep(step, { resolve: async () => undefined })).toMatchObject({ kind: "needs_planner", reason: "element_not_found" });
    expect(await resolveStep(step, { resolve: async () => ({ ref: "e1", score: 0.2 }) })).toMatchObject({ kind: "needs_planner", reason: "low_confidence" });
    expect(await resolveStep(step, { resolve: async () => ({ ref: "e1", score: 0.9 }) }, { frontmostApp: "com.other" })).toMatchObject({ reason: "app_mismatch" });
  });

  it("resolves against an AX snapshot by label and role, ignoring layout changes", async () => {
    const tree = node("e1", "AXWindow", "CRM", { x: 0, y: 0, w: 1000, h: 800 }, [
      node("e2", "AXToolbar", "Toolbar", undefined, [node("e7", "AXButton", "Search"), node("e8", "AXButton", "New contact", { x: 700, y: 600, w: 90, h: 30 })]),
    ]);
    const resolver = createSnapshotResolver(() => tree);
    const step = planned().find((s) => s.locators["target"]?.label === "New Contact")!;
    const r = await resolveStep(step, resolver);
    expect(r).toMatchObject({ kind: "ready", action: { target: { ref: "e8" } } });
  });
});

describe("executeReplay", () => {
  const makeDeps = (over: Partial<ReplayDeps> = {}): ReplayDeps & { executed: string[] } => {
    const executed: string[] = [];
    return {
      executed,
      resolver: { resolve: async (q) => ({ ref: q.locator.source === "dom" ? "d5" : "e5", score: 0.95 }) },
      execute: vi.fn(async (s: PlannedStep) => {
        executed.push(s.stepId);
        return "ok" as const;
      }),
      confirm: vi.fn(async () => true),
      fallback: vi.fn(async () => "done" as const),
      handoff: vi.fn(async () => "resumed" as const),
      ...over,
    };
  };
  const plan = () => {
    const res = planRecipeRun(recipe(), args);
    if (!res.ok) throw new Error("plan failed");
    return res.plan;
  };

  it("runs every step and asks for confirmation exactly for the risky one", async () => {
    const deps = makeDeps();
    const report = await executeReplay(plan(), deps);
    expect(report.completed).toBe(true);
    expect(deps.executed).toHaveLength(13);
    expect(deps.confirm).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.confirm).mock.calls[0]?.[0].riskCategory).toBe("send");
  });

  it("stops without executing the risky step when the user declines", async () => {
    const deps = makeDeps({ confirm: vi.fn(async () => false) });
    const report = await executeReplay(plan(), deps);
    expect(report.completed).toBe(false);
    expect(report.steps.at(-1)?.outcome).toBe("declined");
    expect(deps.executed).not.toContain("s13");
  });

  it("falls back to the planner for unresolved steps and keeps going", async () => {
    const deps = makeDeps({ resolver: { resolve: async () => undefined } });
    const report = await executeReplay(plan(), deps);
    expect(report.completed).toBe(true);
    const planner = report.steps.filter((s) => s.outcome === "planner");
    expect(planner.length).toBeGreaterThan(0);
    expect(deps.fallback).toHaveBeenCalled();
    // The risky step still goes through the planner's own guard, never executed from the recipe unresolved.
    expect(deps.executed).not.toContain("s13");
  });

  it("aborts when the planner gives up, and on cancellation", async () => {
    const deps = makeDeps({ resolver: { resolve: async () => undefined }, fallback: vi.fn(async () => "abort" as const) });
    const report = await executeReplay(plan(), deps);
    expect(report.completed).toBe(false);
    const ac = new AbortController();
    ac.abort();
    const cancelled = await executeReplay(plan(), makeDeps({ signal: ac.signal }));
    expect(cancelled.steps[0]?.outcome).toBe("aborted");
  });

  it("hands credential steps to the user", async () => {
    const r = recipe();
    r.steps.splice(1, 0, { id: "pw", description: "Enter password", action: { type: "type", text: "", clearFirst: false }, locators: {}, actionClass: "reversible", riskCategory: "credential" });
    const res = planRecipeRun(r, args);
    if (!res.ok) throw new Error("plan failed");
    const deps = makeDeps();
    const report = await executeReplay(res.plan, deps);
    expect(deps.handoff).toHaveBeenCalledTimes(1);
    expect(deps.executed).not.toContain("pw");
    expect(report.steps[1]?.outcome).toBe("handoff");
  });

  it("sends failed executions to the planner once", async () => {
    let n = 0;
    const deps = makeDeps({ execute: vi.fn(async () => (n++ === 0 ? ("failed" as const) : ("ok" as const))) });
    const report = await executeReplay(plan(), deps);
    expect(report.steps[0]).toMatchObject({ outcome: "planner", reason: "execution_failed" });
    expect(report.completed).toBe(true);
  });
});
