/** Test harness: a gateway on an ephemeral port with scripted mock models, and a protocol-level WebSocket client. */
import { InMemoryUsageStore, billingPeriod } from "@freefall/billing";
import {
  decodeMediaFrame,
  encodeMediaFrame,
  makeClientMessage,
  MediaKind,
  Policy,
  type ClientMessageType,
  type ClientPayloadInput,
  type MediaFrame,
  type PlanTier,
  type ServerMessage,
  type ServerMessageOf,
  type ServerMessageType,
  type Workspace,
} from "@freefall/protocol";
import { fixtureSessionStartPayload } from "@freefall/protocol/fixtures";
import { MockProvider, MockSttProvider, MockTtsProvider, ModelRegistry, type MockStep, type MockTurn, type MockUtterance } from "@freefall/providers";
import WebSocket from "ws";
import { createGateway, type Gateway } from "../src/app.ts";
import { parseConfig, type GatewayConfigInput } from "../src/config.ts";
import { signJwt } from "../src/auth.ts";
import { silentLogger } from "../src/logger.ts";
import type { ServiceOverrides } from "../src/services.ts";

export const SECRET = "test-secret-test-secret-test-secret-0123";
export const WS_ID = "ws_test";

export function call(name: string, args: Record<string, unknown> = {}): MockStep {
  return { type: "tool_call", name, arguments: args, chunks: 2 };
}

export function turn(...steps: MockStep[]): MockTurn {
  return { steps };
}

export interface HarnessOptions {
  script?: MockTurn[];
  utterances?: MockUtterance[];
  plan?: PlanTier;
  region?: Workspace["region"];
  modelConfig?: Workspace["modelConfig"];
  config?: Partial<GatewayConfigInput>;
  overrides?: ServiceOverrides;
  /** Active minutes already used this period by `alice` (billing pre-fill). */
  usedMinutes?: number;
}

export interface Harness {
  gateway: Gateway;
  planner: MockProvider;
  stt: MockSttProvider;
  tts: MockTtsProvider;
  usageStore: InMemoryUsageStore;
  url: string;
  wsUrl: string;
  token(userId: string, extra?: { role?: string; email?: string; wid?: string; exp?: number; claims?: Record<string, unknown> }): string;
  connect(): Promise<TestClient>;
  /** Connect and complete `session.start` as `userId`. */
  start(userId?: string, payload?: Partial<ClientPayloadInput<"session.start">>): Promise<TestClient>;
  http(method: string, path: string, options?: { token?: string; body?: unknown }): Promise<{ status: number; json: any; text: string; headers: Headers }>;
  stop(): Promise<void>;
}

export const MOCK_MODELS: Workspace["modelConfig"] = {
  planner: { provider: "mock", model: "mock-planner", hosting: "cloud" },
  guard: { provider: "mock", model: "mock-guard", hosting: "cloud" },
  voice: { provider: "mock", model: "mock-voice", hosting: "cloud" },
};

/** Start a gateway with an in-memory store, a seeded workspace (owner alice, admin carol, member bob). */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const planner = new MockProvider({ model: "mock-planner", script: options.script ?? [] });
  const stt = new MockSttProvider({ utterances: options.utterances ?? [{ text: "" }] });
  const tts = new MockTtsProvider({ msPerChar: 10, chunkMs: 40 });
  const registry = new ModelRegistry({
    env: {},
    mockChat: (ref) => (ref.model === "mock-planner" ? planner : new MockProvider({ model: ref.model })),
    mockStt: stt,
    mockTts: tts,
    fetch: async () => {
      throw new Error("network access is not allowed in tests");
    },
  });
  const usageStore = new InMemoryUsageStore();
  const config = parseConfig({
    env: "test",
    host: "127.0.0.1",
    port: 0,
    region: options.region ?? "uk",
    storage: "memory",
    logLevel: "silent",
    jwtHs256Secret: SECRET,
    devAuth: true,
    operatorToken: "operator-token-0123456789",
    ...options.config,
  });
  const gateway = createGateway(config, { logger: silentLogger, registry, usageStore, ...options.overrides });
  const now = Date.now();
  const workspace: Workspace = {
    id: WS_ID,
    name: "Test workspace",
    plan: options.plan ?? "business",
    region: options.region ?? "uk",
    defaultLocale: "auto",
    modelConfig: options.modelConfig ?? MOCK_MODELS,
    createdAt: now,
    updatedAt: now,
  };
  const store = gateway.services.workspaces;
  await store.putWorkspace(workspace);
  await store.putPolicy(Policy.parse({ workspaceId: WS_ID, appBlocklist: ["com.1password.1password"], updatedAt: now }));
  for (const [userId, role] of [["alice", "owner"], ["carol", "admin"], ["bob", "member"]] as const) {
    await store.putSeat({ id: `seat_${userId}`, workspaceId: WS_ID, userId, email: `${userId}@example.com`, role, status: "active", createdAt: now });
  }
  if (options.usedMinutes !== undefined) {
    await usageStore.addSessionUsage({
      workspaceId: WS_ID,
      seatId: "alice",
      sessionId: "sess_prior",
      periodStart: billingPeriod(now).start,
      activeMs: options.usedMinutes * 60_000,
      cogsMicroPence: 0,
    });
  }
  const { url, wsUrl } = await gateway.start();
  const token = (userId: string, extra: { role?: string; email?: string; wid?: string; exp?: number; claims?: Record<string, unknown> } = {}): string =>
    signJwt(
      { sub: userId, wid: extra.wid ?? WS_ID, role: extra.role ?? "member", ...(extra.email !== undefined ? { email: extra.email } : {}), exp: extra.exp ?? Math.floor(Date.now() / 1000) + 3600, ...extra.claims },
      SECRET,
    );
  const harness: Harness = {
    gateway,
    planner,
    stt,
    tts,
    usageStore,
    url,
    wsUrl,
    token,
    connect: () => TestClient.connect(wsUrl),
    async start(userId = "alice", payload = {}) {
      const client = await TestClient.connect(wsUrl);
      client.handshake("session.start", { ...fixtureSessionStartPayload(), workspaceId: WS_ID, authToken: token(userId), ...payload });
      await client.waitFor("session.ready");
      return client;
    },
    async http(method, path, opts = {}) {
      const headers: Record<string, string> = {};
      if (opts.token !== undefined) headers["authorization"] = `Bearer ${opts.token}`;
      if (opts.body !== undefined) headers["content-type"] = "application/json";
      const res = await fetch(`${url}${path}`, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
      const text = await res.text();
      let json: unknown;
      try {
        json = text.length > 0 ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      return { status: res.status, json, text, headers: res.headers };
    },
    stop: () => gateway.stop(),
  };
  return harness;
}

/** A protocol-level client: tracks seq, records every server message and media frame. */
export class TestClient {
  readonly messages: ServerMessage[] = [];
  readonly raw: string[] = [];
  readonly media: MediaFrame[] = [];
  seq = 0;
  /** Highest server seq received. */
  lastServerSeq = 0;
  closeCode: number | undefined;
  readonly closed: Promise<number>;
  #waiters: (() => void)[] = [];

  private constructor(readonly ws: WebSocket) {
    ws.on("message", (data, isBinary) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (isBinary) {
        this.media.push(decodeMediaFrame(buf));
      } else {
        const text = buf.toString("utf8");
        this.raw.push(text);
        const message = JSON.parse(text) as ServerMessage;
        this.messages.push(message);
        if (message.seq > this.lastServerSeq) this.lastServerSeq = message.seq;
      }
      for (const w of this.#waiters.splice(0)) w();
    });
    this.closed = new Promise((resolve) =>
      ws.on("close", (code) => {
        this.closeCode = code;
        resolve(code);
        for (const w of this.#waiters.splice(0)) w();
      }),
    );
  }

  static connect(url: string): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const client = new TestClient(ws);
      ws.once("open", () => resolve(client));
      ws.once("error", reject);
    });
  }

  /** Send a handshake message (seq 0). */
  handshake<T extends "session.start" | "session.resume">(type: T, payload: ClientPayloadInput<T>): void {
    this.ws.send(JSON.stringify(makeClientMessage(type, payload, { seq: 0 })));
  }

  /** Send a sequenced message; returns its seq. */
  send<T extends ClientMessageType>(type: T, payload: ClientPayloadInput<T>, fields: { seq?: number; ack?: number } = {}): number {
    const seq = fields.seq ?? ++this.seq;
    const sessionId = this.sessionId;
    this.ws.send(JSON.stringify(makeClientMessage(type, payload, { seq, ack: fields.ack ?? this.lastServerSeq, ...(sessionId !== undefined ? { sessionId } : {}) })));
    return seq;
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  sendAudio(streamId: number, payloads: Uint8Array[], flagsLast = true): void {
    payloads.forEach((payload, i) => {
      const last = i === payloads.length - 1;
      this.ws.send(encodeMediaFrame({ kind: MediaKind.AUDIO_IN, streamId, seq: i, timestamp: Date.now(), payload, flags: last && flagsLast ? 1 : 0 }));
    });
  }

  get sessionId(): string | undefined {
    const ready = this.messages.find((m) => m.type === "session.ready") as ServerMessageOf<"session.ready"> | undefined;
    return ready?.payload.sessionId;
  }

  all<T extends ServerMessageType>(type: T): ServerMessageOf<T>[] {
    return this.messages.filter((m) => m.type === type) as ServerMessageOf<T>[];
  }

  types(): string[] {
    return this.messages.map((m) => m.type);
  }

  /** Wait for the n-th (default: first) message of a type matching `predicate`. */
  async waitFor<T extends ServerMessageType>(type: T, predicate: (m: ServerMessageOf<T>) => boolean = () => true, timeoutMs = 4000, index = 0): Promise<ServerMessageOf<T>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.all(type).filter(predicate)[index];
      if (found !== undefined) return found;
      const remaining = deadline - Date.now();
      if (remaining <= 0 || this.closeCode !== undefined) {
        throw new Error(`timed out waiting for ${type}; got ${this.types().join(", ")}${this.closeCode !== undefined ? ` (closed ${this.closeCode})` : ""}`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.#waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Wait until `check` is true (polled on every message). */
  async until(check: () => boolean, timeoutMs = 4000, label = "condition"): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}; got ${this.types().join(", ")}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  close(): void {
    this.ws.close();
  }

  /** Drop the TCP connection without a close handshake. */
  terminate(): void {
    this.ws.terminate();
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
