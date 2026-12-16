// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateViewportOrigin, screenRectToViewport } from "../src/content/geometry.ts";
import { OVERLAY_HOST_TAG, TeachingOverlay } from "../src/content/overlay.ts";

afterEach(() => vi.useRealTimers());

describe("TeachingOverlay", () => {
  it("positions items against anchors, hides unresolved ones and expires with the TTL", () => {
    vi.useFakeTimers();
    let rect: { x: number; y: number; w: number; h: number } | undefined = { x: 100, y: 200, w: 50, h: 20 };
    const overlay = new TeachingOverlay(document, () => rect);
    const result = overlay.show("o1", [{ type: "highlight", anchor: { domRef: "d1" }, shape: "circle", label: "Here" }], 1000);
    expect(result).toEqual({ rendered: 1, skipped: 0 });
    expect(overlay.groupCount).toBe(1);
    expect(document.querySelectorAll(OVERLAY_HOST_TAG)).toHaveLength(1);

    overlay.show("o2", [{ type: "caption", text: "<b>not html</b>", position: "top" }]);
    expect(document.querySelectorAll(OVERLAY_HOST_TAG)).toHaveLength(1); // one host for all groups

    rect = undefined;
    overlay.layout();
    vi.advanceTimersByTime(1000);
    expect(overlay.groupCount).toBe(1);
    overlay.clear("o2");
    expect(document.querySelector(OVERLAY_HOST_TAG)).toBeNull();
  });

  it("converts screen anchors with the estimated viewport origin", () => {
    const origin = estimateViewportOrigin({ screenX: 100, screenY: 50, outerWidth: 1200, outerHeight: 900, innerWidth: 1200, innerHeight: 812 });
    expect(origin).toEqual({ x: 100, y: 138 });
    expect(screenRectToViewport({ x: 300, y: 238, w: 10, h: 10 }, origin as { x: number; y: number })).toEqual({ x: 200, y: 100, w: 10, h: 10 });
    expect(estimateViewportOrigin({ screenX: 0, screenY: 0, outerWidth: 1200, outerHeight: 900, innerWidth: 900, innerHeight: 800 })).toBeUndefined();
  });
});
