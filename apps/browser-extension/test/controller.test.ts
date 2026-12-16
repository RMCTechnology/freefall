import { ExtendedClientToExtensionMessage, DomSnapshot } from "@freefall/protocol";
import { fixtureDomSnapshot } from "@freefall/protocol/fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeSender } from "../src/background/bridge.ts";
import type { BrowserApi, TabInfo } from "../src/background/browser-api.ts";
import { BackgroundController } from "../src/background/controller.ts";
import type { ContentRequest, ContentResponse } from "../src/shared/internal.ts";
import { CONFIG_KEY, MemoryStore } from "../src/shared/storage.ts";

type Sent = { type: string; payload: any };

class FakeBridge implements BridgeSender {
  readonly sent: Sent[] = [];
  ready = true;
  send(type: string, payload: unknown): boolean {
    this.sent.push({ type, payload });
    return true;
  }
  of(type: string): any[] {
    return this.sent.filter((m) => m.type === type).map((m) => m.payload);
  }
}

class FakeApi implements BrowserApi {
  tabs = new Map<number, TabInfo>([
    [1, { id: 1, url: "https://portal.example.test/quote", title: "Quote", status: "complete", windowId: 9 }],
    [2, { id: 2, url: "https://online.bank.test/accounts", title: "My account", status: "complete" }],
  ]);
  active = 1;
  requests: Array<{ tabId: number; request: ContentRequest }> = [];
  broadcasts: ContentRequest[] = [];
  reply: (tabId: number, request: ContentRequest) => Promise<ContentResponse> = async () => ({ ok: true });
  navigations: Array<{ url: string; options: unknown }> = [];
  async activeTab() {
    return this.tabs.get(this.active);
  }
  async getTab(id: number) {
    return this.tabs.get(id);
  }
  async sendToTab(tabId: number, request: ContentRequest) {
    this.requests.push({ tabId, request });
    return this.reply(tabId, request);
  }
  async broadcast(request: ContentRequest) {
    this.broadcasts.push(request);
  }
  async navigate(url: string, options: { tabId?: number; newTab?: boolean }) {
    this.navigations.push({ url, options });
    return options.newTab ? 3 : (options.tabId ?? this.active);
  }
  async waitForTabComplete() {
    return true;
  }
}

const msg = (raw: unknown): ExtendedClientToExtensionMessage => ExtendedClientToExtensionMessage.parse(raw);
const actionRequest = (action: unknown, extra: Record<string, unknown> = {}) =>
  msg({
    type: "action.request",
    seq: 5,
    ts: 1,
    payload: {
      actionId: "act-1",
      action,
      actionClass: "reversible",
      riskCategory: "none",
      requiresConfirmation: false,
      confirmationSeconds: 0,
      description: "Do it",
      ...extra,
    },
  });

let bridge: FakeBridge;
let api: FakeApi;
let store: MemoryStore;
let controller: BackgroundController;

beforeEach(async () => {
  bridge = new FakeBridge();
  api = new FakeApi();
  store = new MemoryStore();
  await store.set(CONFIG_KEY, { originBlocklist: ["bank.test"], streamDiffs: false });
  let n = 0;
  controller = new BackgroundController({ bridge, api, store, browser: "chrome", now: () => 10_000, newId: () => `dom-${++n}` });
  await controller.init();
});

afterEach(() => vi.useRealTimers());

describe("BackgroundController", () => {
  it("answers dom.snapshot requests from the content script", async () => {
    const snapshot = fixtureDomSnapshot();
    api.reply = async () => ({ ok: true, snapshot });
    await controller.handleClientMessage(msg({ type: "perception.request", seq: 2, ts: 1, payload: { kind: "dom.snapshot", requestId: "r1" } }));
    expect(api.requests[0]).toMatchObject({ tabId: 1, request: { kind: "snapshot", snapshotId: "dom-1", tabId: 1, browser: "chrome" } });
    expect(bridge.of("observation.dom")).toEqual([{ requestId: "r1", snapshot }]);
  });

  it("returns a content-free placeholder for blocklisted or unreachable tabs", async () => {
    api.active = 2;
    await controller.handleClientMessage(msg({ type: "perception.request", seq: 2, ts: 1, payload: { kind: "dom.snapshot", requestId: "r2" } }));
    const [blocked] = bridge.of("observation.dom");
    expect(DomSnapshot.safeParse(blocked.snapshot).success).toBe(true);
    expect(blocked.snapshot).toMatchObject({ url: "https://online.bank.test", title: "", truncated: true, root: { children: [] } });
    expect(JSON.stringify(blocked)).not.toContain("accounts");
    expect(api.requests).toHaveLength(0);

    api.active = 1;
    api.reply = async () => {
      throw new Error("Receiving end does not exist");
    };
    await controller.handleClientMessage(msg({ type: "perception.request", seq: 3, ts: 1, payload: { kind: "dom.snapshot", requestId: "r3" } }));
    expect(bridge.of("observation.dom")[1].snapshot.root.name).toMatch(/not available/);
  });

  it("routes click/fill to the page and relays exactly one result", async () => {
    api.reply = async (_tab, request) =>
      request.kind === "action" ? { ok: true, result: { actionId: request.actionId, status: "ok", latencyMs: 12, resolvedBy: "dom" } } : { ok: true };
    await controller.handleClientMessage(actionRequest({ type: "browser.fill", ref: "d2", value: "AB-123", tabId: 1 }));
    expect(api.requests[0]?.request).toMatchObject({ kind: "action", actionId: "act-1", actionClass: "reversible", expectSettle: true, timeoutMs: 10_000, receivedAt: 10_000 });
    expect(bridge.of("action.result")).toEqual([{ actionId: "act-1", status: "ok", latencyMs: 12, resolvedBy: "dom" }]);
    await controller.handleClientMessage(actionRequest({ type: "browser.fill", ref: "d2", value: "AB-123", tabId: 1 }));
    expect(bridge.of("action.result")).toHaveLength(1); // duplicate delivery ignored
  });

  it("maps content refusals to blocked results", async () => {
    api.reply = async () => ({ ok: false, code: "secure_field", message: "no" });
    await controller.handleClientMessage(actionRequest({ type: "browser.fill", ref: "d3", value: "pw" }));
    expect(bridge.of("action.result")[0]).toMatchObject({ status: "blocked", error: { code: "secure_field" } });
  });

  it("refuses actions on blocklisted tabs and non-browser actions", async () => {
    await controller.handleClientMessage(actionRequest({ type: "browser.click", ref: "d4", tabId: 2 }));
    await controller.handleClientMessage(
      msg({ ...actionRequest({ type: "key", keys: ["cmd", "c"] }), payload: { ...actionRequest({ type: "key", keys: ["cmd", "c"] }).payload, actionId: "act-2" } }),
    );
    const results = bridge.of("action.result");
    expect(results[0]).toMatchObject({ actionId: "act-1", status: "blocked", error: { code: "app_blocked" } });
    expect(results[1]).toMatchObject({ actionId: "act-2", status: "failed", error: { code: "unsupported" } });
    expect(api.requests).toHaveLength(0);
  });

  it("navigates, refusing blocklisted destinations and script URLs", async () => {
    await controller.handleClientMessage(actionRequest({ type: "browser.navigate", url: "https://example.test/next", newTab: true }));
    expect(api.navigations).toEqual([{ url: "https://example.test/next", options: { newTab: true } }]);
    expect(bridge.of("action.result")[0]).toMatchObject({ status: "ok", settledAt: 10_000, resolvedBy: "none" });

    const ids = ["n2", "n3", "n4"];
    const urls = ["https://login.bank.test/", "javascript:alert(1)", "https://example.test/"];
    api.active = 2; // the third navigates away from a blocked tab
    for (let i = 0; i < 3; i++) {
      const request = actionRequest({ type: "browser.navigate", url: urls[i] });
      await controller.handleClientMessage(msg({ ...request, payload: { ...request.payload, actionId: ids[i] } }));
    }
    expect(bridge.of("action.result").slice(1).map((r) => r.error?.code)).toEqual(["app_blocked", "invalid_action", "app_blocked"]);
    expect(api.navigations).toHaveLength(1);
  });

  it("cancels in-flight actions with an immediate result and drops the late one", async () => {
    let resolveAction: ((r: ContentResponse) => void) | undefined;
    api.reply = (_tab, request) =>
      request.kind === "action" ? new Promise((resolve) => (resolveAction = resolve)) : Promise.resolve({ ok: true });
    const pending = controller.handleClientMessage(actionRequest({ type: "browser.click", ref: "d4" }));
    await vi.waitFor(() => expect(api.requests).toHaveLength(1));
    await controller.handleClientMessage(msg({ type: "action.cancel", seq: 6, ts: 1, payload: { actionId: "act-1", reason: "takeover" } }));
    expect(api.requests.map((r) => r.request.kind)).toEqual(["action", "cancel"]);
    resolveAction?.({ ok: true, result: { actionId: "act-1", status: "ok", latencyMs: 5 } });
    await pending;
    expect(bridge.of("action.result")).toEqual([{ actionId: "act-1", status: "cancelled", error: { code: "user_takeover", message: "cancelled (takeover)" }, latencyMs: 0 }]);
  });

  it("never dispatches an action cancelled before it reached the page", async () => {
    const pending = controller.handleClientMessage(actionRequest({ type: "browser.click", ref: "d4" }));
    await controller.handleClientMessage(msg({ type: "action.cancel", seq: 6, ts: 1, payload: { actionId: "act-1", reason: "barge_in" } }));
    await pending;
    expect(api.requests).toHaveLength(0);
    expect(bridge.of("action.result")).toEqual([expect.objectContaining({ status: "cancelled", error: expect.objectContaining({ code: "user_denied" }) })]);
  });

  it("times out actions that never finish", async () => {
    vi.useFakeTimers();
    api.reply = (_tab, request) => (request.kind === "action" ? new Promise(() => undefined) : Promise.resolve({ ok: true }));
    void controller.handleClientMessage(actionRequest({ type: "browser.click", ref: "d4" }, { timeoutMs: 2000 }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(bridge.of("action.result")).toEqual([expect.objectContaining({ status: "timeout", error: expect.objectContaining({ code: "settle_timeout" }) })]);
  });

  it("persists and broadcasts bridge.config", async () => {
    await controller.handleClientMessage(msg({ type: "bridge.config", seq: 2, ts: 1, payload: { originBlocklist: ["vault.corp.test"], streamDiffs: true, maxNodes: 500 } }));
    expect(await store.get(CONFIG_KEY)).toMatchObject({ originBlocklist: ["vault.corp.test"], streamDiffs: true, maxNodes: 500 });
    expect(api.broadcasts).toEqual([{ kind: "config", originBlocklist: ["vault.corp.test"], streamDiffs: true, maxNodes: 500 }]);
    expect(controller.blocklist.isBlocked("https://vault.corp.test/")).toBe(true);
    expect(controller.blocklist.isBlocked("https://online.bank.test/")).toBe(false);
  });

  it("forwards diffs and settles only when streaming is enabled", async () => {
    const tab = api.tabs.get(1) as TabInfo;
    const diff = { snapshotId: "s2", baseSnapshotId: "s1", tabId: 1, changes: [], capturedAt: 1 };
    controller.handleContentEvent(tab, { kind: "dom.diff", diff });
    expect(bridge.sent).toHaveLength(0);
    await controller.handleClientMessage(msg({ type: "bridge.config", seq: 2, ts: 1, payload: { originBlocklist: [], streamDiffs: true } }));
    controller.handleContentEvent(tab, { kind: "dom.diff", diff });
    controller.handleContentEvent(tab, { kind: "settled", settledAt: 5, durationMs: 120, signal: "dom", actionId: "a" });
    expect(bridge.sent.map((m) => m.type)).toEqual(["observation.dom.diff", "observation.settled"]);
  });

  it("reports tab changes, hiding details of blocklisted tabs", async () => {
    controller.handleTabUpdate(api.tabs.get(1) as TabInfo);
    controller.handleTabUpdate(api.tabs.get(1) as TabInfo);
    controller.handleTabUpdate(api.tabs.get(2) as TabInfo);
    expect(bridge.of("bridge.tab")).toEqual([
      { tabId: 1, url: "https://portal.example.test/quote", title: "Quote", status: "complete", windowId: 9 },
      { tabId: 2, url: "https://online.bank.test", title: "", status: "complete" },
    ]);
  });

  it("routes overlays to the anchored tab and clears them", async () => {
    await controller.handleClientMessage(
      msg({ type: "overlay.show", seq: 2, ts: 1, payload: { overlayId: "o1", items: [{ type: "highlight", anchor: { domRef: "d4", tabId: 1 } }], ttlMs: 5000 } }),
    );
    expect(api.requests[0]).toMatchObject({ tabId: 1, request: { kind: "overlay.show", overlayId: "o1", ttlMs: 5000 } });
    await controller.handleClientMessage(msg({ type: "overlay.clear", seq: 3, ts: 1, payload: { overlayId: "o1" } }));
    expect(api.requests[1]).toMatchObject({ tabId: 1, request: { kind: "overlay.clear", overlayId: "o1" } });
    await controller.handleClientMessage(msg({ type: "overlay.clear", seq: 4, ts: 1, payload: {} }));
    expect(api.broadcasts).toEqual([{ kind: "overlay.clear" }]);

    await controller.handleClientMessage(
      msg({ type: "overlay.show", seq: 5, ts: 1, payload: { overlayId: "o2", items: [{ type: "highlight", anchor: { domRef: "d1", tabId: 2 } }] } }),
    );
    expect(api.requests).toHaveLength(2); // blocked tab: nothing drawn
  });
});
