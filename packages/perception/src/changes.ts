/**
 * "What changed" summaries for the planner after each action (NFR-02: the
 * next step is planned from the incremental change, not a full re-read).
 *
 * Summaries are content-minimal: values of secure/sensitive fields are never
 * included, long values are cut, and layout-only churn is counted, not listed.
 */
import type { AppContext, AXNode, DomNode } from "@freefall/protocol";
import { axShortRole, domShortRole, isAxInteractive, isAxSurface, isAxTextInput, isAxTextRole, isDomInteractive, isDomSurface } from "./roles.ts";
import { axValueHidden, domValueHidden } from "./sensitive.ts";
import { axNodeText } from "./serialize-ax.ts";
import { quoteText } from "./text.ts";

/** Minimal description of an element in a change summary. */
export interface NodeBrief {
  ref: string;
  /** Short role name (`button`, `textfield`, `link`, ...). */
  role: string;
  /** Visible name/label, if any (screen data). */
  name?: string | undefined;
  /** True for interactive elements. */
  interactive: boolean;
  /** True for sheets, dialogs, popovers, open menus. */
  surface: boolean;
}

/** One changed field of an updated element. `from`/`to` are omitted for hidden (secure/sensitive) values. */
export interface FieldChange {
  field: "label" | "value" | "description" | "placeholder" | "enabled" | "selected" | "expanded" | "role" | "secure" | "checked" | "href";
  from?: string | undefined;
  to?: string | undefined;
  /** True when the value changed but must not be shown. */
  redacted?: boolean | undefined;
}

/** A subtree that appeared. */
export interface AddedChange {
  node: NodeBrief;
  parentRef?: string | undefined;
  /** Number of descendants added with it. */
  descendants: number;
  /** Up to a few notable descendants (interactive or labelled). */
  highlights: NodeBrief[];
}

/** A subtree that disappeared. */
export interface RemovedChange {
  node: NodeBrief;
  descendants: number;
}

/** An element whose properties changed. */
export interface UpdatedChange {
  node: NodeBrief;
  fields: FieldChange[];
}

/** Everything that changed between two states of the screen. */
export interface ChangeSummary {
  source: "ax" | "dom";
  fromId?: string | undefined;
  toId: string;
  app?: { from?: AppBrief | undefined; to: AppBrief } | undefined;
  windowTitle?: { from?: string | undefined; to?: string | undefined } | undefined;
  page?: { fromUrl?: string | undefined; toUrl: string; fromTitle?: string | undefined; toTitle: string; navigated: boolean } | undefined;
  focus?: { from?: NodeBrief | undefined; to?: NodeBrief | undefined } | undefined;
  added: AddedChange[];
  removed: RemovedChange[];
  updated: UpdatedChange[];
  /** Layout-only changes (moves, unlabelled containers) that are not listed. */
  layoutChanges: number;
}

/** App identity in a summary. */
export interface AppBrief {
  bundleId: string;
  name: string;
}

/** An empty summary. */
export function emptySummary(source: "ax" | "dom", toId: string, fromId?: string): ChangeSummary {
  return { source, fromId, toId, added: [], removed: [], updated: [], layoutChanges: 0 };
}

/** True when nothing worth telling the planner changed. */
export function isSummaryEmpty(s: ChangeSummary): boolean {
  return s.app === undefined && s.windowTitle === undefined && s.page === undefined && s.focus === undefined && s.added.length === 0 && s.removed.length === 0 && s.updated.length === 0;
}

/** Brief for an AX node. */
export function axBrief(node: AXNode): NodeBrief {
  const name = axNodeText(node);
  return { ref: node.ref, role: axShortRole(node.role, node.subrole), name, interactive: isAxInteractive(node), surface: isAxSurface(node) };
}

/** Brief for a DOM node. */
export function domBrief(node: DomNode): NodeBrief {
  return { ref: node.ref, role: domShortRole(node), name: node.name, interactive: isDomInteractive(node), surface: isDomSurface(node) };
}

/** App brief from an app context. */
export function appBrief(app: AppContext): AppBrief {
  return { bundleId: app.bundleId, name: app.name };
}

/** True when an AX node is worth listing (interactive, surface or text-bearing). */
export function isNotableAx(node: AXNode): boolean {
  return isAxInteractive(node) || isAxSurface(node) || isAxTextRole(node.role) || axNodeText(node) !== undefined || node.role === "AXWindow";
}

/** True when a DOM node is worth listing. */
export function isNotableDom(node: DomNode): boolean {
  return isDomInteractive(node) || isDomSurface(node) || (node.name !== undefined && node.name.trim() !== "");
}

const MAX_HIGHLIGHTS = 4;

/** Build an {@link AddedChange} for an AX subtree. */
export function axAdded(node: AXNode, parentRef: string | undefined): AddedChange {
  let descendants = 0;
  const highlights: NodeBrief[] = [];
  const visit = (n: AXNode): void => {
    for (const c of n.children) {
      descendants++;
      if (highlights.length < MAX_HIGHLIGHTS && (isAxInteractive(c) || (isAxTextRole(c.role) && axNodeText(c) !== undefined))) highlights.push(axBrief(c));
      visit(c);
    }
  };
  visit(node);
  return { node: axBrief(node), parentRef, descendants, highlights };
}

/** Build an {@link AddedChange} for a DOM subtree. */
export function domAdded(node: DomNode, parentRef: string | undefined): AddedChange {
  let descendants = 0;
  const highlights: NodeBrief[] = [];
  const visit = (n: DomNode): void => {
    for (const c of n.children) {
      descendants++;
      if (highlights.length < MAX_HIGHLIGHTS && isNotableDom(c)) highlights.push(domBrief(c));
      visit(c);
    }
  };
  visit(node);
  return { node: domBrief(node), parentRef, descendants, highlights };
}

function countDescendants(node: { children: readonly unknown[] }): number {
  let c = 0;
  for (const ch of node.children as { children: readonly unknown[] }[]) c += 1 + countDescendants(ch);
  return c;
}

/** Build a {@link RemovedChange} for an AX subtree. */
export function axRemoved(node: AXNode): RemovedChange {
  return { node: axBrief(node), descendants: countDescendants(node) };
}

/** Build a {@link RemovedChange} for a DOM subtree. */
export function domRemoved(node: DomNode): RemovedChange {
  return { node: domBrief(node), descendants: countDescendants(node) };
}

function boolStr(v: boolean | undefined): string | undefined {
  return v === undefined ? undefined : v ? "true" : "false";
}

/**
 * Compare the summary-relevant fields of two versions of an AX node.
 * Frame-only changes return an empty array.
 */
export function compareAxNodes(before: AXNode, after: AXNode): FieldChange[] {
  const out: FieldChange[] = [];
  if (before.role !== after.role || before.subrole !== after.subrole) out.push({ field: "role", from: axShortRole(before.role, before.subrole), to: axShortRole(after.role, after.subrole) });
  if (before.label !== after.label) out.push({ field: "label", from: before.label, to: after.label });
  if (before.value !== after.value) {
    if (axValueHidden(before) || axValueHidden(after)) out.push({ field: "value", redacted: true });
    else out.push({ field: "value", from: before.value, to: after.value });
  }
  if (before.description !== after.description) out.push({ field: "description", from: before.description, to: after.description });
  if (before.placeholder !== after.placeholder && isAxTextInput(after)) out.push({ field: "placeholder", from: before.placeholder, to: after.placeholder });
  if (before.enabled !== after.enabled) out.push({ field: "enabled", from: boolStr(before.enabled), to: boolStr(after.enabled) });
  if ((before.selected ?? false) !== (after.selected ?? false)) out.push({ field: "selected", from: boolStr(before.selected ?? false), to: boolStr(after.selected ?? false) });
  if (before.expanded !== after.expanded) out.push({ field: "expanded", from: boolStr(before.expanded), to: boolStr(after.expanded) });
  if (before.secure !== after.secure) out.push({ field: "secure", from: boolStr(before.secure), to: boolStr(after.secure) });
  return out;
}

/** Compare the summary-relevant fields of two versions of a DOM node. */
export function compareDomNodes(before: DomNode, after: DomNode): FieldChange[] {
  const out: FieldChange[] = [];
  if (before.tag !== after.tag || before.role !== after.role) out.push({ field: "role", from: domShortRole(before), to: domShortRole(after) });
  if (before.name !== after.name) out.push({ field: "label", from: before.name, to: after.name });
  if (before.value !== after.value) {
    if (domValueHidden(before) || domValueHidden(after)) out.push({ field: "value", redacted: true });
    else out.push({ field: "value", from: before.value, to: after.value });
  }
  if ((before.disabled ?? false) !== (after.disabled ?? false)) out.push({ field: "enabled", from: boolStr(!(before.disabled ?? false)), to: boolStr(!(after.disabled ?? false)) });
  if (before.checked !== after.checked) out.push({ field: "checked", from: boolStr(before.checked), to: boolStr(after.checked) });
  if (before.href !== after.href) out.push({ field: "href", from: before.href, to: after.href });
  return out;
}

/* ------------------------------------------------------------------ */
/* Merging                                                              */
/* ------------------------------------------------------------------ */

/**
 * Merge two consecutive summaries (`a` then `b`) into one covering both.
 * Elements added then removed cancel out; field changes keep the first
 * `from` and the last `to`, and drop fields that ended where they started.
 */
export function mergeSummaries(a: ChangeSummary, b: ChangeSummary): ChangeSummary {
  if (a.source !== b.source) throw new Error("cannot merge AX and DOM summaries");
  const removedInB = new Set(b.removed.map((r) => r.node.ref));
  const addedInA = new Set(a.added.map((x) => x.node.ref));
  const added = [...a.added.filter((x) => !removedInB.has(x.node.ref)), ...b.added];
  const removed = [...a.removed, ...b.removed.filter((r) => !addedInA.has(r.node.ref))];
  const addedRefs = new Set(added.map((x) => x.node.ref));

  const updatedMap = new Map<string, UpdatedChange>();
  for (const u of [...a.updated, ...b.updated]) {
    if (removedInB.has(u.node.ref) || addedRefs.has(u.node.ref)) continue;
    const prev = updatedMap.get(u.node.ref);
    if (prev === undefined) {
      updatedMap.set(u.node.ref, { node: u.node, fields: u.fields.map((f) => ({ ...f })) });
      continue;
    }
    prev.node = u.node;
    for (const f of u.fields) {
      const existing = prev.fields.find((x) => x.field === f.field);
      if (existing === undefined) prev.fields.push({ ...f });
      else {
        existing.to = f.to;
        if (f.redacted === true) existing.redacted = true;
      }
    }
  }
  const updated: UpdatedChange[] = [];
  for (const u of updatedMap.values()) {
    u.fields = u.fields.filter((f) => f.redacted === true || f.from !== f.to);
    if (u.fields.length > 0) updated.push(u);
  }

  let app = b.app ?? a.app;
  if (a.app !== undefined && b.app !== undefined) app = { from: a.app.from, to: b.app.to };
  if (app !== undefined && app.from !== undefined && app.from.bundleId === app.to.bundleId) app = undefined;

  let windowTitle = b.windowTitle ?? a.windowTitle;
  if (a.windowTitle !== undefined && b.windowTitle !== undefined) windowTitle = { from: a.windowTitle.from, to: b.windowTitle.to };
  if (windowTitle !== undefined && windowTitle.from === windowTitle.to) windowTitle = undefined;

  let focus = b.focus ?? a.focus;
  if (a.focus !== undefined && b.focus !== undefined) focus = { from: a.focus.from, to: b.focus.to };
  if (focus !== undefined && focus.from?.ref === focus.to?.ref) focus = undefined;

  let page = b.page ?? a.page;
  if (a.page !== undefined && b.page !== undefined) {
    page = { fromUrl: a.page.fromUrl, toUrl: b.page.toUrl, fromTitle: a.page.fromTitle, toTitle: b.page.toTitle, navigated: a.page.navigated || b.page.navigated };
  }

  return { source: a.source, fromId: a.fromId, toId: b.toId, app, windowTitle, page, focus, added, removed, updated, layoutChanges: a.layoutChanges + b.layoutChanges };
}

/* ------------------------------------------------------------------ */
/* Formatting                                                           */
/* ------------------------------------------------------------------ */

/** Options for {@link formatChangeSummary}. */
export interface FormatChangesOptions {
  /** Maximum listed change lines (default 15). */
  maxLines?: number | undefined;
  /** Maximum characters of values shown (default 60). */
  maxValueChars?: number | undefined;
  /** Include the `changes ax-1 → ax-2:` heading (default true). */
  includeHeading?: boolean | undefined;
}

function briefText(b: NodeBrief | undefined, maxChars = 60): string {
  if (b === undefined) return "none";
  return b.name !== undefined && b.name.trim() !== "" ? `[${b.ref}] ${b.role} ${quoteText(b.name, maxChars)}` : `[${b.ref}] ${b.role}`;
}

function fieldText(f: FieldChange, maxValue: number): string {
  if (f.redacted === true) return `${f.field} changed (hidden)`;
  switch (f.field) {
    case "enabled":
      return f.to === "true" ? "now enabled" : "now disabled";
    case "selected":
      return f.to === "true" ? "now selected" : "now deselected";
    case "expanded":
      return f.to === "true" ? "now expanded" : f.to === "false" ? "now collapsed" : "expansion changed";
    case "checked":
      return f.to === "true" ? "now checked" : "now unchecked";
    case "secure":
      return f.to === "true" ? "now secure" : "no longer secure";
    default: {
      const from = f.from === undefined ? "none" : quoteText(f.from, maxValue);
      const to = f.to === undefined ? "none" : quoteText(f.to, maxValue);
      return `${f.field} ${from} → ${to}`;
    }
  }
}

/**
 * Render a summary as short lines for the planner, most important first:
 * app/window/page switches, focus, new surfaces, new controls, removals,
 * value/state updates. Screen text is quoted and escaped like the main view.
 */
export function formatChangeSummary(summary: ChangeSummary, options: FormatChangesOptions = {}): string {
  const maxLines = options.maxLines ?? 15;
  const maxValue = options.maxValueChars ?? 60;
  const lines: string[] = [];
  if (summary.app !== undefined) {
    lines.push(`app: ${summary.app.from !== undefined ? quoteText(summary.app.from.name, 60) : "none"} → ${quoteText(summary.app.to.name, 60)} (${summary.app.to.bundleId})`);
  }
  if (summary.windowTitle !== undefined) {
    const f = summary.windowTitle.from;
    const t = summary.windowTitle.to;
    lines.push(`window: ${f !== undefined ? quoteText(f, 80) : "none"} → ${t !== undefined ? quoteText(t, 80) : "none"}`);
  }
  if (summary.page !== undefined) {
    const p = summary.page;
    if (p.navigated) lines.push(`page: navigated to ${quoteText(p.toUrl, 120)} title ${quoteText(p.toTitle, 80)}`);
    else lines.push(`page: title ${p.fromTitle !== undefined ? quoteText(p.fromTitle, 80) : "none"} → ${quoteText(p.toTitle, 80)}`);
  }
  if (summary.focus !== undefined) lines.push(`focus: ${briefText(summary.focus.from)} → ${briefText(summary.focus.to)}`);

  const ranked: { rank: number; text: string }[] = [];
  for (const a of summary.added) {
    let text = `+ ${briefText(a.node)}`;
    if (a.descendants > 0) {
      const hl = a.highlights.map((h) => briefText(h, 40).replace(/^\[[^\]]+\] /, "")).join(", ");
      text += ` (+${a.descendants} inside${hl !== "" ? `: ${hl}` : ""})`;
    }
    const rank = a.node.surface ? 0 : a.node.interactive || a.highlights.some((h) => h.interactive) ? 1 : 3;
    ranked.push({ rank, text });
  }
  for (const r of summary.removed) {
    ranked.push({ rank: r.node.surface ? 0 : r.node.interactive ? 2 : 4, text: `- ${briefText(r.node)}${r.descendants > 0 ? ` (+${r.descendants} inside)` : ""}` });
  }
  for (const u of summary.updated) {
    const text = `~ ${briefText(u.node)}: ${u.fields.map((f) => fieldText(f, maxValue)).join("; ")}`;
    ranked.push({ rank: u.fields.some((f) => f.field === "value" || f.field === "enabled") ? 1 : 3, text });
  }
  ranked.sort((x, y) => x.rank - y.rank);
  for (const r of ranked) lines.push(r.text);

  let out: string[];
  if (lines.length === 0) {
    out = [summary.layoutChanges > 0 ? `no visible changes (${summary.layoutChanges} layout changes)` : "no visible changes"];
  } else if (lines.length > maxLines) {
    out = [...lines.slice(0, maxLines), `… ${lines.length - maxLines} more changes`];
  } else {
    out = lines;
  }
  if (options.includeHeading ?? true) {
    const heading = `changes ${summary.source}${summary.fromId !== undefined ? ` ${summary.fromId} →` : ""} ${summary.toId}:`;
    return [heading, ...out].join("\n");
  }
  return out.join("\n");
}
