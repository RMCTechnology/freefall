/**
 * Background routing between the bridge (macOS client) and content scripts:
 *
 * - `perception.request{kind:"dom.snapshot"}` -> content snapshot -> `observation.dom`;
 * - `action.request` (`browser.*` only) -> navigate here, click/fill in the
 *   page -> exactly one `action.result`;
 * - `action.cancel` -> immediate `cancelled` result, in-page wait aborted;
 * - `bridge.config` -> persisted policy (blocklist, diff streaming);
 * - `overlay.show` / `overlay.clear` -> teaching overlay in the page;
 * - tab changes -> `bridge.tab`; content diffs/settles -> `observation.dom.diff`
 *   / `observation.settled` when streaming is enabled.
 *
 * Blocklisted origins are refused here (by tab URL) and again in the page.
 * Confirmation of irreversible actions happens in the macOS client before it
 * relays an `action.request`; the extension additionally refuses submit-like
 * actions that were not classified irreversible.
 */
import { DEFAULT_ACTION_TIMEOUT_MS, MAX_DOM_NODES } from "@freefall/protocol";
import type {
  ActionErrorCode,
  ActionResultBody,
  BrowserKind,
  DomSnapshot,
  ExtendedClientToExtensionMessage,
  OverlayItem,
} from "@freefall/protocol";
import { OriginBlocklist, isWebUrl } from "../shared/blocklist.ts";
import type { ContentEvent, ContentResponse } from "../shared/internal.ts";
import { CONFIG_KEY, DEFAULT_CONFIG, loadConfig } from "../shared/storage.ts";
import type { KeyValueStore, StoredConfig } from "../shared/storage.ts";
import type { BridgeSender } from "./bridge.ts";
import type { BrowserApi, TabInfo } from "./browser-api.ts";

type Msg<T extends ExtendedClientToExtensionMessage["type"]> = Extract<ExtendedClientToExtensionMessage, { type: T }>;
type CancelReason = Msg<"action.cancel">["payload"]["reason"];

/** Dependencies of {@link BackgroundController}. */
export interface BackgroundControllerOptions {
  bridge: BridgeSender;
  api: BrowserApi;
  store: KeyValueStore;
  browser: BrowserKind;
  now?: () => number;
  newId?: () => string;
  /** Called after the policy changed (e.g. to update the popup). */
  onConfig?: (config: StoredConfig, blocklist: OriginBlocklist) => void;
}

interface InFlight {
  tabId?: number;
  done: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

const CANCEL_CODES: Record<CancelReason, ActionErrorCode> = {
  barge_in: "user_denied",
  user_stop: "user_denied",
  takeover: "user_takeover",
  replan: "user_denied",
  guard: "policy_denied",
  denied: "user_denied",
  timeout: "settle_timeout",
  session_end: "user_denied",
};

/** Routes bridge messages to tabs and content events back to the bridge. */
export class BackgroundController {
  readonly #bridge: BridgeSender;
  readonly #api: BrowserApi;
  readonly #store: KeyValueStore;
  readonly #browser: BrowserKind;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #onConfig: BackgroundControllerOptions["onConfig"];
  readonly #inflight = new Map<string, InFlight>();
  readonly #overlayTabs = new Map<string, number>();
  readonly #lastTab = new Map<number, string>();
  #config: StoredConfig = DEFAULT_CONFIG;
  #blocklist = new OriginBlocklist();

  constructor(options: BackgroundControllerOptions) {
    this.#bridge = options.bridge;
    this.#api = options.api;
    this.#store = options.store;
    this.#browser = options.browser;
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId ?? (() => `dom-${crypto.randomUUID()}`);
    this.#onConfig = options.onConfig;
  }

  /** The effective blocklist. */
  get blocklist(): OriginBlocklist {
    return this.#blocklist;
  }

  /** The current policy. */
  get config(): StoredConfig {
    return this.#config;
  }

  /** Loads the persisted policy (call once at start). */
  async init(): Promise<void> {
    this.#applyConfig(await loadConfig(this.#store));
  }

  /** Handles one validated message from the client. */
  async handleClientMessage(message: ExtendedClientToExtensionMessage): Promise<void> {
    switch (message.type) {
      case "bridge.welcome":
        return; // Handled by the connection.
      case "bridge.config":
        return this.#onConfigMessage(message);
      case "perception.request":
        return this.#onPerception(message);
      case "action.request":
        return this.#onAction(message);
      case "action.cancel":
        return this.#onCancel(message);
      case "overlay.show":
        return this.#onOverlayShow(message);
      case "overlay.clear":
        return this.#onOverlayClear(message);
    }
  }

  /** Handles an unsolicited event from a tab's content script. */
  handleContentEvent(tab: TabInfo, event: ContentEvent): void {
    if (this.#blocklist.isBlocked(tab.url)) return;
    switch (event.kind) {
      case "dom.diff":
        if (this.#config.streamDiffs) this.#bridge.send("observation.dom.diff", { diff: event.diff });
        return;
      case "dom.snapshot":
        if (this.#config.streamDiffs) this.#bridge.send("observation.dom", { snapshot: event.snapshot });
        return;
      case "settled":
        if (!this.#config.streamDiffs) return;
        this.#bridge.send("observation.settled", {
          settledAt: event.settledAt,
          durationMs: event.durationMs,
          signal: event.signal,
          ...(event.actionId !== undefined ? { actionId: event.actionId } : {}),
          ...(event.snapshotId !== undefined ? { snapshotId: event.snapshotId } : {}),
        });
        return;
    }
  }

  /**
   * Reports a tab change as `bridge.tab`. Blocklisted tabs are reported with
   * their origin only and no title. Duplicate reports are suppressed.
   */
  handleTabUpdate(tab: TabInfo, requestId?: string): void {
    const blocked = this.#blocklist.isBlocked(tab.url);
    const url = blocked ? originOf(tab.url) : tab.url;
    const title = blocked ? "" : tab.title;
    const key = `${url}\n${title}\n${tab.status}`;
    if (requestId === undefined && this.#lastTab.get(tab.id) === key) return;
    this.#lastTab.set(tab.id, key);
    this.#bridge.send("bridge.tab", {
      tabId: tab.id,
      url,
      title,
      status: tab.status,
      ...(tab.windowId !== undefined ? { windowId: tab.windowId } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
    });
  }

  /** Forgets per-tab state. */
  handleTabRemoved(tabId: number): void {
    this.#lastTab.delete(tabId);
    for (const [overlayId, id] of this.#overlayTabs) if (id === tabId) this.#overlayTabs.delete(overlayId);
  }

  /** Re-announces the active tab (after pairing). */
  async announceActiveTab(): Promise<void> {
    const tab = await this.#api.activeTab();
    if (tab !== undefined) {
      this.#lastTab.delete(tab.id);
      this.handleTabUpdate(tab);
    }
  }

  async #onConfigMessage(message: Msg<"bridge.config">): Promise<void> {
    const config: StoredConfig = {
      originBlocklist: [...message.payload.originBlocklist],
      streamDiffs: message.payload.streamDiffs,
      ...(message.payload.maxNodes !== undefined ? { maxNodes: message.payload.maxNodes } : {}),
      updatedAt: this.#now(),
    };
    this.#applyConfig(config);
    // Content scripts follow chrome.storage.onChanged; the broadcast covers the active tabs immediately.
    await this.#store.set(CONFIG_KEY, config);
    await this.#api.broadcast({
      kind: "config",
      originBlocklist: config.originBlocklist,
      streamDiffs: config.streamDiffs,
      ...(config.maxNodes !== undefined ? { maxNodes: config.maxNodes } : {}),
    });
  }

  #applyConfig(config: StoredConfig): void {
    this.#config = config;
    this.#blocklist = new OriginBlocklist(config.originBlocklist);
    this.#onConfig?.(config, this.#blocklist);
  }

  async #resolveTab(tabId: number | undefined): Promise<TabInfo | undefined> {
    return tabId === undefined ? this.#api.activeTab() : this.#api.getTab(tabId);
  }

  async #onPerception(message: Msg<"perception.request">): Promise<void> {
    const request = message.payload;
    if (request.kind !== "dom.snapshot") return; // AX and frame requests are the macOS client's job.
    const { requestId } = request;
    const snapshotId = this.#newId();
    const tab = await this.#resolveTab(request.tabId);
    if (tab === undefined) {
      this.#bridge.send("observation.dom", {
        requestId,
        snapshot: this.#placeholder(snapshotId, request.tabId ?? -1, "", "No browser tab is available."),
      });
      return;
    }
    if (this.#blocklist.isBlocked(tab.url)) {
      const reason = isWebUrl(tab.url) ? "This site is blocked by workspace policy." : "This page cannot be read by the extension.";
      this.#bridge.send("observation.dom", { requestId, snapshot: this.#placeholder(snapshotId, tab.id, originOf(tab.url), reason) });
      return;
    }
    let response: ContentResponse;
    try {
      response = await this.#api.sendToTab(tab.id, {
        kind: "snapshot",
        snapshotId,
        tabId: tab.id,
        browser: this.#browser,
        maxNodes: this.#config.maxNodes ?? MAX_DOM_NODES,
      });
    } catch {
      response = { ok: false, code: "extension_unavailable", message: "page not reachable" };
    }
    const snapshot =
      response.ok && response.snapshot !== undefined
        ? response.snapshot
        : this.#placeholder(
            snapshotId,
            tab.id,
            originOf(tab.url),
            !response.ok && response.code === "app_blocked"
              ? "This site is blocked by workspace policy."
              : "The page structure is not available yet.",
          );
    this.#bridge.send("observation.dom", { requestId, snapshot });
  }

  async #onAction(message: Msg<"action.request">): Promise<void> {
    const request = message.payload;
    const receivedAt = this.#now();
    const { actionId, action } = request;
    if (this.#inflight.has(actionId)) return; // Duplicate delivery.
    const entry: InFlight = { done: false };
    this.#inflight.set(actionId, entry);

    const timeoutMs = request.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
    entry.timer = setTimeout(() => {
      this.#finish(actionId, this.#failure(actionId, "timeout", "settle_timeout", "action timed out", receivedAt));
      if (entry.tabId !== undefined) void this.#api.sendToTab(entry.tabId, { kind: "cancel", actionId }).catch(() => undefined);
    }, timeoutMs);

    try {
      switch (action.type) {
        case "browser.navigate":
          return this.#finish(actionId, await this.#navigate(request, action, receivedAt, entry));
        case "browser.click":
        case "browser.fill": {
          const tab = await this.#resolveTab(action.tabId);
          if (tab === undefined) {
            return this.#finish(actionId, this.#failure(actionId, "failed", "target_not_found", "tab not found", receivedAt));
          }
          entry.tabId = tab.id;
          if (this.#blocklist.isBlocked(tab.url)) {
            return this.#finish(actionId, this.#failure(actionId, "blocked", "app_blocked", "this site is blocked by workspace policy", receivedAt));
          }
          if (entry.done) return; // Cancelled or timed out while resolving the tab: never dispatch.
          const response = await this.#api.sendToTab(tab.id, {
            kind: "action",
            actionId,
            action,
            actionClass: request.actionClass,
            riskCategory: request.riskCategory,
            expectSettle: request.expectSettle ?? true,
            timeoutMs,
            receivedAt,
          });
          if (response.ok && response.result !== undefined) return this.#finish(actionId, response.result);
          const code = response.ok ? "internal" : response.code;
          const status = code === "app_blocked" || code === "secure_field" || code === "policy_denied" ? "blocked" : "failed";
          return this.#finish(actionId, this.#failure(actionId, status, code, response.ok ? "no result" : response.message, receivedAt));
        }
        default:
          return this.#finish(
            actionId,
            this.#failure(actionId, "failed", "unsupported", `the browser extension does not execute ${action.type}`, receivedAt),
          );
      }
    } catch {
      return this.#finish(actionId, this.#failure(actionId, "failed", "extension_unavailable", "the page could not be reached", receivedAt));
    }
  }

  async #navigate(
    request: Msg<"action.request">["payload"],
    action: Extract<Msg<"action.request">["payload"]["action"], { type: "browser.navigate" }>,
    receivedAt: number,
    entry: InFlight,
  ): Promise<ActionResultBody> {
    const { actionId } = request;
    if (!isWebUrl(action.url)) {
      return this.#failure(actionId, "failed", "invalid_action", "only http and https URLs can be opened", receivedAt);
    }
    if (this.#blocklist.isBlocked(action.url)) {
      return this.#failure(actionId, "blocked", "app_blocked", "the destination is blocked by workspace policy", receivedAt);
    }
    if (action.newTab !== true) {
      const current = await this.#resolveTab(action.tabId);
      if (current !== undefined && isWebUrl(current.url) && this.#blocklist.isBlocked(current.url)) {
        return this.#failure(actionId, "blocked", "app_blocked", "the current tab is blocked by workspace policy", receivedAt);
      }
    }
    if (entry.done) return this.#failure(actionId, "cancelled", "user_denied", "cancelled before dispatch", receivedAt);
    const tabId = await this.#api.navigate(action.url, {
      ...(action.tabId !== undefined ? { tabId: action.tabId } : {}),
      ...(action.newTab !== undefined ? { newTab: action.newTab } : {}),
    });
    entry.tabId = tabId;
    const dispatchedAt = this.#now();
    const latencyMs = Math.max(0, dispatchedAt - receivedAt);
    if (request.expectSettle === false) return { actionId, status: "ok", latencyMs, resolvedBy: "none" };
    const budget = Math.max(1, (request.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS) - latencyMs - 50);
    const loaded = await this.#api.waitForTabComplete(tabId, budget);
    return loaded
      ? { actionId, status: "ok", latencyMs, settledAt: this.#now(), resolvedBy: "none" }
      : { actionId, status: "ok", latencyMs, resolvedBy: "none" };
  }

  async #onCancel(message: Msg<"action.cancel">): Promise<void> {
    const { actionId, reason } = message.payload;
    const entry = this.#inflight.get(actionId);
    if (entry === undefined || entry.done) return;
    this.#finish(actionId, {
      actionId,
      status: "cancelled",
      error: { code: CANCEL_CODES[reason], message: `cancelled (${reason})` },
      latencyMs: 0,
    });
    if (entry.tabId !== undefined) {
      await this.#api.sendToTab(entry.tabId, { kind: "cancel", actionId }).catch(() => undefined);
    }
  }

  async #onOverlayShow(message: Msg<"overlay.show">): Promise<void> {
    const { overlayId, items, ttlMs } = message.payload;
    const anchoredTab = items.map(tabOfItem).find((id) => id !== undefined);
    const tab = await this.#resolveTab(anchoredTab);
    if (tab === undefined || this.#blocklist.isBlocked(tab.url)) return;
    const previous = this.#overlayTabs.get(overlayId);
    if (previous !== undefined && previous !== tab.id) {
      await this.#api.sendToTab(previous, { kind: "overlay.clear", overlayId }).catch(() => undefined);
    }
    this.#overlayTabs.set(overlayId, tab.id);
    await this.#api
      .sendToTab(tab.id, { kind: "overlay.show", overlayId, items, ...(ttlMs !== undefined ? { ttlMs } : {}) })
      .catch(() => undefined);
  }

  async #onOverlayClear(message: Msg<"overlay.clear">): Promise<void> {
    const { overlayId } = message.payload;
    if (overlayId === undefined) {
      this.#overlayTabs.clear();
      await this.#api.broadcast({ kind: "overlay.clear" });
      return;
    }
    const tabId = this.#overlayTabs.get(overlayId);
    this.#overlayTabs.delete(overlayId);
    if (tabId !== undefined) await this.#api.sendToTab(tabId, { kind: "overlay.clear", overlayId }).catch(() => undefined);
  }

  /** Sends the action's single result unless one was already sent. */
  #finish(actionId: string, result: ActionResultBody): void {
    const entry = this.#inflight.get(actionId);
    if (entry === undefined || entry.done) return;
    entry.done = true;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    this.#bridge.send("action.result", result);
    // Keep the id briefly so late duplicates are ignored, then forget it.
    setTimeout(() => this.#inflight.delete(actionId), 60_000);
  }

  #failure(
    actionId: string,
    status: ActionResultBody["status"],
    code: ActionErrorCode,
    message: string,
    receivedAt: number,
  ): ActionResultBody {
    return { actionId, status, error: { code, message: message.slice(0, 500) }, latencyMs: Math.max(0, this.#now() - receivedAt) };
  }

  /** A content-free snapshot used when the page cannot or must not be read. */
  #placeholder(snapshotId: string, tabId: number, url: string, reason: string): DomSnapshot {
    return {
      snapshotId,
      browser: this.#browser,
      tabId,
      url,
      title: "",
      viewport: { w: 0, h: 0, scrollX: 0, scrollY: 0 },
      root: { ref: "d0", tag: "body", role: "document", name: reason, rect: { x: 0, y: 0, w: 0, h: 0 }, children: [] },
      capturedAt: this.#now(),
      truncated: true,
    };
  }
}

function tabOfItem(item: OverlayItem): number | undefined {
  const anchor = "anchor" in item ? item.anchor : undefined;
  return anchor !== undefined && "domRef" in anchor ? anchor.tabId : undefined;
}

/** Origin of a URL, or an empty string when it has none. */
function originOf(url: string): string {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? "" : origin;
  } catch {
    return "";
  }
}
