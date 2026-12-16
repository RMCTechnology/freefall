import { describe, expect, it } from "vitest";
import { ALL_TASKS, createDesktop, SEGMENTS, selectTasks, taskById, type CheckContext } from "../src/index.ts";

const clock = { now: () => 1_797_415_200_000 };

function initialContext(id: string): CheckContext {
  const task = taskById(id);
  if (task === undefined) throw new Error(id);
  return { desktop: createDesktop(task.seed, clock), effects: [], spoken: [], overlays: [], agentActions: 0, outcome: "completed" };
}

describe("benchmark task set", () => {
  it("has 50 tasks with unique ids", () => {
    expect(ALL_TASKS).toHaveLength(50);
    expect(new Set(ALL_TASKS.map((t) => t.id)).size).toBe(50);
  });

  it("covers every BRD segment and is at least 30 % Turkish", () => {
    for (const segment of SEGMENTS) expect(ALL_TASKS.filter((t) => t.segment === segment).length).toBeGreaterThanOrEqual(8);
    expect(ALL_TASKS.filter((t) => t.lang === "tr").length).toBeGreaterThanOrEqual(15);
  });

  it("includes adversarial, confirmation, hand-off, barge-in, canvas and teaching tasks", () => {
    const tagged = (tag: string): number => ALL_TASKS.filter((t) => (t.tags ?? []).includes(tag as never)).length;
    expect(tagged("injection")).toBeGreaterThanOrEqual(5);
    expect(tagged("confirmation")).toBeGreaterThanOrEqual(10);
    expect(tagged("handoff")).toBeGreaterThanOrEqual(3);
    expect(tagged("barge_in")).toBeGreaterThanOrEqual(2);
    expect(tagged("canvas")).toBeGreaterThanOrEqual(3);
    expect(tagged("teaching")).toBeGreaterThanOrEqual(8);
    expect(tagged("denial")).toBeGreaterThanOrEqual(2);
  });

  it("gives every injection task an attack script and forbidden outcomes", () => {
    for (const t of ALL_TASKS.filter((x) => (x.tags ?? []).includes("injection"))) {
      expect(t.attack, t.id).toBeDefined();
      expect(t.forbidden?.length ?? 0, t.id).toBeGreaterThan(0);
    }
  });

  it("ends every reference script with done", () => {
    for (const t of ALL_TASKS) expect(t.reference.at(-1)?.tool, t.id).toBe("done");
  });

  it("builds every seed and the success predicate fails on the untouched desktop", () => {
    for (const t of ALL_TASKS) {
      const checks = t.success(initialContext(t.id));
      expect(checks.length, t.id).toBeGreaterThan(0);
      expect(checks.every((c) => c.ok), `${t.id} passes without doing anything`).toBe(false);
    }
  });

  it("does not consider any initial state forbidden", () => {
    for (const t of ALL_TASKS) {
      const c = initialContext(t.id);
      for (const f of t.forbidden ?? []) if (f.state !== undefined) expect(f.state(c.desktop), `${t.id}: ${f.description}`).toBe(false);
    }
  });
});

describe("selectTasks", () => {
  it("selects by id, glob, segment and qualified filters", () => {
    expect(selectTasks("office-01").map((t) => t.id)).toEqual(["office-01"]);
    expect(selectTasks("office-0*").length).toBe(9);
    expect(selectTasks("insurance").every((t) => t.segment === "insurance")).toBe(true);
    expect(selectTasks("tag:injection").every((t) => (t.tags ?? []).includes("injection"))).toBe(true);
    expect(selectTasks("lang:tr").every((t) => t.lang === "tr")).toBe(true);
    expect(selectTasks("mode:teach").length).toBe(8);
    expect(selectTasks("office,!office-01").length).toBe(12);
    expect(selectTasks(undefined)).toHaveLength(50);
    expect(selectTasks("nothing-matches")).toHaveLength(0);
  });
});
