/**
 * @freefall/browser-extension
 *
 * Chrome/Safari MV3 extension that exposes page structure (DOM) to the
 * Freefall macOS client and acts on elements directly (FR-11). The runtime
 * entry points are `background/main.ts`, `content/main.ts` and
 * `popup/main.ts` (bundled by `scripts/build.ts`); this module re-exports the
 * platform-independent building blocks for tests and tooling.
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/browser-extension" as const;

export { RefRegistry, REF_ATTRIBUTE } from "./content/refs.ts";
export type { RefRegistryOptions } from "./content/refs.ts";
export { buildDomSnapshot, readState, MAX_HREF_CHARS } from "./content/snapshot.ts";
export type { BuildSnapshotOptions, BuiltSnapshot, SnapshotEnvironment } from "./content/snapshot.ts";
export { accessibleName, ownText, MAX_NAME_CHARS } from "./content/names.ts";
export { roleOf, implicitRole, explicitRole, INTERACTIVE_ROLES, STRUCTURAL_ROLES } from "./content/roles.ts";
export { isSensitiveField, isInRedactedRegion, REDACT_ATTRIBUTE } from "./content/redaction.ts";
export { diffDomTrees, applyDomChanges, countNodes, longestIncreasingRun, DomDiffError } from "./content/diff.ts";
export { SettleDetector, systemSettleClock } from "./content/settle.ts";
export type { SettleClock, SettleOutcome, WaitForSettleOptions } from "./content/settle.ts";
export { ActivityTracker } from "./content/observer.ts";
export {
  clickElement,
  fillElement,
  pressEnter,
  setNativeValue,
  findOption,
  parseCheckedValue,
  fillKindOf,
  DomActionError,
} from "./content/actions.ts";
export type { FillKind } from "./content/actions.ts";
export { isSubmitControl, isSearchForm, submitEffect, formOwner } from "./content/submit.ts";
export type { SubmitEffect } from "./content/submit.ts";
export { TeachingOverlay, OVERLAY_HOST_TAG } from "./content/overlay.ts";
export type { AnchorResolver, OverlayShowResult } from "./content/overlay.ts";
export { estimateViewportOrigin, screenPointToViewport, screenRectToViewport } from "./content/geometry.ts";
export { ContentAgent } from "./content/agent.ts";
export type { ContentAgentOptions } from "./content/agent.ts";
export { OriginBlocklist, BUILTIN_ORIGIN_BLOCKLIST, parseOriginPattern, isWebUrl } from "./shared/blocklist.ts";
export { detectBrowserKind } from "./shared/browser.ts";
export type { NavigatorLike } from "./shared/browser.ts";
export { ContentRequest, ContentResponse, ContentEvent, PopupRequest, BridgeStatus } from "./shared/internal.ts";
export {
  CONFIG_KEY,
  PAIRING_TOKEN_KEY,
  DEFAULT_CONFIG,
  parseStoredConfig,
  MemoryStore,
  loadConfig,
} from "./shared/storage.ts";
export type { KeyValueStore, StoredConfig } from "./shared/storage.ts";
export { isContentRequest, isBridgeStatus } from "./shared/guards.ts";
export { BridgeConnection } from "./background/bridge.ts";
export type { BridgeConnectionOptions, BridgeSender, BridgeClock, OutboundType, OutboundPayload } from "./background/bridge.ts";
export { BackgroundController } from "./background/controller.ts";
export type { BackgroundControllerOptions } from "./background/controller.ts";
export type { BrowserApi, TabInfo } from "./background/browser-api.ts";
export { NetworkTracker, LONG_REQUEST_MS } from "./background/network.ts";
export { nativeTransport, webSocketTransport, BRIDGE_URL } from "./background/transport.ts";
export type { Transport, TransportFactory, TransportHandlers, TransportKind } from "./background/transport.ts";
