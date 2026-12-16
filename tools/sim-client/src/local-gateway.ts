/**
 * An in-process gateway for demos and end-to-end tests.
 *
 * It is the real `@freefall/gateway` (WebSocket endpoint, REST API, billing,
 * history, recipes, safety, voice) on an ephemeral loopback port, with
 * in-memory storage and mock model providers:
 *
 * - planner: a {@link PlannerSwitch}, so a test can plug in a scripted
 *   `MockProvider` per task;
 * - guard / injection models: a mock that defers to the deterministic rules;
 * - voice: {@link ScriptedSttProvider} and a silent mock TTS.
 *
 * No network calls leave the process and nothing is written to disk.
 */
import { billingPeriod, InMemoryUsageStore } from "@freefall/billing";
import { createGateway, parseConfig, signJwt, silentLogger, type Gateway, type GatewayConfigInput, type ServiceOverrides } from "@freefall/gateway";
import { Policy, type PlanTier, type Workspace } from "@freefall/protocol";
import { MockProvider, MockTtsProvider, ModelRegistry, type ChatProvider, type ChatRequest, type ChatStreamEvent } from "@freefall/providers";
import { ScriptedSttProvider } from "./stt.ts";

/** A planner whose backing model can be swapped between tasks. */
export class PlannerSwitch implements ChatProvider {
  readonly provider = "mock";
  readonly model = "mock-planner";
  /** Every request the planner received, for assertions (prompts stay in memory only). */
  readonly requests: ChatRequest[] = [];
  #current: ChatProvider = new MockProvider({ model: "mock-planner", whenExhausted: "empty" });

  /** Route all following planner turns to `provider`. */
  use(provider: ChatProvider): void {
    this.#current = provider;
  }

  stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    this.requests.push(request);
    return this.#current.stream(request, signal);
  }
}

/** Mock model configuration used by the seeded workspace. */
export const MOCK_MODEL_CONFIG: Workspace["modelConfig"] = {
  planner: { provider: "mock", model: "mock-planner", hosting: "cloud" },
  guard: { provider: "mock", model: "mock-guard", hosting: "cloud" },
  voice: { provider: "mock", model: "mock-voice", hosting: "cloud" },
};

/** Options for {@link startLocalGateway}. */
export interface LocalGatewayOptions {
  workspaceId?: string;
  plan?: PlanTier;
  region?: Workspace["region"];
  modelConfig?: Workspace["modelConfig"];
  /** Workspace policy fields (merged over the defaults). */
  policy?: Partial<Omit<Policy, "workspaceId" | "updatedAt">>;
  /** Gateway configuration overrides (e.g. `meteringFlushMs`, `resumeWindowMs`, `port`). */
  config?: Partial<GatewayConfigInput>;
  overrides?: ServiceOverrides;
  /** Active minutes already used this period by the owner seat. */
  usedMinutes?: number;
  /** Users seeded with a seat: id to role. Default one owner, `alice`. */
  users?: Record<string, "owner" | "admin" | "member">;
}

/** A running local gateway and its mock back ends. */
export interface LocalGateway {
  gateway: Gateway;
  url: string;
  wsUrl: string;
  workspaceId: string;
  planner: PlannerSwitch;
  stt: ScriptedSttProvider;
  tts: MockTtsProvider;
  usageStore: InMemoryUsageStore;
  /** A signed session token for a seeded user. */
  token(userId?: string): string;
  /** Call the REST API. */
  http(method: string, path: string, options?: { token?: string; body?: unknown }): Promise<{ status: number; json: unknown; text: string }>;
  stop(): Promise<void>;
}

/** The guard mock agrees with the deterministic rules; the injection mock abstains. */
function deferringGuard(model: string): MockProvider {
  return new MockProvider({
    model,
    script: (request) => ({
      steps: [{ type: "text", text: (request.system ?? "").includes("security classifier") ? "no score" : '{"verdict":"allow","intent_match":true}' }],
    }),
  });
}

/** Start the gateway and seed one workspace. */
export async function startLocalGateway(options: LocalGatewayOptions = {}): Promise<LocalGateway> {
  const secret = `local-${Math.random().toString(36).slice(2)}-secret-0123456789abcdef`;
  const workspaceId = options.workspaceId ?? "ws_local";
  const region = options.region ?? "uk";
  const planner = new PlannerSwitch();
  const stt = new ScriptedSttProvider();
  const tts = new MockTtsProvider({ msPerChar: 2, chunkMs: 40 });
  const registry = new ModelRegistry({
    env: {},
    mockChat: (ref) => (ref.model === "mock-planner" ? planner : deferringGuard(ref.model)),
    mockStt: stt,
    mockTts: tts,
    fetch: async () => {
      throw new Error("network access is disabled in the local gateway");
    },
  });
  const usageStore = new InMemoryUsageStore();
  const config = parseConfig({
    env: "test",
    host: "127.0.0.1",
    port: 0,
    region,
    storage: "memory",
    logLevel: "silent",
    jwtHs256Secret: secret,
    devAuth: false,
    ...options.config,
  });
  const gateway = createGateway(config, { logger: silentLogger, registry, usageStore, ...options.overrides });
  const now = Date.now();
  const store = gateway.services.workspaces;
  await store.putWorkspace({
    id: workspaceId,
    name: "Local workspace",
    plan: options.plan ?? "business",
    region,
    defaultLocale: "auto",
    modelConfig: options.modelConfig ?? MOCK_MODEL_CONFIG,
    createdAt: now,
    updatedAt: now,
  });
  await store.putPolicy(
    Policy.parse({
      workspaceId,
      appBlocklist: ["com.1password.1password", "com.apple.keychainaccess"],
      allowScripts: true,
      allowFrameStreaming: true,
      ...options.policy,
      updatedAt: now,
    }),
  );
  const users = options.users ?? { alice: "owner" };
  for (const [userId, role] of Object.entries(users)) {
    await store.putSeat({ id: `seat_${userId}`, workspaceId, userId, email: `${userId}@example.com`, role, status: "active", createdAt: now });
  }
  const firstUser = Object.keys(users)[0] ?? "alice";
  if (options.usedMinutes !== undefined) {
    await usageStore.addSessionUsage({
      workspaceId,
      seatId: firstUser,
      sessionId: "sess_prior",
      periodStart: billingPeriod(now).start,
      activeMs: options.usedMinutes * 60_000,
      cogsMicroPence: 0,
    });
  }
  const { url, wsUrl } = await gateway.start();
  return {
    gateway,
    url,
    wsUrl,
    workspaceId,
    planner,
    stt,
    tts,
    usageStore,
    token: (userId = firstUser) => signJwt({ sub: userId, wid: workspaceId, role: users[userId] ?? "member", exp: Math.floor(Date.now() / 1000) + 3600 }, secret),
    async http(method, path, opts = {}) {
      const headers: Record<string, string> = {};
      if (opts.token !== undefined) headers["authorization"] = `Bearer ${opts.token}`;
      if (opts.body !== undefined) headers["content-type"] = "application/json";
      const response = await fetch(`${url}${path}`, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
      const text = await response.text();
      let json: unknown;
      try {
        json = text.length > 0 ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      return { status: response.status, json, text };
    },
    stop: () => gateway.stop(),
  };
}
