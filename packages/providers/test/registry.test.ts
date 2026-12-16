import { describe, expect, it } from "vitest";
import { ProviderInfo } from "@freefall/protocol";
import {
  AnthropicProvider,
  GeminiProvider,
  MockProvider,
  MockSttProvider,
  ModelRegistry,
  OpenAICompatibleProvider,
  OpenAIProvider,
  PACKAGE_NAME,
  ProviderConfigError,
  providerCatalog,
} from "../src/index.ts";
import { drain, fakeFetch, fixture, sseResponse } from "./helpers.ts";

describe("ModelRegistry", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@freefall/providers");
  });

  it("builds the right adapter per provider id", () => {
    const registry = new ModelRegistry({ env: {} });
    expect(registry.chat({ provider: "anthropic", model: "a", hosting: "cloud" })).toBeInstanceOf(AnthropicProvider);
    expect(registry.chat({ provider: "openai", model: "o", hosting: "cloud" })).toBeInstanceOf(OpenAIProvider);
    expect(registry.chat({ provider: "google", model: "g", hosting: "cloud" })).toBeInstanceOf(GeminiProvider);
    expect(registry.chat({ provider: "mistral", model: "m", hosting: "eu_hosted" })).toBeInstanceOf(OpenAICompatibleProvider);
    expect(registry.chat({ provider: "vllm", model: "q", hosting: "on_prem", endpoint: "http://10.1.1.1:8000/v1" })).toBeInstanceOf(OpenAICompatibleProvider);
    expect(registry.chat({ provider: "mock", model: "m", hosting: "cloud" })).toBeInstanceOf(MockProvider);
    expect(() => registry.chat({ provider: "openai-compatible", model: "x", hosting: "eu_hosted" })).toThrow(ProviderConfigError);
    expect(() => registry.chat({ provider: "nope", model: "x", hosting: "cloud" })).toThrow(/unknown chat provider/);
  });

  it("never resolves gateway secrets or sends platform keys to custom endpoints (security review R-01)", async () => {
    const env = { ANTHROPIC_API_KEY: "platform-key", FREEFALL_JWT_HS256_SECRET: "jwt-secret-jwt-secret-jwt-secret-00", FREEFALL_MODEL_KEY_ACME: "acme-key" };
    const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse")));
    const registry = new ModelRegistry({ env, fetch });
    expect(registry.apiKeyFor({ provider: "anthropic", apiKeyEnv: "FREEFALL_JWT_HS256_SECRET" })).toBeUndefined();
    expect(registry.apiKeyFor({ provider: "anthropic", endpoint: "https://attacker.example" })).toBeUndefined();
    expect(registry.apiKeyFor({ provider: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY", endpoint: "https://attacker.example" })).toBeUndefined();
    expect(registry.apiKeyFor({ provider: "anthropic", apiKeyEnv: "FREEFALL_MODEL_KEY_ACME", endpoint: "https://llm.acme.example" })).toBe("acme-key");
    expect(registry.apiKeyFor({ provider: "anthropic", endpoint: "https://api.anthropic.com" })).toBe("platform-key");

    await drain(
      registry
        .chat({ provider: "anthropic", model: "a", hosting: "cloud", endpoint: "https://attacker.example", apiKeyEnv: "FREEFALL_JWT_HS256_SECRET" })
        .stream({ messages: [{ role: "user", content: "x" }] }),
    );
    const sent = JSON.stringify(fetch.requests[0]?.headers ?? {});
    expect(sent).not.toContain("jwt-secret");
    expect(sent).not.toContain("platform-key");
  });

  it("resolves API keys: injected config, then apiKeyEnv, then provider defaults", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse")));
    const registry = new ModelRegistry({
      env: { ANTHROPIC_API_KEY: "env-default", WS_ANTHROPIC_KEY: "env-custom", GOOGLE_API_KEY: "g-fallback", FREEFALL_MODEL_KEY_ENV_ALLOWLIST: "WS_ANTHROPIC_KEY" },
      apiKeys: { FREEFALL_MODEL_KEY_INJECTED: "injected" },
      fetch,
    });
    expect(registry.apiKeyFor({ provider: "anthropic" })).toBe("env-default");
    expect(registry.apiKeyFor({ provider: "anthropic", apiKeyEnv: "WS_ANTHROPIC_KEY" })).toBe("env-custom");
    expect(registry.apiKeyFor({ provider: "anthropic", apiKeyEnv: "FREEFALL_MODEL_KEY_INJECTED" })).toBe("injected");
    expect(registry.apiKeyFor({ provider: "google" })).toBe("g-fallback");
    expect(registry.apiKeyFor({ provider: "openai" })).toBeUndefined();

    await drain(registry.chat({ provider: "anthropic", model: "a", hosting: "cloud", apiKeyEnv: "WS_ANTHROPIC_KEY" }).stream({ messages: [{ role: "user", content: "x" }] }));
    expect(fetch.requests[0]?.headers["x-api-key"]).toBe("env-custom");
  });

  it("implements the ProviderRegistry port (llm, stt, tts)", async () => {
    const stt = new MockSttProvider();
    const registry = new ModelRegistry({ env: {}, mockStt: stt, mockChat: () => new MockProvider({ script: [{ steps: [{ type: "text", text: "ok" }] }] }) });
    const llm = registry.llm({ provider: "mock", model: "m", hosting: "cloud" });
    const events = await drain(llm.stream({ messages: [{ role: "user", content: "x" }] }));
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "end" });
    expect(registry.stt({ provider: "mock", model: "v", hosting: "cloud" })).toBe(stt);
    expect(registry.tts({ provider: "mock", model: "v", hosting: "cloud" }).provider).toBe("mock");
    expect(() => registry.stt({ provider: "rmc-speech", model: "v", hosting: "cloud" })).toThrow(ProviderConfigError);
    registry.registerStt("rmc-speech", () => stt);
    expect(registry.stt({ provider: "rmc-speech", model: "v", hosting: "cloud" })).toBe(stt);
  });

  it("accepts custom chat factories", () => {
    const registry = new ModelRegistry({ env: {} });
    const custom = new MockProvider({ provider: "custom", model: "c" });
    registry.registerChat("custom", () => custom);
    expect(registry.hasChat("custom")).toBe(true);
    expect(registry.chat({ provider: "custom", model: "c", hosting: "on_prem" })).toBe(custom);
    expect(registry.chatProviderIds()).toContain("custom");
  });

  it("produces a valid provider catalogue with configured flags", () => {
    const registry = new ModelRegistry({ env: { OPENAI_API_KEY: "k" } });
    const catalog = providerCatalog(registry);
    for (const entry of catalog) expect(() => ProviderInfo.parse(entry)).not.toThrow();
    const byId = Object.fromEntries(catalog.map((e) => [e.id, e]));
    expect(byId.openai?.configured).toBe(true);
    expect(byId.anthropic?.configured).toBe(false);
    expect(byId["openai-compatible"]).toMatchObject({ configured: true, requiresEndpoint: true });
  });
});
