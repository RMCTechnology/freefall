/**
 * Background service worker entry point (bundled to dist/background.js).
 * Wires the bridge connection, the routing controller, network tracking for
 * settle detection, tab events and the popup.
 */
import { detectBrowserKind } from "../shared/browser.ts";
import { ContentEvent, PopupRequest } from "../shared/internal.ts";
import type { BridgeStatus } from "../shared/internal.ts";
import { chromeLocalStore } from "../shared/storage.ts";
import { BridgeConnection } from "./bridge.ts";
import { chromeBrowserApi, toTabInfo } from "./chrome-api.ts";
import { BackgroundController } from "./controller.ts";
import { NetworkTracker } from "./network.ts";
import { nativeTransport, webSocketTransport } from "./transport.ts";

/** Alarm that wakes the worker to keep the bridge connected. */
const KEEPALIVE_ALARM = "freefall.keepalive";

const store = chromeLocalStore();
const api = chromeBrowserApi();
const browserKind = detectBrowserKind(navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string }> } });

// Native messaging first; the loopback WebSocket is the fallback.
const transports = [
  ...(typeof chrome.runtime.connectNative === "function" ? [{ kind: "native" as const, create: nativeTransport() }] : []),
  { kind: "websocket" as const, create: webSocketTransport() },
];

let controller: BackgroundController;

const bridge = new BridgeConnection({
  transports,
  store,
  browser: browserKind,
  extensionVersion: chrome.runtime.getManifest().version,
  onMessage: (message) => {
    void controller.handleClientMessage(message);
  },
  onPaired: () => {
    void controller.announceActiveTab();
  },
  onStatus: (status: BridgeStatus) => {
    const badge = status.paired ? "" : status.state === "pairing_required" ? "PAIR" : "OFF";
    void chrome.action?.setBadgeText({ text: badge }).catch(() => undefined);
  },
});

controller = new BackgroundController({
  bridge,
  api,
  store,
  browser: browserKind,
  onConfig: (_config, blocklist) => bridge.setBlocklistSize(blocklist.patterns.length),
});

const network = new NetworkTracker((tabId, inflight) => {
  void chrome.tabs.sendMessage(tabId, { kind: "network", inflight }, { frameId: 0 }).catch(() => undefined);
});

// Network activity for settle detection (observation only).
if (chrome.webRequest !== undefined) {
  const filter: chrome.webRequest.RequestFilter = { urls: ["http://*/*", "https://*/*"] };
  chrome.webRequest.onBeforeRequest.addListener((details) => {
    if (details.type === "main_frame") network.reset(details.tabId);
    if (details.type !== "websocket" && details.type !== "ping" && details.type !== "csp_report") {
      network.started(details.tabId, details.requestId);
    }
    return undefined;
  }, filter);
  chrome.webRequest.onCompleted.addListener((details) => network.finished(details.tabId, details.requestId), filter);
  chrome.webRequest.onErrorOccurred.addListener((details) => network.finished(details.tabId, details.requestId), filter);
}

// Tab changes -> bridge.tab.
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void api.getTab(tabId).then((tab) => tab && controller.handleTabUpdate(tab));
});
chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (info.status === undefined && info.url === undefined && info.title === undefined) return;
  const current = toTabInfo(tab);
  if (current !== undefined && tab.active) controller.handleTabUpdate(current);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  network.reset(tabId);
  controller.handleTabRemoved(tabId);
});

// Content-script events and popup requests.
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.tab !== undefined) {
    const parsed = ContentEvent.safeParse(message);
    const tab = toTabInfo(sender.tab);
    if (parsed.success && tab !== undefined && sender.frameId === 0) controller.handleContentEvent(tab, parsed.data);
    return false;
  }
  const popup = PopupRequest.safeParse(message);
  if (!popup.success) return false;
  switch (popup.data.kind) {
    case "status":
      sendResponse(bridge.status);
      return false;
    case "pair":
      bridge.pair(popup.data.code);
      sendResponse(bridge.status);
      return false;
    case "unpair":
      void bridge.unpair().then(() => sendResponse(bridge.status));
      return true;
    case "reconnect":
      bridge.reconnect();
      sendResponse(bridge.status);
      return false;
  }
});

// Keep the bridge alive across service-worker suspensions.
void chrome.alarms?.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM && !bridge.ready && bridge.status.state === "disconnected") bridge.start();
});

void controller.init().then(() => bridge.start());
