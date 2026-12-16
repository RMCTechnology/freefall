import { describe, expect, it } from "vitest";
import { fixtureAxSnapshot } from "@freefall/protocol/fixtures";
import type { AXSnapshot } from "@freefall/protocol";
import { axNodeLine, serializeAx } from "../src/index.ts";
import { ax, canvasSnapshot, finderSnapshot, mailComposeSnapshot } from "./fixtures.ts";

function lines(text: string): string[] {
  return text.split("\n");
}

describe("serializeAx: Mail compose window", () => {
  const result = serializeAx(mailComposeSnapshot());
  const text = result.text;

  it("renders a header and compact, ref-addressed lines", () => {
    expect(lines(text)[0]).toBe('app "Mail" (com.apple.mail) · window "Re: Renewal quote" · snapshot mail-1');
    expect(text).toContain('[e10] window "Re: Renewal quote"');
    expect(text).toContain('    [e22] textfield "To:" value="ayse@example.com"');
    expect(text).toContain('[e24] textfield "Cc:" value=""');
    expect(text).toContain('[e12] button "Send"');
    expect(text).toContain('[e14] button "Attach" desc="Attach a file"');
    expect(text).toContain('[e15] button "Format"');
  });

  it("marks the focused element and keeps the whole focus path", () => {
    expect(text).toMatch(/\[e31\] textarea "Message body" value="Hi Ayşe, Thanks for the renewal quote\. I'll call you tomorrow\. Best, Mert" \(focused\)/);
    expect(text).toContain("[e30] scrollarea");
  });

  it("prunes scroll bars, splitters, decorative images, zero-size and offscreen nodes", () => {
    for (const ref of ["e32", "e33", "e35", "e16", "e50", "e51"]) expect(result.refs).not.toContain(ref);
    expect(text).toContain("(1 offscreen element hidden; scroll to reveal)");
    expect(result.prunedOffscreen).toBe(1);
  });

  it("collapses unlabelled layout groups and dedupes captions and titles", () => {
    expect(result.refs).not.toContain("e13"); // unlabelled AXGroup in the toolbar
    expect(result.refs).not.toContain("e20"); // header group
    for (const ref of ["e21", "e23", "e25", "e42"]) expect(result.refs).not.toContain(ref); // "To:", "Cc:", "Subject:", title text
    expect(result.deduped).toBeGreaterThanOrEqual(4);
    // Promoted children render at their container's depth.
    expect(text).toContain("\n      [e14] button");
  });

  it("escapes angle brackets in values", () => {
    expect(text).toContain('[e27] popup "From:" value="Mert \\u003cmert@example.com\\u003e"');
  });

  it("does not emit the enabled default state, only exceptions", () => {
    expect(text).not.toContain("enabled");
    const disabled = axNodeLine(ax("e9", "AXButton", { label: "Send", enabled: false }));
    expect(disabled).toBe('[e9] button "Send" (disabled)');
  });

  it("reports stats", () => {
    expect(result.truncated).toBe(false);
    expect(result.omittedByBudget).toBe(0);
    expect(result.tokens).toBeGreaterThan(50);
    expect(result.tokens).toBeLessThan(400);
    expect(result.chars).toBe(text.length);
  });
});

describe("serializeAx: secure fields", () => {
  it("never emits a secure field's value even if a buggy client sent one", () => {
    const snapshot = fixtureAxSnapshot();
    const secure = snapshot.root.children.find((c) => c.ref === "e6")!;
    secure.value = "hunter2";
    secure.frame = { x: 260, y: 300, w: 300, h: 22 };
    const out = serializeAx(snapshot).text;
    expect(out).not.toContain("hunter2");
    expect(out).toContain('[e6] securefield "Password" (secure)');
  });

  it("hides values of fields whose label marks a secret (EN and TR)", () => {
    expect(axNodeLine(ax("e1", "AXTextField", { label: "Card number", value: "4111111111111111" }))).toBe('[e1] textfield "Card number" (sensitive)');
    expect(axNodeLine(ax("e2", "AXTextField", { label: "Şifre", value: "gizli123" }))).toBe('[e2] textfield "Şifre" (sensitive)');
    expect(axNodeLine(ax("e3", "AXTextField", { label: "Kart Numarası", value: "4111" }))).not.toContain("4111");
    expect(axNodeLine(ax("e4", "AXTextField", { label: "Name", value: "Ayşe" }))).toBe('[e4] textfield "Name" value="Ayşe"');
  });

  it("renders toggles as checked/unchecked", () => {
    expect(axNodeLine(ax("e1", "AXCheckBox", { label: "Remember me", value: "1" }))).toBe('[e1] checkbox "Remember me" (checked)');
    expect(axNodeLine(ax("e2", "AXRadioButton", { label: "Monthly", value: "0" }))).toBe('[e2] radio "Monthly" (unchecked)');
  });
});

describe("serializeAx: Finder (Turkish UI)", () => {
  const result = serializeAx(finderSnapshot());

  it("folds single-text rows into the row line and collapses cells", () => {
    expect(result.text).toContain('[e30] row "AirDrop"');
    expect(result.text).toContain('[e35] row "İndirilenler" (selected)');
    expect(result.refs).not.toContain("e130");
    expect(result.text).toContain("[e1001] row (selected)\n      [e4001] textfield value=\"Teklif_Formu.docx\"");
  });

  it("hides rows scrolled out of the file list", () => {
    expect(result.refs).toContain("e1000");
    expect(result.refs).not.toContain("e1039");
    expect(result.prunedOffscreen).toBeGreaterThan(50);
    expect(result.text).toMatch(/\(\d+ offscreen elements hidden; scroll to reveal\)$/);
  });

  it("can include offscreen rows on request", () => {
    const all = serializeAx(finderSnapshot(), { includeOffscreen: true, maxTokens: 100_000 });
    expect(all.refs).toContain("e1039");
    expect(all.prunedOffscreen).toBe(0);
  });

  it("renders disabled toolbar buttons labelled by description", () => {
    expect(result.text).toContain('[e11] button "Geri" (disabled)');
    expect(result.text).toContain('[e15] searchfield placeholder="Ara"');
  });
});

describe("serializeAx: token budget", () => {
  it("keeps the focus path, prefers controls and marks omissions", () => {
    const snapshot = finderSnapshot();
    const full = serializeAx(snapshot, { maxTokens: 100_000 });
    const small = serializeAx(snapshot, { maxTokens: 300 });
    expect(small.truncated).toBe(true);
    expect(small.omittedByBudget).toBeGreaterThan(0);
    expect(small.renderedElements).toBeLessThan(full.renderedElements);
    expect(small.text).toMatch(/… \d+ more/);
    expect(small.text).toContain(`budget: showing ${small.renderedElements} of ${full.totalElements} elements`);
    // Root always kept; toolbar controls survive thanks to list-position decay.
    expect(small.refs[0]).toBe("e1");
    expect(small.refs).toContain("e14");
    expect(small.refs).toContain("e15");
    // Estimated tokens of the element lines stay near the budget.
    expect(small.tokens).toBeLessThanOrEqual(360);
  });

  it("always renders the focused element and its ancestors", () => {
    const snapshot = finderSnapshot();
    const row = snapshot.root.children[1]!.children[1]!.children[0]!.children[25]!; // a file row
    const field = row.children[0]!.children[1]!;
    field.focused = true;
    const out = serializeAx(snapshot, { maxTokens: 120 });
    expect(out.refs).toContain(field.ref);
    expect(out.refs).toContain(row.ref);
    expect(out.text).toContain("(focused)");
  });

  it("respects a character budget", () => {
    const out = serializeAx(finderSnapshot(), { maxChars: 800, maxTokens: 100_000 });
    expect(out.text.length).toBeLessThanOrEqual(800);
    expect(out.truncated).toBe(true);
  });

  it("prefers elements near the focus", () => {
    const children = Array.from({ length: 60 }, (_, i) => ax(`e${100 + i}`, "AXButton", { label: `B${i}`, frame: { x: 10, y: 10 + i * 30, w: 80, h: 24 } }));
    children[50]!.focused = true;
    const snapshot: AXSnapshot = {
      snapshotId: "s",
      app: { bundleId: "com.example.app", name: "App", pid: 1 },
      capturedAt: 0,
      truncated: false,
      root: ax("e1", "AXWindow", { label: "W", frame: { x: 0, y: 0, w: 200, h: 2000 } }, children),
    };
    const out = serializeAx(snapshot, { maxTokens: 120 });
    expect(out.refs).toContain("e150");
    expect(out.refs).toContain("e149");
  });
});

describe("serializeAx: other options", () => {
  it("marks a large opaque canvas with its frame", () => {
    const out = serializeAx(canvasSnapshot());
    expect(out.text).toContain("[e6] group (opaque content at 0,75 1440x825)");
  });

  it("collapses web areas when the DOM is rendered separately", () => {
    const snapshot: AXSnapshot = {
      snapshotId: "s",
      app: { bundleId: "com.google.Chrome", name: "Google Chrome", pid: 7 },
      capturedAt: 0,
      truncated: true,
      root: ax("e1", "AXWindow", { label: "New quote", frame: { x: 0, y: 0, w: 1280, h: 800 } }, [
        ax("e2", "AXWebArea", { label: "New quote", frame: { x: 0, y: 80, w: 1280, h: 720 } }, [ax("e3", "AXButton", { label: "Get quote", frame: { x: 10, y: 100, w: 80, h: 30 } })]),
      ]),
    };
    const collapsed = serializeAx(snapshot, { collapseWebAreas: true });
    expect(collapsed.text).toContain('[e2] webarea "New quote" (page content: see DOM)');
    expect(collapsed.refs).not.toContain("e3");
    expect(collapsed.text).toContain("tree truncated at capture limit");
    expect(serializeAx(snapshot).refs).toContain("e3");
  });

  it("can omit the header and the menu bar", () => {
    const out = serializeAx(mailComposeSnapshot(), { includeHeader: false, includeMenuBar: false });
    expect(out.text.startsWith("[e1] app")).toBe(true);
    expect(out.refs).not.toContain("e3");
  });

  it("cuts very deep trees", () => {
    let node = ax("e9999", "AXButton", { label: "Deep" });
    for (let i = 0; i < 20; i++) node = ax(`e${500 + i}`, "AXGroup", { label: `G${i}` }, [node]);
    const snapshot: AXSnapshot = { snapshotId: "d", app: { bundleId: "a.b", name: "A", pid: 1 }, capturedAt: 0, truncated: false, root: ax("e1", "AXWindow", { label: "W", frame: { x: 0, y: 0, w: 500, h: 500 } }, [node]) };
    const out = serializeAx(snapshot, { maxDepth: 5 });
    expect(out.truncated).toBe(true);
    expect(out.text).toContain("deep elements cut");
  });
});
