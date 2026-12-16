/**
 * Maintained AX state: a sanitised, indexed copy of the latest snapshot that
 * incremental {@link AXDiff}s are applied to, producing change summaries.
 */
import type { AppContext, AXDiff, AXNode, AXNodePatch, AXSnapshot } from "@freefall/protocol";
import {
  appBrief,
  axAdded,
  axBrief,
  axRemoved,
  compareAxNodes,
  emptySummary,
  isNotableAx,
  type ChangeSummary,
  type FieldChange,
  type NodeBrief,
  type UpdatedChange,
} from "./changes.ts";
import { axValueHidden, sanitizeAxTree } from "./sensitive.ts";

interface IndexEntry {
  node: AXNode;
  parent: AXNode | undefined;
}

/** Result of {@link AxTree.applyDiff}. */
export type AxDiffResult =
  | { ok: true; summary: ChangeSummary }
  /** `base_mismatch`: the diff is not based on the current state; nothing was applied. */
  | { ok: false; reason: "base_mismatch" }
  /**
   * `inconsistent`: the diff referenced unknown elements; everything that could
   * be applied was, but the state should be refreshed with a full snapshot.
   */
  | { ok: false; reason: "inconsistent"; summary: ChangeSummary; problems: string[] };

/**
 * Indexed, mutable AX state for one session. All values of secure/sensitive
 * fields are stripped on the way in, so nothing downstream can leak them.
 */
export class AxTree {
  /** Id of the state (snapshot or last applied diff). */
  snapshotId: string;
  app: AppContext;
  focusedRef: string | undefined;
  capturedAt: number;
  truncated: boolean;
  root: AXNode;
  private readonly index = new Map<string, IndexEntry>();

  private constructor(snapshot: AXSnapshot, root: AXNode) {
    this.snapshotId = snapshot.snapshotId;
    this.app = { ...snapshot.app };
    this.capturedAt = snapshot.capturedAt;
    this.truncated = snapshot.truncated;
    this.root = root;
    this.indexSubtree(root, undefined);
    this.focusedRef = snapshot.focusedRef !== undefined && this.index.has(snapshot.focusedRef) ? snapshot.focusedRef : this.findFocusedByFlag(root);
  }

  /** Build state from a snapshot (deep-copied and sanitised; the input is not retained). */
  static fromSnapshot(snapshot: AXSnapshot): AxTree {
    return new AxTree(snapshot, sanitizeAxTree(snapshot.root));
  }

  /** Number of indexed nodes. */
  get size(): number {
    return this.index.size;
  }

  /** Node by ref. */
  get(ref: string): AXNode | undefined {
    return this.index.get(ref)?.node;
  }

  /** True when the ref exists in the current state. */
  has(ref: string): boolean {
    return this.index.has(ref);
  }

  /** Parent node of a ref. */
  parentOf(ref: string): AXNode | undefined {
    return this.index.get(ref)?.parent;
  }

  /** Ancestors of a ref, nearest first. */
  ancestors(ref: string): AXNode[] {
    const out: AXNode[] = [];
    let p = this.index.get(ref)?.parent;
    while (p !== undefined) {
      out.push(p);
      p = this.index.get(p.ref)?.parent;
    }
    return out;
  }

  /** The focused node, if known. */
  focusedNode(): AXNode | undefined {
    return this.focusedRef === undefined ? undefined : this.get(this.focusedRef);
  }

  /** Iterate every node (pre-order not guaranteed). */
  nodes(): IterableIterator<AXNode> {
    const it = this.index.values();
    return (function* () {
      for (const e of it) yield e.node;
    })();
  }

  /** Read-only snapshot view of the current state (shares nodes; do not mutate). */
  toSnapshot(): AXSnapshot {
    return {
      snapshotId: this.snapshotId,
      app: this.app,
      ...(this.focusedRef !== undefined ? { focusedRef: this.focusedRef } : {}),
      root: this.root,
      capturedAt: this.capturedAt,
      truncated: this.truncated,
      nodeCount: this.index.size,
    };
  }

  /**
   * Apply an incremental diff. Changes are applied in order. The resulting
   * summary lists notable additions/removals/updates and focus/app changes.
   */
  applyDiff(diff: AXDiff): AxDiffResult {
    if (diff.baseSnapshotId !== this.snapshotId) return { ok: false, reason: "base_mismatch" };
    const summary = emptySummary("ax", diff.snapshotId, this.snapshotId);
    const problems: string[] = [];
    const prevFocus = this.focusedNode();
    const prevFocusBrief = prevFocus !== undefined ? axBrief(prevFocus) : undefined;
    let focusRef = this.focusedRef;

    // Track per-ref outcome so add-then-update / add-then-remove collapse sensibly.
    const added = new Map<string, { node: AXNode; parentRef: string }>();
    const removed = new Map<string, ReturnType<typeof axRemoved>>();
    const updates = new Map<string, { before: AXNode }>();
    const insideAdded = (ref: string): boolean => {
      for (let p = this.index.get(ref)?.parent; p !== undefined; p = this.index.get(p.ref)?.parent) if (added.has(p.ref)) return true;
      return false;
    };

    for (const change of diff.changes) {
      switch (change.op) {
        case "add": {
          const parent = this.get(change.parentRef);
          if (parent === undefined) {
            problems.push(`add: unknown parent ${change.parentRef}`);
            break;
          }
          const node = sanitizeAxTree(change.node);
          const existing = this.index.get(node.ref);
          if (existing !== undefined) {
            if (existing.node === this.root) {
              problems.push(`add: cannot replace root ${node.ref}`);
              break;
            }
            this.detach(existing);
          }
          const idx = change.index === undefined ? parent.children.length : Math.min(change.index, parent.children.length);
          parent.children.splice(idx, 0, node);
          this.indexSubtree(node, parent);
          if (removed.has(node.ref)) removed.delete(node.ref);
          added.set(node.ref, { node, parentRef: parent.ref });
          const focusedInside = this.findFocusedByFlag(node);
          if (focusedInside !== undefined) focusRef = focusedInside;
          break;
        }
        case "remove": {
          const entry = this.index.get(change.ref);
          if (entry === undefined) break; // Idempotent.
          if (entry.parent === undefined) {
            problems.push(`remove: cannot remove root ${change.ref}`);
            break;
          }
          if (added.has(change.ref)) added.delete(change.ref);
          else if (!insideAdded(change.ref)) removed.set(change.ref, axRemoved(entry.node));
          this.detach(entry);
          if (focusRef !== undefined && !this.index.has(focusRef)) focusRef = undefined;
          break;
        }
        case "update": {
          const entry = this.index.get(change.ref);
          if (entry === undefined) {
            problems.push(`update: unknown ref ${change.ref}`);
            break;
          }
          if (!added.has(change.ref) && !updates.has(change.ref) && !insideAdded(change.ref)) updates.set(change.ref, { before: { ...entry.node, children: [] } });
          applyPatch(entry.node, change.patch);
          if (change.patch.focused === true) focusRef = change.ref;
          else if (change.patch.focused === false && focusRef === change.ref) focusRef = undefined;
          break;
        }
      }
    }

    if (diff.focusedRef !== undefined) {
      if (this.index.has(diff.focusedRef)) focusRef = diff.focusedRef;
      else problems.push(`focusedRef ${diff.focusedRef} unknown`);
    }
    if (focusRef !== this.focusedRef) {
      const old = this.focusedRef !== undefined ? this.get(this.focusedRef) : undefined;
      if (old !== undefined && old.ref !== focusRef) old.focused = false;
      const now = focusRef !== undefined ? this.get(focusRef) : undefined;
      if (now !== undefined) now.focused = true;
      this.focusedRef = focusRef;
    }

    // App / window changes.
    if (diff.app !== undefined) {
      if (diff.app.bundleId !== this.app.bundleId || diff.app.pid !== this.app.pid) summary.app = { from: appBrief(this.app), to: appBrief(diff.app) };
      if (diff.app.windowTitle !== this.app.windowTitle) summary.windowTitle = { from: this.app.windowTitle, to: diff.app.windowTitle };
      this.app = { ...diff.app };
    }

    // Assemble the summary.
    for (const [ref, a] of added) {
      if (!this.index.has(ref)) continue;
      if (insideAdded(ref)) continue; // Reported as part of its added ancestor.
      if (isNotableAx(a.node) || subtreeHasNotable(a.node)) summary.added.push(axAdded(a.node, a.parentRef));
      else summary.layoutChanges++;
    }
    for (const [ref, r] of removed) {
      if (added.has(ref)) continue;
      if (r.node.interactive || r.node.surface || r.node.name !== undefined || r.descendants > 0) summary.removed.push(r);
      else summary.layoutChanges++;
    }
    for (const [ref, u] of updates) {
      const now = this.get(ref);
      if (now === undefined) continue;
      const fields = compareAxNodes(u.before, now);
      if (fields.length === 0) {
        summary.layoutChanges++;
        continue;
      }
      summary.updated.push({ node: axBrief(now), fields } satisfies UpdatedChange);
    }

    const focusNow = this.focusedNode();
    if ((prevFocusBrief?.ref ?? undefined) !== (focusNow?.ref ?? undefined)) {
      summary.focus = { from: prevFocusBrief, to: focusNow !== undefined ? axBrief(focusNow) : undefined };
    }

    this.snapshotId = diff.snapshotId;
    this.capturedAt = diff.capturedAt;
    if (problems.length > 0) return { ok: false, reason: "inconsistent", summary, problems };
    return { ok: true, summary };
  }

  private indexSubtree(node: AXNode, parent: AXNode | undefined): void {
    this.index.set(node.ref, { node, parent });
    for (const c of node.children) this.indexSubtree(c, node);
  }

  private unindexSubtree(node: AXNode): void {
    this.index.delete(node.ref);
    for (const c of node.children) this.unindexSubtree(c);
  }

  private detach(entry: IndexEntry): void {
    if (entry.parent !== undefined) {
      const i = entry.parent.children.indexOf(entry.node);
      if (i >= 0) entry.parent.children.splice(i, 1);
    }
    this.unindexSubtree(entry.node);
  }

  private findFocusedByFlag(node: AXNode): string | undefined {
    if (node.focused) return node.ref;
    for (const c of node.children) {
      const r = this.findFocusedByFlag(c);
      if (r !== undefined) return r;
    }
    return undefined;
  }
}

function subtreeHasNotable(node: AXNode): boolean {
  for (const c of node.children) if (isNotableAx(c) || subtreeHasNotable(c)) return true;
  return false;
}

/** Apply a patch in place; values of secure/sensitive fields are dropped. */
function applyPatch(node: AXNode, patch: AXNodePatch): void {
  for (const key of Object.keys(patch) as (keyof AXNodePatch)[]) {
    const v = patch[key];
    if (v === undefined) continue;
    (node as unknown as Record<string, unknown>)[key] = key === "frame" ? { ...(v as AXNode["frame"]) } : key === "actions" ? (v as string[]).slice() : v;
  }
  if (node.value !== undefined && axValueHidden(node)) {
    delete node.value;
    delete node.valueTruncated;
  }
}

/**
 * Summarise the difference between two full states (used when a new full
 * snapshot replaces the maintained state, e.g. after an action). Elements
 * are matched by ref, which the client keeps stable across snapshots.
 */
export function summarizeAxTrees(prev: AxTree, next: AxTree): ChangeSummary {
  const summary = emptySummary("ax", next.snapshotId, prev.snapshotId);
  if (prev.app.bundleId !== next.app.bundleId || prev.app.pid !== next.app.pid) summary.app = { from: appBrief(prev.app), to: appBrief(next.app) };
  if (prev.app.windowTitle !== next.app.windowTitle) summary.windowTitle = { from: prev.app.windowTitle, to: next.app.windowTitle };
  if (summary.app !== undefined) {
    // A different app: element-level detail is noise.
    const f = next.focusedNode();
    summary.focus = { from: prev.focusedNode() !== undefined ? axBrief(prev.focusedNode()!) : undefined, to: f !== undefined ? axBrief(f) : undefined };
    return summary;
  }
  for (const node of next.nodes()) {
    const before = prev.get(node.ref);
    if (before === undefined) {
      const parent = next.parentOf(node.ref);
      if (parent !== undefined && !prev.has(parent.ref)) continue; // Part of an added subtree.
      if (isNotableAx(node) || subtreeHasNotable(node)) summary.added.push(axAdded(node, parent?.ref));
      else summary.layoutChanges++;
      continue;
    }
    const fields: FieldChange[] = compareAxNodes(before, node);
    if (fields.length > 0) summary.updated.push({ node: axBrief(node), fields });
  }
  for (const node of prev.nodes()) {
    if (next.has(node.ref)) continue;
    const parent = prev.parentOf(node.ref);
    if (parent !== undefined && !next.has(parent.ref)) continue; // Part of a removed subtree.
    const r = axRemoved(node);
    if (r.node.interactive || r.node.surface || r.node.name !== undefined || r.descendants > 0) summary.removed.push(r);
    else summary.layoutChanges++;
  }
  const pf = prev.focusedNode();
  const nf = next.focusedNode();
  if (pf?.ref !== nf?.ref) summary.focus = { from: pf !== undefined ? axBrief(pf) : undefined, to: nf !== undefined ? axBrief(nf) : undefined };
  return summary;
}

export type { NodeBrief };
