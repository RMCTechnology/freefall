/** Browser detection for `DomSnapshot.browser` and `bridge.hello`. */
import type { BrowserKind } from "@freefall/protocol";

/** The subset of `navigator` used for detection. */
export interface NavigatorLike {
  userAgent: string;
  userAgentData?: { brands?: ReadonlyArray<{ brand: string }> } | undefined;
}

/** Detects the browser the extension runs in. */
export function detectBrowserKind(nav: NavigatorLike): BrowserKind {
  const brands = nav.userAgentData?.brands?.map((b) => b.brand.toLowerCase()) ?? [];
  if (brands.some((b) => b.includes("edge"))) return "edge";
  if (brands.some((b) => b.includes("arc"))) return "arc";
  // Chromium builds (and headless Chrome, whose UA says "HeadlessChrome/") only carry the "Chromium" brand.
  if (brands.some((b) => b === "google chrome" || b === "chromium")) return "chrome";
  const ua = nav.userAgent;
  if (/\bEdg\//.test(ua)) return "edge";
  if (/\b(Headless)?(Chrome|Chromium)\//.test(ua)) return "chrome";
  if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) return "safari";
  return "other";
}
