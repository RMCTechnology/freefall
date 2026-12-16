/**
 * Compact AX tree serialisation for the planner (FR-06, NFR-02).
 *
 * Output is one line per kept element, indented by structure:
 *
 * ```
 * app "Mail" (com.apple.mail) · window "New Message" · snapshot ax-2
 * [e1] window "New Message"
 *   [e5] button "Send"
 *   [e2] textfield "To:" value=""
 *   [e3] textfield "Subject:" value="" (focused)
 *   [e6] securefield "Password" (secure)
 * ```
 *
 * Only non-default states are printed (`disabled`, `focused`, `selected`,
 * `checked`, ...), so an element without flags is enabled.
 *
 * Pruning: invisible (zero-size) leaves, offscreen subtrees (outside the
 * window or an enclosing scroll area), scroll bars/splitters, unlabelled
 * layout groups (collapsed, children promoted), decorative images, empty
 * containers and duplicate static text. Under a token budget, the focus path
 * is always kept and interactive elements, modal surfaces, the focused window
 * and elements near the focus win; the rest is summarised as `… N more`.
 */
import type { AXNode, AXSnapshot, Rect } from "@freefall/protocol";
import { centerDistance, INFINITE_RECT, intersectRect, isEmptyRect, rectArea, rectsOverlap } from "./geometry.ts";
import { makeEntry, renderEntries, type LineEntry } from "./layout.ts";
import {
  axShortRole,
  isAxDroppedRole,
  isAxInteractive,
  isAxLayoutRole,
  isAxOpaqueRole,
  isAxSurface,
  isAxTextInput,
  isAxTextRole,
  isAxWindowRole,
} from "./roles.ts";
import { axValueHidden, isSecureAxNode, isSensitiveLabel } from "./sensitive.ts";
import { collapseWhitespace, quoteText } from "./text.ts";

/** Characters kept free for the footer line when a character budget is set. */
const FOOTER_RESERVE_CHARS = 120;

/** Options for {@link serializeAx}. */
export interface AxSerializeOptions {
  /** Token budget for the element lines (default 3000). */
  maxTokens?: number | undefined;
  /** Optional character budget, enforced together with `maxTokens`. */
  maxChars?: number | undefined;
  /** Max characters of a value before it is cut (default 160). */
  maxValueChars?: number | undefined;
  /** Max characters of a label (default 120). */
  maxLabelChars?: number | undefined;
  /** Keep elements outside the visible window/scroll area (default false). */
  includeOffscreen?: boolean | undefined;
  /** Render the menu bar (low priority; default true). */
  includeMenuBar?: boolean | undefined;
  /** Render web areas as one line (use when the page DOM is rendered separately). */
  collapseWebAreas?: boolean | undefined;
  /** Prepend the `app … · window … · snapshot …` header line (default true). */
  includeHeader?: boolean | undefined;
  /** Clip used when the root has no frame (e.g. an `AXApplication` root). */
  screenBounds?: Rect | undefined;
  /** Nodes deeper than this are not rendered (default 128). */
  maxDepth?: number | undefined;
}

/** Result of a serialisation. */
export interface SerializeResult {
  /** The rendered text (header, element lines, markers, footer). */
  text: string;
  /** Estimated tokens of `text`. */
  tokens: number;
  chars: number;
  /** Elements that survived pruning (candidates for rendering). */
  totalElements: number;
  /** Elements actually rendered. */
  renderedElements: number;
  /** Candidates dropped to fit the budget. */
  omittedByBudget: number;
  /** Nodes hidden because they were outside the visible area. */
  prunedOffscreen: number;
  /** Nodes hidden because they were zero-size, decorative or structural noise. */
  prunedInvisible: number;
  /** Static text lines dropped as duplicates. */
  deduped: number;
  /** True when anything was cut (budget, depth or client-side truncation). */
  truncated: boolean;
  /** Refs rendered, in output order. */
  refs: string[];
}

const DEFAULT_MAX_TOKENS = 3000;

/** Options for {@link axNodeLine}. */
export interface AxLineOptions {
  maxValueChars?: number | undefined;
  maxLabelChars?: number | undefined;
}

/** Primary human text of a node: label, else description, else (for static text) value. */
export function axNodeText(node: AXNode): string | undefined {
  if (isAxTextRole(node.role) && node.value !== undefined && node.value.trim() !== "" && !axValueHidden(node)) return node.value;
  if (node.label !== undefined && node.label.trim() !== "") return node.label;
  if (node.description !== undefined && node.description.trim() !== "") return node.description;
  if (node.role === "AXStaticText" && node.value !== undefined && !axValueHidden(node)) return node.value;
  return undefined;
}

function isToggleRole(node: AXNode): boolean {
  return node.role === "AXCheckBox" || node.role === "AXRadioButton" || node.subrole === "AXSwitch" || node.subrole === "AXToggle" || node.role === "AXSwitch";
}

/**
 * Render a single AX node as a compact line, e.g.
 * `[e3] textfield "Subject:" value="" (focused)`. Secure and sensitive
 * fields never include a value.
 */
export function axNodeLine(node: AXNode, options: AxLineOptions = {}, extraFlags?: string): string {
  const maxValue = options.maxValueChars ?? 160;
  const maxLabel = options.maxLabelChars ?? 120;
  const secure = isSecureAxNode(node);
  const hidden = secure || axValueHidden(node);
  const textRole = isAxTextRole(node.role);
  const text = axNodeText(node);
  let line = `[${node.ref}] ${axShortRole(node.role, node.subrole)}`;
  if (text !== undefined) line += ` ${quoteText(text, textRole ? maxValue : maxLabel)}`;

  // Secondary description when it adds information.
  if (node.description !== undefined && node.label !== undefined && node.description !== node.label && node.description.trim() !== "") {
    line += ` desc=${quoteText(node.description, 80)}`;
  } else if (text === undefined && node.identifier !== undefined && node.identifier !== "") {
    line += ` id=${quoteText(node.identifier, 60)}`;
  }

  const flags: string[] = [];
  if (isToggleRole(node)) {
    if (node.value === "1") flags.push("checked");
    else if (node.value === "2") flags.push("mixed");
    else if (node.value === "0") flags.push("unchecked");
  } else if (!hidden && node.value !== undefined && !textRole) {
    const isInput = isAxTextInput(node);
    if (isInput || (node.value !== "" && node.value !== text)) {
      line += ` value=${quoteText(node.value, maxValue)}`;
      if (node.valueTruncated === true) flags.push("value cut");
    }
  } else if (!hidden && node.value === undefined && isAxTextInput(node) && node.placeholder !== undefined && node.placeholder !== "") {
    line += ` placeholder=${quoteText(node.placeholder, 60)}`;
  }
  if (!hidden && node.placeholder !== undefined && node.placeholder !== "" && node.value === "" && isAxTextInput(node)) {
    line += ` placeholder=${quoteText(node.placeholder, 60)}`;
  }

  if (node.focused) flags.push("focused");
  if (!node.enabled) flags.push("disabled");
  if (node.selected === true) flags.push("selected");
  if (node.expanded === true) flags.push("expanded");
  else if (node.expanded === false) flags.push("collapsed");
  if (secure) flags.push("secure");
  else if (hidden && (isSensitiveLabel(node.label) || isSensitiveLabel(node.placeholder))) flags.push("sensitive");
  if (isAxLayoutRole(node.role) && isAxInteractive(node)) flags.push("clickable");
  if (extraFlags !== undefined) flags.push(extraFlags);
  if (flags.length > 0) line += ` (${flags.join(", ")})`;
  return line;
}

/** Find the focused node's path (root first). Uses `focusedRef`, else the first node with `focused: true`. */
export function findAxFocusPath(root: AXNode, focusedRef?: string): AXNode[] {
  const path: AXNode[] = [];
  const visit = (node: AXNode): boolean => {
    path.push(node);
    if (focusedRef !== undefined ? node.ref === focusedRef : node.focused) return true;
    for (const child of node.children) if (visit(child)) return true;
    path.pop();
    return false;
  };
  if (visit(root)) return path;
  if (focusedRef !== undefined) {
    // Stale focusedRef: fall back to the focused flag.
    path.length = 0;
    return findAxFocusPath(root);
  }
  return [];
}

function findTextLeaf(node: AXNode, ref: string): AXNode | undefined {
  if (node.ref === ref) return node;
  for (const c of node.children) {
    const hit = findTextLeaf(c, ref);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function countSubtree(node: AXNode): number {
  let count = 1;
  for (const c of node.children) count += countSubtree(c);
  return count;
}

const FLAG_FOCUS_WINDOW = 1;
const FLAG_SURFACE = 2;
const FLAG_MENUBAR = 4;
const FLAG_IN_ROW = 8;

/**
 * Serialise an AX snapshot (or any object with its shape) into compact text.
 * Pure and allocation-light: a 5,000-node tree renders in a few milliseconds.
 */
export function serializeAx(
  snapshot: Pick<AXSnapshot, "root" | "app" | "snapshotId" | "truncated"> & { focusedRef?: string | undefined },
  options: AxSerializeOptions = {},
): SerializeResult {
  const lineOptions: AxLineOptions = { maxValueChars: options.maxValueChars, maxLabelChars: options.maxLabelChars };
  const includeOffscreen = options.includeOffscreen ?? false;
  const includeMenuBar = options.includeMenuBar ?? true;
  const collapseWebAreas = options.collapseWebAreas ?? false;
  const maxDepth = options.maxDepth ?? 128;

  const focusPath = findAxFocusPath(snapshot.root, snapshot.focusedRef);
  const pinnedRefs = new Set<string>();
  for (const n of focusPath) pinnedRefs.add(n.ref);
  const focusNode = focusPath.length > 0 ? focusPath[focusPath.length - 1] : undefined;
  const focusFrame = focusNode !== undefined && !isEmptyRect(focusNode.frame) ? focusNode.frame : undefined;
  let focusWindowRef: string | undefined;
  for (const n of focusPath) {
    if (n.role === "AXWindow") {
      focusWindowRef = n.ref;
      break;
    }
  }
  if (focusWindowRef === undefined) {
    if (snapshot.root.role === "AXWindow") focusWindowRef = snapshot.root.ref;
    else focusWindowRef = snapshot.root.children.find((c) => c.role === "AXWindow")?.ref;
  }

  const entries: LineEntry[] = [];
  let prunedOffscreen = 0;
  let prunedInvisible = 0;
  let deduped = 0;
  let depthCut = false;
  const siblingTexts = new Map<number, Set<string>>();
  const entryKeys: string[] = [];
  const entryIsText: boolean[] = [];

  const priorityOf = (node: AXNode, flags: number, interactive: boolean): number => {
    let p: number;
    if ((flags & FLAG_IN_ROW) !== 0) p = interactive || isAxTextRole(node.role) ? 45 : 18; // Cells of a list/table row.
    else if (isAxTextInput(node)) p = 70;
    else if (interactive) p = 60;
    else if (isAxSurface(node)) p = 55;
    else if (node.role === "AXHeading") p = 40;
    else if (isAxTextRole(node.role)) p = 25;
    else p = 18;
    if ((flags & FLAG_FOCUS_WINDOW) !== 0) p += 30;
    if ((flags & FLAG_SURFACE) !== 0) p += 25;
    if ((flags & FLAG_MENUBAR) !== 0) p -= 45;
    if (!node.enabled) p -= 10;
    if (focusFrame !== undefined && !isEmptyRect(node.frame)) p += 40 / (1 + centerDistance(node.frame, focusFrame) / 200);
    return p;
  };

  // Per-entry bookkeeping, kept in step with `entries`.
  const childCounts: number[] = [];
  const penalties: number[] = [];
  const popEntry = (): void => {
    const e = entries.pop();
    entryKeys.pop();
    entryIsText.pop();
    childCounts.pop();
    penalties.pop();
    if (e !== undefined && e.parent !== -1) childCounts[e.parent]!--;
  };

  const emit = (node: AXNode, depth: number, parent: number, flags: number, interactive: boolean, extra?: string): number => {
    const pinned = pinnedRefs.has(node.ref);
    const text = axNodeText(node);
    const key = text === undefined ? "" : collapseWhitespace(text).toLowerCase();
    const isText = isAxTextRole(node.role) && node.children.length === 0;
    // A static-text caption immediately followed by the control it labels ("To:" + field "To:") is redundant.
    const last = entries.length - 1;
    if (!isText && key !== "" && last >= 0 && entryIsText[last] === true && entries[last]!.parent === parent && entryKeys[last] === key && !entries[last]!.pinned) {
      popEntry();
      deduped++;
    }
    // Items far down long lists rank lower, so a budget keeps a sample of every region.
    const ordinal = parent === -1 ? 0 : childCounts[parent]!++;
    const penalty = Math.min(25, (parent === -1 ? 0 : penalties[parent]!) + Math.min(15, ordinal * 0.5));
    const priority = pinned ? 1e9 : priorityOf(node, flags, interactive) - penalty;
    entries.push(makeEntry(axNodeLine(node, lineOptions, extra), depth, parent, priority, node.ref, pinned));
    entryKeys.push(key);
    entryIsText.push(isText);
    childCounts.push(0);
    penalties.push(penalty);
    return entries.length - 1;
  };

  const walk = (node: AXNode, depth: number, parent: number, clip: Rect, flags: number, isRoot: boolean): void => {
    const onFocusPath = pinnedRefs.has(node.ref);
    if (!onFocusPath && isAxDroppedRole(node.role)) {
      prunedInvisible += countSubtree(node);
      return;
    }
    if (depth > maxDepth && !onFocusPath) {
      depthCut = true;
      return;
    }
    if (!includeMenuBar && node.role === "AXMenuBar" && !onFocusPath) return;

    let childFlags = flags;
    if (node.ref === focusWindowRef) childFlags |= FLAG_FOCUS_WINDOW;
    if (isAxSurface(node)) childFlags |= FLAG_SURFACE;
    if (node.role === "AXMenuBar") childFlags |= FLAG_MENUBAR;
    if (node.role === "AXRow") childFlags |= FLAG_IN_ROW;
    if (node.role === "AXMenu" && node.children.length > 0) childFlags &= ~FLAG_MENUBAR;

    const zeroSize = isEmptyRect(node.frame);
    // Visibility: zero-size leaves are invisible; offscreen subtrees are skipped.
    if (!isRoot && !onFocusPath) {
      if (zeroSize && node.children.length === 0) {
        prunedInvisible++;
        return;
      }
      if (!includeOffscreen && !zeroSize && !rectsOverlap(node.frame, clip)) {
        prunedOffscreen += countSubtree(node);
        return;
      }
    }
    let childClip = clip;
    if (!zeroSize && (isRoot || isAxWindowRole(node.role) || node.role === "AXScrollArea" || isAxSurface(node))) {
      childClip = isRoot ? node.frame : intersectRect(clip, node.frame);
    }

    const interactive = isAxInteractive(node);
    const text = axNodeText(node);
    const textRole = isAxTextRole(node.role);

    // Web areas: one line when page content is rendered from the DOM.
    if (collapseWebAreas && node.role === "AXWebArea" && !isRoot) {
      emit(node, depth, parent, flags, interactive, "page content: see DOM");
      return;
    }

    // Static text: drop empties and duplicates of the parent label, the previous line or a sibling.
    if (textRole && !onFocusPath && node.children.length === 0) {
      if (text === undefined || text.trim() === "") {
        prunedInvisible++;
        return;
      }
      const key = collapseWhitespace(text).toLowerCase();
      const lastKey = entryKeys.length > 0 ? entryKeys[entryKeys.length - 1] : undefined;
      if ((parent !== -1 && entryKeys[parent] === key) || lastKey === key) {
        deduped++;
        return;
      }
      let seen = siblingTexts.get(parent);
      if (seen === undefined) {
        seen = new Set();
        siblingTexts.set(parent, seen);
      }
      if (seen.has(key)) {
        deduped++;
        return;
      }
      seen.add(key);
      emit(node, depth, parent, flags, interactive);
      return;
    }

    // Decorative images.
    if (node.role === "AXImage" && text === undefined && !interactive && !onFocusPath && node.children.length === 0) {
      prunedInvisible++;
      return;
    }

    const layout = isAxLayoutRole(node.role) && !interactive && !isAxSurface(node) && (node.value === undefined || node.value === "");
    // Empty decorative layout leaves (no children, no real label). Large ones hide
    // content from AX (canvas, video): keep them with their frame so points can target them.
    if (layout && !isRoot && !onFocusPath && node.children.length === 0 && (node.label === undefined || node.label.trim() === "")) {
      const clipArea = clip.w < 1e8 ? rectArea(clip) : 0;
      if (isAxOpaqueRole(node.role) && clipArea > 0 && rectArea(intersectRect(node.frame, clip)) >= clipArea * 0.25) {
        const f = node.frame;
        emit(node, depth, parent, flags, interactive, `opaque content at ${Math.round(f.x)},${Math.round(f.y)} ${Math.round(f.w)}x${Math.round(f.h)}`);
        return;
      }
      prunedInvisible++;
      return;
    }

    // Collapse unlabelled layout containers: children are promoted.
    const collapsible = layout && !isRoot && !onFocusPath && text === undefined;
    if (collapsible || (zeroSize && !isRoot && !onFocusPath && !interactive)) {
      if (node.children.length === 0) {
        prunedInvisible++;
        return;
      }
      for (const child of node.children) walk(child, depth, parent, childClip, childFlags, false);
      return;
    }

    const idx = emit(node, depth, parent, flags, interactive);
    const before = entries.length;
    for (const child of node.children) walk(child, depth + 1, idx, childClip, childFlags, false);

    // Containers whose content was entirely pruned carry no information.
    const isContainerOnly = !interactive && !textRole && !isAxSurface(node) && (node.value === undefined || node.value === "");
    if (entries.length === before && !isRoot && !onFocusPath && isContainerOnly && (node.children.length > 0 || text === undefined)) {
      popEntry();
      siblingTexts.delete(idx);
      prunedInvisible++;
      return;
    }
    // An unnamed row/button whose only content is one text: fold the text into its line.
    if (
      entries.length === before + 1 &&
      text === undefined &&
      !isRoot &&
      entryIsText[before] === true &&
      entries[before]!.parent === idx &&
      !entries[before]!.pinned
    ) {
      const leaf = findTextLeaf(node, entries[before]!.ref);
      const childText = leaf !== undefined ? axNodeText(leaf) : undefined;
      if (childText !== undefined) {
        popEntry();
        deduped++;
        const merged = makeEntry(axNodeLine({ ...node, label: childText }, lineOptions), entries[idx]!.depth, entries[idx]!.parent, entries[idx]!.priority, node.ref, entries[idx]!.pinned);
        entries[idx] = merged;
        entryKeys[idx] = collapseWhitespace(childText).toLowerCase();
      }
    }
  };

  const rootClip = !isEmptyRect(snapshot.root.frame) ? snapshot.root.frame : (options.screenBounds ?? INFINITE_RECT);
  walk(snapshot.root, 0, -1, rootClip, 0, true);

  const header = (options.includeHeader ?? true) ? axHeader(snapshot) : undefined;
  // The character budget covers the whole text: leave room for the header and a footer.
  const elementChars = options.maxChars === undefined ? undefined : Math.max(0, options.maxChars - (header?.length ?? 0) - FOOTER_RESERVE_CHARS);
  const rendered = renderEntries(entries, { maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS, maxChars: elementChars });

  const out: string[] = [];
  if (header !== undefined) out.push(header);
  for (const l of rendered.lines) out.push(l);
  const footer: string[] = [];
  if (rendered.omittedCount > 0) footer.push(`budget: showing ${rendered.renderedCount} of ${entries.length} elements`);
  if (prunedOffscreen > 0) footer.push(`${prunedOffscreen} offscreen ${prunedOffscreen === 1 ? "element" : "elements"} hidden; scroll to reveal`);
  if (snapshot.truncated) footer.push("tree truncated at capture limit");
  if (depthCut) footer.push("deep elements cut");
  if (footer.length > 0) out.push(`(${footer.join("; ")})`);

  const text = out.join("\n");
  let tokens = rendered.tokens;
  if (out.length > rendered.lines.length) tokens += Math.ceil((text.length - rendered.chars) / 3.5);
  return {
    text,
    tokens,
    chars: text.length,
    totalElements: entries.length,
    renderedElements: rendered.renderedCount,
    omittedByBudget: rendered.omittedCount,
    prunedOffscreen,
    prunedInvisible,
    deduped,
    truncated: rendered.omittedCount > 0 || snapshot.truncated || depthCut,
    refs: rendered.refs,
  };
}

/** Header line naming the app, window and snapshot. */
export function axHeader(snapshot: Pick<AXSnapshot, "app" | "snapshotId">): string {
  let header = `app ${quoteText(snapshot.app.name, 80)} (${snapshot.app.bundleId})`;
  if (snapshot.app.windowTitle !== undefined && snapshot.app.windowTitle !== "") header += ` · window ${quoteText(snapshot.app.windowTitle, 120)}`;
  return `${header} · snapshot ${snapshot.snapshotId}`;
}
