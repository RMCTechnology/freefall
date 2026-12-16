import { DomChange } from "@freefall/protocol";
import { fixtureDomSnapshot } from "@freefall/protocol/fixtures";
import type { DomNode } from "@freefall/protocol";
import { describe, expect, it } from "vitest";
import { DomDiffError, applyDomChanges, countNodes, diffDomTrees, longestIncreasingRun } from "../src/content/diff.ts";

const rect = { x: 0, y: 0, w: 10, h: 10 };
const n = (ref: string, children: DomNode[] = [], extra: Partial<DomNode> = {}): DomNode => ({ ref, tag: "div", rect, children, ...extra });

function roundTrip(prev: DomNode, next: DomNode): DomChange[] {
  const changes = diffDomTrees(prev, next);
  expect(changes).toBeDefined();
  for (const change of changes ?? []) expect(DomChange.safeParse(change).success).toBe(true);
  expect(applyDomChanges(prev, changes ?? [])).toEqual(next);
  return changes ?? [];
}

describe("diffDomTrees / applyDomChanges", () => {
  it("returns no changes for identical trees", () => {
    const root = fixtureDomSnapshot().root;
    expect(diffDomTrees(root, structuredClone(root))).toEqual([]);
  });

  it("refuses to diff trees with different roots", () => {
    expect(diffDomTrees(n("d1"), n("d2"))).toBeUndefined();
  });

  it("emits field updates and unsets", () => {
    const prev = n("d1", [n("d2", [], { name: "A", value: "x", focused: true })]);
    const next = n("d1", [n("d2", [], { name: "B", value: "x", rect: { x: 1, y: 0, w: 10, h: 10 } })]);
    const changes = roundTrip(prev, next);
    expect(changes).toEqual([{ op: "update", ref: "d2", patch: { name: "B", rect: { x: 1, y: 0, w: 10, h: 10 } }, unset: ["focused"] }]);
  });

  it("handles adds, removes, moves and reorders", () => {
    const prev = n("d1", [n("d2", [n("d5")]), n("d3"), n("d4"), n("d6")]);
    const next = n("d1", [n("d4"), n("d2"), n("d3", [n("d5"), n("d7", [n("d8")])])]);
    const changes = roundTrip(prev, next);
    expect(changes.filter((c) => c.op === "remove").map((c) => (c as { ref: string }).ref).sort()).toEqual(["d4", "d5", "d6"]);
    expect(changes.findIndex((c) => c.op === "add")).toBeGreaterThan(changes.findLastIndex((c) => c.op === "remove"));
  });

  it("round-trips randomized trees", () => {
    let seed = 42;
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const build = (pool: string[]): DomNode => {
      const root = n("d0");
      const nodes = [root];
      for (const ref of pool) {
        const parent = nodes[Math.floor(rand() * nodes.length)] as DomNode;
        const node = n(ref, [], rand() < 0.3 ? { name: `n${Math.floor(rand() * 3)}` } : {});
        parent.children.splice(Math.floor(rand() * (parent.children.length + 1)), 0, node);
        nodes.push(node);
      }
      return root;
    };
    for (let i = 0; i < 200; i++) {
      const refs = Array.from({ length: 30 }, (_, k) => `d${k + 1}`);
      const prev = build(refs.filter(() => rand() < 0.8));
      const next = build(refs.filter(() => rand() < 0.8));
      roundTrip(prev, next);
    }
  });

  it("raises on changes that do not fit the tree", () => {
    expect(() => applyDomChanges(n("d1"), [{ op: "remove", ref: "d9" }])).toThrow(DomDiffError);
    expect(() => applyDomChanges(n("d1"), [{ op: "add", parentRef: "d9", node: n("d2") }])).toThrow(DomDiffError);
  });

  it("counts nodes and finds increasing runs", () => {
    expect(countNodes(fixtureDomSnapshot().root)).toBe(4);
    expect(longestIncreasingRun([3, 1, 2, 0, 4])).toEqual([1, 2, 4]);
    expect(longestIncreasingRun([])).toEqual([]);
  });
});
