/**
 * Client-side helpers over `DomSnapshot` trees: lookup and an independent
 * implementation of `DomDiff` application (what the macOS client does with
 * `observation.dom.diff`), so diffs are checked against fresh snapshots
 * without reusing the extension's own code.
 */
import type { DomChange, DomNode, DomSnapshot } from "@freefall/protocol";

/** Every node of the tree in document order, root first. */
export function flatten(root: DomNode): DomNode[] {
  const out: DomNode[] = [];
  const walk = (node: DomNode): void => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

/** The single node matching `predicate`; throws when none or several match. */
export function findOne(snapshot: DomSnapshot | DomNode, predicate: (n: DomNode) => boolean, label: string): DomNode {
  const root = "root" in snapshot ? snapshot.root : snapshot;
  const matches = flatten(root).filter(predicate);
  if (matches.length !== 1) {
    throw new Error(`expected exactly one node for ${label}, found ${matches.length}: ${JSON.stringify(matches.map((m) => [m.ref, m.role, m.name]))}`);
  }
  return matches[0]!;
}

/** Node by exact accessible name (and optional role). */
export function byName(snapshot: DomSnapshot | DomNode, name: string, role?: string): DomNode {
  return findOne(snapshot, (n) => n.name === name && (role === undefined || n.role === role), `${role ?? "*"} "${name}"`);
}

/** Applies `changes` (remove -> add -> update order, as sent) to a deep copy of `root`. */
export function applyChanges(root: DomNode, changes: readonly DomChange[]): DomNode {
  const tree = structuredClone(root);
  const index = new Map<string, { node: DomNode; parent: DomNode | undefined }>();
  const reindex = (): void => {
    index.clear();
    const walk = (node: DomNode, parent: DomNode | undefined): void => {
      index.set(node.ref, { node, parent });
      for (const child of node.children) walk(child, node);
    };
    walk(tree, undefined);
  };
  reindex();
  for (const change of changes) {
    switch (change.op) {
      case "remove": {
        const entry = index.get(change.ref);
        if (entry?.parent === undefined) throw new Error(`remove of unknown or root ref ${change.ref}`);
        entry.parent.children = entry.parent.children.filter((c) => c.ref !== change.ref);
        reindex();
        break;
      }
      case "add": {
        const parent = index.get(change.parentRef)?.node;
        if (parent === undefined) throw new Error(`add under unknown ref ${change.parentRef}`);
        if (index.has(change.node.ref)) throw new Error(`add of a ref already present: ${change.node.ref}`);
        const at = change.index ?? parent.children.length;
        if (at > parent.children.length) throw new Error(`add index ${at} past end (${parent.children.length}) under ${change.parentRef}`);
        parent.children.splice(at, 0, structuredClone(change.node));
        reindex();
        break;
      }
      case "update": {
        const node = index.get(change.ref)?.node;
        if (node === undefined) throw new Error(`update of unknown ref ${change.ref}`);
        Object.assign(node, change.patch);
        for (const field of change.unset ?? []) delete (node as Partial<DomNode>)[field];
        break;
      }
    }
  }
  return tree;
}

/** Canonical JSON of a tree with keys sorted (for equality checks). */
export function canonical(node: DomNode): string {
  const sort = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sort);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, sort(v)]),
      );
    }
    return value;
  };
  return JSON.stringify(sort(node));
}
