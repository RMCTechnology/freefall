/**
 * The content-script brain: owns the ref registry, snapshot builder, activity
 * tracking, settle detection, action execution and teaching overlay for one
 * page, and answers background requests. Free of `chrome.*` so it can be
 * unit-tested with jsdom; `main.ts` wires it to the extension runtime.
 */
import { SETTLE_TIMEOUT_MS } from "../shared/limits.ts";
import type { ActionResultBody, BrowserKind, DomRef, DomSnapshot, OverlayAnchor, Rect } from "@freefall/protocol";
import { OriginBlocklist } from "../shared/blocklist.ts";
import type { ContentEvent, ContentRequest, ContentRequestOf, ContentResponse } from "../shared/internal.ts";
import { DomActionError, clickElement, fillElement, pressEnter } from "./actions.ts";
import { diffDomTrees } from "./diff.ts";
import { estimateViewportOrigin, roundRect, screenPointToViewport, screenRectToViewport } from "./geometry.ts";
import { ActivityTracker } from "./observer.ts";
import { TeachingOverlay } from "./overlay.ts";
import { isSensitiveField } from "./redaction.ts";
import { RefRegistry } from "./refs.ts";
import { accessibleName } from "./names.ts";
import { buildDomSnapshot } from "./snapshot.ts";
import { SettleDetector, systemSettleClock } from "./settle.ts";
import type { SettleClock } from "./settle.ts";
import { submitEffect } from "./submit.ts";

/** Dependencies of {@link ContentAgent}. */
export interface ContentAgentOptions {
  document: Document;
  /** Sends an unsolicited event to the background worker. */
  emit: (event: ContentEvent) => void;
  /** Shadow-root accessor (closed roots via `chrome.dom.openOrClosedShadowRoot` where available). */
  shadowRootOf?: (element: Element) => ShadowRoot | null;
  /** Clock and timers (tests use fake timers). */
  clock?: SettleClock;
  /** Snapshot id generator. */
  newId?: () => string;
  /** Mirror refs into the page DOM (default true). */
  markRefs?: boolean;
}

interface SentState {
  snapshotId: string;
  snapshot: DomSnapshot;
}

/** Handles background requests for one document. */
export class ContentAgent {
  readonly #doc: Document;
  readonly #emit: (event: ContentEvent) => void;
  readonly #shadowRootOf: ((element: Element) => ShadowRoot | null) | undefined;
  readonly #clock: SettleClock;
  readonly #newId: () => string;
  readonly registry: RefRegistry;
  readonly settle: SettleDetector;
  readonly tracker: ActivityTracker;
  readonly overlay: TeachingOverlay;
  readonly #actions = new Map<string, AbortController>();
  #blocklist = new OriginBlocklist();
  #streamDiffs = false;
  #maxNodes: number | undefined;
  #tabId: number | undefined;
  #browser: BrowserKind = "other";
  #sent: SentState | undefined;
  #diffPending = false;
  #destroyed = false;

  constructor(options: ContentAgentOptions) {
    this.#doc = options.document;
    this.#emit = options.emit;
    this.#shadowRootOf = options.shadowRootOf;
    this.#clock = options.clock ?? systemSettleClock;
    this.#newId = options.newId ?? (() => `dom-${randomHexId()}`);
    this.registry = new RefRegistry({ markAttribute: options.markRefs ?? true });
    this.registry.reserveExisting(this.#doc);
    this.settle = new SettleDetector(this.#clock);
    this.settle.setDocumentReady(this.#doc.readyState === "complete");
    this.overlay = new TeachingOverlay(this.#doc, (anchor) => this.#resolveAnchor(anchor));
    this.tracker = new ActivityTracker((at) => this.#onActivity(at), {
      isExcluded: (node) => this.overlay.isOverlayNode(node),
      now: () => this.#clock.now(),
    });
    this.tracker.observe([this.#doc]);
  }

  /** True when the current page matches the origin blocklist. */
  get blocked(): boolean {
    return this.#blocklist.isBlocked(this.#doc.URL);
  }

  /** The document finished loading (`load` event). */
  documentLoaded(): void {
    this.settle.setDocumentReady(true, this.#clock.now());
  }

  /** A resource finished loading (PerformanceObserver). */
  resourceLoaded(): void {
    this.settle.noteResource(this.#clock.now());
  }

  /** Stops observing and removes overlays. */
  destroy(): void {
    this.#destroyed = true;
    this.tracker.disconnect();
    this.overlay.destroy();
    for (const controller of this.#actions.values()) controller.abort();
    this.#actions.clear();
  }

  /** Handles one background request. Never throws; failures are encoded in the response. */
  async handle(request: ContentRequest): Promise<ContentResponse> {
    try {
      switch (request.kind) {
        case "ping":
          return { ok: true };
        case "config":
          return this.#configure(request);
        case "network":
          this.settle.noteNetwork(request.inflight, this.#clock.now());
          return { ok: true };
        case "snapshot":
          return this.#snapshot(request);
        case "action":
          return { ok: true, result: await this.#act(request) };
        case "cancel":
          this.#actions.get(request.actionId)?.abort();
          return { ok: true };
        case "overlay.show": {
          if (this.blocked) return refusal("app_blocked", "overlays are disabled on this site by policy");
          const { rendered } = this.overlay.show(request.overlayId, request.items, request.ttlMs);
          return { ok: true, rendered };
        }
        case "overlay.clear":
          this.overlay.clear(request.overlayId);
          return { ok: true };
      }
    } catch (error) {
      if (error instanceof DomActionError) return refusal(error.code, error.message);
      return refusal("internal", "content script error");
    }
  }

  #configure(request: ContentRequestOf<"config">): ContentResponse {
    this.#blocklist = new OriginBlocklist(request.originBlocklist);
    this.#streamDiffs = request.streamDiffs;
    this.#maxNodes = request.maxNodes;
    if (request.tabId !== undefined) this.#tabId = request.tabId;
    if (this.blocked) {
      this.overlay.clear();
      this.#sent = undefined;
    }
    return { ok: true };
  }

  #snapshot(request: ContentRequestOf<"snapshot">): ContentResponse {
    if (this.blocked) return refusal("app_blocked", "this site is blocked by workspace policy");
    this.#tabId = request.tabId;
    this.#browser = request.browser;
    const snapshot = this.#build(request.snapshotId, request.maxNodes);
    return { ok: true, snapshot };
  }

  #build(snapshotId: string, maxNodes = this.#maxNodes): DomSnapshot {
    const built = buildDomSnapshot({
      document: this.#doc,
      registry: this.registry,
      tabId: this.#tabId ?? -1,
      browser: this.#browser,
      snapshotId,
      ...(maxNodes !== undefined ? { maxNodes } : {}),
      ...(this.#shadowRootOf ? { shadowRootOf: this.#shadowRootOf } : {}),
      isExcluded: (element) => this.overlay.isOverlayNode(element),
      now: () => this.#clock.now(),
    });
    this.tracker.observe(built.observedRoots);
    this.tracker.markClean();
    this.#sent = { snapshotId, snapshot: built.snapshot };
    return built.snapshot;
  }

  async #act(request: ContentRequestOf<"action">): Promise<ActionResultBody> {
    const { actionId, action, receivedAt } = request;
    const base = { actionId, resolvedBy: "dom" as const };
    const elapsed = (): number => Math.max(0, this.#clock.now() - receivedAt);
    const fail = (status: ActionResultBody["status"], code: DomActionError["code"], message: string): ActionResultBody => ({
      ...base,
      status,
      error: { code, message },
      latencyMs: elapsed(),
    });

    if (this.blocked) return fail("blocked", "app_blocked", "this site is blocked by workspace policy");
    const element = this.registry.resolve(action.ref as DomRef);
    if (element === undefined) {
      return { ...fail("failed", "target_not_found", `ref ${action.ref} is no longer in the page`), resolvedBy: "none" };
    }

    const isFill = action.type === "browser.fill";
    if (isFill && isSensitiveField(element, accessibleName(element))) {
      return fail("blocked", "secure_field", "the agent never types into password, payment or identity fields");
    }
    const effect = submitEffect(element, isFill && action.submit === true);
    if (effect === "submit" && request.actionClass !== "irreversible") {
      return fail("blocked", "policy_denied", "this action submits a form and must be classified irreversible (submit) with confirmation");
    }

    const controller = new AbortController();
    this.#actions.set(actionId, controller);
    try {
      if (action.type === "browser.click") {
        clickElement(element);
      } else {
        fillElement(element, action.value);
        if (action.submit === true) pressEnter(element);
      }
      const dispatchedAt = this.#clock.now();
      const latencyMs = Math.max(0, dispatchedAt - receivedAt);
      this.tracker.touch(dispatchedAt);
      if (!request.expectSettle) return { ...base, status: "ok", latencyMs };

      const budget = Math.min(SETTLE_TIMEOUT_MS, Math.max(1, request.timeoutMs - latencyMs));
      const outcome = await this.settle.waitForSettle({ timeoutMs: budget, since: dispatchedAt, signal: controller.signal });
      // The action already happened: a failed diff must not turn it into a "failed" result (the agent would retry it).
      const snapshotId = this.#streamDiffs ? this.#tryFlushDiff() : undefined;
      this.#emit({
        kind: "settled",
        settledAt: outcome.settledAt,
        durationMs: outcome.durationMs,
        signal: outcome.signal,
        actionId,
        ...(snapshotId ? { snapshotId } : {}),
      });
      return outcome.settled ? { ...base, status: "ok", latencyMs, settledAt: outcome.settledAt } : { ...base, status: "ok", latencyMs };
    } catch (error) {
      if (controller.signal.aborted) return fail("cancelled", "user_denied", "action was cancelled");
      if (error instanceof DomActionError) return fail("failed", error.code, error.message);
      return fail("failed", "internal", "action failed in the page");
    } finally {
      this.#actions.delete(actionId);
    }
  }

  #onActivity(at: number): void {
    this.settle.noteMutation(at);
    if (!this.#streamDiffs || this.#sent === undefined || this.#diffPending || this.#destroyed) return;
    this.#diffPending = true;
    void this.settle
      .waitForSettle({ since: at })
      .then(() => {
        this.#diffPending = false;
        if (!this.#destroyed && this.tracker.dirty) this.#tryFlushDiff();
      })
      .catch(() => {
        this.#diffPending = false;
      });
  }

  #tryFlushDiff(): string | undefined {
    try {
      return this.#flushDiff();
    } catch {
      this.#sent = undefined; // Resynchronise with a full snapshot on the next request.
      return undefined;
    }
  }

  /**
   * Re-snapshots and emits a diff against the last state sent. Returns the id
   * of the state the background now holds.
   */
  #flushDiff(): string | undefined {
    const previous = this.#sent;
    if (previous === undefined || this.blocked) return undefined;
    const snapshotId = this.#newId();
    const next = this.#build(snapshotId);
    const changes = diffDomTrees(previous.snapshot.root, next.root);
    if (changes === undefined) {
      this.#emit({ kind: "dom.snapshot", snapshot: next });
      return snapshotId;
    }
    const urlChanged = next.url !== previous.snapshot.url;
    const titleChanged = next.title !== previous.snapshot.title;
    const viewportChanged = JSON.stringify(next.viewport) !== JSON.stringify(previous.snapshot.viewport);
    if (changes.length === 0 && !urlChanged && !titleChanged && !viewportChanged) {
      this.#sent = previous; // Nothing changed: keep the base id the client already holds.
      return previous.snapshotId;
    }
    this.#emit({
      kind: "dom.diff",
      diff: {
        snapshotId,
        baseSnapshotId: previous.snapshotId,
        tabId: next.tabId,
        ...(urlChanged ? { url: next.url } : {}),
        ...(titleChanged ? { title: next.title } : {}),
        ...(viewportChanged ? { viewport: next.viewport } : {}),
        changes,
        capturedAt: next.capturedAt,
        ...(next.truncated ? { truncated: true } : {}),
      },
    });
    return snapshotId;
  }

  #resolveAnchor(anchor: OverlayAnchor): Rect | undefined {
    if ("domRef" in anchor) {
      if (anchor.tabId !== undefined && this.#tabId !== undefined && anchor.tabId !== this.#tabId) return undefined;
      const element = this.registry.resolve(anchor.domRef as DomRef);
      if (element === undefined) return undefined;
      const box = element.getBoundingClientRect();
      const offset = frameOffset(element);
      return roundRect(box.x + offset.dx, box.y + offset.dy, box.width, box.height);
    }
    if ("ref" in anchor) return undefined; // AX anchors are drawn by the macOS client.
    const win = this.#doc.defaultView;
    const origin = win ? estimateViewportOrigin(win) : undefined;
    if (origin === undefined) return undefined;
    if ("rect" in anchor) return screenRectToViewport(anchor.rect, origin);
    const p = screenPointToViewport(anchor.point, origin);
    return { x: p.x, y: p.y, w: 0, h: 0 };
  }
}

/**
 * A random 128-bit hex id. `crypto.randomUUID` only exists in secure contexts,
 * and content scripts also run on plain `http://` pages where it is undefined;
 * `crypto.getRandomValues` is available everywhere.
 */
export function randomHexId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Offset of an element's document viewport within the top-level viewport (same-origin iframes). */
function frameOffset(element: Element): { dx: number; dy: number } {
  let dx = 0;
  let dy = 0;
  let win = element.ownerDocument.defaultView;
  for (let depth = 0; win && depth < 16; depth++) {
    let frame: Element | null = null;
    try {
      frame = win.frameElement;
    } catch {
      frame = null;
    }
    if (frame === null) break;
    const rect = frame.getBoundingClientRect();
    dx += rect.x + frame.clientLeft;
    dy += rect.y + frame.clientTop;
    win = frame.ownerDocument.defaultView;
  }
  return { dx, dy };
}

function refusal(code: DomActionError["code"], message: string): ContentResponse {
  return { ok: false, code, message };
}
