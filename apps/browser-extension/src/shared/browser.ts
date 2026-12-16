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
  if (brands.some((b) => b === "google chrome")) return "chrome";
  const ua = nav.userAgent;
  if (/\bEdg\//.test(ua)) return "edge";
  if (/\b(Chrome|Chromium)\//.test(ua)) return "chrome";
  if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) return "safari";
  return "other";
}
