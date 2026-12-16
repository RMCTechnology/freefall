import { describe, expect, it } from "vitest";
import { AXDiff, AXNode, AXSnapshot, AxRef, DomNode, DomRef, DomSnapshot, FrameMeta } from "../src/index.ts";
import { fixtureAxSnapshot, fixtureDomSnapshot, fixtureFrameMeta } from "../src/fixtures.ts";

describe("refs", () => {
  it("accepts well-formed AX and DOM refs", () => {
    expect(AxRef.safeParse("e42").success).toBe(true);
    expect(DomRef.safeParse("d7").success).toBe(true);
  });
  it("rejects malformed refs", () => {
    for (const bad of ["42", "e", "E1", "d1", "e-1", "e1 "]) expect(AxRef.safeParse(bad).success).toBe(false);
    expect(DomRef.safeParse("e1").success).toBe(false);
  });
});

describe("AXSnapshot", () => {
  it("parses a realistic nested snapshot", () => {
    const parsed = AXSnapshot.parse(fixtureAxSnapshot());
    expect(parsed.root.children).toHaveLength(6);
    expect(parsed.root.children[4]?.secure).toBe(true);
  });

  it("rejects a secure node that carries a value, at any depth", () => {
    const snap = fixtureAxSnapshot();
    const secure = snap.root.children[4];
    if (!secure) throw new Error("fixture changed");
    secure.value = "hunter2";
    const res = AXSnapshot.safeParse(snap);
    expect(res.success).toBe(false);
    expect(res.error?.issues[0]?.path).toEqual(["root", "children", 4, "value"]);
  });

  it("rejects values longer than the wire limit", () => {
    const n = { ref: "e1", role: "AXStaticText", value: "x".repeat(2001), frame: { x: 0, y: 0, w: 1, h: 1 }, enabled: true, focused: false, secure: false, actions: [], children: [] };
    expect(AXNode.safeParse(n).success).toBe(false);
  });

  it("strips unknown fields for forward compatibility", () => {
    const snap = { ...fixtureAxSnapshot(), futureField: 1 } as Record<string, unknown>;
    expect("futureField" in AXSnapshot.parse(snap)).toBe(false);
  });
});

describe("AXDiff", () => {
  it("parses add/remove/update changes", () => {
    const diff = AXDiff.parse({
      snapshotId: "ax-2",
      baseSnapshotId: "ax-1",
      capturedAt: 1,
      changes: [
        { op: "update", ref: "e3", patch: { value: "Renewal quote", focused: true } },
        { op: "remove", ref: "e7" },
        { op: "add", parentRef: "e1", index: 0, node: { ref: "e8", role: "AXSheet", frame: { x: 0, y: 0, w: 1, h: 1 }, enabled: true, focused: false, secure: false, actions: [], children: [] } },
      ],
    });
    expect(diff.changes.map((c) => c.op)).toEqual(["update", "remove", "add"]);
  });
  it("rejects unknown ops", () => {
    expect(AXDiff.safeParse({ snapshotId: "a", baseSnapshotId: "b", capturedAt: 1, changes: [{ op: "move", ref: "e1" }] }).success).toBe(false);
  });
});

describe("DOM", () => {
  it("parses a DOM snapshot with a redacted password field", () => {
    expect(DomSnapshot.parse(fixtureDomSnapshot()).root.children).toHaveLength(3);
  });
  it("rejects password inputs with a value", () => {
    const res = DomNode.safeParse({ ref: "d3", tag: "input", inputType: "Password", value: "secret", rect: { x: 0, y: 0, w: 1, h: 1 }, children: [] });
    expect(res.success).toBe(false);
  });
});

describe("FrameMeta", () => {
  it("parses and bounds changeRatio", () => {
    expect(FrameMeta.parse(fixtureFrameMeta(3)).frameSeq).toBe(3);
    expect(FrameMeta.safeParse({ ...fixtureFrameMeta(), changeRatio: 1.5 }).success).toBe(false);
  });
});
