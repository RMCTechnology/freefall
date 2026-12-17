/**
 * Loads Playwright and launches Chromium with the unpacked extension.
 *
 * Playwright is not a workspace dependency (it is preinstalled on dev/CI
 * machines that run this suite). It is resolved with `require`, which
 * honours `NODE_PATH`, and the whole suite skips when it or its Chromium
 * build is missing. Only the small API surface used here is typed.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface PwConsoleMessage {
  type(): string;
  text(): string;
}
export interface PwRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface PwLocator {
  boundingBox(): Promise<PwRect | null>;
  inputValue(): Promise<string>;
  count(): Promise<number>;
}
export interface PwMouse {
  click(x: number, y: number): Promise<void>;
}
export interface PwPage {
  goto(url: string, options?: { waitUntil?: "load" | "domcontentloaded" }): Promise<unknown>;
  url(): string;
  bringToFront(): Promise<void>;
  close(): Promise<void>;
  evaluate<R>(fn: string | ((arg: never) => R), arg?: unknown): Promise<R>;
  locator(selector: string): PwLocator;
  frameLocator?(selector: string): unknown;
  fill(selector: string, value: string): Promise<void>;
  click(selector: string): Promise<void>;
  textContent(selector: string): Promise<string | null>;
  waitForFunction(fn: string, arg?: unknown, options?: { timeout?: number }): Promise<unknown>;
  waitForLoadState(state?: "load"): Promise<void>;
  screenshot(options: { clip: PwRect }): Promise<Buffer>;
  mouse: PwMouse;
  on(event: "console", fn: (m: PwConsoleMessage) => void): void;
  on(event: "pageerror", fn: (e: Error) => void): void;
}
export interface PwWorker {
  url(): string;
  evaluate<R>(fn: string | (() => R)): Promise<R>;
  on(event: "console", fn: (m: PwConsoleMessage) => void): void;
}
export interface PwCdp {
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  detach(): Promise<void>;
}
export interface PwContext {
  newPage(): Promise<PwPage>;
  pages(): PwPage[];
  serviceWorkers(): PwWorker[];
  waitForEvent(event: "serviceworker", options?: { timeout?: number }): Promise<PwWorker>;
  newCDPSession(page: PwPage): Promise<PwCdp>;
  browser(): { newBrowserCDPSession(): Promise<PwCdp> } | null;
  on(event: "page", fn: (p: PwPage) => void): void;
  on(event: "serviceworker", fn: (w: PwWorker) => void): void;
  close(): Promise<void>;
}
interface PwChromium {
  executablePath(): string;
  launchPersistentContext(dir: string, options: Record<string, unknown>): Promise<PwContext>;
}

/** Returns Playwright's Chromium, or a reason why the suite must skip. */
export function loadChromium(): { chromium: PwChromium } | { skip: string } {
  if (process.env.FREEFALL_SKIP_BROWSER_REAL === "1") return { skip: "FREEFALL_SKIP_BROWSER_REAL=1" };
  let chromium: PwChromium;
  try {
    const require = createRequire(import.meta.url);
    chromium = (require("playwright") as { chromium: PwChromium }).chromium;
  } catch {
    return { skip: "playwright is not installed (require('playwright') failed)" };
  }
  let executable = "";
  try {
    executable = chromium.executablePath();
  } catch {
    executable = "";
  }
  if (executable === "" || !existsSync(executable)) return { skip: `Chromium is not installed (${executable || "no path"})` };
  return { chromium };
}

export interface LaunchedBrowser {
  context: PwContext;
  worker: PwWorker;
  extensionId: string;
  /** Console errors and uncaught exceptions from the worker and every page. */
  errors: string[];
  close(): Promise<void>;
}

/** Launches Chromium (new headless mode) with the extension in `extensionDir`. */
export async function launchWithExtension(chromium: PwChromium, extensionDir: string): Promise<LaunchedBrowser> {
  const userDataDir = mkdtempSync(join(tmpdir(), "freefall-browser-real-"));
  const headless = process.env.FREEFALL_HEADED !== "1";
  const context = await chromium.launchPersistentContext(userDataDir, {
    // The "chromium" channel uses the full browser in new headless mode; the
    // headless shell does not load extensions.
    channel: "chromium",
    headless,
    viewport: { width: 1280, height: 900 },
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      // Test origins (portal.insurer.test, bank.test, other.test) all resolve to loopback.
      "--host-resolver-rules=MAP *.test 127.0.0.1",
      // Never route the test site through an environment proxy.
      "--no-proxy-server",
    ],
  });
  const errors: string[] = [];
  const watchPage = (page: PwPage): void => {
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`page ${page.url()}: ${m.text()}`);
    });
    page.on("pageerror", (e) => errors.push(`page ${page.url()} uncaught: ${e.message}`));
  };
  context.on("page", watchPage);
  for (const page of context.pages()) watchPage(page);
  const watchedWorkers = new Set<PwWorker>();
  const watchWorker = (w: PwWorker): void => {
    if (watchedWorkers.has(w)) return;
    watchedWorkers.add(w);
    w.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") errors.push(`worker: ${m.type()}: ${m.text()}`);
    });
  };
  context.on("serviceworker", watchWorker);
  let worker = context.serviceWorkers().find((w) => w.url().startsWith("chrome-extension://"));
  if (worker === undefined) worker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
  watchWorker(worker);
  const extensionId = new URL(worker.url()).host;
  return {
    context,
    worker,
    extensionId,
    errors,
    async close() {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

/** The extension's real action popup (opened with `chrome.action.openPopup`), driven over CDP. */
export interface ActionPopup {
  /** Evaluates an expression in the popup (CDP is not bound by the page CSP). */
  evaluate<R>(expression: string): Promise<R>;
  close(): Promise<void>;
}

/**
 * Opens the toolbar popup the way a user click does. Playwright does not
 * surface popup targets as pages, so this attaches to the target over CDP
 * through `anchor` (any open page in a normal window).
 */
export async function openActionPopup(browser: LaunchedBrowser, anchor: PwPage): Promise<ActionPopup> {
  await anchor.bringToFront();
  const opened = await browser.worker.evaluate(() =>
    (globalThis as any).chrome.action.openPopup().then(
      () => "ok",
      (e: Error) => e.message,
    ),
  );
  if (opened !== "ok") throw new Error(`chrome.action.openPopup failed: ${String(opened)}`);
  const cdp = await browser.context.newCDPSession(anchor);
  const popupUrl = `chrome-extension://${browser.extensionId}/popup.html`;
  let targetId: string | undefined;
  for (let i = 0; i < 50 && targetId === undefined; i++) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    targetId = (targetInfos as Array<{ targetId: string; url: string }>).find((t) => t.url === popupUrl)?.targetId;
    if (targetId === undefined) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (targetId === undefined) throw new Error("popup target did not appear");
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: false });
  let nextId = 0;
  const pending = new Map<number, (message: { result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }) => void>();
  (cdp as unknown as { on(event: string, fn: (e: { message: string }) => void): void }).on("Target.receivedMessageFromTarget", (event) => {
    const message = JSON.parse(event.message) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: unknown } };
    if (message.id !== undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  return {
    async evaluate<R>(expression: string): Promise<R> {
      const id = ++nextId;
      const response = new Promise<{ result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }>((resolve) => pending.set(id, resolve));
      await cdp.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }),
      });
      const message = await response;
      if (message.result?.exceptionDetails !== undefined) throw new Error(`popup evaluation failed: ${JSON.stringify(message.result.exceptionDetails)}`);
      return message.result?.result?.value as R;
    },
    async close() {
      await cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    },
  };
}
