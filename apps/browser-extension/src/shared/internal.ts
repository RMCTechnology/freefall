/**
 * Messages between the background service worker and the content script
 * (`chrome.tabs.sendMessage` / `chrome.runtime.sendMessage`). These never
 * leave the browser; the bridge protocol to the macOS client lives in
 * `@freefall/protocol` (`bridge.ts`).
 */
import { z } from "zod";
import {
  ActionClass,
  ActionErrorCode,
  ActionResultBody,
  BrowserClickAction,
  BrowserFillAction,
  BrowserKind,
  DomDiff,
  DomSnapshot,
  Id,
  MAX_DOM_NODES,
  OverlayItem,
  RiskCategory,
  SettleSignal,
} from "@freefall/protocol";

/** Background -> content requests. */
export const ContentRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ping") }),
  z.object({
    kind: z.literal("snapshot"),
    snapshotId: Id,
    tabId: z.number().int(),
    browser: BrowserKind,
    maxNodes: z.number().int().positive().max(MAX_DOM_NODES).optional(),
  }),
  z.object({
    kind: z.literal("action"),
    actionId: Id,
    action: z.discriminatedUnion("type", [BrowserClickAction, BrowserFillAction]),
    actionClass: ActionClass,
    riskCategory: RiskCategory,
    expectSettle: z.boolean(),
    timeoutMs: z.number().int().positive(),
    /** Epoch ms when the background received the `action.request`. */
    receivedAt: z.number(),
  }),
  z.object({ kind: z.literal("cancel"), actionId: Id }),
  z.object({
    kind: z.literal("overlay.show"),
    overlayId: Id,
    items: z.array(OverlayItem),
    ttlMs: z.number().int().positive().optional(),
  }),
  z.object({ kind: z.literal("overlay.clear"), overlayId: Id.optional() }),
  z.object({
    kind: z.literal("config"),
    originBlocklist: z.array(z.string()),
    streamDiffs: z.boolean(),
    maxNodes: z.number().int().positive().max(MAX_DOM_NODES).optional(),
    tabId: z.number().int().optional(),
  }),
  z.object({ kind: z.literal("network"), inflight: z.number().int().nonnegative() }),
]);
export type ContentRequest = z.infer<typeof ContentRequest>;
export type ContentRequestOf<K extends ContentRequest["kind"]> = Extract<ContentRequest, { kind: K }>;

/** Content -> background responses (one per request). */
export const ContentResponse = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    snapshot: DomSnapshot.optional(),
    result: ActionResultBody.optional(),
    rendered: z.number().int().nonnegative().optional(),
  }),
  z.object({ ok: z.literal(false), code: ActionErrorCode, message: z.string().max(500) }),
]);
export type ContentResponse = z.infer<typeof ContentResponse>;

/** Unsolicited content -> background events. */
export const ContentEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dom.diff"), diff: DomDiff }),
  z.object({ kind: z.literal("dom.snapshot"), snapshot: DomSnapshot }),
  z.object({
    kind: z.literal("settled"),
    settledAt: z.number(),
    durationMs: z.number().nonnegative(),
    signal: SettleSignal,
    snapshotId: Id.optional(),
    actionId: Id.optional(),
  }),
]);
export type ContentEvent = z.infer<typeof ContentEvent>;

/** Popup -> background requests. */
export const PopupRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status") }),
  z.object({ kind: z.literal("pair"), code: z.string().regex(/^[0-9]{6}$/) }),
  z.object({ kind: z.literal("unpair") }),
  z.object({ kind: z.literal("reconnect") }),
]);
export type PopupRequest = z.infer<typeof PopupRequest>;

/** Connection state reported to the popup. */
export const BridgeStatus = z.object({
  transport: z.enum(["native", "websocket", "none"]),
  state: z.enum(["disconnected", "connecting", "pairing_required", "paired", "rejected"]),
  rejectReason: z.string().optional(),
  paired: z.boolean(),
  blocklistSize: z.number().int().nonnegative(),
  lastError: z.string().optional(),
});
export type BridgeStatus = z.infer<typeof BridgeStatus>;
