/**
 * Local bridge between the browser extension and the macOS client.
 *
 * The extension never talks to the gateway directly. The macOS client runs a
 * WebSocket server on `ws://127.0.0.1:{@link BRIDGE_PORT}{@link BRIDGE_PATH}`;
 * the extension connects, pairs once with a code shown by the app, and then:
 * - receives `perception.request` (kind `dom.snapshot`), `action.request`
 *   (browser.* actions only) and `action.cancel` relayed from the gateway;
 * - sends `observation.dom` and `action.result`, which the client relays to
 *   the gateway unchanged except for envelope `seq`/`sessionId`.
 *
 * The client accepts bridge connections only from loopback, only with an
 * `Origin` of an allow-listed extension id, and only after a valid pairing.
 */
import { z } from "zod";
import { Id } from "./common.ts";
import { ActionResult, ObservationDom, ObservationSettled } from "./client-messages.ts";
import { envelope } from "./envelope.ts";
import { BrowserKind, DomDiff, MAX_DOM_NODES } from "./observation.ts";
import { ActionCancel, ActionRequest, OverlayClear, OverlayShow, PerceptionRequest } from "./server-messages.ts";

/** Loopback port of the client's bridge server. */
export const BRIDGE_PORT = 47613;
/** WebSocket path of the bridge server. */
export const BRIDGE_PATH = "/freefall-bridge";

/**
 * Mutual authentication of a stored pairing (security review R-02).
 *
 * Any local process could listen on the loopback port before the Freefall
 * app does, so neither side may reveal the pairing token to the other or
 * trust a peer that has not proved it knows the token:
 *
 * 1. the extension sends `clientNonce` (random, base64url) and
 *    `tokenProof = HMAC-SHA256(token, "freefall-bridge-hello-v1\n" + clientNonce)`
 *    instead of the raw `pairingToken`;
 * 2. the client verifies the proof against the tokens it issued and answers
 *    `bridge.welcome{status:"paired"}` with
 *    `serverProof = HMAC-SHA256(token, "freefall-bridge-welcome-v1\n" + clientNonce)`;
 * 3. the extension accepts a welcome over the loopback WebSocket only when
 *    `serverProof` verifies, or when the user typed a pairing code for this
 *    very attempt.
 *
 * Proofs are unpadded base64url. See {@link bridgeProof}.
 */
export const BRIDGE_PROOF_CONTEXT = { hello: "freefall-bridge-hello-v1", welcome: "freefall-bridge-welcome-v1" } as const;

const Base64Url = (min: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${min},128}$`));

/** Extension -> client: first message after connecting. */
export const BridgeHello = envelope(
  "bridge.hello",
  z.object({
    browser: BrowserKind,
    extensionVersion: z.string().max(64),
    /**
     * Long-lived token from a previous pairing (legacy). Current extensions
     * send `clientNonce` + `tokenProof` instead and never reveal the token.
     */
    pairingToken: z.string().min(16).optional(),
    /** One-time 6-digit code typed by the user when pairing for the first time. */
    pairingCode: z.string().regex(/^[0-9]{6}$/).optional(),
    /** Random nonce for the pairing proofs (at least 128 bits, base64url). */
    clientNonce: Base64Url(22).optional(),
    /** HMAC-SHA256 of the stored pairing token over the hello context and `clientNonce`. */
    tokenProof: Base64Url(43).optional(),
  }),
);

/** Client -> extension: pairing outcome. */
export const BridgeWelcome = envelope(
  "bridge.welcome",
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("paired"),
      /** Issued on first pairing; the extension stores it in `chrome.storage.local`. */
      pairingToken: z.string().min(16),
      /** HMAC-SHA256 of the pairing token over the welcome context and the hello's `clientNonce`. */
      serverProof: Base64Url(43).optional(),
    }),
    z.object({ status: z.literal("rejected"), reason: z.enum(["bad_code", "bad_token", "origin_not_allowed"]) }),
  ]),
);

/** Extension -> client: the active tab or its document changed (lets the client prompt a fresh snapshot). */
export const BridgeTabChanged = envelope(
  "bridge.tab",
  z.object({
    tabId: z.number().int(),
    url: z.string(),
    title: z.string(),
    status: z.enum(["loading", "complete"]),
    /** Id of the browser window, if known. */
    windowId: z.number().int().optional(),
    requestId: Id.optional(),
  }),
);

/** Messages the extension sends to the client. */
export const ExtensionToClientMessage = z.discriminatedUnion("type", [
  BridgeHello,
  BridgeTabChanged,
  ObservationDom,
  ActionResult,
]);
export type ExtensionToClientMessage = z.infer<typeof ExtensionToClientMessage>;

/** Messages the client sends to the extension. */
export const ClientToExtensionMessage = z.discriminatedUnion("type", [
  BridgeWelcome,
  PerceptionRequest,
  ActionRequest,
  ActionCancel,
]);
export type ClientToExtensionMessage = z.infer<typeof ClientToExtensionMessage>;

// ---------------------------------------------------------------------------
// Extended bridge (additive): policy push, teaching overlays, DOM diffs and
// settle signals. A client that never sends `bridge.config` with
// `streamDiffs: true` only ever receives the base message set above.
// ---------------------------------------------------------------------------

/**
 * Name of the Chrome/Safari native messaging host registered by the macOS app
 * (`chrome.runtime.connectNative(NATIVE_HOST_NAME)`). Native messaging is the
 * preferred transport; the loopback WebSocket is the fallback.
 */
export const NATIVE_HOST_NAME = "com.rmctechnology.freefall";

/** Chrome's limit for a single native-messaging message sent from the host to the extension. */
export const NATIVE_MESSAGE_MAX_BYTES = 1024 * 1024;

/**
 * Client -> extension: browser policy pushed from the effective workspace
 * policy. Sent after `bridge.welcome` and whenever the policy changes.
 *
 * `originBlocklist` entries are host patterns: `bank.example.com` (exact host
 * and its subdomains), `*.example.com` (subdomains only) or a full origin
 * `https://vault.example.com` (exact origin). The extension refuses to
 * snapshot, act on or draw overlays in matching tabs.
 */
export const BridgeConfig = envelope(
  "bridge.config",
  z.object({
    originBlocklist: z.array(z.string().min(1).max(255)).max(2000),
    /** Send `observation.dom.diff` and `observation.settled` after the first snapshot of a tab. */
    streamDiffs: z.boolean().default(false),
    /** Node budget per snapshot (defaults to MAX_DOM_NODES). */
    maxNodes: z.number().int().positive().max(MAX_DOM_NODES).optional(),
  }),
);

/** Extension -> client: incremental DOM change (only when `streamDiffs` is on). */
export const ObservationDomDiff = envelope(
  "observation.dom.diff",
  z.object({
    diff: DomDiff,
    requestId: Id.optional(),
  }),
);

/** Every message the extension may send (base set plus extended bridge messages). */
export const ExtendedExtensionToClientMessage = z.discriminatedUnion("type", [
  BridgeHello,
  BridgeTabChanged,
  ObservationDom,
  ObservationDomDiff,
  ObservationSettled,
  ActionResult,
]);
export type ExtendedExtensionToClientMessage = z.infer<typeof ExtendedExtensionToClientMessage>;

/** Every message the client may send to the extension (base set plus extended bridge messages). */
export const ExtendedClientToExtensionMessage = z.discriminatedUnion("type", [
  BridgeWelcome,
  BridgeConfig,
  PerceptionRequest,
  ActionRequest,
  ActionCancel,
  OverlayShow,
  OverlayClear,
]);
export type ExtendedClientToExtensionMessage = z.infer<typeof ExtendedClientToExtensionMessage>;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A fresh random nonce for `bridge.hello.clientNonce` (256 bits, base64url). */
export function newBridgeNonce(): string {
  return toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * The pairing proof for one side of the bridge handshake:
 * `HMAC-SHA256(token, BRIDGE_PROOF_CONTEXT[purpose] + "\n" + nonce)` as
 * unpadded base64url. Uses WebCrypto, so it runs in the extension and in Node.
 */
export async function bridgeProof(token: string, purpose: keyof typeof BRIDGE_PROOF_CONTEXT, nonce: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey("raw", encoder.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(`${BRIDGE_PROOF_CONTEXT[purpose]}\n${nonce}`));
  return toBase64Url(new Uint8Array(mac));
}

/** Constant-time comparison of two proofs. */
export function proofsEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
