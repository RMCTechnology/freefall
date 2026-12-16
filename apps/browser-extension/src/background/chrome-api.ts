/**
 * {@link BrowserApi} over `chrome.tabs` / `chrome.scripting` (also works on
 * Safari, which exposes the same namespace as `chrome` and `browser`).
 */
import { ContentResponse } from "../shared/internal.ts";
import type { ContentRequest } from "../shared/internal.ts";
import { isWebUrl } from "../shared/blocklist.ts";
import type { BrowserApi, TabInfo } from "./browser-api.ts";

/** Bundled content script file (see scripts/build.ts). */
export const CONTENT_SCRIPT_FILE = "content.js";

/** Converts a `chrome.tabs.Tab` to {@link TabInfo} (undefined for tabs without an id). */
export function toTabInfo(tab: chrome.tabs.Tab | undefined): TabInfo | undefined {
  if (tab?.id === undefined || tab.id < 0) return undefined;
  return {
    id: tab.id,
    url: tab.url ?? tab.pendingUrl ?? "",
    title: tab.title ?? "",
    status: tab.status === "complete" ? "complete" : "loading",
    ...(tab.windowId !== undefined ? { windowId: tab.windowId } : {}),
  };
}

function isMissingReceiver(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Receiving end does not exist|Could not establish connection/i.test(message);
}

async function activeChromeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: "normal" });
  return tab;
}

async function createTab(url: string): Promise<number> {
  const tab = await chrome.tabs.create({ url, active: true });
  if (tab.id === undefined) throw new Error("tab not created");
  return tab.id;
}

/** Creates the production {@link BrowserApi}. */
export function chromeBrowserApi(): BrowserApi {
  const send = async (tabId: number, request: ContentRequest): Promise<ContentResponse> => {
    const raw: unknown = await chrome.tabs.sendMessage(tabId, request, { frameId: 0 });
    const parsed = ContentResponse.safeParse(raw);
    if (!parsed.success) return { ok: false, code: "internal", message: "malformed content response" };
    return parsed.data;
  };

  return {
    async activeTab() {
      return toTabInfo(await activeChromeTab());
    },

    async getTab(tabId) {
      try {
        return toTabInfo(await chrome.tabs.get(tabId));
      } catch {
        return undefined;
      }
    },

    async sendToTab(tabId, request) {
      try {
        return await send(tabId, request);
      } catch (error) {
        if (!isMissingReceiver(error)) throw error;
        // Tab opened before the extension was installed or updated: inject on demand.
        const tab = await chrome.tabs.get(tabId);
        if (!isWebUrl(tab.url ?? "")) throw error;
        await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: [CONTENT_SCRIPT_FILE] });
        return send(tabId, request);
      }
    },

    async broadcast(request) {
      const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
      await Promise.all(
        tabs.map((tab) =>
          tab.id === undefined ? undefined : chrome.tabs.sendMessage(tab.id, request, { frameId: 0 }).catch(() => undefined),
        ),
      );
    },

    async navigate(url, options) {
      if (options.newTab === true) return createTab(url);
      const tabId = options.tabId ?? (await activeChromeTab())?.id;
      if (tabId === undefined) return createTab(url);
      await chrome.tabs.update(tabId, { url });
      return tabId;
    },

    waitForTabComplete(tabId, timeoutMs) {
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (value: boolean): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve(value);
        };
        const listener = (id: number, info: chrome.tabs.OnUpdatedInfo): void => {
          if (id === tabId && info.status === "complete") finish(true);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        chrome.tabs.onUpdated.addListener(listener);
        // The load may already have finished before the listener was attached.
        chrome.tabs
          .get(tabId)
          .then((tab) => {
            if (tab.status === "complete" && tab.pendingUrl === undefined) finish(true);
          })
          .catch(() => finish(false));
      });
    },
  };
}
