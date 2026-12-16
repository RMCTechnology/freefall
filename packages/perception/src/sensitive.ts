/**
 * Sensitive-data handling (NFR-07, BRD "App policy").
 *
 * Defence in depth on the server: the client and extension already redact
 * secure fields and never read blocklisted apps, but perception re-checks
 * everything so a buggy or old client can never leak a password, card number
 * or blocklisted window into a planner prompt.
 */
import type { AppContext, AXNode, AXSnapshot, BrowserKind, DomNode, DomSnapshot } from "@freefall/protocol";
import { normalizeForMatch } from "./text.ts";

/** True when an AX node is a secure text field (value must never be emitted). */
export function isSecureAxNode(node: Pick<AXNode, "role" | "subrole" | "secure">): boolean {
  return node.secure || node.subrole === "AXSecureTextField" || node.role === "AXSecureTextField";
}

/** True when a DOM node is a password input or was redacted by the extension. */
export function isSecureDomNode(node: Pick<DomNode, "inputType" | "redacted">): boolean {
  return node.redacted === true || (node.inputType ?? "").toLowerCase() === "password";
}

/**
 * Label patterns (normalised, EN + TR) for fields whose values are secrets
 * even when the app does not mark them secure: passwords, PINs, card numbers,
 * card security codes.
 */
const SENSITIVE_LABEL =
  /(^| )(password|passcode|passphrase|pin|pin code|cvv|cvv2|cvc|cvc2|csc|security code|card number|card no|credit card|debit card|card verification|sifre|parola|guvenlik kodu|kart numarasi|kart no|kredi karti|banka karti)( |$)/;

/** True when a field label/name denotes a secret (password, PIN, card number, CVV; EN/TR). */
export function isSensitiveLabel(label: string | undefined): boolean {
  if (label === undefined || label.length === 0 || label.length > 120) return false;
  // Cheap pre-filter on the raw text; full normalisation only for candidates.
  if (!SENSITIVE_HINT.test(label)) return false;
  return SENSITIVE_LABEL.test(normalizeForMatch(label));
}

const SENSITIVE_HINT = /pass|pin|cv|csc|card|kart|[sş]ifre|parola|g[uü]venl|security/i;

/** True when an AX node's value must never be shown (secure field or sensitive label on a text input). */
export function axValueHidden(node: Pick<AXNode, "role" | "subrole" | "secure" | "label" | "placeholder">): boolean {
  return isSecureAxNode(node) || isSensitiveLabel(node.label) || isSensitiveLabel(node.placeholder);
}

/** True when a DOM node's value must never be shown. */
export function domValueHidden(node: Pick<DomNode, "inputType" | "redacted" | "name">): boolean {
  return isSecureDomNode(node) || isSensitiveLabel(node.name);
}

/* ------------------------------------------------------------------ */
/* App and domain blocklists                                           */
/* ------------------------------------------------------------------ */

/**
 * True when `bundleId` is on the blocklist. Matching is case-insensitive;
 * entries ending in `.*` match a bundle-id prefix (e.g. `com.agilebits.*`).
 */
export function isAppBlocked(bundleId: string | undefined, blocklist: readonly string[]): boolean {
  if (bundleId === undefined || blocklist.length === 0) return false;
  const id = bundleId.toLowerCase();
  for (const raw of blocklist) {
    const entry = raw.toLowerCase();
    if (entry.endsWith(".*")) {
      if (id.startsWith(entry.slice(0, -1)) || id === entry.slice(0, -2)) return true;
    } else if (id === entry) return true;
  }
  return false;
}

/**
 * True when the URL's host equals or is a subdomain of a blocked domain
 * (`bank.example.com` is blocked by `example.com`). Invalid URLs are not blocked.
 */
export function isDomainBlocked(url: string, blockedDomains: readonly string[]): boolean {
  if (blockedDomains.length === 0) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  for (const raw of blockedDomains) {
    const d = raw.toLowerCase().replace(/^\*\./, "").replace(/^\./, "");
    if (host === d || host.endsWith(`.${d}`)) return true;
  }
  return false;
}

/** Bundle identifiers of the browsers the extension supports, by {@link BrowserKind}. */
export const BROWSER_BUNDLE_IDS: Readonly<Record<BrowserKind, readonly string[]>> = {
  chrome: ["com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.canary"],
  safari: ["com.apple.Safari", "com.apple.SafariTechnologyPreview"],
  edge: ["com.microsoft.edgemac"],
  arc: ["company.thebrowser.Browser"],
  other: [],
};

const ALL_BROWSER_IDS = new Set(Object.values(BROWSER_BUNDLE_IDS).flat().map((s) => s.toLowerCase()));

/** True when the bundle id is a known web browser. */
export function isBrowserBundle(bundleId: string | undefined): boolean {
  return bundleId !== undefined && ALL_BROWSER_IDS.has(bundleId.toLowerCase());
}

/** Label used for placeholder nodes that stand in for blocked content. */
export const BLOCKED_LABEL = "Blocked by policy: content hidden";

/**
 * Replace a blocklisted app's snapshot with a single placeholder node. The
 * window title is dropped (it can carry vault names, account numbers, ...).
 */
export function blockedAxSnapshot(snapshot: AXSnapshot): AXSnapshot {
  const app: AppContext = { bundleId: snapshot.app.bundleId, name: snapshot.app.name, pid: snapshot.app.pid };
  return {
    snapshotId: snapshot.snapshotId,
    app,
    capturedAt: snapshot.capturedAt,
    truncated: false,
    nodeCount: 1,
    root: {
      ref: snapshot.root.ref,
      role: "AXWindow",
      label: BLOCKED_LABEL,
      frame: { ...snapshot.root.frame },
      enabled: false,
      focused: false,
      secure: false,
      actions: [],
      children: [],
    },
  };
}

/** Replace a blocked page's DOM snapshot with a single placeholder node (URL reduced to its origin). */
export function blockedDomSnapshot(snapshot: DomSnapshot): DomSnapshot {
  let origin = "";
  try {
    origin = new URL(snapshot.url).origin;
  } catch {
    origin = "";
  }
  return {
    snapshotId: snapshot.snapshotId,
    browser: snapshot.browser,
    tabId: snapshot.tabId,
    url: origin,
    title: BLOCKED_LABEL,
    viewport: { ...snapshot.viewport },
    ...(snapshot.viewportOrigin !== undefined ? { viewportOrigin: { ...snapshot.viewportOrigin } } : {}),
    capturedAt: snapshot.capturedAt,
    truncated: false,
    root: { ref: snapshot.root.ref, tag: "body", name: BLOCKED_LABEL, rect: { ...snapshot.root.rect }, children: [] },
  };
}

/**
 * Deep-copy an AX node tree, removing values from secure fields (and from
 * fields whose label marks them as secrets). The input is never mutated.
 */
export function sanitizeAxTree(node: AXNode): AXNode {
  const copy: AXNode = {
    ...node,
    frame: { x: node.frame.x, y: node.frame.y, w: node.frame.w, h: node.frame.h },
    actions: node.actions.slice(),
    children: node.children.length === 0 ? [] : node.children.map(sanitizeAxTree),
  };
  if (copy.value !== undefined && axValueHidden(copy)) {
    delete copy.value;
    delete copy.valueTruncated;
  }
  return copy;
}

/** Deep-copy a DOM tree, removing values from password/redacted/sensitive inputs. */
export function sanitizeDomTree(node: DomNode): DomNode {
  const copy: DomNode = {
    ...node,
    rect: { x: node.rect.x, y: node.rect.y, w: node.rect.w, h: node.rect.h },
    children: node.children.length === 0 ? [] : node.children.map(sanitizeDomTree),
  };
  if (copy.value !== undefined && domValueHidden(copy)) delete copy.value;
  return copy;
}
