/**
 * Registry of live gateway sessions: lookup by id, by resume token (stored
 * hashed) and by user, plus orderly shutdown.
 */
import { createHash } from "node:crypto";
import type { GatewaySession } from "./session.ts";

function tokenKey(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

/** In-process session registry (one per gateway process). */
export class SessionManager {
  readonly #byId = new Map<string, GatewaySession>();
  readonly #byToken = new Map<string, GatewaySession>();

  /** Track a started session. */
  register(session: GatewaySession): void {
    this.#byId.set(session.id, session);
    this.#byToken.set(tokenKey(session.resumeToken), session);
  }

  /** Re-index after the session rotated its resume token (the old one stops working). */
  rotated(session: GatewaySession, previousToken: string): void {
    this.#byToken.delete(tokenKey(previousToken));
    if (this.#byId.has(session.id)) this.#byToken.set(tokenKey(session.resumeToken), session);
  }

  /** Forget an ended session. */
  remove(session: GatewaySession): void {
    this.#byId.delete(session.id);
    this.#byToken.delete(tokenKey(session.resumeToken));
  }

  /** The session a resume token belongs to. */
  byToken(token: string): GatewaySession | undefined {
    return this.#byToken.get(tokenKey(token));
  }

  byId(sessionId: string): GatewaySession | undefined {
    return this.#byId.get(sessionId);
  }

  /** Live sessions of a user in a workspace, oldest first. */
  forUser(workspaceId: string, userId: string): GatewaySession[] {
    return this.all()
      .filter((s) => s.workspaceId === workspaceId && s.userId === userId && s.state !== "ending" && s.state !== "ended")
      .sort((a, b) => a.ctx.startedAt - b.ctx.startedAt);
  }

  /** Live sessions in a workspace. */
  forWorkspace(workspaceId: string): GatewaySession[] {
    return this.all().filter((s) => s.workspaceId === workspaceId);
  }

  all(): GatewaySession[] {
    return [...this.#byId.values()];
  }

  /** Number of sessions in a state. */
  count(state?: GatewaySession["state"]): number {
    return state === undefined ? this.#byId.size : this.all().filter((s) => s.state === state).length;
  }

  /** End every session with `server_shutdown`. */
  async shutdown(): Promise<void> {
    await Promise.allSettled(this.all().map((s) => s.end("server_shutdown")));
  }
}
