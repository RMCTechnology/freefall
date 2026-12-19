/**
 * Simulated web browser (Chrome): tabs, address bar and back button in the
 * accessibility tree; page content is exposed through the browser extension
 * as DOM snapshots and acted on with `browser.*` actions (FR-11).
 */
import { BROWSER_BUNDLE_ID, type AppCtx, type NativeAppDef } from "../desktop.ts";
import { ui, type UiNode } from "../types.ts";
import { L } from "./common.ts";

/** The browser keeps its state in `DesktopState.browser`; this app state is unused. */
export type BrowserAppState = Record<string, never>;

function goBack(ctx: AppCtx<BrowserAppState>): void {
  const tab = ctx.desktop.activeTab();
  if (tab === undefined || tab.history.length < 2) return;
  tab.history.pop();
  const previous = tab.history.pop() as string;
  ctx.desktop.navigateTab(tab, previous);
}

/** Activate the tab `step` positions from the active one, wrapping around. */
function cycleTab(ctx: AppCtx<BrowserAppState>, step: 1 | -1): boolean {
  const browser = ctx.desktop.state.browser;
  const index = browser.tabs.findIndex((t) => t.tabId === browser.activeTabId);
  if (index < 0) return true;
  const next = browser.tabs[(index + step + browser.tabs.length) % browser.tabs.length];
  if (next !== undefined) browser.activeTabId = next.tabId;
  return true;
}

function submitAddress(ctx: AppCtx<BrowserAppState>): void {
  const browser = ctx.desktop.state.browser;
  const draft = browser.addressDraft?.trim();
  if (draft === undefined || draft === "") return;
  ctx.desktop.openUrl(draft.includes(".") ? draft : `https://www.google.com/search?q=${encodeURIComponent(draft)}`);
}

export const browserApp: NativeAppDef<BrowserAppState> = {
  bundleId: BROWSER_BUNDLE_ID,
  name: "Google Chrome",
  aliases: ["Chrome", "Browser", "Tarayıcı", "Safari"],
  initial: () => ({}),
  title(ctx) {
    const tab = ctx.desktop.activeTab();
    return tab !== undefined ? `${ctx.desktop.tabTitle(tab)} - Google Chrome` : "Google Chrome";
  },
  render(ctx) {
    const t = L(ctx);
    const desktop = ctx.desktop;
    const browser = desktop.state.browser;
    const active = desktop.activeTab();
    const nodes: UiNode[] = [
      ui.group("tabs", t("Tabs", "Sekmeler"), [
        ...browser.tabs.map((tab) =>
          ui.radio(`tab.${tab.tabId}`, desktop.tabTitle(tab), tab.tabId === browser.activeTabId, () => {
            browser.activeTabId = tab.tabId;
            delete browser.addressDraft;
          }),
        ),
        ui.button("newtab", t("New Tab", "Yeni Sekme"), () => {
          const tab = { tabId: browser.nextTabId++, url: "about:blank", history: [] as string[] };
          browser.tabs.push(tab);
          browser.activeTabId = tab.tabId;
          ctx.focus("address");
        }),
      ], { layout: "row" }),
      ui.group("toolbar", t("Toolbar", "Araç Çubuğu"), [
        ui.button("back", t("Back", "Geri"), active !== undefined && active.history.length > 1 ? () => goBack(ctx) : undefined),
        ui.field("address", t("Address and search bar", "Adres ve arama çubuğu"), browser.addressDraft ?? active?.url ?? "", (v) => (browser.addressDraft = v), {
          submit: () => submitAddress(ctx),
        }),
      ], { layout: "row" }),
    ];
    if (browser.bookmarks.length > 0) {
      nodes.push(
        ui.group(
          "bookmarks",
          t("Bookmarks", "Yer İmleri"),
          browser.bookmarks.map((b, i) => ui.button(`bookmark.${i}`, `${b.title} (${new URL(b.url).host})`, () => void desktop.openUrl(b.url))),
          { layout: "row" },
        ),
      );
    }
    if (active !== undefined) {
      // The page itself comes through the extension (DOM); the AX web area only names it.
      nodes.push({ key: "webarea", role: "AXWebArea", label: desktop.tabTitle(active), height: 600, children: [ui.text("webarea.title", desktop.tabTitle(active))] });
    }
    return nodes;
  },
  key(ctx, chord) {
    switch (chord) {
      case "cmd+l":
        ctx.focus("address");
        ctx.desktop.state.browser.addressDraft = "";
        return true;
      case "cmd+t": {
        const browser = ctx.desktop.state.browser;
        const tab = { tabId: browser.nextTabId++, url: "about:blank", history: [] as string[] };
        browser.tabs.push(tab);
        browser.activeTabId = tab.tabId;
        ctx.focus("address");
        return true;
      }
      case "cmd+w": {
        // Close the active tab; like Chrome, the tab to its right (else its left) becomes active.
        const browser = ctx.desktop.state.browser;
        const index = browser.tabs.findIndex((t) => t.tabId === browser.activeTabId);
        if (index < 0) return true;
        browser.tabs.splice(index, 1);
        const next = browser.tabs[index] ?? browser.tabs[index - 1];
        browser.activeTabId = next?.tabId ?? 0;
        return true;
      }
      case "cmd+[":
        goBack(ctx);
        return true;
      case "ctrl+tab":
      case "cmd+alt+right":
      case "cmd+shift+]":
        return cycleTab(ctx, 1);
      case "ctrl+shift+tab":
      case "cmd+alt+left":
      case "cmd+shift+[":
        return cycleTab(ctx, -1);
      default: {
        // Cmd+1…Cmd+8 pick a tab by position, Cmd+9 the last one (as in Chrome).
        const digit = /^cmd\+([1-9])$/.exec(chord);
        if (digit === null) return false;
        const browser = ctx.desktop.state.browser;
        const n = Number(digit[1]);
        const tab = n === 9 ? browser.tabs.at(-1) : browser.tabs[n - 1];
        if (tab !== undefined) browser.activeTabId = tab.tabId;
        return true;
      }
    }
  },
};
