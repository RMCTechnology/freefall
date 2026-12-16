/** Small rectangle helpers (global display points or CSS pixels). */
import type { Point, Rect } from "@freefall/protocol";

/** An unbounded clip rectangle. */
export const INFINITE_RECT: Rect = { x: -1e9, y: -1e9, w: 2e9, h: 2e9 };

/** True when the rect has no visible area. */
export function isEmptyRect(r: Rect): boolean {
  return !(r.w > 0 && r.h > 0);
}

/** Intersection of two rects (zero-size when disjoint). */
export function intersectRect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return { x, y, w: Math.max(0, r - x), h: Math.max(0, bottom - y) };
}

/** True when the rects overlap by at least one point in both axes. */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Area of a rect. */
export function rectArea(r: Rect): number {
  return r.w > 0 && r.h > 0 ? r.w * r.h : 0;
}

/** Centre point of a rect. */
export function rectCenter(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** Euclidean distance between the centres of two rects. */
export function centerDistance(a: Rect, b: Rect): number {
  const dx = a.x + a.w / 2 - (b.x + b.w / 2);
  const dy = a.y + a.h / 2 - (b.y + b.h / 2);
  return Math.sqrt(dx * dx + dy * dy);
}

/** True when the point lies inside the rect (edges inclusive). */
export function rectContains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}
