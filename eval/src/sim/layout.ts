/**
 * Rendering of simulator UI trees to protocol observations.
 *
 * - {@link renderAxTree}: `UiNode` -> `AXNode` with stable refs and an
 *   automatic, non-overlapping layout (so point clicks can be hit-tested).
 * - {@link renderDomTree}: `WebNode` -> `DomNode`, same idea for web pages.
 *
 * Secure values are never emitted (secure AX fields carry no value, password
 * inputs are `redacted`), matching what the real client sends (NFR-07).
 */
import { MAX_VALUE_CHARS, type AXNode, type DomNode, type Point, type Rect } from "@freefall/protocol";
import type { UiNode, WebNode } from "./types.ts";

/** Pixel padding inside containers. */
const PAD = 4;
const LEAF_HEIGHT = 24;
const WEB_LEAF_HEIGHT = 32;

/** One rendered native element. */
export interface AxBinding {
  ui: UiNode;
  ax: AXNode;
  /** Index in document order (used for Tab focus traversal). */
  order: number;
}

/** Result of rendering a native window. */
export interface RenderedAx {
  root: AXNode;
  byRef: Map<string, AxBinding>;
  byKey: Map<string, AxBinding>;
  /** Keys of focusable (editable) elements in document order. */
  focusable: string[];
  nodeCount: number;
}

/** One rendered web element. */
export interface DomBinding {
  web: WebNode;
  dom: DomNode;
  /** Keys of ancestors, nearest first (to find the enclosing form). */
  ancestors: WebNode[];
}

/** Result of rendering a web page. */
export interface RenderedDom {
  root: DomNode;
  byRef: Map<string, DomBinding>;
  byKey: Map<string, DomBinding>;
}

function truncateValue(value: string | undefined): { value?: string; valueTruncated?: boolean } {
  if (value === undefined) return {};
  if (value.length <= MAX_VALUE_CHARS) return { value };
  return { value: value.slice(0, MAX_VALUE_CHARS), valueTruncated: true };
}

/** Natural height of a node under the automatic layout. */
function measureUi(node: UiNode): number {
  if (node.frame !== undefined) return node.frame.h;
  const children = node.children ?? [];
  if (children.length === 0) return node.height ?? LEAF_HEIGHT;
  if (node.layout === "row") return Math.max(...children.map(measureUi)) + 2 * PAD;
  return children.reduce((sum, c) => sum + measureUi(c) + PAD, PAD) + (node.height ?? 0);
}

/**
 * Render a native UI tree into an AX tree.
 *
 * @param root     Window node (its `frame` should be set).
 * @param refFor   Allocates the stable AX ref (`e<n>`) for a key.
 * @param focusKey Key of the element holding keyboard focus.
 */
export function renderAxTree(root: UiNode, refFor: (key: string) => string, focusKey: string | undefined): RenderedAx {
  const byRef = new Map<string, AxBinding>();
  const byKey = new Map<string, AxBinding>();
  const focusable: string[] = [];
  let order = 0;

  const visit = (node: UiNode, rect: Rect): AXNode => {
    const frame = node.frame ?? rect;
    const actions: string[] = [];
    if (node.press !== undefined || node.open !== undefined) actions.push("AXPress");
    if (node.setValue !== undefined && node.submit !== undefined) actions.push("AXConfirm");
    const ax: AXNode = {
      ref: refFor(node.key),
      role: node.role,
      frame: { x: Math.round(frame.x), y: Math.round(frame.y), w: Math.max(0, Math.round(frame.w)), h: Math.max(0, Math.round(frame.h)) },
      enabled: node.enabled !== false,
      focused: focusKey !== undefined && node.key === focusKey,
      secure: node.secure === true,
      actions,
      children: [],
    };
    if (node.subrole !== undefined) ax.subrole = node.subrole;
    if (node.label !== undefined) ax.label = node.label;
    if (node.secure !== true) Object.assign(ax, truncateValue(node.value));
    if (node.description !== undefined) ax.description = node.description;
    if (node.placeholder !== undefined) ax.placeholder = node.placeholder;
    if (node.identifier !== undefined) ax.identifier = node.identifier;
    if (node.selected !== undefined) ax.selected = node.selected;
    if (node.expanded !== undefined) ax.expanded = node.expanded;
    const binding: AxBinding = { ui: node, ax, order: order++ };
    byRef.set(ax.ref, binding);
    byKey.set(node.key, binding);
    if (node.setValue !== undefined && node.enabled !== false) focusable.push(node.key);

    const children = node.children ?? [];
    if (children.length > 0) {
      if (node.layout === "row") {
        const width = (frame.w - PAD * (children.length + 1)) / children.length;
        children.forEach((child, i) => {
          ax.children.push(visit(child, { x: frame.x + PAD + i * (width + PAD), y: frame.y + PAD, w: Math.max(0, width), h: Math.max(0, frame.h - 2 * PAD) }));
        });
      } else {
        let y = frame.y + PAD + (node.height ?? 0);
        for (const child of children) {
          const h = measureUi(child);
          ax.children.push(visit(child, { x: frame.x + PAD, y, w: Math.max(0, frame.w - 2 * PAD), h }));
          y += h + PAD;
        }
      }
    }
    return ax;
  };

  const ax = visit(root, root.frame ?? { x: 0, y: 0, w: 1280, h: 800 });
  return { root: ax, byRef, byKey, focusable, nodeCount: byRef.size };
}

/** Deepest rendered element containing the point (later siblings win, as they are drawn on top). */
export function hitTestAx(rendered: RenderedAx, point: Point): AxBinding | undefined {
  const contains = (r: Rect): boolean => point.x >= r.x && point.y >= r.y && point.x < r.x + r.w && point.y < r.y + r.h;
  const visit = (node: AXNode): AXNode | undefined => {
    if (!contains(node.frame)) return undefined;
    for (let i = node.children.length - 1; i >= 0; i--) {
      const hit = visit(node.children[i] as AXNode);
      if (hit !== undefined) return hit;
    }
    return node;
  };
  const hit = visit(rendered.root);
  return hit === undefined ? undefined : rendered.byRef.get(hit.ref);
}

function measureWeb(node: WebNode): number {
  const children = node.children ?? [];
  if (node.tag === "select" || node.tag === "tr" || children.length === 0) return node.height ?? WEB_LEAF_HEIGHT;
  return children.reduce((sum, c) => sum + measureWeb(c) + PAD, PAD);
}

/**
 * Render a web page tree into a DOM tree (CSS pixels relative to the viewport).
 *
 * @param refFor   Allocates the stable DOM ref (`d<n>`) for a key.
 * @param focusKey Key of the focused element.
 */
export function renderDomTree(root: WebNode, refFor: (key: string) => string, focusKey: string | undefined, viewport: { w: number; h: number }): RenderedDom {
  const byRef = new Map<string, DomBinding>();
  const byKey = new Map<string, DomBinding>();

  const visit = (node: WebNode, rect: Rect, ancestors: WebNode[]): DomNode => {
    const password = (node.inputType ?? "").toLowerCase() === "password";
    const dom: DomNode = {
      ref: refFor(node.key),
      tag: node.tag,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.max(0, Math.round(rect.w)), h: Math.max(0, Math.round(rect.h)) },
      children: [],
    };
    if (node.role !== undefined) dom.role = node.role;
    if (node.name !== undefined) dom.name = node.name;
    if (password) dom.redacted = true;
    else if (node.value !== undefined) dom.value = node.value.slice(0, MAX_VALUE_CHARS);
    if (node.href !== undefined) dom.href = node.href;
    if (node.inputType !== undefined) dom.inputType = node.inputType;
    if (node.disabled === true) dom.disabled = true;
    if (node.checked !== undefined) dom.checked = node.checked;
    if (node.input !== undefined) dom.editable = true;
    if (focusKey !== undefined && node.key === focusKey) dom.focused = true;
    const binding: DomBinding = { web: node, dom, ancestors };
    byRef.set(dom.ref, binding);
    byKey.set(node.key, binding);

    const children = node.children ?? [];
    const lineage = [node, ...ancestors];
    if (node.tag === "tr") {
      const width = rect.w / Math.max(1, children.length);
      children.forEach((child, i) => dom.children.push(visit(child, { x: rect.x + i * width, y: rect.y, w: width, h: rect.h }, lineage)));
    } else if (node.tag === "select") {
      for (const child of children) dom.children.push(visit(child, { ...rect }, lineage));
    } else {
      let y = rect.y + PAD;
      for (const child of children) {
        const h = measureWeb(child);
        dom.children.push(visit(child, { x: rect.x + PAD, y, w: Math.max(0, rect.w - 2 * PAD), h }, lineage));
        y += h + PAD;
      }
    }
    return dom;
  };

  const height = Math.max(viewport.h, measureWeb(root));
  return { root: visit(root, { x: 0, y: 0, w: viewport.w, h: height }, []), byRef, byKey };
}
