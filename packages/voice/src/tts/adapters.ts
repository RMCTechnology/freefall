/**
 * Streaming TTS adapters. Each yields PCM16LE 24 kHz mono chunks (aligned to
 * whole samples) and stops promptly when the abort signal fires.
 *
 * - {@link OpenAITtsProvider}: `POST /v1/audio/speech` with `response_format: "pcm"` (24 kHz, streamed).
 * - {@link GoogleTtsProvider}: Cloud Text-to-Speech `text:synthesize` (LINEAR16 at 24 kHz; per sentence chunk).
 * - {@link ElevenLabsTtsProvider}: ElevenLabs-compatible `/v1/text-to-speech/{voice}/stream?output_format=pcm_24000`.
 * - {@link RmcPipelineTtsProvider}: RMC's internal speech pipeline over WebSocket.
 */
import type { Lang, ProviderError, TtsProvider } from "@freefall/protocol";
import WebSocket from "ws";
import { fromBase64, parseWav, Pcm16Aligner, SPEAKER_SAMPLE_RATE, wavToPcm16Mono } from "../audio/pcm.ts";
import { providerError, requireApiKey, resolveApiKey, VoiceProviderError, errorCodeForStatus, type AdapterAuth } from "../errors.ts";
import { AsyncQueue } from "../util/async-queue.ts";
import { postJson, readBody, type FetchLike } from "./http.ts";
import { safeJson, wsDataToBytes, wsDataToString, type WsData } from "../stt/ws-stream.ts";

/** Options passed to `TtsProvider.synthesize`. */
export type SynthesizeOptions = Parameters<TtsProvider["synthesize"]>[1];

/** Per-language voice selection. */
export interface VoiceMap {
  en?: string;
  tr?: string;
}

/** Common HTTP adapter options. */
export interface HttpTtsOptions extends AdapterAuth {
  /** Base URL override (proxy, EU endpoint, compatible server). */
  baseUrl?: string;
  /** Injected fetch (tests). Default global `fetch`. */
  fetch?: FetchLike;
  /** Voice per language; `synthesize({voice})` takes precedence. */
  voices?: VoiceMap;
}

function pickVoice(options: SynthesizeOptions, voices: VoiceMap | undefined, fallback: string | undefined): string | undefined {
  return options.voice ?? voices?.[options.lang] ?? fallback;
}

async function* aligned(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const aligner = new Pcm16Aligner();
  for await (const chunk of source) {
    const out = aligner.push(chunk);
    if (out.byteLength > 0) yield out;
  }
}

/* ------------------------------------------------------------------ */
/* OpenAI                                                              */
/* ------------------------------------------------------------------ */

/** Options for {@link OpenAITtsProvider}. */
export interface OpenAITtsOptions extends HttpTtsOptions {
  /** Model. Default `gpt-4o-mini-tts`. */
  model?: string;
  /** Default voice. Default `alloy`. */
  voice?: string;
  /** Style instructions (supported by `gpt-4o-mini-tts`). */
  instructions?: string;
}

/** OpenAI speech synthesis; key from `OPENAI_API_KEY` (or `apiKeyEnv`). */
export class OpenAITtsProvider implements TtsProvider {
  readonly provider = "openai";
  readonly #options: OpenAITtsOptions;

  constructor(options: OpenAITtsOptions = {}) {
    this.#options = options;
  }

  async *synthesize(text: string, options: SynthesizeOptions, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    if (signal?.aborted || !text.trim()) return;
    const key = requireApiKey(this.provider, this.#options, ["OPENAI_API_KEY"]);
    const body: Record<string, unknown> = {
      model: this.#options.model ?? "gpt-4o-mini-tts",
      input: text,
      voice: pickVoice(options, this.#options.voices, this.#options.voice ?? "alloy"),
      response_format: "pcm",
    };
    if (this.#options.instructions) body.instructions = this.#options.instructions;
    const base = (this.#options.baseUrl ?? "https://api.openai.com").replace(/\/$/, "");
    const res = await postJson(this.provider, this.#options.fetch ?? fetch, `${base}/v1/audio/speech`, body, { Authorization: `Bearer ${key}` }, signal);
    yield* aligned(readBody(res, signal));
  }
}

/* ------------------------------------------------------------------ */
/* Google Cloud Text-to-Speech                                         */
/* ------------------------------------------------------------------ */

/** Options for {@link GoogleTtsProvider}. */
export interface GoogleTtsOptions extends HttpTtsOptions {
  /** OAuth bearer token (else API key from `GOOGLE_TTS_API_KEY` / `GOOGLE_API_KEY`). Read from `GOOGLE_ACCESS_TOKEN` too. */
  accessToken?: string;
  /** BCP-47 codes per language. Default en-US / tr-TR. */
  languageCodes?: Partial<Record<Lang, string>>;
  /** Speaking rate (0.25..4). */
  speakingRate?: number;
}

/** Google Cloud Text-to-Speech (`v1/text:synthesize`), LINEAR16 at 24 kHz. */
export class GoogleTtsProvider implements TtsProvider {
  readonly provider = "google";
  readonly #options: GoogleTtsOptions;

  constructor(options: GoogleTtsOptions = {}) {
    this.#options = options;
  }

  async *synthesize(text: string, options: SynthesizeOptions, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    if (signal?.aborted || !text.trim()) return;
    const env = this.#options.env ?? process.env;
    const token = this.#options.accessToken ?? env.GOOGLE_ACCESS_TOKEN;
    const base = (this.#options.baseUrl ?? "https://texttospeech.googleapis.com").replace(/\/$/, "");
    const url = new URL(`${base}/v1/text:synthesize`);
    const headers: Record<string, string> = {};
    const key = resolveApiKey(this.#options, ["GOOGLE_TTS_API_KEY", "GOOGLE_API_KEY"]);
    if (key) url.searchParams.set("key", key);
    else if (token) headers.Authorization = `Bearer ${token}`;
    else requireApiKey(this.provider, this.#options, ["GOOGLE_TTS_API_KEY", "GOOGLE_API_KEY"]);
    const languageCode = this.#options.languageCodes?.[options.lang] ?? (options.lang === "tr" ? "tr-TR" : "en-US");
    const voice: Record<string, string> = { languageCode };
    const name = pickVoice(options, this.#options.voices, undefined);
    if (name) voice.name = name;
    const audioConfig: Record<string, unknown> = { audioEncoding: "LINEAR16", sampleRateHertz: SPEAKER_SAMPLE_RATE };
    if (this.#options.speakingRate) audioConfig.speakingRate = this.#options.speakingRate;
    const res = await postJson(this.provider, this.#options.fetch ?? fetch, url.toString(), { input: { text }, voice, audioConfig }, headers, signal);
    const json = (await res.json()) as { audioContent?: string };
    if (signal?.aborted) return;
    if (!json.audioContent) throw new VoiceProviderError(providerError(this.provider, "internal", "response has no audioContent"));
    const bytes = fromBase64(json.audioContent);
    const wav = parseWav(bytes);
    const pcm = wav ? wavToPcm16Mono(wav, SPEAKER_SAMPLE_RATE) : bytes;
    // Yield in ~200 ms slices so the player can start and cancel promptly.
    const slice = SPEAKER_SAMPLE_RATE * 2 * 0.2;
    for (let i = 0; i < pcm.byteLength; i += slice) {
      if (signal?.aborted) return;
      yield pcm.subarray(i, Math.min(pcm.byteLength, i + slice));
    }
  }
}

/* ------------------------------------------------------------------ */
/* ElevenLabs-compatible                                               */
/* ------------------------------------------------------------------ */

/** Options for {@link ElevenLabsTtsProvider}. */
export interface ElevenLabsTtsOptions extends HttpTtsOptions {
  /** Model id. Default `eleven_flash_v2_5` (supports Turkish). */
  model?: string;
  /** Default voice id (else `ELEVENLABS_VOICE_ID`). */
  voice?: string;
  /** Streaming latency optimisation level 0..4. */
  optimizeStreamingLatency?: number;
}

/** ElevenLabs (or a compatible server) streaming TTS; key from `ELEVENLABS_API_KEY`. */
export class ElevenLabsTtsProvider implements TtsProvider {
  readonly provider = "elevenlabs";
  readonly #options: ElevenLabsTtsOptions;

  constructor(options: ElevenLabsTtsOptions = {}) {
    this.#options = options;
  }

  async *synthesize(text: string, options: SynthesizeOptions, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    if (signal?.aborted || !text.trim()) return;
    const key = requireApiKey(this.provider, this.#options, ["ELEVENLABS_API_KEY"]);
    const env = this.#options.env ?? process.env;
    const voice = pickVoice(options, this.#options.voices, this.#options.voice ?? env.ELEVENLABS_VOICE_ID);
    if (!voice) throw new VoiceProviderError(providerError(this.provider, "bad_request", "no voice id (set voices or ELEVENLABS_VOICE_ID)", false));
    const base = (this.#options.baseUrl ?? "https://api.elevenlabs.io").replace(/\/$/, "");
    const url = new URL(`${base}/v1/text-to-speech/${encodeURIComponent(voice)}/stream`);
    url.searchParams.set("output_format", `pcm_${SPEAKER_SAMPLE_RATE}`);
    if (this.#options.optimizeStreamingLatency !== undefined) {
      url.searchParams.set("optimize_streaming_latency", String(this.#options.optimizeStreamingLatency));
    }
    const body = { text, model_id: this.#options.model ?? "eleven_flash_v2_5", language_code: options.lang };
    const res = await postJson(this.provider, this.#options.fetch ?? fetch, url.toString(), body, { "xi-api-key": key }, signal);
    yield* aligned(readBody(res, signal));
  }
}

/* ------------------------------------------------------------------ */
/* RMC pipeline                                                        */
/* ------------------------------------------------------------------ */

/** Options for {@link RmcPipelineTtsProvider}. */
export interface RmcPipelineTtsOptions extends AdapterAuth {
  /** WebSocket URL of the pipeline's synthesis endpoint (else `RMC_TTS_URL`). */
  endpoint?: string;
  /** Pipeline voice/profile per language. */
  voices?: VoiceMap;
  /** Pipeline model name forwarded in the request. */
  model?: string;
  /** Connection timeout, ms. Default 5000. */
  connectTimeoutMs?: number;
}

/**
 * RMC internal speech pipeline TTS over WebSocket:
 *
 * - client -> server `{"type":"synthesize","text":"...","lang":"en"|"tr","voice"?:"...","sampleRate":24000,"encoding":"pcm16le"}`
 * - server -> client binary PCM16LE 24 kHz mono chunks, then `{"type":"done"}`
 * - server -> client `{"type":"error","code":"...","message":"..."}`
 * - client -> server `{"type":"cancel"}` on abort, then close.
 *
 * Optional bearer token from `RMC_SPEECH_TOKEN` (or `apiKeyEnv`).
 */
export class RmcPipelineTtsProvider implements TtsProvider {
  readonly provider = "rmc";
  readonly #options: RmcPipelineTtsOptions;

  constructor(options: RmcPipelineTtsOptions = {}) {
    this.#options = options;
  }

  async *synthesize(text: string, options: SynthesizeOptions, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    if (signal?.aborted || !text.trim()) return;
    const env = this.#options.env ?? process.env;
    const endpoint = this.#options.endpoint ?? env.RMC_TTS_URL;
    if (!endpoint) throw new VoiceProviderError(providerError(this.provider, "bad_request", "no RMC pipeline endpoint (set ModelRef.endpoint or RMC_TTS_URL)", false));
    const token = resolveApiKey(this.#options, ["RMC_SPEECH_TOKEN"]);
    const ws = new WebSocket(endpoint, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    ws.binaryType = "nodebuffer";
    const queue = new AsyncQueue<Uint8Array>();
    const provider = this.provider;
    const failWith = (error: ProviderError) => queue.fail(new VoiceProviderError(error));
    const timer = setTimeout(() => {
      failWith(providerError(provider, "timeout", "connection timed out"));
      ws.terminate();
    }, this.#options.connectTimeoutMs ?? 5000);
    const request: Record<string, unknown> = {
      type: "synthesize",
      text,
      lang: options.lang,
      sampleRate: options.sampleRate,
      encoding: "pcm16le",
    };
    const voice = pickVoice(options, this.#options.voices, undefined);
    if (voice) request.voice = voice;
    if (this.#options.model) request.model = this.#options.model;

    ws.on("open", () => {
      clearTimeout(timer);
      ws.send(JSON.stringify(request));
    });
    ws.on("message", (data: WsData, isBinary: boolean) => {
      if (isBinary) {
        queue.push(wsDataToBytes(data).slice());
        return;
      }
      const msg = safeJson(wsDataToString(data)) as { type?: string; code?: string; message?: string } | undefined;
      if (msg?.type === "done") {
        queue.close();
        ws.close(1000);
      } else if (msg?.type === "error") {
        failWith(providerError(provider, (msg.code as ProviderError["code"]) ?? "unavailable", msg.message ?? "pipeline error"));
        ws.close(1000);
      }
    });
    ws.on("unexpected-response", (_req, res) => {
      clearTimeout(timer);
      failWith(providerError(provider, errorCodeForStatus(res.statusCode ?? 0), `handshake rejected with HTTP ${res.statusCode}`));
      res.resume();
    });
    ws.on("error", (error: Error) => {
      clearTimeout(timer);
      failWith(providerError(provider, "unavailable", error.message));
    });
    ws.on("close", () => {
      clearTimeout(timer);
      if (!queue.closed) failWith(providerError(provider, "unavailable", "connection closed before done"));
    });
    const onAbort = () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "cancel" }));
        ws.close(1000);
      } else ws.terminate();
      queue.close();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      yield* aligned(queue);
    } finally {
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "cancel" }));
        ws.terminate();
      }
    }
  }
}
