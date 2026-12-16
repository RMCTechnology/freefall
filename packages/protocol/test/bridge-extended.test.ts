import { describe, expect, it } from "vitest";
import {
  ClientToExtensionMessage,
  DomDiff,
  ExtendedClientToExtensionMessage,
  ExtendedExtensionToClientMessage,
  NATIVE_HOST_NAME,
} from "../src/index.ts";

describe("extended bridge messages", () => {
  it("accepts bridge.config with defaults", () => {
    const msg = ExtendedClientToExtensionMessage.parse({ type: "bridge.config", seq: 2, ts: 1, payload: { originBlocklist: ["bank.example.com"] } });
    expect(msg.type).toBe("bridge.config");
    if (msg.type === "bridge.config") expect(msg.payload.streamDiffs).toBe(false);
  });

  it("accepts overlays and keeps the base union unchanged", () => {
    const overlay = { type: "overlay.show", seq: 3, ts: 1, payload: { overlayId: "o1", items: [{ type: "highlight", anchor: { domRef: "d4" } }] } };
    expect(ExtendedClientToExtensionMessage.safeParse(overlay).success).toBe(true);
    expect(ClientToExtensionMessage.safeParse(overlay).success).toBe(false);
  });

  it("validates DOM diffs and rejects password values inside added nodes", () => {
    const diff = {
      snapshotId: "dom-2",
      baseSnapshotId: "dom-1",
      tabId: 17,
      capturedAt: 1,
      changes: [
        { op: "update", ref: "d2", patch: { value: "AB-1" }, unset: ["focused"] },
        { op: "remove", ref: "d9" },
        { op: "add", parentRef: "d1", node: { ref: "d10", tag: "a", href: "https://x.test", rect: { x: 0, y: 0, w: 1, h: 1 }, children: [] } },
      ],
    };
    expect(DomDiff.safeParse(diff).success).toBe(true);
    const bad = { ...diff, changes: [{ op: "add", parentRef: "d1", node: { ref: "d11", tag: "input", inputType: "password", value: "x", rect: { x: 0, y: 0, w: 1, h: 1 }, children: [] } }] };
    expect(DomDiff.safeParse(bad).success).toBe(false);
    const msg = ExtendedExtensionToClientMessage.parse({ type: "observation.dom.diff", seq: 4, ts: 1, payload: { diff } });
    expect(msg.type).toBe("observation.dom.diff");
  });

  it("uses a valid native messaging host name", () => {
    expect(NATIVE_HOST_NAME).toMatch(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/);
  });
});
