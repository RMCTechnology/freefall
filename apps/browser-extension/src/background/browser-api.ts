/**
 * The slice of the browser the background controller needs, behind an
 * interface so the routing logic is testable without `chrome.*`.
 */
import type { ContentRequest, ContentResponse } from "../shared/internal.ts";

/** What the controller knows about a tab. */
export interface TabInfo {
  id: number;
  url: string;
  title: string;
  status: "loading" | "complete";
  windowId?: number;
}

/** Browser operations used by {@link BackgroundController}. */
export interface BrowserApi {
  /** The active tab of the last focused normal window. */
  activeTab(): Promise<TabInfo | undefined>;
  getTab(tabId: number): Promise<TabInfo | undefined>;
  /**
   * Sends a request to the tab's top-frame content script, injecting the
   * script first if it is not present. Rejects when the page cannot host it.
   */
  sendToTab(tabId: number, request: ContentRequest): Promise<ContentResponse>;
  /** Sends a request to every tab with a content script (errors ignored). */
  broadcast(request: ContentRequest): Promise<void>;
  /** Navigates a tab (or opens a new one) and returns its id. */
  navigate(url: string, options: { tabId?: number; newTab?: boolean }): Promise<number>;
  /** Resolves true when the tab finished loading, false on timeout. */
  waitForTabComplete(tabId: number, timeoutMs: number): Promise<boolean>;
}
