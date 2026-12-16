import { describe, expect, it } from "vitest";
import { fixtureAxSnapshot, FIXTURE_NOW } from "@freefall/protocol/fixtures";
import type { AXDiff } from "@freefall/protocol";
import { AxTree, formatChangeSummary, mergeSummaries, summarizeAxTrees } from "../src/index.ts";
import { ax, mailComposeSnapshot } from "./fixtures.ts";

function diff(base: string, id: string, changes: AXDiff["changes"], extra: Partial<AXDiff> = {}): AXDiff {
  return { snapshotId: id, baseSnapshotId: base, changes, capturedAt: FIXTURE_NOW + 100, ...extra };
}

describe("AxTree", () => {
  it("copies and sanitises the snapshot", () => {
    const snapshot = fixtureAxSnapshot();
    snapshot.root.children[4]!.value = "leaked";
    const tree = AxTree.fromSnapshot(snapshot);
    expect(tree.get("e6")!.value).toBeUndefined();
    expect(tree.size).toBe(7);
    snapshot.root.children[0]!.label = "mutated";
    expect(tree.get("e2")!.label).toBe("To:");
    expect(tree.focusedRef).toBe("e3");
    expect(tree.parentOf("e3")!.ref).toBe("e1");
    expect(tree.ancestors("e3").map((n) => n.ref)).toEqual(["e1"]);
  });

  it("rejects diffs on another base", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const result = tree.applyDiff(diff("ax-0", "ax-2", []));
    expect(result).toEqual({ ok: false, reason: "base_mismatch" });
    expect(tree.snapshotId).toBe("ax-1");
  });

  it("applies add/remove/update in order and summarises them", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const result = tree.applyDiff(
      diff("ax-1", "ax-2", [
        { op: "update", ref: "e3", patch: { value: "Quote follow-up" } },
        { op: "update", ref: "e5", patch: { enabled: false } },
        {
          op: "add",
          parentRef: "e1",
          index: 0,
          node: ax("e20", "AXSheet", { label: "Send without subject?" }, [ax("e21", "AXButton", { label: "Send Anyway" }), ax("e22", "AXButton", { label: "Cancel", focused: true })]),
        },
        { op: "remove", ref: "e7" },
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(tree.snapshotId).toBe("ax-2");
    expect(tree.root.children[0]!.ref).toBe("e20");
    expect(tree.get("e7")).toBeUndefined();
    expect(tree.get("e3")!.value).toBe("Quote follow-up");
    expect(tree.focusedRef).toBe("e22");
    expect(tree.get("e3")!.focused).toBe(false);

    const s = result.summary;
    expect(s.added.map((a) => a.node.ref)).toEqual(["e20"]);
    expect(s.added[0]!.descendants).toBe(2);
    expect(s.updated.map((u) => u.node.ref).sort()).toEqual(["e3", "e5"]);
    expect(s.removed.map((r) => r.node.ref)).toEqual(["e7"]);
    expect(s.layoutChanges).toBe(0);
    expect(s.focus?.to?.ref).toBe("e22");

    const text = formatChangeSummary(s);
    expect(text.split("\n")).toEqual([
      "changes ax ax-1 → ax-2:",
      'focus: [e3] textfield "Subject:" → [e22] button "Cancel"',
      '+ [e20] sheet "Send without subject?" (+2 inside: button "Send Anyway", button "Cancel")',
      '~ [e3] textfield "Subject:": value "" → "Quote follow-up"',
      '~ [e5] button "Send": now disabled',
      '- [e7] group "toolbar"',
    ]);
  });

  it("never reveals secure values in summaries", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const result = tree.applyDiff(diff("ax-1", "ax-2", [{ op: "update", ref: "e6", patch: { value: "hunter2" } }, { op: "update", ref: "e2", patch: { label: "Password", value: "s3cret" } }]));
    expect(result.ok).toBe(true);
    expect(tree.get("e6")!.value).toBeUndefined();
    expect(tree.get("e2")!.value).toBeUndefined();
    const text = result.ok ? formatChangeSummary(result.summary) : "";
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("s3cret");
  });

  it("reports inconsistent diffs but applies what it can", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const result = tree.applyDiff(
      diff("ax-1", "ax-2", [
        { op: "update", ref: "e99", patch: { label: "x" } },
        { op: "add", parentRef: "e98", node: ax("e30", "AXButton", { label: "Lost" }) },
        { op: "remove", ref: "e1" },
        { op: "update", ref: "e2", patch: { value: "ok@example.com" } },
      ]),
    );
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== "inconsistent") throw new Error("expected inconsistent");
    expect(result.problems).toHaveLength(3);
    expect(tree.get("e2")!.value).toBe("ok@example.com");
    expect(tree.snapshotId).toBe("ax-2");
  });

  it("treats remove of an unknown ref as idempotent and collapses add-then-remove", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const result = tree.applyDiff(
      diff("ax-1", "ax-2", [
        { op: "remove", ref: "e77" },
        { op: "add", parentRef: "e1", node: ax("e40", "AXButton", { label: "Temp" }, [ax("e41", "AXStaticText", { value: "Temp" })]) },
        { op: "update", ref: "e41", patch: { value: "Temp 2" } },
        { op: "remove", ref: "e41" },
        { op: "remove", ref: "e40" },
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.added).toHaveLength(0);
    expect(result.summary.removed).toHaveLength(0);
    expect(result.summary.updated).toHaveLength(0);
  });

  it("re-adding an existing ref moves it", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const result = tree.applyDiff(diff("ax-1", "ax-2", [{ op: "add", parentRef: "e7", node: ax("e5", "AXButton", { label: "Send" }) }]));
    expect(result.ok).toBe(true);
    expect(tree.parentOf("e5")!.ref).toBe("e7");
    expect(tree.root.children.some((c) => c.ref === "e5")).toBe(false);
  });

  it("tracks app and window title changes from the diff", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const result = tree.applyDiff(diff("ax-1", "ax-2", [], { app: { bundleId: "com.apple.mail", name: "Mail", pid: 4242, windowTitle: "Quote" }, focusedRef: "e4" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.windowTitle).toEqual({ from: "New Message", to: "Quote" });
    expect(result.summary.app).toBeUndefined();
    expect(tree.focusedRef).toBe("e4");
    expect(formatChangeSummary(result.summary)).toContain('window: "New Message" → "Quote"');
  });
});

describe("summaries", () => {
  it("summarises full snapshots by ref", () => {
    const prev = AxTree.fromSnapshot(mailComposeSnapshot());
    const nextSnap = mailComposeSnapshot();
    nextSnap.snapshotId = "mail-2";
    const window = nextSnap.root.children[1]!;
    window.children = window.children.filter((c) => c.ref !== "e11"); // toolbar removed
    window.children.push(ax("e90", "AXSheet", { label: "Message sent", frame: { x: 300, y: 200, w: 300, h: 100 } }, [ax("e91", "AXButton", { label: "OK" })]));
    const next = AxTree.fromSnapshot(nextSnap);
    const s = summarizeAxTrees(prev, next);
    expect(s.removed.map((r) => r.node.ref)).toEqual(["e11"]);
    expect(s.removed[0]!.descendants).toBe(5);
    expect(s.added.map((a) => a.node.ref)).toEqual(["e90"]);
    expect(formatChangeSummary(s, { includeHeading: false }).split("\n")[0]).toBe('+ [e90] sheet "Message sent" (+1 inside: button "OK")');
  });

  it("reports app switches without element noise", () => {
    const prev = AxTree.fromSnapshot(mailComposeSnapshot());
    const other = fixtureAxSnapshot();
    other.app = { bundleId: "com.apple.Safari", name: "Safari", pid: 1 };
    const s = summarizeAxTrees(prev, AxTree.fromSnapshot(other));
    expect(s.app?.to.name).toBe("Safari");
    expect(s.added).toHaveLength(0);
  });

  it("merges consecutive summaries", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const a = tree.applyDiff(diff("ax-1", "ax-2", [{ op: "update", ref: "e3", patch: { value: "A" } }, { op: "add", parentRef: "e1", node: ax("e50", "AXButton", { label: "Undo" }) }]));
    const b = tree.applyDiff(diff("ax-2", "ax-3", [{ op: "update", ref: "e3", patch: { value: "" } }, { op: "remove", ref: "e50" }, { op: "update", ref: "e4", patch: { value: "Body" } }]));
    if (!a.ok || !b.ok) throw new Error("diffs failed");
    const m = mergeSummaries(a.summary, b.summary);
    expect(m.fromId).toBe("ax-1");
    expect(m.toId).toBe("ax-3");
    expect(m.added).toHaveLength(0);
    expect(m.removed).toHaveLength(0);
    expect(m.updated.map((u) => u.node.ref)).toEqual(["e4"]); // e3 went "" → "A" → "": no net change
  });

  it("caps long summaries", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const changes: AXDiff["changes"] = Array.from({ length: 30 }, (_, i) => ({ op: "add" as const, parentRef: "e1", node: ax(`e${100 + i}`, "AXButton", { label: `B${i}` }) }));
    const result = tree.applyDiff(diff("ax-1", "ax-2", changes));
    if (!result.ok) throw new Error("diff failed");
    const text = formatChangeSummary(result.summary, { maxLines: 5 });
    expect(text.split("\n")).toHaveLength(7);
    expect(text).toContain("… 25 more changes");
  });

  it("says when nothing visible changed", () => {
    const tree = AxTree.fromSnapshot(fixtureAxSnapshot());
    const result = tree.applyDiff(diff("ax-1", "ax-2", [{ op: "update", ref: "e5", patch: { frame: { x: 1, y: 1, w: 40, h: 28 } } }]));
    if (!result.ok) throw new Error("diff failed");
    expect(formatChangeSummary(result.summary, { includeHeading: false })).toBe("no visible changes (1 layout changes)");
  });
});
