/**
 * Bridge connection to the macOS client: transport selection (native
 * messaging first, loopback WebSocket second), pairing handshake
 * (`bridge.hello` -> `bridge.welcome`), envelope sequencing, inbound
 * validation and reconnect with exponential backoff.
 *
 * Pairing is mutually authenticated (security review R-02): the stored
 * pairing token is never sent; the hello carries a nonce and an HMAC proof,
 * and a `paired` welcome over the loopback WebSocket is accepted only with a
 * valid server proof (or right after the user typed a pairing code). A local
 * process squatting on the bridge port therefore learns nothing and cannot
 * drive the browser. Native messaging peers are launched by the browser from
 * the registered host manifest, so their welcome is trusted, but a server
 * proof they do send must still verify.
 */
import { bridgeProof, ExtendedClientToExtensionMessage, ExtendedExtensionToClientMessage, newBridgeNonce, proofsEqual, SeqCounter } from "@freefall/protocol";
import type { BrowserKind } from "@freefall/protocol";
import type { BridgeStatus } from "../shared/internal.ts";
import { PAIRING_TOKEN_KEY } from "../shared/storage.ts";
import type { KeyValueStore } from "../shared/storage.ts";
import type { Transport, TransportFactory, TransportKind } from "./transport.ts";

/** Message types the extension sends. */
export type OutboundType = ExtendedExtensionToClientMessage["type"];
/** Payload input for an outbound message type. */
export type OutboundPayload<T extends OutboundType> = Extract<ExtendedExtensionToClientMessage, { type: T }>["payload"];

/** Something that can send bridge messages (implemented by {@link BridgeConnection}). */
export interface BridgeSender {
  /** Sends a message once paired; returns false if it could not be sent. */
  send<T extends Exclude<OutboundType, "bridge.hello">>(type: T, payload: OutboundPayload<T>): boolean;
  /** True when paired and connected. */
  readonly ready: boolean;
}

/** Timer hooks (injectable for tests). */
export interface BridgeClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Options for {@link BridgeConnection}. */
export interface BridgeConnectionOptions {
  /** Transports in preference order. */
  transports: ReadonlyArray<{ kind: TransportKind; create: TransportFactory }>;
  store: KeyValueStore;
  browser: BrowserKind;
  extensionVersion: string;
  /** Called with every validated message after pairing. */
  onMessage: (message: ExtendedClientToExtensionMessage) => void;
  /** Called when the connection becomes paired (send policy-dependent state here). */
  onPaired?: () => void;
  /** Called whenever the status changes. */
  onStatus?: (status: BridgeStatus) => void;
  clock?: BridgeClock;
  /** Wait this long for `bridge.welcome` before trying the next transport. */
  welcomeTimeoutMs?: number;
  /** First and maximum reconnect delays. */
  backoffInitialMs?: number;
  backoffMaxMs?: number;
}

const systemClock: BridgeClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Connection to the macOS client with pairing and automatic reconnect. */
export class BridgeConnection implements BridgeSender {
  readonly #options: BridgeConnectionOptions;
  readonly #clock: BridgeClock;
  #transport: Transport | undefined;
  #transportIndex = 0;
  #seq = new SeqCounter();
  #paired = false;
  #stopped = true;
  #pendingCode: string | undefined;
  /** How the current hello authenticated, for checking the welcome. */
  #helloAuth: { kind: "none" } | { kind: "code" } | { kind: "token"; token: string; nonce: string } = { kind: "none" };
  #welcomeTimer: unknown;
  #retryTimer: unknown;
  #backoff: number;
  #status: BridgeStatus = { transport: "none", state: "disconnected", paired: false, blocklistSize: 0 };

  constructor(options: BridgeConnectionOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
    this.#backoff = options.backoffInitialMs ?? 1000;
  }

  /** Current connection status (for the popup). */
  get status(): BridgeStatus {
    return this.#status;
  }

  /** True when paired and connected. */
  get ready(): boolean {
    return this.#paired && this.#transport !== undefined;
  }

  /** Starts connecting (idempotent). */
  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#transportIndex = 0;
    void this.#connect();
  }

  /** Closes the connection and stops reconnecting. */
  stop(): void {
    this.#stopped = true;
    this.#clearTimers();
    this.#transport?.close();
    this.#transport = undefined;
    this.#paired = false;
    this.#setStatus({ transport: "none", state: "disconnected", paired: false });
  }

  /** Reconnects now (e.g. after the user opened the app). */
  reconnect(): void {
    this.stop();
    this.#backoff = this.#options.backoffInitialMs ?? 1000;
    this.start();
  }

  /** Pairs with a 6-digit code shown by the macOS app. */
  pair(code: string): void {
    this.#pendingCode = code;
    this.reconnect();
  }

  /** Forgets the pairing token. */
  async unpair(): Promise<void> {
    await this.#options.store.remove(PAIRING_TOKEN_KEY);
    this.reconnect();
  }

  /** Updates the blocklist size shown in the popup. */
  setBlocklistSize(size: number): void {
    this.#setStatus({ blocklistSize: size });
  }

  send<T extends Exclude<OutboundType, "bridge.hello">>(type: T, payload: OutboundPayload<T>): boolean {
    if (!this.ready) return false;
    return this.#sendRaw(type, payload);
  }

  #sendRaw(type: OutboundType, payload: unknown): boolean {
    const transport = this.#transport;
    if (transport === undefined) return false;
    const candidate = { type, seq: this.#seq.next(), ts: this.#clock.now(), payload };
    const parsed = ExtendedExtensionToClientMessage.safeParse(candidate);
    if (!parsed.success) return false; // Never put a message that violates the contract on the wire.
    return transport.send(parsed.data);
  }

  async #connect(): Promise<void> {
    if (this.#stopped) return;
    const entry = this.#options.transports[this.#transportIndex];
    if (entry === undefined) {
      this.#scheduleRetry();
      return;
    }
    this.#seq = new SeqCounter();
    this.#paired = false;
    this.#setStatus({ transport: entry.kind, state: "connecting", paired: false });
    let transport: Transport | undefined;
    const isCurrent = (): boolean => transport !== undefined && this.#transport === transport;
    try {
      transport = entry.create({
        onOpen: () => {
          if (isCurrent()) void this.#sendHello();
        },
        onMessage: (data) => {
          if (isCurrent()) this.#onMessage(data);
        },
        onClose: (reason) => {
          if (isCurrent()) this.#onClose(reason);
        },
      });
    } catch (error) {
      this.#setStatus({ lastError: error instanceof Error ? error.message : "transport failed" });
      this.#nextTransport();
      return;
    }
    this.#transport = transport;
    this.#welcomeTimer = this.#clock.setTimeout(() => {
      if (!isCurrent() || this.#paired || this.#status.state === "pairing_required" || this.#status.state === "rejected") return;
      this.#transport?.close();
      this.#transport = undefined;
      this.#nextTransport();
    }, this.#options.welcomeTimeoutMs ?? 5000);
  }

  async #sendHello(): Promise<void> {
    const transport = this.#transport;
    const stored = await this.#options.store.get(PAIRING_TOKEN_KEY);
    const token = typeof stored === "string" && stored.length >= 16 ? stored : undefined;
    const payload: Record<string, unknown> = {
      browser: this.#options.browser,
      extensionVersion: this.#options.extensionVersion,
    };
    if (this.#pendingCode !== undefined) {
      payload.pairingCode = this.#pendingCode;
      this.#helloAuth = { kind: "code" };
    } else if (token !== undefined) {
      // Prove knowledge of the token without revealing it.
      const nonce = newBridgeNonce();
      payload.clientNonce = nonce;
      payload.tokenProof = await bridgeProof(token, "hello", nonce);
      this.#helloAuth = { kind: "token", token, nonce };
    } else {
      this.#helloAuth = { kind: "none" };
    }
    if (transport !== this.#transport) return; // The transport changed while the proof was computed.
    this.#sendRaw("bridge.hello", payload);
  }

  /**
   * Whether a `paired` welcome comes from a peer that proved it holds our
   * pairing token (or that we are pairing with a code the user just typed).
   */
  async #peerAuthenticated(payload: { serverProof?: string | undefined }): Promise<boolean> {
    const auth = this.#helloAuth;
    const native = this.#transport?.kind === "native";
    if (auth.kind === "token") {
      if (payload.serverProof !== undefined) {
        return proofsEqual(payload.serverProof, await bridgeProof(auth.token, "welcome", auth.nonce));
      }
      return native;
    }
    if (auth.kind === "code") return true;
    return native;
  }

  #onMessage(data: unknown): void {
    const parsed = ExtendedClientToExtensionMessage.safeParse(data);
    if (!parsed.success) return; // Malformed or unknown: ignore.
    const message = parsed.data;
    if (message.type === "bridge.welcome") {
      void this.#onWelcome(message.payload);
      return;
    }
    if (!this.#paired) return; // Nothing but the welcome is accepted before pairing.
    this.#options.onMessage(message);
  }

  async #onWelcome(payload: Extract<ExtendedClientToExtensionMessage, { type: "bridge.welcome" }>["payload"]): Promise<void> {
    this.#clock.clearTimeout(this.#welcomeTimer);
    if (payload.status === "paired") {
      const transport = this.#transport;
      if (!(await this.#peerAuthenticated(payload))) {
        // Not the Freefall app: drop it without revealing anything and try the next transport.
        if (transport !== this.#transport) return;
        this.#paired = false;
        this.#setStatus({ state: "disconnected", paired: false, lastError: "bridge peer failed authentication" });
        this.#transport?.close();
        this.#transport = undefined;
        this.#nextTransport();
        return;
      }
      if (transport !== this.#transport) return;
      await this.#options.store.set(PAIRING_TOKEN_KEY, payload.pairingToken);
      this.#pendingCode = undefined;
      this.#paired = true;
      this.#backoff = this.#options.backoffInitialMs ?? 1000;
      this.#setStatus({ state: "paired", paired: true });
      this.#options.onPaired?.();
      return;
    }
    this.#paired = false;
    if (payload.reason === "bad_token") await this.#options.store.remove(PAIRING_TOKEN_KEY);
    this.#pendingCode = undefined;
    const state = payload.reason === "origin_not_allowed" ? "rejected" : "pairing_required";
    // A hello without any code (first run) is refused with `bad_code` by the app; only report a
    // wrong code when the user actually typed one, so the popup does not say "did not match".
    const wrongCodeWithoutCode = payload.reason === "bad_code" && this.#helloAuth.kind !== "code";
    this.#setStatus({ state, paired: false, rejectReason: wrongCodeWithoutCode ? undefined : payload.reason });
    // Wait for the user to pair (popup) instead of retrying in a loop.
    this.#transport?.close();
    this.#transport = undefined;
    this.#clearTimers();
  }

  #onClose(reason: string): void {
    const wasPaired = this.#paired;
    this.#transport = undefined;
    this.#paired = false;
    this.#clock.clearTimeout(this.#welcomeTimer);
    this.#setStatus({ state: "disconnected", paired: false, lastError: reason });
    if (wasPaired) {
      // Lost an established connection: start again from the preferred transport.
      this.#transportIndex = 0;
      this.#scheduleRetry();
    } else {
      this.#nextTransport();
    }
  }

  #nextTransport(): void {
    this.#transportIndex++;
    if (this.#transportIndex < this.#options.transports.length) void this.#connect();
    else {
      this.#transportIndex = 0;
      this.#scheduleRetry();
    }
  }

  #scheduleRetry(): void {
    if (this.#stopped) return;
    this.#clock.clearTimeout(this.#retryTimer);
    const delay = this.#backoff;
    this.#backoff = Math.min(this.#backoff * 2, this.#options.backoffMaxMs ?? 30_000);
    this.#setStatus({ transport: "none", state: "disconnected", paired: false });
    this.#retryTimer = this.#clock.setTimeout(() => void this.#connect(), delay);
  }

  #clearTimers(): void {
    this.#clock.clearTimeout(this.#welcomeTimer);
    this.#clock.clearTimeout(this.#retryTimer);
    this.#welcomeTimer = undefined;
    this.#retryTimer = undefined;
  }

  #setStatus(patch: Partial<BridgeStatus>): void {
    const next = { ...this.#status, ...patch };
    if (patch.state !== undefined && patch.state !== "pairing_required" && patch.state !== "rejected" && patch.rejectReason === undefined) {
      delete next.rejectReason;
    }
    if ("rejectReason" in patch && patch.rejectReason === undefined) delete next.rejectReason;
    this.#status = next;
    this.#options.onStatus?.(next);
  }
}
