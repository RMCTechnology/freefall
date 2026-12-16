/**
 * jsdom helpers: jsdom has no layout engine, so element rects come from a
 * `data-rect="x,y,w,h"` attribute (default 10,10,100,20; zero-size with
 * `data-rect="0,0,0,0"`).
 */
import { RefRegistry } from "../../src/content/refs.ts";
import { buildDomSnapshot } from "../../src/content/snapshot.ts";
import type { BuildSnapshotOptions, BuiltSnapshot } from "../../src/content/snapshot.ts";
import type { DomNode } from "@freefall/protocol";

/** Installs the fake layout on a window (top-level or iframe). */
export function installLayout(win: Window & typeof globalThis): void {
  win.Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element): DOMRect {
    const raw = this.getAttribute("data-rect");
    const [x, y, w, h] = (raw ?? "10,10,100,20").split(",").map(Number) as [number, number, number, number];
    return {
      x,
      y,
      width: w,
      height: h,
      left: x,
      top: y,
      right: x + w,
      bottom: y + h,
      toJSON() {
        return this;
      },
    } as DOMRect;
  };
}

/** Replaces the document body and installs the fake layout. */
export function setBody(html: string): void {
  installLayout(window);
  document.body.innerHTML = html;
}

/** Builds a snapshot of the current document. */
export function snap(registry = new RefRegistry(), extra: Partial<BuildSnapshotOptions> = {}): BuiltSnapshot {
  return buildDomSnapshot({ document, registry, tabId: 7, browser: "chrome", snapshotId: "s1", now: () => 1_000, ...extra });
}

/** Depth-first list of all nodes. */
export function flatten(root: DomNode): DomNode[] {
  const out: DomNode[] = [];
  const visit = (n: DomNode): void => {
    out.push(n);
    n.children.forEach(visit);
  };
  visit(root);
  return out;
}

/** Finds the first node matching `pred`. */
export function find(root: DomNode, pred: (n: DomNode) => boolean): DomNode | undefined {
  return flatten(root).find(pred);
}

/** Finds a node by accessible name. */
export function byName(root: DomNode, name: string): DomNode | undefined {
  return find(root, (n) => n.name === name);
}
