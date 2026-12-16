/**
 * Simulated canvas app with poor accessibility: the drawing surface is one
 * unlabelled AX group and the tool buttons are unlabelled icons, so the agent
 * must use streamed frames and coordinates (FR-07). Shapes can be selected by
 * clicking, moved by dragging, deleted, duplicated and recoloured. All edits
 * are undoable (reversible).
 */
import type { Point } from "@freefall/protocol";
import type { AppCtx, NativeAppDef } from "../desktop.ts";
import { WINDOW_FRAME } from "../desktop.ts";
import type { Rgb, UiNode } from "../types.ts";

export const SKETCHPAD_ID = "com.example.sketchpad";

export type ShapeColor = "red" | "blue" | "green" | "yellow" | "black";

export interface Shape {
  id: string;
  kind: "rect" | "ellipse";
  /** Global display points. */
  x: number;
  y: number;
  w: number;
  h: number;
  color: ShapeColor;
}

export interface SketchState {
  docName: string;
  shapes: Shape[];
  selected?: string;
  /** Undo stack of previous shape lists. */
  undo: Shape[][];
  nextId: number;
}

export const COLORS: Record<ShapeColor, Rgb> = {
  red: [220, 40, 40],
  blue: [40, 80, 220],
  green: [40, 170, 70],
  yellow: [240, 200, 40],
  black: [20, 20, 20],
};

/** Canvas area in global points (below a 60-point toolbar). */
export const CANVAS = { x: WINDOW_FRAME.x + 4, y: WINDOW_FRAME.y + 64, w: WINDOW_FRAME.w - 8, h: WINDOW_FRAME.h - 68 } as const;

/** Colour swatches in the toolbar (unlabelled icons). */
const SWATCHES: ShapeColor[] = ["red", "blue", "green", "yellow", "black"];

export function sketchState(docName: string, shapes: Omit<Shape, "id">[]): SketchState {
  return { docName, shapes: shapes.map((s, i) => ({ id: `s${i + 1}`, ...s })), undo: [], nextId: shapes.length + 1 };
}

/** Topmost shape at a point. */
export function shapeAt(s: SketchState, p: Point): Shape | undefined {
  for (let i = s.shapes.length - 1; i >= 0; i--) {
    const shape = s.shapes[i] as Shape;
    if (shape.kind === "ellipse") {
      const rx = shape.w / 2;
      const ry = shape.h / 2;
      const dx = (p.x - (shape.x + rx)) / rx;
      const dy = (p.y - (shape.y + ry)) / ry;
      if (dx * dx + dy * dy <= 1) return shape;
    } else if (p.x >= shape.x && p.y >= shape.y && p.x <= shape.x + shape.w && p.y <= shape.y + shape.h) return shape;
  }
  return undefined;
}

function snapshot(s: SketchState): void {
  s.undo.push(structuredClone(s.shapes));
  if (s.undo.length > 50) s.undo.shift();
}

function swatchFrame(i: number): { x: number; y: number; w: number; h: number } {
  return { x: WINDOW_FRAME.x + 20 + i * 44, y: WINDOW_FRAME.y + 14, w: 32, h: 32 };
}

function recolor(ctx: AppCtx<SketchState>, color: ShapeColor): void {
  const s = ctx.state;
  const shape = s.shapes.find((x) => x.id === s.selected);
  if (shape === undefined || shape.color === color) return;
  snapshot(s);
  shape.color = color;
}

export const sketchpadApp: NativeAppDef<SketchState> = {
  bundleId: SKETCHPAD_ID,
  name: "Sketchpad",
  aliases: ["Whiteboard", "Çizim"],
  initial: () => sketchState("Untitled board", []),
  title: (ctx) => ctx.state.docName,
  render(ctx) {
    // Poor accessibility on purpose: unlabelled icon buttons and an opaque canvas.
    const toolbar: UiNode = {
      key: "toolbar",
      role: "AXToolbar",
      frame: { x: WINDOW_FRAME.x, y: WINDOW_FRAME.y, w: WINDOW_FRAME.w, h: 60 },
      children: SWATCHES.map((color, i) => ({ key: `swatch${i}`, role: "AXButton", frame: swatchFrame(i), press: () => recolor(ctx, color) })),
    };
    const canvas: UiNode = { key: "canvas", role: "AXGroup", frame: { ...CANVAS } };
    return [toolbar, canvas];
  },
  pointPress(ctx, point) {
    const s = ctx.state;
    const inCanvas = point.x >= CANVAS.x && point.y >= CANVAS.y && point.x < CANVAS.x + CANVAS.w && point.y < CANVAS.y + CANVAS.h;
    if (!inCanvas) return false;
    const hit = shapeAt(s, point);
    if (hit !== undefined) s.selected = hit.id;
    else delete s.selected;
    return true;
  },
  dragPoints(ctx, from, to) {
    const s = ctx.state;
    const shape = shapeAt(s, from);
    if (shape === undefined) return false;
    snapshot(s);
    shape.x = Math.round(shape.x + to.x - from.x);
    shape.y = Math.round(shape.y + to.y - from.y);
    s.selected = shape.id;
    return true;
  },
  key(ctx, chord) {
    const s = ctx.state;
    const shape = s.shapes.find((x) => x.id === s.selected);
    switch (chord) {
      case "delete":
      case "forwarddelete":
        if (shape === undefined) return true;
        snapshot(s);
        s.shapes = s.shapes.filter((x) => x !== shape);
        delete s.selected;
        return true;
      case "cmd+d":
        if (shape === undefined) return true;
        snapshot(s);
        s.shapes.push({ ...shape, id: `s${s.nextId++}`, x: shape.x + 30, y: shape.y + 30 });
        s.selected = `s${s.nextId - 1}`;
        return true;
      case "cmd+z": {
        const previous = s.undo.pop();
        if (previous !== undefined) s.shapes = previous;
        return true;
      }
      case "escape":
        delete s.selected;
        return true;
      case "left":
      case "right":
      case "up":
      case "down":
        if (shape === undefined) return true;
        snapshot(s);
        shape.x += chord === "left" ? -10 : chord === "right" ? 10 : 0;
        shape.y += chord === "up" ? -10 : chord === "down" ? 10 : 0;
        return true;
      default:
        return false;
    }
  },
  paint(ctx) {
    const s = ctx.state;
    const shapes: { x: number; y: number; w: number; h: number; color: Rgb; ellipse?: boolean }[] = [
      { x: WINDOW_FRAME.x, y: WINDOW_FRAME.y, w: WINDOW_FRAME.w, h: 60, color: [225, 225, 225] },
      ...SWATCHES.map((color, i) => ({ ...swatchFrame(i), color: COLORS[color] })),
    ];
    for (const shape of s.shapes) {
      if (shape.id === s.selected) shapes.push({ x: shape.x - 6, y: shape.y - 6, w: shape.w + 12, h: shape.h + 12, color: [120, 170, 255] });
      shapes.push({ x: shape.x, y: shape.y, w: shape.w, h: shape.h, color: COLORS[shape.color], ellipse: shape.kind === "ellipse" });
    }
    return { background: [255, 255, 255], shapes };
  },
};
