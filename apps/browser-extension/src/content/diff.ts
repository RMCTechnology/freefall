/**
 * Incremental DOM diffs: compares two snapshot trees by ref and produces the
 * minimal-ish list of {@link DomChange}s that turns the first into the second.
 *
 * Changes are ordered so they can be applied sequentially: all `remove`s
 * first, then `add`s (ascending index per parent), then `update`s. Moves are
 * `remove` + `add`; reorders keep the longest increasing run in place.
 */
import type { DomChange, DomNode, DomNodeField, DomNodePatch } from "@freefall/protocol";

/** Fields compared for `update` changes (everything except `ref`, `tag`, `children`). */
const PATCH_FIELDS = [
  "role",
  "name",
  "value",
  "href",
  "inputType",
  "rect",
  "disabled",
  "checked",
  "editable",
  "focused",
  "redacted",
] as const satisfies ReadonlyArray<keyof DomNodePatch>;

type PatchField = (typeof PATCH_FIELDS)[number];

/** Raised by {@link applyDomChanges} when a change does not fit the tree. */
export class DomDiffError extends Error {
  override readonly name = "DomDiffError";
}

/**
 * Computes the changes from `prev` to `next`. Returns `undefined` when the
 * trees are not comparable (different root element), in which case the
 * caller must send a full snapshot.
 */
export function diffDomTrees(prev: DomNode, next: DomNode): DomChange[] | undefined {
  if (prev.ref !== next.ref) return undefined;
  const prevByRef = new Map<string, DomNode>();
  indexTree(prev, prevByRef);

  const removes: DomChange[] = [];
  const adds: DomChange[] = [];
  const updates: DomChange[] = [];
  const stable = new Set<string>();

  const walk = (nextNode: DomNode, prevNode: DomNode): void => {
    stable.add(nextNode.ref);
    const update = diffFields(prevNode, nextNode);
    if (update !== undefined) updates.push(update);

    const prevPos = new Map<string, number>();
    prevNode.children.forEach((child, i) => prevPos.set(child.ref, i));
    const kept = nextNode.children.filter((child) => prevPos.has(child.ref));
    const inOrder = longestIncreasingRun(kept.map((child) => prevPos.get(child.ref) ?? 0));
    const keepRefs = new Set(inOrder.map((i) => kept[i]?.ref));

    nextNode.children.forEach((child, index) => {
      const prevChild = keepRefs.has(child.ref) ? prevByRef.get(child.ref) : undefined;
      if (prevChild !== undefined) walk(child, prevChild);
      else adds.push({ op: "add", parentRef: nextNode.ref, index, node: child });
    });
  };
  walk(next, prev);

  const collectRemoves = (prevNode: DomNode): void => {
    for (const child of prevNode.children) {
      if (stable.has(child.ref)) collectRemoves(child);
      else removes.push({ op: "remove", ref: child.ref });
    }
  };
  collectRemoves(prev);

  return [...removes, ...adds, ...updates];
}

/**
 * Applies `changes` to a copy of `root` and returns the new tree. Throws
 * {@link DomDiffError} when a change references an unknown ref.
 */
export function applyDomChanges(root: DomNode, changes: readonly DomChange[]): DomNode {
  const tree = structuredClone(root);
  const byRef = new Map<string, DomNode>();
  const parentOf = new Map<string, DomNode>();
  indexTree(tree, byRef, parentOf);

  for (const change of changes) {
    switch (change.op) {
      case "remove": {
        const parent = parentOf.get(change.ref);
        const node = byRef.get(change.ref);
        if (parent === undefined || node === undefined) throw new DomDiffError(`remove: unknown ref ${change.ref}`);
        parent.children.splice(parent.children.indexOf(node), 1);
        forEachNode(node, (n) => {
          byRef.delete(n.ref);
          parentOf.delete(n.ref);
        });
        break;
      }
      case "add": {
        const parent = byRef.get(change.parentRef);
        if (parent === undefined) throw new DomDiffError(`add: unknown parent ${change.parentRef}`);
        const node = structuredClone(change.node);
        const index = Math.min(change.index ?? parent.children.length, parent.children.length);
        parent.children.splice(index, 0, node);
        parentOf.set(node.ref, parent);
        indexTree(node, byRef, parentOf);
        break;
      }
      case "update": {
        const node = byRef.get(change.ref);
        if (node === undefined) throw new DomDiffError(`update: unknown ref ${change.ref}`);
        Object.assign(node, structuredClone(change.patch));
        for (const field of change.unset ?? []) delete node[field];
        break;
      }
    }
  }
  return tree;
}

/** Number of nodes in a tree. */
export function countNodes(root: DomNode): number {
  let n = 0;
  forEachNode(root, () => n++);
  return n;
}

function forEachNode(root: DomNode, visit: (node: DomNode) => void): void {
  const stack: DomNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as DomNode;
    visit(node);
    for (const child of node.children) stack.push(child);
  }
}

function indexTree(root: DomNode, byRef: Map<string, DomNode>, parentOf?: Map<string, DomNode>): void {
  byRef.set(root.ref, root);
  const stack: DomNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as DomNode;
    for (const child of node.children) {
      byRef.set(child.ref, child);
      parentOf?.set(child.ref, node);
      stack.push(child);
    }
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
    for (const key of keys) if (ra[key] !== rb[key]) return false;
    return true;
  }
  return false;
}

function diffFields(prev: DomNode, next: DomNode): DomChange | undefined {
  const patch: DomNodePatch = {};
  const unset: DomNodeField[] = [];
  let changed = false;
  for (const field of PATCH_FIELDS) {
    const before = prev[field];
    const after = next[field];
    if (sameValue(before, after)) continue;
    changed = true;
    if (after === undefined) unset.push(field as Exclude<PatchField, "rect">);
    else (patch as Record<string, unknown>)[field] = after;
  }
  if (!changed) return undefined;
  return unset.length > 0 ? { op: "update", ref: next.ref, patch, unset } : { op: "update", ref: next.ref, patch };
}

/**
 * Indices (into `values`) of one longest strictly increasing subsequence,
 * in ascending order. O(n log n).
 */
export function longestIncreasingRun(values: readonly number[]): number[] {
  const tails: number[] = [];
  const prevIndex = new Array<number>(values.length).fill(-1);
  for (let i = 0; i < values.length; i++) {
    const v = values[i] as number;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((values[tails[mid] as number] as number) < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIndex[i] = tails[lo - 1] as number;
    tails[lo] = i;
  }
  const out: number[] = [];
  let k = tails.length > 0 ? (tails[tails.length - 1] as number) : -1;
  while (k >= 0) {
    out.push(k);
    k = prevIndex[k] as number;
  }
  return out.reverse();
}
