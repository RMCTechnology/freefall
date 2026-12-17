/**
 * A fake macOS client: the loopback WebSocket bridge server the extension
 * connects to (`ws://127.0.0.1:BRIDGE_PORT/BRIDGE_PATH`).
 *
 * Implements the pairing handshake like the app must (docs/CONTRACTS.md
 * section 9): loopback only, `Origin` allow-list, 6-digit pairing code on
 * first use, token proof (`clientNonce` + `tokenProof`) verified and answered
 * with `serverProof`. Every inbound message is validated against the protocol
 * schemas and its envelope `seq` checked; violations are recorded, not
 * thrown, so tests can assert on them.
 */
import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import {
  BRIDGE_PATH,
  BRIDGE_PORT,
  ExtendedClientToExtensionMessage,
  ExtendedExtensionToClientMessage,
  bridgeProof,
  proofsEqual,
} from "@freefall/protocol";

export type InboundMessage = ExtendedExtensionToClientMessage;
type Outbound = ExtendedClientToExtensionMessage;
type OutboundType = Outbound["type"];
type OutboundPayload<T extends OutboundType> = Extract<Outbound, { type: T }>["payload"];
type HelloPayload = Extract<InboundMessage, { type: "bridge.hello" }>["payload"];

/** How the server answers a `bridge.hello` that carries a token proof. */
export type WelcomeMode =
  /** The real app: verify the proof, answer with `serverProof`. */
  | "honest"
  /** A squatter that does not know the token: claims `paired` without a proof. */
  | "impostor-no-proof"
  /** A squatter that sends a made-up proof. */
  | "impostor-bad-proof";

export interface ReceivedMessage {
  connection: number;
  at: number;
  message: InboundMessage;
}

interface Waiter {
  predicate: (m: ReceivedMessage) => boolean;
  resolve: (m: ReceivedMessage) => void;
}

/** One accepted socket. */
interface Connection {
  id: number;
  socket: WebSocket;
  origin: string;
  lastSeq: number;
  paired: boolean;
  outSeq: number;
}

export class FakeMacClient {
  readonly pairingCode = "482913";
  readonly issuedTokens = new Set<string>();
  readonly received: ReceivedMessage[] = [];
  /** Hellos as received (to assert the token is never revealed). */
  readonly hellos: HelloPayload[] = [];
  /** Protocol violations: invalid frames, seq gaps, messages before pairing. */
  readonly violations: string[] = [];
  /** Origins of rejected upgrade attempts. */
  readonly refusedOrigins: string[] = [];
  welcomeMode: WelcomeMode = "honest";

  readonly #allowedOrigins = new Set<string>();
  readonly #waiters = new Set<Waiter>();
  readonly #pendingHellos: Array<() => void> = [];
  #server: WebSocketServer | undefined;
  #connections = new Map<number, Connection>();
  #nextConnection = 1;
  #current: Connection | undefined;

  /** Starts listening on the fixed bridge port (rejects if the port is taken). */
  async start(port: number = BRIDGE_PORT): Promise<void> {
    const server = new WebSocketServer({
      host: "127.0.0.1",
      port,
      path: BRIDGE_PATH,
      maxPayload: 16 * 1024 * 1024,
      verifyClient: (info: { origin: string; req: IncomingMessage }, done: (ok: boolean, code?: number) => void) => {
        const remote = info.req.socket.remoteAddress ?? "";
        if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") return done(false, 403);
        // Origins are checked when the hello arrives (the extension id is only known after launch).
        if (!/^(chrome-extension|safari-web-extension):\/\/[a-p]{32}$|^safari-web-extension:\/\//.test(info.origin)) {
          this.refusedOrigins.push(info.origin);
          return done(false, 403);
        }
        done(true);
      },
    });
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", reject);
    });
    server.on("connection", (socket, req) => this.#accept(socket, req.headers.origin ?? ""));
    this.#server = server;
  }

  /** Allow-lists an extension origin and answers hellos that waited for it. */
  allowOrigin(origin: string): void {
    this.#allowedOrigins.add(origin);
    for (const run of this.#pendingHellos.splice(0)) run();
  }

  /** True when a paired connection is open. */
  get paired(): boolean {
    return this.#current?.paired === true && this.#current.socket.readyState === 1;
  }

  /** Id of the current connection (increments on every reconnect). */
  get connectionId(): number | undefined {
    return this.#current?.id;
  }

  /** Sends a client -> extension message on the current paired connection. */
  send<T extends OutboundType>(type: T, payload: OutboundPayload<T>): void {
    const conn = this.#current;
    if (conn === undefined || conn.socket.readyState !== 1) throw new Error("no open bridge connection");
    this.#sendOn(conn, type, payload);
  }

  /** Closes the current connection from the server side (the app quit or restarted). */
  dropConnection(): void {
    this.#current?.socket.close(1001, "app restarting");
  }

  /** Forgets every issued token (the user reset pairing in the app). */
  forgetTokens(): void {
    this.issuedTokens.clear();
  }

  /** Resolves with the first message (already received or future) matching `predicate`. */
  waitFor(predicate: (m: ReceivedMessage) => boolean, timeoutMs = 10_000, label = "message", from = 0): Promise<ReceivedMessage> {
    const existing = this.received.slice(from).find(predicate);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise<ReceivedMessage>((resolve, reject) => {
      const waiter: Waiter = {
        predicate,
        resolve: (m) => {
          clearTimeout(timer);
          this.#waiters.delete(waiter);
          resolve(m);
        },
      };
      const timer = setTimeout(() => {
        this.#waiters.delete(waiter);
        reject(new Error(`timed out after ${timeoutMs} ms waiting for ${label}`));
      }, timeoutMs);
      this.#waiters.add(waiter);
    });
  }

  /** Waits for a message of `type` that arrives after index `from` of {@link received}. */
  next<T extends InboundMessage["type"]>(
    type: T,
    filter: (payload: Extract<InboundMessage, { type: T }>["payload"]) => boolean = () => true,
    timeoutMs = 10_000,
    from = this.received.length,
  ): Promise<Extract<InboundMessage, { type: T }>> {
    const accepts = filter as (payload: unknown) => boolean;
    return this.waitFor(
      (m) => m.message.type === type && accepts(m.message.payload),
      timeoutMs,
      type,
      from,
    ).then((m) => m.message as Extract<InboundMessage, { type: T }>);
  }

  /** Every received message of `type`. */
  all<T extends InboundMessage["type"]>(type: T): Array<Extract<InboundMessage, { type: T }>> {
    return this.received.filter((m) => m.message.type === type).map((m) => m.message as Extract<InboundMessage, { type: T }>);
  }

  async stop(): Promise<void> {
    for (const conn of this.#connections.values()) conn.socket.terminate();
    await new Promise<void>((resolve) => (this.#server ? this.#server.close(() => resolve()) : resolve()));
  }

  #accept(socket: WebSocket, origin: string): void {
    const conn: Connection = { id: this.#nextConnection++, socket, origin, lastSeq: 0, paired: false, outSeq: 0 };
    this.#connections.set(conn.id, conn);
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        this.violations.push(`conn ${conn.id}: binary frame`);
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(data.toString());
      } catch {
        this.violations.push(`conn ${conn.id}: non-JSON frame`);
        return;
      }
      this.#onMessage(conn, json);
    });
    socket.on("close", () => {
      this.#connections.delete(conn.id);
      if (this.#current === conn) this.#current = undefined;
    });
  }

  #onMessage(conn: Connection, json: unknown): void {
    const parsed = ExtendedExtensionToClientMessage.safeParse(json);
    if (!parsed.success) {
      this.violations.push(`conn ${conn.id}: invalid message ${JSON.stringify(json).slice(0, 200)}: ${parsed.error.message.slice(0, 300)}`);
      return;
    }
    const message = parsed.data;
    if (message.seq !== conn.lastSeq + 1) this.violations.push(`conn ${conn.id}: seq ${message.seq} after ${conn.lastSeq} (${message.type})`);
    conn.lastSeq = message.seq;
    if (message.type === "bridge.hello") {
      if (message.seq !== 1) this.violations.push(`conn ${conn.id}: hello with seq ${message.seq}`);
      this.hellos.push(message.payload);
      const run = (): void => void this.#onHello(conn, message.payload);
      if (this.#allowedOrigins.has(conn.origin)) run();
      else this.#pendingHellos.push(run);
      return;
    }
    if (!conn.paired) {
      this.violations.push(`conn ${conn.id}: ${message.type} before pairing`);
      return;
    }
    const received: ReceivedMessage = { connection: conn.id, at: Date.now(), message };
    this.received.push(received);
    for (const waiter of [...this.#waiters]) {
      let matches = false;
      try {
        matches = waiter.predicate(received);
      } catch (error) {
        this.violations.push(`test predicate threw on ${message.type}: ${String(error)}`);
      }
      if (matches) waiter.resolve(received);
    }
  }

  async #onHello(conn: Connection, hello: HelloPayload): Promise<void> {
    if (!this.#allowedOrigins.has(conn.origin)) {
      this.#sendOn(conn, "bridge.welcome", { status: "rejected", reason: "origin_not_allowed" });
      return;
    }
    if (hello.pairingCode !== undefined) {
      if (hello.pairingCode !== this.pairingCode) {
        this.#sendOn(conn, "bridge.welcome", { status: "rejected", reason: "bad_code" });
        return;
      }
      const token = randomBytes(32).toString("base64url");
      this.issuedTokens.add(token);
      this.#markPaired(conn);
      this.#sendOn(conn, "bridge.welcome", { status: "paired", pairingToken: token });
      return;
    }
    if (hello.clientNonce !== undefined && hello.tokenProof !== undefined) {
      if (this.welcomeMode === "impostor-no-proof") {
        this.#markPaired(conn);
        this.#sendOn(conn, "bridge.welcome", { status: "paired", pairingToken: randomBytes(32).toString("base64url") });
        return;
      }
      if (this.welcomeMode === "impostor-bad-proof") {
        this.#markPaired(conn);
        const fake = randomBytes(32).toString("base64url");
        this.#sendOn(conn, "bridge.welcome", { status: "paired", pairingToken: fake, serverProof: await bridgeProof(fake, "welcome", hello.clientNonce) });
        return;
      }
      for (const token of this.issuedTokens) {
        if (proofsEqual(hello.tokenProof, await bridgeProof(token, "hello", hello.clientNonce))) {
          this.#markPaired(conn);
          this.#sendOn(conn, "bridge.welcome", {
            status: "paired",
            pairingToken: token,
            serverProof: await bridgeProof(token, "welcome", hello.clientNonce),
          });
          return;
        }
      }
      this.#sendOn(conn, "bridge.welcome", { status: "rejected", reason: "bad_token" });
      return;
    }
    // No code and no token: the user has to pair first.
    this.#sendOn(conn, "bridge.welcome", { status: "rejected", reason: "bad_code" });
  }

  #markPaired(conn: Connection): void {
    conn.paired = true;
    this.#current = conn;
  }

  #sendOn<T extends OutboundType>(conn: Connection, type: T, payload: OutboundPayload<T>): void {
    const envelope = { type, seq: ++conn.outSeq, ts: Date.now(), payload };
    // Validate what we send too, so a broken test never blames the extension.
    const parsed = ExtendedClientToExtensionMessage.safeParse(envelope);
    if (!parsed.success) throw new Error(`fake client built an invalid ${type}: ${parsed.error.message}`);
    conn.socket.send(JSON.stringify(envelope));
  }
}
