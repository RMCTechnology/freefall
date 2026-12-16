/**
 * WebSocket endpoint (`/v1/session`): handshake (`session.start` /
 * `session.resume`), liveness pings and routing of frames to sessions.
 *
 * Handshake rules (docs/CONTRACTS.md sections 1, 2, 12.5):
 * - the first message on a socket must be `session.start` or `session.resume`
 *   (seq 0) within the handshake timeout;
 * - failures are answered with a fatal `error` (seq 0) and the socket closes
 *   with code 4000 + the error code's index;
 * - messages that arrive while the handshake is being processed are held
 *   and delivered in order once the session is attached.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { performance } from "node:perf_hooks";
import type { Duplex } from "node:stream";
import {
  decodeClientMessage,
  encodeMessage,
  makeServerMessage,
  PROTOCOL_VERSION,
  WS_SESSION_PATH,
  type ClientMessageOf,
  type ErrorCode,
} from "@freefall/protocol";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { AccessError, authenticate } from "./access.ts";
import { errorFields } from "./logger.ts";
import { GatewaySession, planStateFrom } from "./session.ts";
import type { SessionManager } from "./session-manager.ts";
import type { GatewayServices } from "./services.ts";
import { closeCodeFor, WsTransport, type Transport } from "./transport.ts";

/** Max messages held while a handshake is being processed. */
const MAX_EARLY_MESSAGES = 512;

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/** The session WebSocket endpoint. Attach with {@link SessionSocketServer.handleUpgrade}. */
export class SessionSocketServer {
  readonly wss: WebSocketServer;
  readonly #services: GatewayServices;
  readonly #manager: SessionManager;

  constructor(services: GatewayServices, manager: SessionManager) {
    this.#services = services;
    this.#manager = manager;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: services.config.maxMessageBytes, perMessageDeflate: false, clientTracking: true });
    this.wss.on("connection", (ws: WebSocket) => this.#onConnection(ws));
    services.metrics.gauge("connections_open", () => this.wss.clients.size);
  }

  /** Handle an HTTP upgrade; returns false when the path is not the session endpoint. */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const path = (request.url ?? "/").split("?")[0];
    if (path !== WS_SESSION_PATH) return false;
    this.wss.handleUpgrade(request, socket, head, (ws) => this.wss.emit("connection", ws, request));
    return true;
  }

  /** Close every socket (sessions are ended separately). */
  async close(): Promise<void> {
    for (const client of this.wss.clients) client.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }

  #onConnection(ws: WebSocket): void {
    const services = this.#services;
    const { config, metrics } = services;
    const log = services.logger.child({ connectionId: randomUUID() });
    const transport = new WsTransport(ws);
    metrics.inc("connections_total");
    let session: GatewaySession | undefined;
    let phase: "waiting" | "pending" | "done" | "failed" = "waiting";
    const early: { data: RawData; isBinary: boolean }[] = [];

    const fail = (code: ErrorCode, message: string, retryable = false): void => {
      if (phase === "failed") return;
      phase = "failed";
      metrics.inc("handshake_rejected_total", { code });
      log.info("handshake.rejected", { code });
      try {
        transport.sendText(encodeMessage(makeServerMessage("error", { code, message, retryable, fatal: true }, { seq: 0, ts: services.clock.now() })));
      } catch (error) {
        log.error("handshake.error_send_failed", errorFields(error));
      }
      transport.close(closeCodeFor(code), code);
    };

    const deliver = (data: RawData, isBinary: boolean): void => {
      if (session === undefined) return;
      if (isBinary) session.handleBinary(transport, toBuffer(data));
      else session.handleText(transport, toBuffer(data).toString("utf8"));
    };

    const handshakeTimer = setTimeout(() => {
      if (phase === "waiting" || phase === "pending") fail("bad_request", "Handshake timed out.", true);
    }, config.handshakeTimeoutMs);
    handshakeTimer.unref();

    // Liveness (docs/CONTRACTS.md: ping every 10 s; a missed pong drops the socket, the session stays resumable).
    let alive = true;
    ws.on("pong", () => {
      alive = true;
    });
    const heartbeat = setInterval(() => {
      if (!alive) {
        log.info("transport.heartbeat_timeout");
        ws.terminate();
        return;
      }
      alive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }, config.pingIntervalMs);
    heartbeat.unref();

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (phase === "done") {
        deliver(data, isBinary);
        return;
      }
      if (phase === "failed") return;
      if (phase === "pending") {
        if (early.length >= MAX_EARLY_MESSAGES) fail("rate_limited", "Too many messages before session.ready.", true);
        else early.push({ data, isBinary });
        return;
      }
      if (isBinary) {
        fail("bad_request", "The first message must be session.start or session.resume.");
        return;
      }
      phase = "pending";
      this.#handshake(transport, toBuffer(data).toString("utf8"))
        .then((attached) => {
          clearTimeout(handshakeTimer);
          if (!transport.open) {
            // The socket closed while we were authenticating.
            attached.detach(transport, "closed_during_handshake");
            return;
          }
          session = attached;
          phase = "done";
          for (const message of early.splice(0)) deliver(message.data, message.isBinary);
        })
        .catch((error: unknown) => {
          clearTimeout(handshakeTimer);
          if (error instanceof AccessError) fail(error.code, error.message, error.retryable);
          else {
            log.error("handshake.failed", errorFields(error));
            fail("internal", "Internal error.", true);
          }
        });
    });

    ws.on("close", () => {
      clearInterval(heartbeat);
      clearTimeout(handshakeTimer);
      session?.detach(transport, "closed");
    });
    ws.on("error", (error) => log.warn("transport.error", errorFields(error)));
  }

  async #handshake(transport: Transport, text: string): Promise<GatewaySession> {
    const decoded = decodeClientMessage(text);
    if (!decoded.ok) throw new AccessError("bad_request", decoded.reason === "invalid_json" ? "Invalid JSON." : `Invalid handshake: ${decoded.error}`.slice(0, 1000));
    const message = decoded.message;
    if (message.type === "session.start") return this.#start(transport, message);
    if (message.type === "session.resume") return this.#resume(transport, message);
    throw new AccessError("bad_request", "The first message must be session.start or session.resume.");
  }

  async #start(transport: Transport, message: ClientMessageOf<"session.start">): Promise<GatewaySession> {
    const services = this.#services;
    const started = performance.now();
    const p = message.payload;
    const major = (v: string): string => v.split(".")[0] ?? "";
    if (major(p.protocolVersion) !== major(PROTOCOL_VERSION)) {
      throw new AccessError("protocol_version_unsupported", `Protocol ${p.protocolVersion} is not supported; this gateway speaks ${PROTOCOL_VERSION}.`);
    }
    const principal = await authenticate(services, p.authToken, p.workspaceId);
    const violations = services.providers.validate(principal.workspace);
    if (violations.length > 0) {
      services.logger.warn("handshake.residency_violation", { workspaceId: principal.workspace.id, kinds: violations.map((v) => v.kind).join(",") });
      throw new AccessError("forbidden", `Model configuration violates data residency for region ${principal.workspace.region} (${violations.map((v) => v.kind).join(", ")}).`);
    }
    if (services.providers.validateCredentials(principal.workspace).length > 0) {
      services.logger.warn("handshake.credential_policy_violation", { workspaceId: principal.workspace.id });
      throw new AccessError("forbidden", "Model configuration violates the model credential policy; ask a workspace admin to fix it.");
    }
    const quota = await services.usage.checkQuota(principal.workspace.id, principal.claims.userId);
    if (!quota.allowed) throw new AccessError("quota_exhausted", "Usage quota for this period is exhausted.");
    const workspacePolicy = await services.workspaces.getPolicy(principal.workspace.id);
    services.history.retention.setFromPolicy(workspacePolicy);

    // One live session per user by default: the newest replaces the oldest.
    const existing = this.#manager.forUser(principal.workspace.id, principal.claims.userId);
    while (existing.length >= services.config.maxSessionsPerUser) {
      const oldest = existing.shift();
      if (oldest !== undefined) void oldest.end("replaced");
    }

    const session = await GatewaySession.create(
      {
        services,
        principal,
        start: p,
        sessionId: `sess_${randomUUID()}`,
        workspacePolicy,
        plan: planStateFrom(quota.summary),
        onEnded: (s) => this.#manager.remove(s),
        onTokenRotated: (s, previous) => this.#manager.rotated(s, previous),
      },
      transport,
    );
    this.#manager.register(session);
    services.metrics.inc("sessions_started_total");
    services.telemetry.recordDuration("gateway.handshake", performance.now() - started, { transport: "ws", resumed: false });
    return session;
  }

  /** True while the session's user still holds an active seat in an existing workspace. */
  async #stillAuthorized(session: GatewaySession): Promise<boolean> {
    const store = this.#services.workspaces;
    const workspace = await store.getWorkspace(session.workspaceId);
    if (workspace === undefined) return false;
    const seat = await store.findSeatByUser(session.workspaceId, session.userId);
    return seat !== undefined && seat.status === "active";
  }

  async #resume(transport: Transport, message: ClientMessageOf<"session.resume">): Promise<GatewaySession> {
    const services = this.#services;
    const started = performance.now();
    const session = this.#manager.byToken(message.payload.resumeToken);
    if (session === undefined) {
      services.metrics.inc("resume_failed_total", { reason: "unknown_token" });
      throw new AccessError("resume_failed", "Unknown or expired resume token.");
    }
    // The resume token proves possession of the session, not that the user may still use it:
    // re-check the seat and workspace (a change made on another gateway instance never reached
    // this session) before attaching the new socket.
    if (!(await this.#stillAuthorized(session))) {
      services.metrics.inc("resume_failed_total", { reason: "revoked" });
      void session.end("policy");
      throw new AccessError("forbidden", "Access to this workspace has been revoked.");
    }
    const result = await session.resume(transport, message.payload.lastSeq);
    if (!result.ok) {
      services.metrics.inc("resume_failed_total", { reason: result.reason });
      // The session cannot be recovered consistently; the client starts a new one.
      if (result.reason !== "ended") void session.end("error");
      throw new AccessError("resume_failed", "The session cannot be resumed.");
    }
    services.telemetry.recordDuration("gateway.handshake", performance.now() - started, { transport: "ws", resumed: true });
    return session;
  }
}
