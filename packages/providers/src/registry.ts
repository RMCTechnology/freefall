/**
 * Provider registry: builds providers from `ModelRef`s (FR-18).
 *
 * Implements the `ProviderRegistry` port from `@freefall/protocol` and adds
 * the rich `chat()` accessor. API keys come from injected config or the
 * environment (`ModelRef.apiKeyEnv`, else the provider's default variable);
 * they are never logged or stored elsewhere.
 */
import { permittedKeyEnvNames, type LlmProvider, type ModelRef, type ProviderRegistry, type SttProvider, type TtsProvider } from "@freefall/protocol";
import { AnthropicProvider, type AnthropicOptions } from "./adapters/anthropic.ts";
import { GeminiProvider } from "./adapters/gemini.ts";
import { MISTRAL_DEFAULT_BASE_URL, OpenAICompatibleProvider } from "./adapters/openai-compatible.ts";
import { OpenAIProvider } from "./adapters/openai.ts";
import { toLlmProvider } from "./bridge.ts";
import { ProviderConfigError } from "./errors.ts";
import type { FetchLike } from "./http-stream.ts";
import { MockProvider, MockSttProvider, MockTtsProvider } from "./mock.ts";
import type { ChatProvider, StreamTimeouts } from "./types.ts";

/** Everything a factory needs to build a provider for one `ModelRef`. */
export interface ProviderFactoryContext {
  /** Resolved API key (may be undefined for keyless on-prem endpoints). */
  apiKey: string | undefined;
  fetch: FetchLike | undefined;
  timeouts: Partial<StreamTimeouts> | undefined;
}

/** Builds a chat provider for a model reference. */
export type ChatProviderFactory = (ref: ModelRef, context: ProviderFactoryContext) => ChatProvider;
/** Builds a speech-to-text provider for a model reference. */
export type SttProviderFactory = (ref: ModelRef, context: ProviderFactoryContext) => SttProvider;
/** Builds a text-to-speech provider for a model reference. */
export type TtsProviderFactory = (ref: ModelRef, context: ProviderFactoryContext) => TtsProvider;

/** Default API-key environment variables per provider id. The first one set wins. */
export const DEFAULT_API_KEY_ENV: Readonly<Record<string, readonly string[]>> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  "openai-responses": ["OPENAI_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  "openai-compatible": ["OPENAI_COMPATIBLE_API_KEY"],
};

/** Provider ids that need no key at all. */
const KEYLESS = new Set(["mock", "openai-compatible"]);

/** Options for `ModelRegistry`. */
export interface ModelRegistryOptions {
  /** Environment to read keys from. Default `process.env`. */
  env?: Record<string, string | undefined>;
  /** Injected keys by environment-variable name; take precedence over `env`. */
  apiKeys?: Record<string, string>;
  /** Injected fetch for all HTTP adapters (tests). */
  fetch?: FetchLike;
  /** Default timeouts for every adapter. */
  timeouts?: Partial<StreamTimeouts>;
  /** Effort and thinking settings for every Anthropic chat model built by this registry. */
  anthropic?: Pick<AnthropicOptions, "effort" | "thinking">;
  /** Factory for the `mock` chat provider; default builds an unscripted `MockProvider`. */
  mockChat?: (ref: ModelRef) => ChatProvider;
  /** Instances returned for the `mock` STT/TTS providers. */
  mockStt?: SttProvider;
  mockTts?: TtsProvider;
}

/** The built-in chat factories. */
function builtInChatFactories(options: ModelRegistryOptions): Map<string, ChatProviderFactory> {
  const common = (ref: ModelRef, ctx: ProviderFactoryContext) => {
    const base: { model: string; apiKey?: string; fetch?: FetchLike; timeouts?: Partial<StreamTimeouts>; baseUrl?: string } = { model: ref.model };
    if (ctx.apiKey) base.apiKey = ctx.apiKey;
    if (ctx.fetch) base.fetch = ctx.fetch;
    if (ctx.timeouts) base.timeouts = ctx.timeouts;
    if (ref.endpoint) base.baseUrl = ref.endpoint;
    return base;
  };
  const compatible: ChatProviderFactory = (ref, ctx) => {
    if (!ref.endpoint) throw new ProviderConfigError(`provider "${ref.provider}" requires an endpoint`, ref.provider);
    return new OpenAICompatibleProvider({ ...common(ref, ctx), baseUrl: ref.endpoint, providerId: ref.provider });
  };
  return new Map<string, ChatProviderFactory>([
    ["anthropic", (ref, ctx) => new AnthropicProvider({ ...common(ref, ctx), ...(options.anthropic ?? {}), providerId: ref.provider })],
    ["openai", (ref, ctx) => new OpenAIProvider({ ...common(ref, ctx), api: "chat", providerId: ref.provider })],
    ["openai-responses", (ref, ctx) => new OpenAIProvider({ ...common(ref, ctx), api: "responses", providerId: ref.provider })],
    [
      "google",
      (ref, ctx) =>
        new GeminiProvider({
          ...common(ref, ctx),
          providerId: ref.provider,
          // Vertex AI regional endpoints authenticate with an OAuth bearer token.
          auth: ref.endpoint?.includes("aiplatform.googleapis.com") ? "bearer" : "api_key",
        }),
    ],
    [
      "mistral",
      (ref, ctx) =>
        new OpenAICompatibleProvider({ ...common(ref, ctx), baseUrl: ref.endpoint ?? MISTRAL_DEFAULT_BASE_URL, providerId: ref.provider, requireKey: true }),
    ],
    ["openai-compatible", compatible],
    ["vllm", compatible],
    ["mock", (ref) => options.mockChat?.(ref) ?? new MockProvider({ model: ref.model })],
  ]);
}

/** Registry of provider factories; implements the protocol `ProviderRegistry` port. */
export class ModelRegistry implements ProviderRegistry {
  readonly #options: ModelRegistryOptions;
  readonly #chat: Map<string, ChatProviderFactory>;
  readonly #stt = new Map<string, SttProviderFactory>();
  readonly #tts = new Map<string, TtsProviderFactory>();

  constructor(options: ModelRegistryOptions = {}) {
    this.#options = options;
    this.#chat = builtInChatFactories(options);
    const mockStt = options.mockStt ?? new MockSttProvider();
    const mockTts = options.mockTts ?? new MockTtsProvider();
    this.#stt.set("mock", () => mockStt);
    this.#tts.set("mock", () => mockTts);
  }

  /** Register (or replace) a chat provider factory. */
  registerChat(id: string, factory: ChatProviderFactory): this {
    this.#chat.set(id, factory);
    return this;
  }

  /** Register (or replace) a speech-to-text factory (e.g. RMC's speech pipeline). */
  registerStt(id: string, factory: SttProviderFactory): this {
    this.#stt.set(id, factory);
    return this;
  }

  /** Register (or replace) a text-to-speech factory. */
  registerTts(id: string, factory: TtsProviderFactory): this {
    this.#tts.set(id, factory);
    return this;
  }

  /** Registered chat provider ids. */
  chatProviderIds(): string[] {
    return [...this.#chat.keys()];
  }

  /** True if a chat factory exists for this id. */
  hasChat(id: string): boolean {
    return this.#chat.has(id);
  }

  /**
   * Resolve the API key for a model reference (injected config first, then
   * env). The credential policy from `@freefall/protocol` applies: an
   * `apiKeyEnv` that is not permitted yields no key, and the platform's
   * vendor keys are never handed to an adapter whose endpoint is not trusted.
   */
  apiKeyFor(ref: Pick<ModelRef, "provider" | "apiKeyEnv"> & { endpoint?: string | undefined }): string | undefined {
    const env = this.#options.env ?? process.env;
    const names = permittedKeyEnvNames(ref, DEFAULT_API_KEY_ENV[ref.provider] ?? [], { env });
    for (const name of names) {
      const value = this.#options.apiKeys?.[name] ?? env[name];
      if (value) return value;
    }
    return undefined;
  }

  /** Whether the server has what it needs to call this provider (key or keyless). */
  isConfigured(providerId: string): boolean {
    if (KEYLESS.has(providerId) || providerId === "vllm") return true;
    return this.apiKeyFor({ provider: providerId }) !== undefined;
  }

  /**
   * Build the chat provider for a model reference. Adapters are stateless and
   * cheap, so a fresh one is built per call (picking up rotated keys).
   * Throws `ProviderConfigError` for unknown providers or missing endpoints.
   */
  chat(ref: ModelRef): ChatProvider {
    const factory = this.#chat.get(ref.provider);
    if (!factory) throw new ProviderConfigError(`unknown chat provider "${ref.provider}"`, ref.provider);
    return factory(ref, this.#context(ref));
  }

  /** `ProviderRegistry.llm`: the chat provider narrowed to the `LlmProvider` port. */
  llm(ref: ModelRef): LlmProvider {
    return toLlmProvider(this.chat(ref));
  }

  /** `ProviderRegistry.stt`. Throws `ProviderConfigError` for unregistered providers. */
  stt(ref: ModelRef): SttProvider {
    const factory = this.#stt.get(ref.provider);
    if (!factory) throw new ProviderConfigError(`unknown speech-to-text provider "${ref.provider}"`, ref.provider);
    return factory(ref, this.#context(ref));
  }

  /** `ProviderRegistry.tts`. Throws `ProviderConfigError` for unregistered providers. */
  tts(ref: ModelRef): TtsProvider {
    const factory = this.#tts.get(ref.provider);
    if (!factory) throw new ProviderConfigError(`unknown text-to-speech provider "${ref.provider}"`, ref.provider);
    return factory(ref, this.#context(ref));
  }

  #context(ref: ModelRef): ProviderFactoryContext {
    return { apiKey: this.apiKeyFor(ref), fetch: this.#options.fetch, timeouts: this.#options.timeouts };
  }
}
