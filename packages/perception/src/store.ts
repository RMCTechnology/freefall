/**
 * {@link PerceptionStore} implementation: the server-side model of the screen
 * for one session (docs/CONTRACTS.md §11).
 */
import type { Action, AppContext, AXNode, ClientPayload, DomNode, DomSnapshot, PerceptionStore, Target, TargetInfo } from "@freefall/protocol";
import { AxTree, summarizeAxTrees } from "./ax-tree.ts";
import { appBrief, emptySummary, formatChangeSummary, isSummaryEmpty, mergeSummaries, type ChangeSummary, type FormatChangesOptions } from "./changes.ts";
import { DomTree, summarizeDomTrees } from "./dom-state.ts";
import { intersectRect, rectArea } from "./geometry.ts";
import { assessAxQuality, recommendFrames, type AxQualityAssessment, type AxQualityOptions, type FramesActivity, type FramesRecommendation } from "./quality.ts";
import { findAxElements, findDomElements, hitTestAx, remapAxRefs, type ElementMatch, type ElementQuery } from "./resolve.ts";
import { isAxSurface, isAxTextRole, isDomInteractive, isDomLandmark, isDomSurface } from "./roles.ts";
import {
  axValueHidden,
  BROWSER_BUNDLE_IDS,
  blockedAxSnapshot,
  blockedDomSnapshot,
  domValueHidden,
  isAppBlocked,
  isBrowserBundle,
  isDomainBlocked,
  isSecureAxNode,
  isSecureDomNode,
} from "./sensitive.ts";
import { axHeader, serializeAx, type AxSerializeOptions, type SerializeResult } from "./serialize-ax.ts";
import { serializeDom, type DomSerializeOptions } from "./serialize-dom.ts";
import { collapseWhitespace, quoteText } from "./text.ts";
import { wrapUntrusted } from "./untrusted.ts";

/** Configuration of a {@link MemoryPerceptionStore}. */
export interface PerceptionStoreOptions {
  /** Bundle ids never read (placeholder only). Entries may end in `.*`. */
  appBlocklist?: readonly string[] | undefined;
  /** Web domains never read (placeholder only). */
  domainBlocklist?: readonly string[] | undefined;
  /** Workspace policy `allowFrameStreaming` (default true). */
  allowFrameStreaming?: boolean | undefined;
  /** Accessibility-quality tuning. */
  quality?: AxQualityOptions | undefined;
  /** Defaults for AX rendering. */
  ax?: AxSerializeOptions | undefined;
  /** Defaults for DOM rendering. */
  dom?: DomSerializeOptions | undefined;
  /** Default `render` character budget (default 16,000 ≈ 4–5k tokens). */
  defaultMaxChars?: number | undefined;
  /** Shorter texts are not queued for injection scanning (default 12). */
  minScanTextChars?: number | undefined;
  /** Maximum queued texts awaiting `drainNewTexts` (default 1,000; oldest dropped). */
  maxPendingTexts?: number | undefined;
}

/** A text queued for prompt-injection scanning. */
export interface ScanText {
  text: string;
  source: "ax" | "dom";
  ref?: string;
}

const MAX_ALIASES = 4096;
const MAX_TABS = 8;
const MAX_SEEN_TEXTS = 50_000;

/**
 * In-memory perception store for one session. Never persists anything;
 * values of secure/sensitive fields are stripped on ingestion; blocklisted
 * apps and domains are reduced to a placeholder before any processing.
 */
export class MemoryPerceptionStore implements PerceptionStore {
  private readonly options: PerceptionStoreOptions;
  private appBlocklist: readonly string[];
  private domainBlocklist: readonly string[];
  private allowFrameStreaming: boolean;

  private ax: AxTree | undefined;
  private axBlocked = false;
  private readonly tabs = new Map<number, { tree: DomTree; blocked: boolean }>();
  private activeTabId: number | undefined;
  private readonly aliases = new Map<string, string>();

  private pendingAx: ChangeSummary | undefined;
  private pendingDom: { tabId: number; summary: ChangeSummary } | undefined;

  private readonly seenTexts = new Set<string>();
  private pendingTexts: ScanText[] = [];

  private assessmentCache: { key: string; assessment: AxQualityAssessment } | undefined;
  private framesActive = false;

  constructor(options: PerceptionStoreOptions = {}) {
    this.options = options;
    this.appBlocklist = options.appBlocklist ?? [];
    this.domainBlocklist = options.domainBlocklist ?? [];
    this.allowFrameStreaming = options.allowFrameStreaming ?? true;
  }

  /* ------------------------------ policy ------------------------------ */

  /**
   * Update the effective app policy (e.g. after an admin change). If the
   * current app becomes blocked its state is replaced by a placeholder at once.
   */
  setPolicy(policy: { appBlocklist?: readonly string[]; domainBlocklist?: readonly string[]; allowFrameStreaming?: boolean }): void {
    if (policy.appBlocklist !== undefined) this.appBlocklist = policy.appBlocklist;
    if (policy.domainBlocklist !== undefined) this.domainBlocklist = policy.domainBlocklist;
    if (policy.allowFrameStreaming !== undefined) this.allowFrameStreaming = policy.allowFrameStreaming;
    if (this.ax !== undefined && !this.axBlocked && isAppBlocked(this.ax.app.bundleId, this.appBlocklist)) {
      this.ax = AxTree.fromSnapshot(blockedAxSnapshot(this.ax.toSnapshot()));
      this.axBlocked = true;
      this.pendingTexts = this.pendingTexts.filter((t) => t.source !== "ax");
    }
    for (const [tabId, entry] of this.tabs) {
      if (!entry.blocked && this.isDomBlocked(entry.tree.snapshot)) {
        this.tabs.set(tabId, { tree: DomTree.fromSnapshot(blockedDomSnapshot(entry.tree.snapshot)), blocked: true });
        this.pendingTexts = this.pendingTexts.filter((t) => t.source !== "dom");
      }
    }
  }

  /** Tell the store whether frames are currently streaming (drives hysteresis in {@link needsFrames}). */
  setFramesActive(active: boolean): void {
    this.framesActive = active;
  }

  /* ------------------------------ ingest ------------------------------ */

  /** Apply an `observation.ax` payload. Returns `needSnapshot` when a diff's base is unknown or inconsistent. */
  applyAx(payload: ClientPayload<"observation.ax">): { ok: true } | { ok: false; needSnapshot: true } {
    if (payload.kind === "snapshot") {
      const snapshot = payload.snapshot;
      const prev = this.ax;
      const prevBlocked = this.axBlocked;
      const blocked = isAppBlocked(snapshot.app.bundleId, this.appBlocklist);
      const next = AxTree.fromSnapshot(blocked ? blockedAxSnapshot(snapshot) : snapshot);
      let summary: ChangeSummary;
      if (prev === undefined) {
        summary = emptySummary("ax", next.snapshotId);
        summary.app = { to: appBrief(next.app) };
      } else if (blocked || prevBlocked) {
        summary = emptySummary("ax", next.snapshotId, prev.snapshotId);
        if (prev.app.bundleId !== next.app.bundleId) summary.app = { from: appBrief(prev.app), to: appBrief(next.app) };
      } else {
        summary = summarizeAxTrees(prev, next);
        if (prev.app.bundleId === next.app.bundleId) this.addAliases(remapAxRefs(prev, next));
      }
      if (prev !== undefined && prev.app.bundleId !== next.app.bundleId) this.aliases.clear();
      this.ax = next;
      this.axBlocked = blocked;
      this.pushAxSummary(summary);
      if (!blocked) this.collectAxTexts(next.root, next.app);
      return { ok: true };
    }

    const diff = payload.diff;
    const state = this.ax;
    if (state === undefined || diff.baseSnapshotId !== state.snapshotId) return { ok: false, needSnapshot: true };

    if (diff.app !== undefined && diff.app.bundleId !== state.app.bundleId) {
      // App switches must arrive as full snapshots; a diff cannot describe a different app's tree.
      return { ok: false, needSnapshot: true };
    }
    if (this.axBlocked) {
      // Never process a blocked app's content; just follow the id chain.
      state.snapshotId = diff.snapshotId;
      state.capturedAt = diff.capturedAt;
      return { ok: true };
    }
    const result = state.applyDiff(diff);
    if (!result.ok && result.reason === "base_mismatch") return { ok: false, needSnapshot: true };
    const summary = result.summary;
    this.pushAxSummary(summary);
    for (const a of summary.added) {
      const node = state.get(a.node.ref);
      if (node !== undefined) this.collectAxTexts(node, undefined);
    }
    for (const u of summary.updated) {
      const node = state.get(u.node.ref);
      if (node !== undefined) this.collectAxNodeTexts(node);
    }
    if (summary.windowTitle?.to !== undefined) this.queueText(summary.windowTitle.to, "ax", undefined);
    return result.ok ? { ok: true } : { ok: false, needSnapshot: true };
  }

  /** Apply a DOM snapshot from the browser extension (becomes the active tab). */
  applyDom(snapshot: DomSnapshot): void {
    const blocked = this.isDomBlocked(snapshot);
    const next = DomTree.fromSnapshot(blocked ? blockedDomSnapshot(snapshot) : snapshot);
    const prev = this.tabs.get(snapshot.tabId);
    const summary = summarizeDomTrees(prev?.blocked === true || blocked ? undefined : prev?.tree, next);
    this.tabs.delete(snapshot.tabId);
    this.tabs.set(snapshot.tabId, { tree: next, blocked });
    while (this.tabs.size > MAX_TABS) {
      const oldest = this.tabs.keys().next().value;
      if (oldest === undefined) break;
      this.tabs.delete(oldest);
    }
    this.activeTabId = snapshot.tabId;
    if (this.pendingDom !== undefined && this.pendingDom.tabId === snapshot.tabId && summary.page?.navigated !== true) {
      this.pendingDom = { tabId: snapshot.tabId, summary: mergeSummaries(this.pendingDom.summary, summary) };
    } else {
      this.pendingDom = { tabId: snapshot.tabId, summary };
    }
    if (!blocked) {
      this.queueText(snapshot.title, "dom", undefined);
      for (const node of next.nodes()) this.collectDomNodeTexts(node);
    }
  }

  /* ------------------------------ queries ----------------------------- */

  /** AX node by ref (following re-allocated refs). Blocked apps expose only the placeholder. */
  getAxNode(ref: string): AXNode | undefined {
    if (this.ax === undefined) return undefined;
    return this.ax.get(ref) ?? this.ax.get(this.aliases.get(ref) ?? "");
  }

  /** DOM node by ref in the active tab (or the given tab). */
  getDomNode(ref: string, tabId?: number): DomNode | undefined {
    const id = tabId ?? this.activeTabId;
    if (id === undefined) return undefined;
    return this.tabs.get(id)?.tree.get(ref);
  }

  /** The frontmost app (window title removed for blocked apps). */
  currentApp(): AppContext | undefined {
    return this.ax?.app;
  }

  /** Id of the latest AX state, if any. */
  currentSnapshotId(): string | undefined {
    return this.ax?.snapshotId;
  }

  /** True when the frontmost app is blocklisted. */
  isCurrentAppBlocked(): boolean {
    return this.axBlocked;
  }

  /** The maintained AX state (read-only use). */
  axTree(): AxTree | undefined {
    return this.ax;
  }

  /** The maintained DOM state of a tab (default: active tab). */
  domTree(tabId?: number): DomTree | undefined {
    const id = tabId ?? this.activeTabId;
    return id === undefined ? undefined : this.tabs.get(id)?.tree;
  }

  /** Current ref for a possibly re-allocated ref (undefined when unknown). */
  resolveRef(ref: string): string | undefined {
    if (ref.startsWith("d")) return this.getDomNode(ref) !== undefined ? ref : undefined;
    if (this.ax === undefined) return undefined;
    if (this.ax.has(ref)) return ref;
    const alias = this.aliases.get(ref);
    return alias !== undefined && this.ax.has(alias) ? alias : undefined;
  }

  /** Find elements by role/label/fuzzy text (EN/TR) across AX and the active tab's DOM. */
  findElements(query: ElementQuery, sources: readonly ("ax" | "dom")[] = ["ax", "dom"]): ElementMatch[] {
    if (this.axBlocked && sources.length === 1 && sources[0] === "ax") return [];
    const results: ElementMatch[] = [];
    if (sources.includes("ax") && this.ax !== undefined && !this.axBlocked) results.push(...findAxElements(this.ax, query));
    const tab = this.activeTabId !== undefined ? this.tabs.get(this.activeTabId) : undefined;
    if (sources.includes("dom") && tab !== undefined && !tab.blocked) results.push(...findDomElements(tab.tree, query));
    return results.sort((a, b) => b.score - a.score).slice(0, query.limit ?? 5);
  }

  /* ------------------------------ rendering --------------------------- */

  /**
   * Compact text rendering for the planner, wrapped in the untrusted
   * screen-data block. When `include` is omitted, the DOM is rendered only if
   * the frontmost app is a browser (or no AX state exists), and the browser's
   * AX web area is then collapsed to one line to avoid duplication.
   */
  render(options: { maxChars?: number; include?: ("ax" | "dom")[] } = {}): string {
    const maxChars = options.maxChars ?? this.options.defaultMaxChars ?? 16_000;
    const tab = this.activeTabId !== undefined ? this.tabs.get(this.activeTabId) : undefined;
    const browserFront = this.ax !== undefined && isBrowserBundle(this.ax.app.bundleId) && !this.axBlocked;
    const wantAx = this.ax !== undefined && (options.include === undefined || options.include.includes("ax"));
    const wantDom = tab !== undefined && (options.include !== undefined ? options.include.includes("dom") : this.ax === undefined || (browserFront && this.browserMatchesTab(tab.tree)));
    const sections: string[] = [];
    // Reserve ~250 chars for the wrapper and notice.
    const budget = Math.max(400, maxChars - 250);
    const axShare = wantAx && wantDom ? Math.floor(budget * 0.3) : budget;
    const domShare = wantAx && wantDom ? budget - axShare : budget;

    if (wantAx && this.ax !== undefined) {
      if (this.axBlocked) {
        sections.push(`${axHeader(this.ax.toSnapshot())}\n(blocked by policy: the agent cannot see or control this app)`);
      } else {
        sections.push(this.renderAxText({ maxChars: axShare, collapseWebAreas: wantDom }).text);
      }
    }
    if (wantDom && tab !== undefined) {
      if (tab.blocked) sections.push(`tab ${tab.tree.tabId} ${quoteText(tab.tree.snapshot.url, 120)}\n(blocked by policy: the agent cannot see or control this page)`);
      else sections.push(serializeDom(tab.tree.snapshot, { ...this.options.dom, maxChars: domShare, maxTokens: this.options.dom?.maxTokens ?? Number.POSITIVE_INFINITY }).text);
    }
    if (sections.length === 0) sections.push("(no screen observation yet)");
    return wrapUntrusted(sections.join("\n\n"));
  }

  /** Serialise the current AX state with explicit options (not wrapped). */
  renderAxText(options: AxSerializeOptions = {}): SerializeResult {
    const ax = this.ax;
    if (ax === undefined) throw new Error("no AX state");
    return serializeAx(ax.toSnapshot(), { ...this.options.ax, maxTokens: this.options.ax?.maxTokens ?? Number.POSITIVE_INFINITY, ...options });
  }

  /**
   * Accumulated "what changed" since the last call (AX and DOM), or
   * undefined when nothing notable changed. Resets the accumulator.
   */
  consumeChanges(): { ax?: ChangeSummary; dom?: ChangeSummary } {
    const out: { ax?: ChangeSummary; dom?: ChangeSummary } = {};
    if (this.pendingAx !== undefined && !isSummaryEmpty(this.pendingAx)) out.ax = this.pendingAx;
    if (this.pendingDom !== undefined && !isSummaryEmpty(this.pendingDom.summary)) out.dom = this.pendingDom.summary;
    this.pendingAx = undefined;
    this.pendingDom = undefined;
    return out;
  }

  /**
   * {@link consumeChanges} formatted for the planner and wrapped as untrusted
   * screen data; undefined when nothing changed.
   */
  consumeChangesText(options: FormatChangesOptions = {}): string | undefined {
    const { ax, dom } = this.consumeChanges();
    const parts: string[] = [];
    if (ax !== undefined) parts.push(formatChangeSummary(ax, options));
    if (dom !== undefined) parts.push(formatChangeSummary(dom, options));
    return parts.length === 0 ? undefined : wrapUntrusted(parts.join("\n"));
  }

  /* ------------------------------ guard support ----------------------- */

  /** Describe an action's target for the guard (role, label, secure, context). */
  describeTarget(action: Action): TargetInfo | undefined {
    switch (action.type) {
      case "click":
        return this.describeAxTarget(action.target);
      case "type":
        return action.target !== undefined ? this.describeAxTarget(action.target) : this.describeFocused();
      case "scroll":
        return action.target !== undefined ? this.describeAxTarget(action.target) : undefined;
      case "drag":
        return this.describeAxTarget(action.from);
      case "key":
        return this.describeFocused();
      case "menu":
        return { source: "ax", role: "AXMenuItem", label: action.path.join(" > "), context: this.appContextText() };
      case "browser.click":
      case "browser.fill":
        return this.describeDomRef(action.ref, action.tabId);
      default:
        return undefined;
    }
  }

  /* ------------------------------ injection scanning ------------------ */

  /** Texts that appeared since the last call, for prompt-injection scanning. */
  drainNewTexts(): { text: string; source: "ax" | "dom"; ref?: string }[] {
    const out = this.pendingTexts;
    this.pendingTexts = [];
    return out;
  }

  /* ------------------------------ frames ------------------------------ */

  /** Heuristic: is AX data too poor so frames are needed (FR-07)? */
  needsFrames(): boolean {
    return this.framesRecommendation().needsFrames;
  }

  /** Full frame-streaming recommendation (reason and fps) for `perception.request frames.start`. */
  framesRecommendation(activity?: FramesActivity): FramesRecommendation {
    if (this.ax === undefined) return { needsFrames: false, fps: 0, score: 0, explanation: "no accessibility observation yet" };
    if (this.axBlocked) return { needsFrames: false, fps: 0, score: 0, explanation: "app blocked by policy" };
    if (!this.allowFrameStreaming) return { needsFrames: false, fps: 0, score: 0, explanation: "frame streaming disabled by policy" };
    const tab = this.activeTabId !== undefined ? this.tabs.get(this.activeTabId) : undefined;
    if (isBrowserBundle(this.ax.app.bundleId) && tab !== undefined && !tab.blocked && this.browserMatchesTab(tab.tree)) {
      const rec = this.domFramesRecommendation(tab.tree, activity);
      this.framesActive = rec.needsFrames;
      return rec;
    }
    const assessment = this.assessment();
    const rec = recommendFrames(assessment, { currentlyStreaming: this.framesActive, activity, allowFrameStreaming: this.allowFrameStreaming }, this.options.quality);
    this.framesActive = rec.needsFrames;
    return rec;
  }

  /** Accessibility-quality assessment of the current AX state (cached per state). */
  assessment(): AxQualityAssessment {
    const ax = this.ax;
    if (ax === undefined) throw new Error("no AX state");
    const key = `${ax.snapshotId}:${ax.size}`;
    if (this.assessmentCache?.key === key) return this.assessmentCache.assessment;
    const assessment = assessAxQuality(ax.root, ax.app.bundleId, this.options.quality);
    this.assessmentCache = { key, assessment };
    return assessment;
  }

  /* ------------------------------ internals --------------------------- */

  private isDomBlocked(snapshot: DomSnapshot): boolean {
    if (isDomainBlocked(snapshot.url, this.domainBlocklist)) return true;
    return BROWSER_BUNDLE_IDS[snapshot.browser].some((id) => isAppBlocked(id, this.appBlocklist));
  }

  private browserMatchesTab(tree: DomTree): boolean {
    const ax = this.ax;
    if (ax === undefined) return true;
    const ids = BROWSER_BUNDLE_IDS[tree.snapshot.browser];
    return ids.length === 0 || ids.some((id) => id.toLowerCase() === ax.app.bundleId.toLowerCase());
  }

  private domFramesRecommendation(tree: DomTree, activity: FramesActivity | undefined): FramesRecommendation {
    const vp = { x: 0, y: 0, w: tree.snapshot.viewport.w, h: tree.snapshot.viewport.h };
    const vpArea = rectArea(vp);
    let canvasArea = 0;
    let interactive = 0;
    for (const n of tree.nodes()) {
      if (isDomInteractive(n)) interactive++;
      const tag = n.tag.toLowerCase();
      if ((tag === "canvas" || tag === "video" || tag === "embed" || tag === "object") && vpArea > 0) canvasArea += rectArea(intersectRect(n.rect, vp));
    }
    const ratio = vpArea > 0 ? Math.min(1, canvasArea / vpArea) : 0;
    const canvasDominant = ratio >= (this.options.quality?.canvasRatioThreshold ?? 0.5);
    const assessment: AxQualityAssessment = {
      score: canvasDominant ? 0 : 1,
      canvasDominant,
      knownCanvasApp: false,
      metrics: { nodeCount: tree.size, interactiveCount: interactive, labelledInteractiveCount: interactive, textCount: 0, canvasRatio: ratio },
    };
    return recommendFrames(assessment, { currentlyStreaming: this.framesActive, activity, allowFrameStreaming: this.allowFrameStreaming }, this.options.quality);
  }

  private pushAxSummary(summary: ChangeSummary): void {
    this.pendingAx = this.pendingAx === undefined ? summary : mergeSummaries(this.pendingAx, summary);
  }

  private addAliases(map: Map<string, string>): void {
    // Re-point existing aliases whose target was itself re-allocated.
    for (const [from, to] of this.aliases) {
      const next = map.get(to);
      if (next !== undefined) this.aliases.set(from, next);
    }
    for (const [from, to] of map) {
      this.aliases.delete(from);
      this.aliases.set(from, to);
    }
    while (this.aliases.size > MAX_ALIASES) {
      const oldest = this.aliases.keys().next().value;
      if (oldest === undefined) break;
      this.aliases.delete(oldest);
    }
  }

  private queueText(raw: string | undefined, source: "ax" | "dom", ref: string | undefined): void {
    if (raw === undefined) return;
    const text = collapseWhitespace(raw);
    if (text.length < (this.options.minScanTextChars ?? 12)) return;
    const clipped = text.length > 2000 ? text.slice(0, 2000) : text;
    const key = `${source}\u0000${ref ?? ""}\u0000${clipped}`;
    if (this.seenTexts.has(key)) return;
    if (this.seenTexts.size >= MAX_SEEN_TEXTS) this.seenTexts.clear();
    this.seenTexts.add(key);
    const item: ScanText = { text: clipped, source };
    if (ref !== undefined) item.ref = ref;
    this.pendingTexts.push(item);
    const max = this.options.maxPendingTexts ?? 1000;
    if (this.pendingTexts.length > max) this.pendingTexts.splice(0, this.pendingTexts.length - max);
  }

  private collectAxNodeTexts(node: AXNode): void {
    this.queueText(node.label, "ax", node.ref);
    this.queueText(node.description, "ax", node.ref);
    this.queueText(node.placeholder, "ax", node.ref);
    if (!axValueHidden(node)) this.queueText(node.value, "ax", node.ref);
  }

  private collectAxTexts(node: AXNode, app: AppContext | undefined): void {
    if (app?.windowTitle !== undefined) this.queueText(app.windowTitle, "ax", undefined);
    const visit = (n: AXNode): void => {
      this.collectAxNodeTexts(n);
      for (const c of n.children) visit(c);
    };
    visit(node);
  }

  private collectDomNodeTexts(node: DomNode): void {
    this.queueText(node.name, "dom", node.ref);
    if (!domValueHidden(node)) this.queueText(node.value, "dom", node.ref);
  }

  private appContextText(): string | undefined {
    const app = this.ax?.app;
    if (app === undefined) return undefined;
    return app.windowTitle !== undefined && app.windowTitle !== "" ? `app "${app.name}", window "${clip(app.windowTitle, 80)}"` : `app "${app.name}"`;
  }

  private describeFocused(): TargetInfo | undefined {
    if (this.ax === undefined) return undefined;
    if (this.axBlocked) return { source: "ax", context: `${this.appContextText() ?? ""} (blocked by policy)` };
    const focused = this.ax.focusedNode();
    if (focused === undefined) {
      const context = this.appContextText();
      return context !== undefined ? { source: "ax", context } : { source: "ax" };
    }
    return this.axInfo(focused, "ax");
  }

  private describeAxTarget(target: Target): TargetInfo | undefined {
    if (this.axBlocked) return { source: "ax", context: `${this.appContextText() ?? ""} (blocked by policy)` };
    if ("ref" in target) {
      const node = this.getAxNode(target.ref);
      if (node !== undefined) return this.axInfo(node, "ax");
      if (!("fallbackPoint" in target)) return undefined;
      return this.describePoint(target.fallbackPoint);
    }
    return this.describePoint(target.point);
  }

  private describePoint(point: { x: number; y: number }): TargetInfo {
    const hit = this.ax !== undefined ? hitTestAx(this.ax, point) : undefined;
    if (hit !== undefined && hit !== this.ax?.root) return this.axInfo(hit, "point");
    const context = this.appContextText();
    return context !== undefined ? { source: "point", context } : { source: "point" };
  }

  private axInfo(node: AXNode, source: "ax" | "point"): TargetInfo {
    const info: TargetInfo = { source, role: node.role };
    const label = node.label ?? node.description ?? (isAxTextRole(node.role) && !axValueHidden(node) ? node.value : undefined) ?? node.placeholder;
    if (label !== undefined && label !== "") info.label = clip(collapseWhitespace(label), 200);
    if (isSecureAxNode(node)) info.secure = true;
    else if (axValueHidden(node)) info.secure = true;
    const ctx: string[] = [];
    const appCtx = this.appContextText();
    if (appCtx !== undefined) ctx.push(appCtx);
    const tree = this.ax;
    if (tree !== undefined) {
      for (const anc of tree.ancestors(node.ref)) {
        if (isAxSurface(anc) || anc.role === "AXGroup" || anc.role === "AXToolbar") {
          const name = anc.label ?? anc.description;
          if (name !== undefined && name !== "") {
            ctx.push(`in ${anc.role.replace(/^AX/, "").toLowerCase()} "${clip(name, 80)}"`);
            break;
          }
        }
      }
      const parent = tree.parentOf(node.ref);
      if (parent !== undefined) {
        const nearby: string[] = [];
        for (const sib of parent.children) {
          if (sib === node || !isAxTextRole(sib.role)) continue;
          const t = sib.value ?? sib.label;
          if (t !== undefined && t.trim() !== "") nearby.push(`"${clip(collapseWhitespace(t), 80)}"`);
          if (nearby.length >= 3) break;
        }
        if (nearby.length > 0) ctx.push(`nearby text ${nearby.join(", ")}`);
      }
    }
    if (ctx.length > 0) info.context = clip(ctx.join("; "), 400);
    return info;
  }

  private describeDomRef(ref: string, tabId: number | undefined): TargetInfo | undefined {
    const id = tabId ?? this.activeTabId;
    if (id === undefined) return undefined;
    const tab = this.tabs.get(id);
    if (tab === undefined) return undefined;
    if (tab.blocked) return { source: "dom", context: "page blocked by policy" };
    const node = tab.tree.get(ref);
    if (node === undefined) return undefined;
    const info: TargetInfo = { source: "dom", role: node.role ?? node.tag.toLowerCase() };
    if (node.name !== undefined && node.name !== "") info.label = clip(collapseWhitespace(node.name), 200);
    if (node.inputType !== undefined) info.inputType = node.inputType;
    if (isSecureDomNode(node) || domValueHidden(node)) info.secure = true;
    const ctx: string[] = [];
    let host = "";
    try {
      host = new URL(tab.tree.snapshot.url).host;
    } catch {
      host = "";
    }
    ctx.push(`page "${clip(tab.tree.snapshot.title, 80)}"${host !== "" ? ` on ${host}` : ""}`);
    for (const anc of tab.tree.ancestors(ref)) {
      if ((isDomLandmark(anc) || isDomSurface(anc)) && anc.name !== undefined && anc.name !== "") {
        ctx.push(`in ${anc.role ?? anc.tag.toLowerCase()} "${clip(anc.name, 80)}"`);
        break;
      }
    }
    info.context = clip(ctx.join("; "), 400);
    return info;
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** Factory matching `AgentDependencies.createPerception` once bound to options. */
export function createPerceptionStore(options: PerceptionStoreOptions = {}): MemoryPerceptionStore {
  return new MemoryPerceptionStore(options);
}
