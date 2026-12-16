/**
 * Maintained DOM state for one browser tab: a sanitised, indexed copy of the
 * latest {@link DomSnapshot} plus snapshot-to-snapshot change summaries.
 */
import type { DomNode, DomSnapshot } from "@freefall/protocol";
import { compareDomNodes, domAdded, domBrief, domRemoved, emptySummary, isNotableDom, type ChangeSummary } from "./changes.ts";
import { sanitizeDomTree } from "./sensitive.ts";

interface DomIndexEntry {
  node: DomNode;
  parent: DomNode | undefined;
}

/** Indexed, sanitised DOM snapshot of one tab. */
export class DomTree {
  readonly snapshot: DomSnapshot;
  private readonly index = new Map<string, DomIndexEntry>();

  private constructor(snapshot: DomSnapshot) {
    this.snapshot = snapshot;
    this.indexSubtree(snapshot.root, undefined);
  }

  /** Build from a snapshot (deep-copied, password/sensitive values removed). */
  static fromSnapshot(snapshot: DomSnapshot): DomTree {
    return new DomTree({
      ...snapshot,
      viewport: { ...snapshot.viewport },
      ...(snapshot.viewportOrigin !== undefined ? { viewportOrigin: { ...snapshot.viewportOrigin } } : {}),
      root: sanitizeDomTree(snapshot.root),
    });
  }

  get tabId(): number {
    return this.snapshot.tabId;
  }

  get size(): number {
    return this.index.size;
  }

  get(ref: string): DomNode | undefined {
    return this.index.get(ref)?.node;
  }

  has(ref: string): boolean {
    return this.index.has(ref);
  }

  parentOf(ref: string): DomNode | undefined {
    return this.index.get(ref)?.parent;
  }

  /** Ancestors, nearest first. */
  ancestors(ref: string): DomNode[] {
    const out: DomNode[] = [];
    let p = this.index.get(ref)?.parent;
    while (p !== undefined) {
      out.push(p);
      p = this.index.get(p.ref)?.parent;
    }
    return out;
  }

  /** The focused element, if any. */
  focusedNode(): DomNode | undefined {
    for (const e of this.index.values()) if (e.node.focused === true) return e.node;
    return undefined;
  }

  nodes(): IterableIterator<DomNode> {
    const it = this.index.values();
    return (function* () {
      for (const e of it) yield e.node;
    })();
  }

  private indexSubtree(node: DomNode, parent: DomNode | undefined): void {
    this.index.set(node.ref, { node, parent });
    for (const c of node.children) this.indexSubtree(c, node);
  }
}

function stripHash(url: string): string {
  const i = url.indexOf("#");
  return i === -1 ? url : url.slice(0, i);
}

/**
 * Summarise what changed between two DOM states of the same tab. A
 * navigation (URL change ignoring the fragment) resets refs, so only the
 * page change is reported.
 */
export function summarizeDomTrees(prev: DomTree | undefined, next: DomTree): ChangeSummary {
  const summary = emptySummary("dom", next.snapshot.snapshotId, prev?.snapshot.snapshotId);
  const ns = next.snapshot;
  if (prev === undefined || prev.tabId !== next.tabId || stripHash(prev.snapshot.url) !== stripHash(ns.url)) {
    summary.page = { fromUrl: prev?.snapshot.url, toUrl: ns.url, fromTitle: prev?.snapshot.title, toTitle: ns.title, navigated: true };
    return summary;
  }
  if (prev.snapshot.title !== ns.title) summary.page = { fromUrl: prev.snapshot.url, toUrl: ns.url, fromTitle: prev.snapshot.title, toTitle: ns.title, navigated: false };

  for (const node of next.nodes()) {
    const before = prev.get(node.ref);
    if (before === undefined) {
      const parent = next.parentOf(node.ref);
      if (parent !== undefined && !prev.has(parent.ref)) continue;
      if (isNotableDom(node) || hasNotable(node)) summary.added.push(domAdded(node, parent?.ref));
      else summary.layoutChanges++;
      continue;
    }
    const fields = compareDomNodes(before, node);
    if (fields.length > 0) summary.updated.push({ node: domBrief(node), fields });
  }
  for (const node of prev.nodes()) {
    if (next.has(node.ref)) continue;
    const parent = prev.parentOf(node.ref);
    if (parent !== undefined && !next.has(parent.ref)) continue;
    if (isNotableDom(node) || hasNotable(node)) summary.removed.push(domRemoved(node));
    else summary.layoutChanges++;
  }
  const pf = prev.focusedNode();
  const nf = next.focusedNode();
  if (pf?.ref !== nf?.ref) summary.focus = { from: pf !== undefined ? domBrief(pf) : undefined, to: nf !== undefined ? domBrief(nf) : undefined };
  return summary;
}

function hasNotable(node: DomNode): boolean {
  for (const c of node.children) if (isNotableDom(c) || hasNotable(c)) return true;
  return false;
}
