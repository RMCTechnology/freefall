/**
 * Optional link to the user's Mac. The MCP server is a headless gateway client:
 * it can read the screen and execute actions only through a {@link DeviceBridge}.
 */
import type { ActionResultBody, AXSnapshot, ServerPayload } from "@freefall/protocol";

/** Payload of an `action.request` message. */
export type ActionRequestPayload = ServerPayload<"action.request">;

/** Scope of a snapshot request (mirrors `perception.request` `ax.snapshot`). */
export type SnapshotScope = "focused_window" | "focused_app" | "menu_bar";

/** Connection to the Freefall client on the user's Mac. */
export interface DeviceBridge {
  /** Return an AX snapshot of the frontmost app. */
  snapshot(scope: SnapshotScope, signal?: AbortSignal): Promise<AXSnapshot>;
  /**
   * Execute an action on the Mac. When `request.requiresConfirmation` is true the
   * implementation MUST present the confirmation to the human on the Mac and only
   * proceed on their own approval. The MCP caller has no way to approve.
   */
  execute(request: ActionRequestPayload, signal?: AbortSignal): Promise<ActionResultBody>;
}
