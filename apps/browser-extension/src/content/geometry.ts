/**
 * Coordinate helpers. Snapshot rects are CSS pixels relative to the top-level
 * viewport. Overlay anchors given as `rect`/`point` are global screen points,
 * converted with an estimated viewport origin.
 */
import type { Point, Rect } from "@freefall/protocol";

/** Minimal window geometry used for the viewport-origin estimate. */
export interface WindowGeometry {
  screenX: number;
  screenY: number;
  outerWidth: number;
  outerHeight: number;
  innerWidth: number;
  innerHeight: number;
}

/**
 * Estimates the screen position (global points) of the viewport's top-left.
 *
 * Browsers do not expose it directly; on macOS the window has no side borders
 * and all browser chrome (tabs, toolbar) sits above the page, so the viewport
 * starts at `screenY + (outerHeight - innerHeight)`. Returns `undefined` when
 * the window shape is implausible (side panels, page zoom), in which case the
 * client should rely on its own accessibility data.
 */
export function estimateViewportOrigin(win: WindowGeometry): Point | undefined {
  const chromeW = win.outerWidth - win.innerWidth;
  const chromeH = win.outerHeight - win.innerHeight;
  if (!Number.isFinite(chromeW) || !Number.isFinite(chromeH)) return undefined;
  if (win.outerWidth <= 0 || win.outerHeight <= 0) return undefined;
  if (chromeW < 0 || chromeW > 40 || chromeH < 0 || chromeH > 320) return undefined;
  return { x: Math.round(win.screenX + chromeW / 2), y: Math.round(win.screenY + chromeH - chromeW / 2) };
}

/** Converts a global screen rect to top-level viewport CSS pixels. */
export function screenRectToViewport(rect: Rect, origin: Point): Rect {
  return { x: rect.x - origin.x, y: rect.y - origin.y, w: rect.w, h: rect.h };
}

/** Converts a global screen point to top-level viewport CSS pixels. */
export function screenPointToViewport(point: Point, origin: Point): Point {
  return { x: point.x - origin.x, y: point.y - origin.y };
}

/** Rounds a rect to whole CSS pixels (keeps snapshots compact and diff-stable). */
export function roundRect(x: number, y: number, w: number, h: number): Rect {
  const rx = Math.round(x);
  const ry = Math.round(y);
  return { x: rx, y: ry, w: Math.max(0, Math.round(x + w) - rx), h: Math.max(0, Math.round(y + h) - ry) };
}

/** Offset of a same-origin iframe's viewport inside its parent viewport (border + padding). */
export function frameContentOffset(frame: Element, frameRect: { x: number; y: number }): { dx: number; dy: number } {
  const win = frame.ownerDocument.defaultView;
  const style = win?.getComputedStyle(frame);
  const padLeft = Number.parseFloat(style?.paddingLeft ?? "0") || 0;
  const padTop = Number.parseFloat(style?.paddingTop ?? "0") || 0;
  return { dx: frameRect.x + frame.clientLeft + padLeft, dy: frameRect.y + frame.clientTop + padTop };
}
