import { describe, expect, it } from "vitest";
import type { ModelRef, Workspace } from "@freefall/protocol";
import { fixtureWorkspace } from "@freefall/protocol/fixtures";
import {
  collectStream,
  CostMeter,
  endpointKey,
  HealthTracker,
  MockProvider,
  ModelRegistry,
  ModelRouter,
  ResidencyViolationError,
  type ChatStreamEvent,
  type MockTurn,
} from "../src/index.ts";
import { drain, fakeFetch, refusingFetch, sseResponse } from "./helpers.ts";

const user = [{ role: "user" as const, content: "open mail" }];

const primaryRef: ModelRef = { provider: "mock", model: "primary", hosting: "cloud" };
const backupRef: ModelRef = { provider: "mock", model: "backup", hosting: "cloud" };
const thirdRef: ModelRef = { provider: "mock", model: "third", hosting: "cloud" };

function workspace(planner: ModelRef, overrides: Partial<Workspace> = {}): Workspace {
  const ws = fixtureWorkspace();
  return { ...ws, ...overrides, modelConfig: { ...ws.modelConfig, planner } };
}

/** Registry whose mock models are scripted by name. */
function scriptedRegistry(scripts: Record<string, MockTurn[]>): { registry: ModelRegistry; mocks: Record<string, MockProvider> } {
  const mocks: Record<string, MockProvider> = {};
  for (const [model, turns] of Object.entries(scripts)) mocks[model] = new MockProvider({ model, script: turns });
  const registry = new ModelRegistry({
    env: {},
    mockChat: (ref) => mocks[ref.model] ?? new MockProvider({ model: ref.model }),
  });
  return { registry, mocks };
}

const ok = (text: string): MockTurn => ({ steps: [{ type: "text", text }] });

describe("ModelRouter fallback", () => {
  it("falls back to the next candidate when the primary fails before any output", async () => {
    const { registry, mocks } = scriptedRegistry({ primary: [{ steps: [{ type: "error", code: "unavailable", status: 503 }] }], backup: [ok("from backup")] });
    const costs = new CostMeter();
    const router = new ModelRouter({ registry, fallbacks: { planner: [backupRef] }, costs });
    const result = await collectStream(router.planner(workspace(primaryRef), { sessionId: "s1" }).stream({ messages: user }));
    expect(result.text).toBe("from backup");
    expect(result).toMatchObject({ provider: "mock", model: "backup", stopReason: "end" });
    expect(result.metrics?.attempts).toBe(2);
    expect(mocks.primary!.calls).toBe(1);
    expect(mocks.backup!.calls).toBe(1);
    // Both attempts are metered (providers may bill failed attempts).
    expect(costs.totals("ws_demo").calls).toBe(2);
  });

  it("never re-sends a request after output has been streamed", async () => {
    const { registry, mocks } = scriptedRegistry({
      primary: [{ steps: [{ type: "text", text: "Opening" }, { type: "error", code: "unavailable", kind: "stream" }] }],
      backup: [ok("should not happen")],
    });
    const router = new ModelRouter({ registry, fallbacks: { planner: [backupRef] } });
    const events = await drain(router.planner(workspace(primaryRef)).stream({ messages: user }));
    expect(events.map((e) => e.type)).toEqual(["text.delta", "error"]);
    expect(mocks.backup!.calls).toBe(0);
  });

  it("does not fall back on bad requests (the request itself is wrong)", async () => {
    const { registry, mocks } = scriptedRegistry({ primary: [{ steps: [{ type: "error", code: "bad_request", status: 400, retryable: false }] }], backup: [ok("x")] });
    const router = new ModelRouter({ registry, fallbacks: { planner: [backupRef] } });
    const result = await collectStream(router.planner(workspace(primaryRef)).stream({ messages: user }));
    expect(result.error).toMatchObject({ code: "bad_request" });
    expect(mocks.backup!.calls).toBe(0);
  });

  it("falls back past auth and config failures (misconfigured endpoint)", async () => {
    const { registry, mocks } = scriptedRegistry({ backup: [ok("ok")] });
    const anthropic: ModelRef = { provider: "anthropic", model: "a", hosting: "cloud" }; // no key in env
    const router = new ModelRouter({ registry, fallbacks: { planner: [{ provider: "no-such-provider", model: "x", hosting: "cloud" }, backupRef] } });
    const result = await collectStream(router.planner(workspace(anthropic, { plan: "pro" })).stream({ messages: user }));
    expect(result.text).toBe("ok");
    expect(mocks.backup!.calls).toBe(1);
  });

  it("returns the last error when every candidate fails", async () => {
    const { registry } = scriptedRegistry({
      primary: [{ steps: [{ type: "error", code: "unavailable" }] }],
      backup: [{ steps: [{ type: "error", code: "rate_limited", status: 429 }] }],
    });
    const router = new ModelRouter({ registry, fallbacks: { planner: [backupRef] } });
    const result = await collectStream(router.planner(workspace(primaryRef)).stream({ messages: user }));
    expect(result.error).toMatchObject({ code: "rate_limited", provider: "mock" });
    expect(result.metrics?.attempts).toBe(2);
  });

  it("deduplicates candidates and applies injection/vision defaults", () => {
    const { registry } = scriptedRegistry({});
    const router = new ModelRouter({ registry, fallbacks: { planner: [primaryRef, backupRef], vision: [thirdRef] } });
    const ws = workspace(primaryRef);
    expect(router.chain(ws, "planner").candidates.map((r) => r.model)).toEqual(["primary", "backup"]);
    expect(router.chain(ws, "vision").candidates.map((r) => r.model)).toEqual(["primary", "third"]);
    expect(router.chain(ws, "injection").candidates[0]).toEqual(ws.modelConfig.guard);
  });
});

describe("ModelRouter retries", () => {
  it("retries connection errors with jittered backoff, then succeeds", async () => {
    let calls = 0;
    const success = `data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`;
    const refused = refusingFetch();
    const fetch = fakeFetch(async (request, index) => {
      calls++;
      if (index < 2) return refused(request.url, {}); // two refused connections
      return sseResponse(success);
    });
    const registry = new ModelRegistry({ env: {}, fetch });
    const delays: number[] = [];
    const router = new ModelRouter({ registry, retry: { baseDelayMs: 4, maxDelayMs: 50 }, random: () => { delays.push(1); return 0.5; } });
    const ref: ModelRef = { provider: "vllm", model: "qwen", hosting: "on_prem", endpoint: "http://10.0.0.5:8000/v1" };
    const started = performance.now();
    const result = await collectStream(router.planner(workspace(ref)).stream({ messages: user }));
    expect(result.text).toBe("hi");
    expect(calls).toBe(3);
    expect(result.metrics?.attempts).toBe(3);
    expect(delays).toHaveLength(2);
    // Equal jitter: 4*0.75 + 8*0.75 = 9 ms minimum.
    expect(performance.now() - started).toBeGreaterThanOrEqual(8);
    expect(router._backoff(10)).toBeLessThanOrEqual(50);
  });

  it("does not retry HTTP errors on the same endpoint (it falls back instead)", async () => {
    const { registry, mocks } = scriptedRegistry({ primary: [{ steps: [{ type: "error", code: "internal", status: 500, retryable: true }] }], backup: [ok("b")] });
    const router = new ModelRouter({ registry, fallbacks: { planner: [backupRef] }, retry: { baseDelayMs: 1 } });
    await collectStream(router.planner(workspace(primaryRef)).stream({ messages: user }));
    expect(mocks.primary!.calls).toBe(1);
    expect(mocks.backup!.calls).toBe(1);
  });

  it("gives up after maxRetries and moves on", async () => {
    const { registry, mocks } = scriptedRegistry({
      primary: [{ steps: [{ type: "error", code: "unavailable", kind: "connection" }] }],
      backup: [ok("b")],
    });
    // Repeat the primary's failure for every attempt.
    mocks.primary = new MockProvider({ model: "primary", whenExhausted: "repeat", script: [{ steps: [{ type: "error", code: "unavailable", kind: "connection" }] }] });
    const router = new ModelRouter({ registry, fallbacks: { planner: [backupRef] }, retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 2 } });
    const result = await collectStream(router.planner(workspace(primaryRef)).stream({ messages: user }));
    expect(result.text).toBe("b");
    expect(mocks.primary.calls).toBe(3);
    expect(result.metrics?.attempts).toBe(4);
  });

  it("cancels during backoff without further attempts", async () => {
    const primary = new MockProvider({ model: "primary", whenExhausted: "repeat", script: [{ steps: [{ type: "error", code: "unavailable", kind: "connection" }] }] });
    const registry = new ModelRegistry({ env: {}, mockChat: () => primary });
    const router = new ModelRouter({ registry, retry: { baseDelayMs: 10_000, maxDelayMs: 10_000 } });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 15);
    const started = performance.now();
    const result = await collectStream(router.planner(workspace(primaryRef)).stream({ messages: user, signal: controller.signal }));
    expect(performance.now() - started).toBeLessThan(100);
    expect(result.stopReason).toBe("cancelled");
    expect(primary.calls).toBe(1);
  });

  it("propagates cancellation through a routed stream immediately", async () => {
    const { registry } = scriptedRegistry({ primary: [{ steps: [{ type: "text", text: "a" }, { type: "hang" }] }] });
    const router = new ModelRouter({ registry });
    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];
    let abortedAt = 0;
    for await (const event of router.planner(workspace(primaryRef)).stream({ messages: user, signal: controller.signal })) {
      events.push(event);
      if (event.type === "text.delta") {
        setTimeout(() => {
          abortedAt = performance.now();
          controller.abort();
        }, 5);
      }
    }
    expect(performance.now() - abortedAt).toBeLessThan(50);
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "cancelled" });
  });
});

describe("ModelRouter health", () => {
  it("moves endpoints with an open circuit to the end of the chain and recovers after cooldown", async () => {
    let now = 0;
    const health = new HealthTracker({ failureThreshold: 2, cooldownMs: 1000, now: () => now });
    const { registry, mocks } = scriptedRegistry({ primary: [], backup: [] });
    mocks.primary = new MockProvider({ model: "primary", whenExhausted: "repeat", script: [{ steps: [{ type: "error", code: "unavailable", status: 503 }] }] });
    mocks.backup = new MockProvider({ model: "backup", whenExhausted: "repeat", script: [ok("b")] });
    const router = new ModelRouter({ registry, health, fallbacks: { planner: [backupRef] } });
    const ws = workspace(primaryRef);

    await collectStream(router.planner(ws).stream({ messages: user }));
    await collectStream(router.planner(ws).stream({ messages: user }));
    expect(health.get(endpointKey(primaryRef)).state).toBe("open");
    expect(router.chain(ws, "planner").candidates.map((r) => r.model)).toEqual(["backup", "primary"]);

    await collectStream(router.planner(ws).stream({ messages: user }));
    expect(mocks.primary.calls).toBe(2); // skipped while open (backup served first)

    now = 1500; // cooldown elapsed -> half-open trial
    expect(router.chain(ws, "planner").candidates[0]?.model).toBe("primary");
    expect(health.get(endpointKey(backupRef))).toMatchObject({ state: "closed", totalSuccesses: 3 });
  });

  it("ignores cancellations and bad requests for health", () => {
    const health = new HealthTracker({ failureThreshold: 1 });
    health.recordFailure("k", { provider: "p", kind: "cancelled", code: "cancelled", message: "", retryable: false });
    health.recordFailure("k", { provider: "p", kind: "http", code: "bad_request", message: "", retryable: false });
    expect(health.isAvailable("k")).toBe(true);
    health.recordFailure("k", { provider: "p", kind: "http", code: "unavailable", message: "", retryable: true });
    expect(health.isAvailable("k")).toBe(false);
    health.recordSuccess("k", 200);
    expect(health.get("k")).toMatchObject({ state: "closed", ttftEwmaMs: 200 });
  });
});

describe("ModelRouter residency", () => {
  const anthropic: ModelRef = { provider: "anthropic", model: "a", hosting: "cloud" };
  const euHosted: ModelRef = { provider: "openai-compatible", model: "mistral-small", hosting: "eu_hosted", region: "eu", endpoint: "https://llm.eu.example.com/v1" };

  it("never routes a UK business workspace to a non-residency endpoint", async () => {
    let anthropicCalls = 0;
    const fetch = fakeFetch((request) => {
      if (request.url.includes("anthropic")) anthropicCalls++;
      return sseResponse(`data: {"choices":[{"index":0,"delta":{"content":"eu"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`);
    });
    const registry = new ModelRegistry({ env: { ANTHROPIC_API_KEY: "k" }, fetch });
    const router = new ModelRouter({ registry, fallbacks: { planner: [euHosted] } });
    const ws = workspace(anthropic); // fixture: plan business, region uk
    const chain = router.chain(ws, "planner");
    expect(chain.residencyRequired).toBe(true);
    expect(chain.candidates).toEqual([euHosted]);
    expect(chain.excluded[0]?.reason).toContain("api.anthropic.com");
    const result = await collectStream(router.planner(ws).stream({ messages: user }));
    expect(result.text).toBe("eu");
    expect(anthropicCalls).toBe(0);
    expect(fetch.requests.every((r) => r.url.startsWith("https://llm.eu.example.com/"))).toBe(true);
  });

  it("throws when no candidate satisfies residency", () => {
    const { registry } = scriptedRegistry({});
    const router = new ModelRouter({ registry, fallbacks: { planner: [{ provider: "openai", model: "o", hosting: "cloud" }] } });
    expect(() => router.planner(workspace(anthropic, { region: "eu", plan: "enterprise" }))).toThrow(ResidencyViolationError);
  });

  it("allows global endpoints when residency is not required", () => {
    const { registry } = scriptedRegistry({});
    const router = new ModelRouter({ registry });
    expect(router.chain(workspace(anthropic, { plan: "pro" }), "planner").candidates).toEqual([anthropic]);
    expect(router.chain(workspace(anthropic, { region: "us" }), "planner").candidates).toEqual([anthropic]);
  });

  it("filters residency-violating fallbacks for the guard as well", () => {
    const { registry } = scriptedRegistry({});
    const router = new ModelRouter({ registry, fallbacks: { guard: [anthropic, euHosted] } });
    const chain = router.chain(fixtureWorkspace(), "guard");
    expect(chain.candidates.map((r) => r.model)).toEqual(["guard-small", "mistral-small"]);
    expect(chain.excluded).toHaveLength(1);
  });
});

describe("ModelRouter integration", () => {
  it("exposes the LlmProvider port and applies per-component timeouts", async () => {
    const mock = new MockProvider({ model: "primary", script: [ok("hi")] });
    const registry = new ModelRegistry({ env: {}, mockChat: () => mock });
    const router = new ModelRouter({ registry, timeouts: { guard: { firstTokenMs: 123 } } });
    const llm = router.llm(workspace(primaryRef), "planner");
    expect(llm.model).toBe("primary");
    const events = await drain(llm.stream({ messages: user }));
    expect(events.map((e) => e.type)).toEqual(["text.delta", "done"]);

    const guardMock = new MockProvider({ script: [ok("allow")] });
    const guardRegistry = new ModelRegistry({ env: {}, mockChat: () => guardMock });
    const guardRouter = new ModelRouter({ registry: guardRegistry, timeouts: { guard: { firstTokenMs: 123 } } });
    const ws = workspace(primaryRef);
    ws.modelConfig.guard = { provider: "mock", model: "g", hosting: "cloud" };
    await collectStream(guardRouter.guard(ws).stream({ messages: user }));
    expect(guardMock.requests[0]?.timeouts).toMatchObject({ firstTokenMs: 123, connectMs: 1500 });
  });
});

describe("ModelRouter robustness", () => {
  it("treats a throwing third-party provider as a failure and falls back", async () => {
    const throwing = {
      provider: "custom",
      model: "boom",
      // eslint-disable-next-line require-yield
      async *stream(): AsyncGenerator<ChatStreamEvent> {
        throw new Error("socket exploded");
      },
    };
    const backup = new MockProvider({ model: "backup", script: [ok("fine")] });
    const registry = new ModelRegistry({ env: {}, mockChat: () => backup });
    registry.registerChat("custom", () => throwing);
    const router = new ModelRouter({ registry, fallbacks: { planner: [backupRef] } });
    const result = await collectStream(router.planner(workspace({ provider: "custom", model: "boom", hosting: "cloud" }, { plan: "pro" })).stream({ messages: user }));
    expect(result.text).toBe("fine");
    expect(router.health.get(endpointKey({ provider: "custom", model: "boom" })).lastError?.message).toContain("socket exploded");
  });
});
