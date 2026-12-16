/** Gateway client: REST for recipes, WebSocket text-input sessions for tasks. */
import {
  buildPath,
  decodeServerMessage,
  encodeMessage,
  makeClientMessage,
  PROTOCOL_VERSION,
  ROUTES,
  RecipeSummary,
  SeqCounter,
  WS_SESSION_PATH,
  type ClientMessageType,
  type ClientPayloadInput,
  type Locale,
  type ServerMessage,
  type SessionMode,
} from "@freefall/protocol";
import { z } from "zod";
import WebSocket from "ws";

/** Connection settings shared by REST and WebSocket calls. */
export interface GatewayClientOptions {
  /** Gateway base URL, `http(s)://host:port`. */
  gatewayUrl: string;
  /** Workspace API token (sent as bearer / `session.start.authToken`). Never logged. */
  apiToken: string;
  workspaceId: string;
  /** Handshake timeout, default 10 s. */
  handshakeTimeoutMs?: number;
  /** REST timeout, default 15 s. */
  requestTimeoutMs?: number;
  fetch?: typeof fetch;
}

/** Error from the gateway, with the protocol error code when known. */
export class GatewayError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
  }
}

/** Callbacks of an open session. */
export interface SessionHandlers {
  onMessage(message: ServerMessage): void;
  onClose(code: number, reason: string): void;
}

/** One open gateway session. The MCP server never sends confirmation or injection responses. */
export class GatewaySession {
  readonly sessionId: string;
  readonly #ws: WebSocket;
  readonly #seq = new SeqCounter();
  #closed = false;

  private constructor(ws: WebSocket, sessionId: string) {
    this.#ws = ws;
    this.sessionId = sessionId;
  }

  /** Whether the socket is gone. */
  get closed(): boolean {
    return this.#closed;
  }

  /** Open a socket, run the `session.start` handshake and resolve after `session.ready`. */
  static open(
    options: GatewayClientOptions,
    start: { mode: SessionMode; locale: Locale; capabilities: ClientPayloadInput<"session.start">["capabilities"] },
    handlers: SessionHandlers,
  ): Promise<GatewaySession> {
    const url = new URL(options.gatewayUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `${url.pathname.replace(/\/$/, "")}${WS_SESSION_PATH}`;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url.toString(), { maxPayload: 8 * 1024 * 1024 });
      let session: GatewaySession | undefined;
      let settled = false;
      const timer = setTimeout(() => fail(new GatewayError("timeout", "Gateway handshake timed out.")), options.handshakeTimeoutMs ?? 10_000);
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.terminate();
        reject(error);
      };
      ws.on("error", (e) => fail(new GatewayError("unavailable", `Gateway connection failed: ${e.message}`)));
      ws.on("open", () => {
        const hello = makeClientMessage(
          "session.start",
          {
            protocolVersion: PROTOCOL_VERSION,
            authToken: options.apiToken,
            workspaceId: options.workspaceId,
            locale: start.locale,
            mode: start.mode,
            client: { platform: "sdk", appVersion: "0.1.0", osVersion: process.platform },
            capabilities: start.capabilities,
            appPolicy: { appAllowlist: [], appBlocklist: [] },
          },
          { seq: 0 },
        );
        ws.send(encodeMessage(hello));
      });
      ws.on("message", (data, isBinary) => {
        if (isBinary) return; // media is never requested and never stored
        const decoded = decodeServerMessage(data.toString());
        if (!decoded.ok) return;
        const msg = decoded.message;
        if (!settled) {
          if (msg.type === "session.ready") {
            settled = true;
            clearTimeout(timer);
            session = new GatewaySession(ws, msg.payload.sessionId);
            resolve(session);
          } else if (msg.type === "error") {
            fail(new GatewayError(msg.payload.code, msg.payload.message));
          }
          return;
        }
        handlers.onMessage(msg);
      });
      ws.on("close", (code, reason) => {
        if (session !== undefined) session.#closed = true;
        if (!settled) fail(new GatewayError("unavailable", `Gateway closed the connection during handshake (${code}).`));
        else handlers.onClose(code, reason.toString());
      });
    });
  }

  /** Send a validated client message with the next sequence number. */
  send<T extends ClientMessageType>(type: T, payload: ClientPayloadInput<T>): void {
    if (this.#closed || this.#ws.readyState !== WebSocket.OPEN) throw new GatewayError("unavailable", "Gateway session is closed.");
    const msg = makeClientMessage(type, payload, { seq: this.#seq.next(), sessionId: this.sessionId });
    this.#ws.send(encodeMessage(msg));
  }

  /** Close the socket (1000). */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#ws.close(1000);
    } catch {
      this.#ws.terminate();
    }
  }
}

const RecipesResponse = z.object({ recipes: z.array(RecipeSummary) });

/** REST helper bound to one workspace token. */
export class GatewayRest {
  readonly #opts: GatewayClientOptions;

  constructor(options: GatewayClientOptions) {
    this.#opts = options;
  }

  async #get(path: string): Promise<unknown> {
    const f = this.#opts.fetch ?? fetch;
    let res: Response;
    try {
      res = await f(new URL(path, this.#opts.gatewayUrl), {
        headers: { authorization: `Bearer ${this.#opts.apiToken}`, accept: "application/json" },
        signal: AbortSignal.timeout(this.#opts.requestTimeoutMs ?? 15_000),
      });
    } catch (e) {
      throw new GatewayError("unavailable", `Gateway request failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    const text = await res.text();
    let body: unknown;
    try {
      body = text === "" ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      const err = z.object({ error: z.object({ code: z.string(), message: z.string() }) }).safeParse(body);
      throw new GatewayError(err.success ? err.data.error.code : String(res.status), err.success ? err.data.error.message : `HTTP ${res.status}`);
    }
    return body;
  }

  /** `GET /v1/me/recipes`: the caller's recipes. */
  async listRecipes(): Promise<RecipeSummary[]> {
    return RecipesResponse.parse(await this.#get(buildPath(ROUTES.myRecipes, {}))).recipes;
  }
}

