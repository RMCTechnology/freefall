/**
 * Zod-free structural guards for runtime messages, used where bundle size
 * matters (content script, popup). Messages are only accepted from this
 * extension (`sender.id === chrome.runtime.id`); the background validates
 * everything that comes from the bridge with the full protocol schemas.
 */
import type { BridgeStatus, ContentRequest } from "./internal.ts";

const CONTENT_REQUEST_KINDS: ReadonlySet<string> = new Set([
  "ping",
  "snapshot",
  "action",
  "cancel",
  "overlay.show",
  "overlay.clear",
  "config",
  "network",
]);

/** True for objects shaped like a {@link ContentRequest}. */
export function isContentRequest(value: unknown): value is ContentRequest {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === "string" && CONTENT_REQUEST_KINDS.has(kind);
}

/** True for objects shaped like a {@link BridgeStatus}. */
export function isBridgeStatus(value: unknown): value is BridgeStatus {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.state === "string" && typeof v.transport === "string" && typeof v.paired === "boolean";
}
