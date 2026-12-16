/**
 * Dependency-free baseline {@link ElementResolver} over an AX snapshot tree.
 * Production wiring should adapt the perception package's ranking behind the
 * same interface; this one is used for tests and as a safe default.
 */
import type { AXNode } from "@freefall/protocol";
import type { ElementLocator } from "@freefall/protocol";
import { fold, similarity } from "./text.ts";
import type { ElementResolver, LocatorQuery, ResolvedElement } from "./plan.ts";

function shortRole(role: string): string {
  return fold(role.replace(/^AX/, ""));
}

function labelOf(n: AXNode): string {
  return fold(n.label ?? n.description ?? n.placeholder ?? "");
}

function scoreNode(n: AXNode, loc: ElementLocator, ancestors: string[], windowFrame: AXNode["frame"]): number {
  if (!n.enabled) return 0;
  let score = 0;
  let weight = 0;
  if (loc.identifier !== undefined) {
    if (n.identifier === loc.identifier) return 1;
  }
  if (loc.label !== undefined && fold(loc.label) !== "") {
    const want = fold(loc.label);
    const have = labelOf(n);
    const valueText = fold(n.value ?? "");
    let s = have === "" ? 0 : have === want ? 1 : have.includes(want) || want.includes(have) ? 0.8 : similarity(have, want);
    if (s < 0.8 && valueText !== "" && (valueText === want || valueText.includes(want))) s = Math.max(s, 0.8);
    score += 0.55 * s;
    weight += 0.55;
  }
  if (loc.role !== undefined) {
    score += 0.2 * (shortRole(loc.role) === shortRole(n.role) ? 1 : 0);
    weight += 0.2;
  }
  if (loc.path !== undefined && loc.path.length > 0) {
    const want = loc.path.map(fold).filter((p) => p !== "");
    const have = new Set(ancestors);
    const hits = want.filter((w) => have.has(w)).length;
    score += 0.15 * (want.length === 0 ? 0 : hits / want.length);
    weight += 0.15;
  }
  if (loc.relativePosition !== undefined && windowFrame.w > 0 && windowFrame.h > 0) {
    const cx = (n.frame.x + n.frame.w / 2 - windowFrame.x) / windowFrame.w;
    const cy = (n.frame.y + n.frame.h / 2 - windowFrame.y) / windowFrame.h;
    const d = Math.hypot(cx - loc.relativePosition.x, cy - loc.relativePosition.y);
    score += 0.1 * Math.max(0, 1 - d * 2);
    weight += 0.1;
  }
  return weight === 0 ? 0 : score / weight;
}

/**
 * Create a resolver that searches the tree returned by `getRoot()` (called per
 * query, so it always sees the latest snapshot). Only AX locators are handled;
 * DOM locators need the browser bridge's own resolver.
 */
export function createSnapshotResolver(getRoot: () => AXNode | undefined): ElementResolver {
  return {
    async resolve(query: LocatorQuery): Promise<ResolvedElement | undefined> {
      if (query.locator.source !== "ax") return undefined;
      const root = getRoot();
      if (root === undefined) return undefined;
      let best: ResolvedElement | undefined;
      const walk = (n: AXNode, ancestors: string[]): void => {
        const s = scoreNode(n, query.locator, ancestors, root.frame);
        if (s > 0 && (best === undefined || s > best.score)) best = { ref: n.ref, score: s };
        const next = [...ancestors, labelOf(n), shortRole(n.role)].filter((x) => x !== "");
        for (const c of n.children) walk(c, next);
      };
      walk(root, []);
      return best;
    },
  };
}
