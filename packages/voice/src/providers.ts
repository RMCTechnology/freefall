/**
 * Build speech adapters from workspace `ModelRef`s and register them with a
 * provider registry (e.g. `ModelRegistry` from `@freefall/providers`).
 *
 * STT provider ids: `openai` (Realtime transcription), `deepgram`, `google`
 * (Gemini Live), `rmc` (RMC speech pipeline).
 * TTS provider ids: `openai`, `google` (Cloud Text-to-Speech), `elevenlabs`,
 * `rmc`.
 *
 * Environment variables (keys are never hard-coded): `OPENAI_API_KEY`,
 * `DEEPGRAM_API_KEY`, `GEMINI_API_KEY`/`GOOGLE_API_KEY` (or
 * `GOOGLE_ACCESS_TOKEN` for Vertex AI), `GOOGLE_TTS_API_KEY`,
 * `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `RMC_STT_URL`, `RMC_TTS_URL`,
 * `RMC_SPEECH_TOKEN`; `ModelRef.apiKeyEnv` overrides the variable name and
 * `ModelRef.endpoint` the URL.
 */
import { isPermittedApiKeyEnv, isPlatformApiKeyEnv, isTrustedModelEndpoint, modelCredentialViolation, PLATFORM_API_KEY_ENV, type ModelRef, type SttProvider, type TtsProvider } from "@freefall/protocol";
import { providerError, VoiceProviderError } from "./errors.ts";
import { DeepgramSttProvider, type DeepgramSttOptions } from "./stt/deepgram.ts";
import { GeminiLiveSttProvider, type GeminiLiveSttOptions } from "./stt/gemini-live.ts";
import { OpenAIRealtimeSttProvider, type OpenAIRealtimeSttOptions } from "./stt/openai-realtime.ts";
import { RmcPipelineSttProvider, type RmcPipelineSttOptions } from "./stt/rmc-pipeline.ts";
import {
  ElevenLabsTtsProvider,
  GoogleTtsProvider,
  OpenAITtsProvider,
  RmcPipelineTtsProvider,
  type ElevenLabsTtsOptions,
  type GoogleTtsOptions,
  type OpenAITtsOptions,
  type RmcPipelineTtsOptions,
} from "./tts/adapters.ts";
import type { FetchLike } from "./tts/http.ts";

/** STT provider ids implemented by this package. */
export const STT_PROVIDER_IDS = ["openai", "deepgram", "google", "rmc"] as const;
/** TTS provider ids implemented by this package. */
export const TTS_PROVIDER_IDS = ["openai", "google", "elevenlabs", "rmc"] as const;

/** Extra construction context (from a registry or the caller). */
export interface SpeechAdapterContext {
  /** Resolved API key; when absent adapters read their environment variables. */
  apiKey?: string | undefined;
  /** Environment to read keys/endpoints from. Default `process.env`. */
  env?: Record<string, string | undefined>;
  /** Injected fetch for HTTP adapters (tests). */
  fetch?: FetchLike | undefined;
  /** Per-provider option overrides. */
  overrides?: {
    openaiStt?: Partial<OpenAIRealtimeSttOptions>;
    deepgram?: Partial<DeepgramSttOptions>;
    gemini?: Partial<GeminiLiveSttOptions>;
    rmcStt?: Partial<RmcPipelineSttOptions>;
    openaiTts?: Partial<OpenAITtsOptions>;
    googleTts?: Partial<GoogleTtsOptions>;
    elevenlabs?: Partial<ElevenLabsTtsOptions>;
    rmcTts?: Partial<RmcPipelineTtsOptions>;
  };
}

/**
 * Credentials for an adapter under the model-credential policy (security
 * review R-01): an `apiKeyEnv` that is not permitted is dropped, and when the
 * endpoint is not trusted the platform vendor key variables are removed from
 * the environment the adapter reads, so they can never be sent to a host an
 * admin chose. Non-key variables (endpoints, voice ids) are kept.
 */
export function speechAuth(ref: ModelRef, ctx: SpeechAdapterContext): { apiKey?: string; apiKeyEnv?: string; env: Record<string, string | undefined> } {
  const base = ctx.env ?? process.env;
  const trusted = isTrustedModelEndpoint(ref.endpoint, base);
  const env: Record<string, string | undefined> = { ...base };
  if (!trusted) for (const name of PLATFORM_API_KEY_ENV) delete env[name];
  const out: { apiKey?: string; apiKeyEnv?: string; env: Record<string, string | undefined> } = { env };
  if (ctx.apiKey) out.apiKey = ctx.apiKey;
  const named = ref.apiKeyEnv;
  if (named && isPermittedApiKeyEnv(named, base) && modelCredentialViolation(ref, base) === undefined) {
    out.apiKeyEnv = named;
    if (!isPlatformApiKeyEnv(named)) env[named] = base[named];
  }
  return out;
}

function auth(ref: ModelRef, ctx: SpeechAdapterContext): { apiKey?: string; apiKeyEnv?: string; env: Record<string, string | undefined> } {
  return speechAuth(ref, ctx);
}

/** Convert an `https://` endpoint to `wss://` (WebSocket adapters accept either). */
function toWs(url: string): string {
  return url.replace(/^http(s?):\/\//, "ws$1://");
}

/** Build a streaming STT provider for `ref`. Throws `VoiceProviderError(bad_request)` for unknown ids. */
export function createSttProvider(ref: ModelRef, ctx: SpeechAdapterContext = {}): SttProvider {
  const a = auth(ref, ctx);
  const o = ctx.overrides ?? {};
  switch (ref.provider) {
    case "openai": {
      const opts: OpenAIRealtimeSttOptions = { ...a, model: ref.model, ...o.openaiStt };
      if (ref.endpoint) opts.url = toWs(ref.endpoint);
      return new OpenAIRealtimeSttProvider(opts);
    }
    case "deepgram": {
      const opts: DeepgramSttOptions = { ...a, model: ref.model, ...o.deepgram };
      if (ref.endpoint) opts.baseUrl = toWs(ref.endpoint);
      return new DeepgramSttProvider(opts);
    }
    case "google":
    case "gemini": {
      const opts: GeminiLiveSttOptions = { ...a, model: ref.model, ...o.gemini };
      if (ref.endpoint) opts.url = toWs(ref.endpoint);
      return new GeminiLiveSttProvider(opts);
    }
    case "rmc": {
      const opts: RmcPipelineSttOptions = { ...a, model: ref.model, ...o.rmcStt };
      if (ref.endpoint) opts.endpoint = toWs(ref.endpoint);
      return new RmcPipelineSttProvider(opts);
    }
    default:
      throw new VoiceProviderError(providerError(ref.provider, "bad_request", `unknown speech-to-text provider "${ref.provider}"`, false));
  }
}

/** Build a streaming TTS provider for `ref`. Throws `VoiceProviderError(bad_request)` for unknown ids. */
export function createTtsProvider(ref: ModelRef, ctx: SpeechAdapterContext = {}): TtsProvider {
  const a = auth(ref, ctx);
  const o = ctx.overrides ?? {};
  const fetchOpt = ctx.fetch ? { fetch: ctx.fetch } : {};
  switch (ref.provider) {
    case "openai": {
      const opts: OpenAITtsOptions = { ...a, ...fetchOpt, model: ref.model, ...o.openaiTts };
      if (ref.endpoint) opts.baseUrl = ref.endpoint;
      return new OpenAITtsProvider(opts);
    }
    case "google": {
      const opts: GoogleTtsOptions = { ...a, ...fetchOpt, ...o.googleTts };
      if (ref.endpoint) opts.baseUrl = ref.endpoint;
      return new GoogleTtsProvider(opts);
    }
    case "elevenlabs": {
      const opts: ElevenLabsTtsOptions = { ...a, ...fetchOpt, model: ref.model, ...o.elevenlabs };
      if (ref.endpoint) opts.baseUrl = ref.endpoint;
      return new ElevenLabsTtsProvider(opts);
    }
    case "rmc": {
      const opts: RmcPipelineTtsOptions = { ...a, model: ref.model, ...o.rmcTts };
      if (ref.endpoint) opts.endpoint = toWs(ref.endpoint);
      return new RmcPipelineTtsProvider(opts);
    }
    default:
      throw new VoiceProviderError(providerError(ref.provider, "bad_request", `unknown text-to-speech provider "${ref.provider}"`, false));
  }
}

/** Registry shape accepted by {@link registerVoiceProviders} (matches `ModelRegistry` from @freefall/providers). */
export interface SpeechProviderRegistrar {
  registerStt(id: string, factory: (ref: ModelRef, context: { apiKey: string | undefined }) => SttProvider): unknown;
  registerTts(id: string, factory: (ref: ModelRef, context: { apiKey: string | undefined }) => TtsProvider): unknown;
}

/**
 * Register every speech adapter of this package with a registry, so
 * `registry.stt(modelConfig.voice)` / `registry.tts(...)` resolve them.
 */
export function registerVoiceProviders<R extends SpeechProviderRegistrar>(registry: R, base: Omit<SpeechAdapterContext, "apiKey"> = {}): R {
  for (const id of STT_PROVIDER_IDS) registry.registerStt(id, (ref, c) => createSttProvider(ref, { ...base, apiKey: c.apiKey }));
  registry.registerStt("gemini", (ref, c) => createSttProvider(ref, { ...base, apiKey: c.apiKey }));
  for (const id of TTS_PROVIDER_IDS) registry.registerTts(id, (ref, c) => createTtsProvider(ref, { ...base, apiKey: c.apiKey }));
  return registry;
}
