/**
 * Access control shared by the WebSocket handshake and the HTTP API:
 * token -> claims -> workspace -> active seat -> effective role.
 *
 * The seat in the workspace store is authoritative for the role and status
 * (an admin's change applies to the next request), so a token alone is never
 * enough: the user must hold an active seat in the workspace the token names.
 * An invited seat is claimed on first sign-in by a token with the same email.
 */
import { randomUUID } from "node:crypto";
import type { AuthClaims, ErrorCode, Seat, SeatRole, Workspace } from "@freefall/protocol";
import { AuthError } from "./auth.ts";
import type { GatewayServices } from "./services.ts";

/** A request or handshake failure with a protocol error code. */
export class AccessError extends Error {
  override readonly name = "AccessError";
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

/** Authenticated principal. */
export interface Principal {
  claims: AuthClaims;
  workspace: Workspace;
  seat: Seat;
  /** Effective role (from the seat). */
  role: SeatRole;
  /** Token was a development token. */
  dev: boolean;
}

/** True for owner and admin seats. */
export function isAdmin(role: SeatRole): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Authenticate a bearer token for a workspace. `workspaceId` (from the
 * session.start payload or the route) must match the token's workspace.
 */
export async function authenticate(services: GatewayServices, token: string | undefined, workspaceId?: string): Promise<Principal> {
  if (token === undefined || token.length === 0) throw new AccessError("unauthorized", "Missing bearer token.");
  let claims: AuthClaims;
  try {
    claims = services.auth.verify(token, workspaceId !== undefined ? { workspaceId } : {});
  } catch (error) {
    if (error instanceof AuthError) {
      services.metrics.inc("auth_failures_total", { reason: error.reason });
      throw new AccessError("unauthorized", error.reason === "expired" ? "Token expired." : "Invalid token.");
    }
    throw error;
  }
  if (workspaceId !== undefined && claims.workspaceId !== workspaceId) throw new AccessError("forbidden", "Token is not valid for this workspace.");
  const workspace = await services.workspaces.getWorkspace(claims.workspaceId);
  if (workspace === undefined) throw new AccessError("workspace_not_found", "Workspace not found.");
  const { config } = services;
  if (config.enforceRegion && workspace.region !== config.region) {
    throw new AccessError("forbidden", `Workspace is served from the ${workspace.region} region.`);
  }
  const dev = token.startsWith("dev.");
  const seat = await resolveSeat(services, claims, dev);
  return { claims, workspace, seat, role: seat.role, dev };
}

async function resolveSeat(services: GatewayServices, claims: AuthClaims, dev: boolean): Promise<Seat> {
  const store = services.workspaces;
  let seat = await store.findSeatByUser(claims.workspaceId, claims.userId);
  if (seat === undefined && claims.email !== undefined) {
    const invited = await store.findSeatByEmail(claims.workspaceId, claims.email);
    if (invited !== undefined && invited.status === "invited") {
      seat = { ...invited, userId: claims.userId, status: "active" };
      await store.putSeat(seat);
      await services.history.audit
        .record({ workspaceId: claims.workspaceId, userId: claims.userId, kind: "seat.changed", actor: "user", summary: "invited seat claimed", metadata: { seatId: seat.id } })
        .catch(() => undefined);
    }
  }
  if (seat === undefined && dev && services.auth.devAuth) {
    // Development convenience: dev tokens provision their own seat.
    seat = {
      id: `seat_${randomUUID()}`,
      workspaceId: claims.workspaceId,
      userId: claims.userId,
      email: claims.email ?? `${claims.userId.replace(/[^A-Za-z0-9._-]/g, "_")}@dev.freefall.invalid`,
      role: claims.role,
      status: "active",
      createdAt: services.clock.now(),
    };
    await store.putSeat(seat);
  }
  if (seat === undefined) throw new AccessError("forbidden", "No seat in this workspace.");
  if (seat.status === "suspended") throw new AccessError("forbidden", "Seat is suspended.");
  if (seat.status === "invited") throw new AccessError("forbidden", "Seat invitation has not been accepted.");
  return seat;
}
