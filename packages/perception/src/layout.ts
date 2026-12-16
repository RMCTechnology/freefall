/**
 * Budgeted rendering of an indented, ref-addressed line tree.
 *
 * Serialisers walk a tree once and emit one {@link LineEntry} per kept node,
 * in pre-order, each pointing at its rendered parent. This module then keeps
 * as many entries as fit a token/char budget, preferring high-priority entries
 * (focus path, interactive elements, nodes near focus) and always keeping the
 * ancestors of kept entries so the indentation stays truthful. Dropped
 * entries are summarised as `… N more` markers under their nearest kept
 * ancestor, so the planner always knows the view is partial.
 */
import { estimateTokens } from "./text.ts";

/** One renderable line produced by a serialiser. */
export interface LineEntry {
  /** Line text without indentation, e.g. `[e5] button "Send"`. */
  line: string;
  /** Indentation level (0 = top). */
  depth: number;
  /** Index of the rendered parent entry, -1 for top-level entries. */
  parent: number;
  /** Higher renders first under a budget. */
  priority: number;
  /** Estimated tokens of the indented line including the newline. */
  tokens: number;
  /** Element ref rendered on this line. */
  ref: string;
  /** Always render (focus path, root); counts against the budget but is never dropped. */
  pinned: boolean;
}

/** Budget for {@link renderEntries}. Both limits apply when set. */
export interface RenderBudget {
  maxTokens?: number | undefined;
  maxChars?: number | undefined;
}

/** Output of {@link renderEntries}. */
export interface RenderedLines {
  lines: string[];
  /** Estimated tokens of all lines (including markers). */
  tokens: number;
  /** Characters of all lines joined with newlines. */
  chars: number;
  renderedCount: number;
  omittedCount: number;
  refs: string[];
}

const INDENTS: string[] = [""];
/** Indentation string for a depth (two spaces per level, cached). */
export function indent(depth: number): string {
  while (INDENTS.length <= depth) INDENTS.push(`${INDENTS[INDENTS.length - 1]!}  `);
  return INDENTS[depth]!;
}

/** Build an entry, computing its token estimate. */
export function makeEntry(line: string, depth: number, parent: number, priority: number, ref: string, pinned = false): LineEntry {
  // +1 for the newline/indentation run, which BPE tokenizers usually merge into one token.
  return { line, depth, parent, priority, tokens: estimateTokens(line) + 1, ref, pinned };
}

function markerLine(depth: number, count: number): string {
  return `${indent(depth)}… ${count} more`;
}

/**
 * Select and render entries under a budget. Entries must be in pre-order
 * with `parent < index`. Runs in O(n log n).
 */
export function renderEntries(entries: readonly LineEntry[], budget: RenderBudget): RenderedLines {
  const n = entries.length;
  const maxTokens = budget.maxTokens ?? Number.POSITIVE_INFINITY;
  const maxChars = budget.maxChars ?? Number.POSITIVE_INFINITY;
  const charsOf = (e: LineEntry): number => e.line.length + e.depth * 2 + 1;

  let totalTokens = 0;
  let totalChars = 0;
  for (let i = 0; i < n; i++) {
    totalTokens += entries[i]!.tokens;
    totalChars += charsOf(entries[i]!);
  }
  if (totalTokens <= maxTokens && totalChars <= maxChars) return emitSelected(entries, new Uint8Array(n).fill(1));

  const order = new Array<number>(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => {
    const ea = entries[a]!;
    const eb = entries[b]!;
    if (ea.pinned !== eb.pinned) return ea.pinned ? -1 : 1;
    return eb.priority - ea.priority || a - b;
  });

  // Greedy selection; `… N more` markers are only known afterwards, so shrink
  // the caps by any overshoot and retry a few times.
  let tokenCap = maxTokens - Math.min(Math.ceil(maxTokens * 0.04), 80);
  let charCap = maxChars - Math.min(Math.ceil(maxChars * 0.04), 320);
  let result: RenderedLines | undefined;
  for (let attempt = 0; attempt < 6; attempt++) {
    const selected = new Uint8Array(n);
    let usedTokens = 0;
    let usedChars = 0;
    for (const idx of order) {
      if (selected[idx] === 1) continue;
      const pinned = entries[idx]!.pinned;
      let chainTokens = 0;
      let chainChars = 0;
      for (let p = idx; p !== -1 && selected[p] === 0; p = entries[p]!.parent) {
        chainTokens += entries[p]!.tokens;
        chainChars += charsOf(entries[p]!);
      }
      if (!pinned && (usedTokens + chainTokens > tokenCap || usedChars + chainChars > charCap)) continue;
      for (let p = idx; p !== -1 && selected[p] === 0; p = entries[p]!.parent) selected[p] = 1;
      usedTokens += chainTokens;
      usedChars += chainChars;
    }
    result = emitSelected(entries, selected);
    const overTokens = result.tokens - maxTokens;
    const overChars = result.chars - maxChars;
    if (overTokens <= 0 && overChars <= 0) break;
    if (overTokens > 0) tokenCap -= overTokens + 2;
    if (overChars > 0) charCap -= overChars + 8;
  }
  return result!;
}

/** Render a selection with `… N more` markers under the nearest kept ancestor. */
function emitSelected(entries: readonly LineEntry[], selected: Uint8Array): RenderedLines {
  const n = entries.length;
  // Count omitted entries under their nearest selected ancestor (pre-order makes this one pass).
  const nearest = new Int32Array(n);
  const omittedUnder = new Int32Array(n);
  let omittedTop = 0;
  let omittedCount = 0;
  for (let i = 0; i < n; i++) {
    const p = entries[i]!.parent;
    nearest[i] = p === -1 ? -1 : selected[p] === 1 ? p : nearest[p]!;
    if (selected[i] === 0) {
      omittedCount++;
      const a = nearest[i]!;
      if (a === -1) omittedTop++;
      else omittedUnder[a]!++;
    }
  }

  const lines: string[] = [];
  const refs: string[] = [];
  let tokens = 0;
  const push = (text: string): void => {
    lines.push(text);
    tokens += estimateTokens(text) + 1;
  };
  const stack: number[] = [];
  const close = (idx: number): void => {
    const count = omittedUnder[idx]!;
    if (count > 0) push(markerLine(entries[idx]!.depth + 1, count));
  };
  for (let i = 0; i < n; i++) {
    if (selected[i] === 0) continue;
    const e = entries[i]!;
    while (stack.length > 0 && entries[stack[stack.length - 1]!]!.depth >= e.depth) close(stack.pop()!);
    stack.push(i);
    lines.push(indent(e.depth) + e.line);
    tokens += e.tokens;
    refs.push(e.ref);
  }
  while (stack.length > 0) close(stack.pop()!);
  if (omittedTop > 0) push(markerLine(0, omittedTop));

  let chars = 0;
  for (const l of lines) chars += l.length + 1;
  return { lines, tokens, chars: Math.max(0, chars - 1), renderedCount: n - omittedCount, omittedCount, refs };
}
