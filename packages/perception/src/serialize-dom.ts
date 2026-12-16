/**
 * Compact DOM serialisation for the planner (FR-11).
 *
 * ```
 * tab 17 "New quote" https://portal.example-insurer.co.uk/quotes/new (chrome) · snapshot dom-1
 * [d1] body
 *   [d2] input[text] "Policy number" value=""
 *   [d3] input[password] "Password" (redacted)
 *   [d4] button "Get quote"
 * ```
 *
 * DOM refs (`d<n>`) are acted on with `browser.click` / `browser.fill`, which
 * scroll elements into view themselves, so offscreen elements are kept by
 * default but ranked below visible ones and marked `offscreen`.
 */
import type { DomNode, DomSnapshot, Rect } from "@freefall/protocol";
import { centerDistance, isEmptyRect, rectsOverlap } from "./geometry.ts";
import { makeEntry, renderEntries, type LineEntry } from "./layout.ts";
import { domShortRole, isDomInteractive, isDomLandmark, isDomLayout, isDomSurface, isDomTextInput } from "./roles.ts";
import { domValueHidden, isSecureDomNode, isSensitiveLabel } from "./sensitive.ts";
import type { SerializeResult } from "./serialize-ax.ts";
import { collapseWhitespace, quoteText } from "./text.ts";

/** Characters kept free for the footer line when a character budget is set. */
const FOOTER_RESERVE_CHARS = 120;

/** Options for {@link serializeDom}. */
export interface DomSerializeOptions {
  /** Token budget for the element lines (default 3000). */
  maxTokens?: number | undefined;
  maxChars?: number | undefined;
  maxValueChars?: number | undefined;
  maxLabelChars?: number | undefined;
  /** `deprioritize` (default) keeps offscreen elements with a lower rank; `drop` removes them. */
  offscreen?: "deprioritize" | "drop" | undefined;
  /** Prepend the `tab …` header line (default true). */
  includeHeader?: boolean | undefined;
  /** Nodes deeper than this are not rendered (default 128). */
  maxDepth?: number | undefined;
}

/** Options for {@link domNodeLine}. */
export interface DomLineOptions {
  maxValueChars?: number | undefined;
  maxLabelChars?: number | undefined;
  /** Page URL, used to shorten same-origin hrefs to their path. */
  pageUrl?: string | undefined;
}

const TEXTISH_TAGS = new Set(["p", "label", "legend", "caption", "figcaption", "dt", "dd", "blockquote", "pre", "code"]);

function isTextLike(node: DomNode): boolean {
  if (node.name === undefined || node.name.trim() === "") return false;
  if (isDomInteractive(node) || isDomLandmark(node)) return false;
  const tag = node.tag.toLowerCase();
  return isDomLayout(node) || TEXTISH_TAGS.has(tag);
}

let cachedPage: { url: string; parsed: URL | undefined } | undefined;

function parsePage(pageUrl: string): URL | undefined {
  if (cachedPage?.url !== pageUrl) {
    let parsed: URL | undefined;
    try {
      parsed = new URL(pageUrl);
    } catch {
      parsed = undefined;
    }
    cachedPage = { url: pageUrl, parsed };
  }
  return cachedPage.parsed;
}

function shortHref(href: string, pageUrl: string | undefined): string {
  if (href.startsWith("javascript:")) return "javascript:";
  // Root-relative paths are already short.
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  const page = pageUrl !== undefined ? parsePage(pageUrl) : undefined;
  if (page !== undefined) {
    try {
      const target = new URL(href, page);
      if (target.origin === page.origin) return `${target.pathname}${target.search}${target.hash}`;
      return target.href;
    } catch {
      return href;
    }
  }
  return href;
}

/** Render a single DOM node as a compact line. Password/redacted/sensitive inputs never include a value. */
export function domNodeLine(node: DomNode, options: DomLineOptions = {}, extraFlags?: string): string {
  const maxValue = options.maxValueChars ?? 160;
  const maxLabel = options.maxLabelChars ?? 120;
  const textLike = isTextLike(node);
  const role = textLike && node.tag.toLowerCase() !== "label" ? "text" : domShortRole(node);
  const hidden = domValueHidden(node);
  let line = `[${node.ref}] ${role}`;
  if (node.name !== undefined && node.name.trim() !== "") line += ` ${quoteText(node.name, textLike ? maxValue : maxLabel)}`;
  const flags: string[] = [];
  if (hidden) {
    flags.push(isSecureDomNode(node) ? "redacted" : "sensitive");
  } else if (node.value !== undefined && (isDomTextInput(node) || node.tag.toLowerCase() === "select" || (node.value !== "" && node.value !== node.name))) {
    line += ` value=${quoteText(node.value, maxValue)}`;
  }
  if (node.href !== undefined && node.href !== "") line += ` href=${quoteText(shortHref(node.href, options.pageUrl), 80)}`;
  if (node.checked === true) flags.push("checked");
  else if (node.checked === false && (role === "checkbox" || role === "radio" || role === "switch")) flags.push("unchecked");
  if (node.focused === true) flags.push("focused");
  if (node.disabled === true) flags.push("disabled");
  if (node.editable === true && node.tag.toLowerCase() !== "input" && node.tag.toLowerCase() !== "textarea") flags.push("editable");
  if (!hidden && isSensitiveLabel(node.name) && isDomTextInput(node)) flags.push("sensitive");
  if (extraFlags !== undefined) flags.push(extraFlags);
  if (flags.length > 0) line += ` (${flags.join(", ")})`;
  return line;
}

function countSubtree(node: DomNode): number {
  let c = 1;
  for (const ch of node.children) c += countSubtree(ch);
  return c;
}

/** Find the focused DOM node path (root first). */
export function findDomFocusPath(root: DomNode): DomNode[] {
  const path: DomNode[] = [];
  const visit = (n: DomNode): boolean => {
    path.push(n);
    if (n.focused === true) return true;
    for (const c of n.children) if (visit(c)) return true;
    path.pop();
    return false;
  };
  return visit(root) ? path : [];
}

/** Serialise a DOM snapshot into compact text. */
export function serializeDom(snapshot: DomSnapshot, options: DomSerializeOptions = {}): SerializeResult {
  const lineOptions: DomLineOptions = { maxValueChars: options.maxValueChars, maxLabelChars: options.maxLabelChars, pageUrl: snapshot.url };
  const dropOffscreen = options.offscreen === "drop";
  const maxDepth = options.maxDepth ?? 128;
  const viewport: Rect = { x: 0, y: 0, w: snapshot.viewport.w, h: snapshot.viewport.h };
  const focusPath = findDomFocusPath(snapshot.root);
  const pinned = new Set(focusPath.map((n) => n.ref));
  const focusNode = focusPath[focusPath.length - 1];
  const focusRect = focusNode !== undefined && !isEmptyRect(focusNode.rect) ? focusNode.rect : undefined;

  const entries: LineEntry[] = [];
  const keys: string[] = [];
  const isTextEntry: boolean[] = [];
  const siblingTexts = new Map<number, Set<string>>();
  let prunedOffscreen = 0;
  let prunedInvisible = 0;
  let deduped = 0;
  let depthCut = false;

  const childCounts: number[] = [];
  const penalties: number[] = [];
  const popEntry = (): void => {
    const e = entries.pop();
    keys.pop();
    isTextEntry.pop();
    childCounts.pop();
    penalties.pop();
    if (e !== undefined && e.parent !== -1) childCounts[e.parent]!--;
  };

  const emit = (node: DomNode, depth: number, parent: number, inSurface: boolean, offscreen: boolean): number => {
    const isPinned = pinned.has(node.ref);
    const interactive = isDomInteractive(node);
    let p: number;
    if (isDomTextInput(node)) p = 70;
    else if (interactive) p = 60;
    else if (isDomSurface(node)) p = 55;
    else if (domShortRole(node).startsWith("heading")) p = 40;
    else if (isDomLandmark(node)) p = 30;
    else p = 22;
    if (inSurface) p += 25;
    if (offscreen) p -= 35;
    if (node.disabled === true) p -= 10;
    if (focusRect !== undefined && !isEmptyRect(node.rect)) p += 40 / (1 + centerDistance(node.rect, focusRect) / 200);
    const textLike = isTextLike(node) && node.children.length === 0;
    const key = node.name === undefined ? "" : collapseWhitespace(node.name).toLowerCase();
    const last = entries.length - 1;
    if (!textLike && key !== "" && last >= 0 && isTextEntry[last] === true && entries[last]!.parent === parent && keys[last] === key && !entries[last]!.pinned) {
      popEntry();
      deduped++;
    }
    const ordinal = parent === -1 ? 0 : childCounts[parent]!++;
    const penalty = Math.min(25, (parent === -1 ? 0 : penalties[parent]!) + Math.min(15, ordinal * 0.5));
    entries.push(makeEntry(domNodeLine(node, lineOptions, offscreen ? "offscreen" : undefined), depth, parent, isPinned ? 1e9 : p - penalty, node.ref, isPinned));
    childCounts.push(0);
    penalties.push(penalty);
    keys.push(key);
    isTextEntry.push(textLike);
    return entries.length - 1;
  };

  const walk = (node: DomNode, depth: number, parent: number, inSurface: boolean, isRoot: boolean): void => {
    const onFocus = pinned.has(node.ref);
    if (depth > maxDepth && !onFocus) {
      depthCut = true;
      return;
    }
    const zero = isEmptyRect(node.rect);
    if (!isRoot && !onFocus && zero && node.children.length === 0) {
      prunedInvisible++;
      return;
    }
    const offscreen = !isRoot && !zero && !rectsOverlap(node.rect, viewport);
    if (offscreen && dropOffscreen && !onFocus) {
      prunedOffscreen += countSubtree(node);
      return;
    }
    const childSurface = inSurface || isDomSurface(node);
    const interactive = isDomInteractive(node);
    const tag = node.tag.toLowerCase();

    // Text-like leaves: dedupe.
    if (isTextLike(node) && node.children.length === 0 && !onFocus) {
      const key = collapseWhitespace(node.name!).toLowerCase();
      const lastKey = keys.length > 0 ? keys[keys.length - 1] : undefined;
      if ((parent !== -1 && keys[parent] === key) || lastKey === key) {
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
      emit(node, depth, parent, inSurface, offscreen);
      return;
    }

    // Decorative leaves: unnamed images/svg, script-ish tags.
    if (!onFocus && node.children.length === 0 && !interactive && (node.name === undefined || node.name.trim() === "") && (node.value === undefined || node.value === "")) {
      if (!isRoot) {
        prunedInvisible++;
        return;
      }
    }

    const unnamed = node.name === undefined || node.name.trim() === "";
    const collapsible = !isRoot && !onFocus && !interactive && unnamed && (isDomLayout(node) || (zero && !isDomLandmark(node))) && !isDomSurface(node);
    if (collapsible || (!isRoot && !onFocus && tag === "svg")) {
      for (const child of node.children) walk(child, depth, parent, childSurface, false);
      return;
    }

    const idx = emit(node, depth, parent, inSurface, offscreen);
    const before = entries.length;
    for (const child of node.children) walk(child, depth + 1, idx, childSurface, false);
    const containerOnly = !interactive && !isDomSurface(node) && (node.value === undefined || node.value === "");
    if (entries.length === before && !isRoot && !onFocus && containerOnly && node.children.length > 0 && unnamed) {
      popEntry();
      siblingTexts.delete(idx);
      prunedInvisible++;
    }
  };

  walk(snapshot.root, 0, -1, false, true);
  const header = (options.includeHeader ?? true) ? domHeader(snapshot) : undefined;
  // The character budget covers the whole text: leave room for the header and a footer.
  const elementChars = options.maxChars === undefined ? undefined : Math.max(0, options.maxChars - (header?.length ?? 0) - FOOTER_RESERVE_CHARS);
  const rendered = renderEntries(entries, { maxTokens: options.maxTokens ?? 3000, maxChars: elementChars });

  const out: string[] = [];
  if (header !== undefined) out.push(header);
  for (const l of rendered.lines) out.push(l);
  const footer: string[] = [];
  if (rendered.omittedCount > 0) footer.push(`budget: showing ${rendered.renderedCount} of ${entries.length} elements`);
  if (prunedOffscreen > 0) footer.push(`${prunedOffscreen} offscreen ${prunedOffscreen === 1 ? "element" : "elements"} hidden; scroll to reveal`);
  if (snapshot.truncated) footer.push("page truncated at capture limit");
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

/** Header line naming the tab, page and snapshot. */
export function domHeader(snapshot: Pick<DomSnapshot, "tabId" | "title" | "url" | "browser" | "snapshotId" | "viewport">): string {
  const scroll = snapshot.viewport.scrollY !== 0 || snapshot.viewport.scrollX !== 0 ? ` · scrolled ${Math.round(snapshot.viewport.scrollX)},${Math.round(snapshot.viewport.scrollY)}` : "";
  return `tab ${snapshot.tabId} ${quoteText(snapshot.title, 120)} ${quoteText(snapshot.url, 160)} (${snapshot.browser})${scroll} · snapshot ${snapshot.snapshotId}`;
}
