/**
 * Content-script entry point (bundled to dist/content.js, injected into the
 * top frame of http/https pages). Wires {@link ContentAgent} to the extension
 * runtime. Same-origin iframes are walked from the top frame, so the script
 * does not run in subframes.
 */
import { isContentRequest } from "../shared/guards.ts";
import type { ContentEvent, ContentResponse } from "../shared/internal.ts";
import { CONFIG_KEY, chromeLocalStore, loadConfig, parseStoredConfig } from "../shared/storage.ts";
import type { StoredConfig } from "../shared/storage.ts";
import { ContentAgent } from "./agent.ts";

declare global {
  // Guards against double injection (manifest + chrome.scripting fallback).
  var __freefallContentAgent: ContentAgent | undefined;
}

function shadowRootAccessor(): ((element: Element) => ShadowRoot | null) | undefined {
  const dom = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?: (e: HTMLElement) => ShadowRoot | null } } }).chrome?.dom;
  const open = dom?.openOrClosedShadowRoot;
  if (typeof open !== "function") return undefined;
  return (element) => {
    try {
      return open(element as HTMLElement) ?? element.shadowRoot;
    } catch {
      return element.shadowRoot;
    }
  };
}

function start(): void {
  if (window.top !== window || globalThis.__freefallContentAgent !== undefined) return;
  const shadowRootOf = shadowRootAccessor();
  const agent = new ContentAgent({
    document,
    emit: (event: ContentEvent) => {
      // The background validates events against the protocol schemas.
      chrome.runtime.sendMessage(event).catch(() => {
        // Background asleep or extension reloading; the next request resyncs.
      });
    },
    ...(shadowRootOf ? { shadowRootOf } : {}),
  });
  globalThis.__freefallContentAgent = agent;

  // Policy (origin blocklist, diff streaming) follows chrome.storage, written by the background.
  const applyConfig = (config: StoredConfig): void => {
    void agent.handle({
      kind: "config",
      originBlocklist: config.originBlocklist,
      streamDiffs: config.streamDiffs,
      ...(config.maxNodes !== undefined ? { maxNodes: config.maxNodes } : {}),
    });
  };
  void loadConfig(chromeLocalStore()).then(applyConfig);
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[CONFIG_KEY];
    if (area !== "local" || change === undefined) return;
    const config = parseStoredConfig(change.newValue);
    if (config !== undefined) applyConfig(config);
  });

  if (document.readyState !== "complete") {
    window.addEventListener("load", () => agent.documentLoaded(), { once: true });
  }
  if (typeof PerformanceObserver === "function") {
    try {
      new PerformanceObserver(() => agent.resourceLoaded()).observe({ type: "resource", buffered: false });
    } catch {
      // Resource timing unavailable; webRequest counts from the background still apply.
    }
  }
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) agent.destroy();
  });

  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (response: ContentResponse) => void) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (!isContentRequest(message)) {
      sendResponse({ ok: false, code: "invalid_action", message: "malformed request" });
      return false;
    }
    void agent.handle(message).then(sendResponse);
    return true; // Respond asynchronously.
  });
}

start();
