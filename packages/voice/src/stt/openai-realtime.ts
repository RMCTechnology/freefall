/**
 * OpenAI Realtime API transcription adapter (`intent=transcription`).
 *
 * Wire protocol: `session.update` (transcription session, server VAD off so
 * our endpointer decides turns), `input_audio_buffer.append` with base64
 * PCM16 at 24 kHz (resampled from 16 kHz), `input_audio_buffer.commit` at the
 * end; results arrive as `conversation.item.input_audio_transcription.delta`
 * and `.completed`.
 */
import type { Locale, SttProvider, SttStream } from "@freefall/protocol";
import { requireApiKey, providerError, type AdapterAuth } from "../errors.ts";
import { MIC_SAMPLE_RATE, resamplePcm16, toBase64 } from "../audio/pcm.ts";
import { openWhenReady, safeJson, WebSocketSttStream, wsDataToString, type WsData, type WsSttConnection } from "./ws-stream.ts";

/** Default endpoint. */
export const OPENAI_REALTIME_URL = "wss://api.openai.com/v1/realtime?intent=transcription";
/** Sample rate the Realtime API expects for `audio/pcm`. */
const OPENAI_PCM_RATE = 24_000;

/** Options for {@link OpenAIRealtimeSttProvider}. */
export interface OpenAIRealtimeSttOptions extends AdapterAuth {
  /** Transcription model. Default `gpt-4o-transcribe`. */
  model?: string;
  /** WebSocket URL override (proxies, EU data-residency endpoints). */
  url?: string;
  /** Optional vocabulary/context prompt. */
  prompt?: string;
  /** Noise reduction profile. Default `near_field`. */
  noiseReduction?: "near_field" | "far_field" | null;
  connectTimeoutMs?: number;
  finalTimeoutMs?: number;
}

class OpenAIRealtimeSttStream extends WebSocketSttStream {
  readonly #model: string;
  readonly #prompt: string | undefined;
  readonly #noiseReduction: "near_field" | "far_field" | null;
  #completed: string[] = [];
  #current = "";
  #commitSent = false;

  constructor(url: string, apiKey: string, locale: Locale, options: OpenAIRealtimeSttOptions, hints?: string[]) {
    const conn: WsSttConnection = {
      provider: "openai",
      url,
      locale,
      headers: { Authorization: `Bearer ${apiKey}` },
    };
    if (options.connectTimeoutMs !== undefined) conn.connectTimeoutMs = options.connectTimeoutMs;
    if (options.finalTimeoutMs !== undefined) conn.finalTimeoutMs = options.finalTimeoutMs;
    super(conn);
    this.#model = options.model ?? "gpt-4o-transcribe";
    const prompt = [options.prompt, hints?.length ? hints.join(", ") : undefined].filter(Boolean).join(" ");
    this.#prompt = prompt || undefined;
    this.#noiseReduction = options.noiseReduction === undefined ? "near_field" : options.noiseReduction;
  }

  protected onOpen(): void {
    const transcription: Record<string, unknown> = { model: this.#model };
    if (this.locale !== "auto") transcription.language = this.locale;
    if (this.#prompt) transcription.prompt = this.#prompt;
    const input: Record<string, unknown> = {
      format: { type: "audio/pcm", rate: OPENAI_PCM_RATE },
      transcription,
      turn_detection: null,
    };
    if (this.#noiseReduction) input.noise_reduction = { type: this.#noiseReduction };
    this.sendJson({ type: "session.update", session: { type: "transcription", audio: { input } } });
    this.markReady();
  }

  protected onMessage(data: WsData): void {
    const msg = safeJson(wsDataToString(data)) as Record<string, unknown> | undefined;
    if (!msg || typeof msg.type !== "string") return;
    switch (msg.type) {
      case "input_audio_buffer.speech_started":
        this.emitBoundary("speech_start");
        break;
      case "conversation.item.input_audio_transcription.delta":
        if (typeof msg.delta === "string") {
          this.#current += msg.delta;
          this.emitPartial(this.#text());
        }
        break;
      case "conversation.item.input_audio_transcription.completed":
        this.#completed.push(typeof msg.transcript === "string" ? msg.transcript : this.#current);
        this.#current = "";
        if (this.ending && this.#commitSent) this.emitFinal(this.#text());
        else this.emitPartial(this.#text());
        break;
      case "error": {
        const err = (msg.error ?? {}) as { message?: string; code?: string; type?: string };
        // Committing an empty buffer (no speech) is not a failure: finish with an empty result.
        if (err.code === "input_audio_buffer_commit_empty" && this.ending) {
          this.emitFinal(this.#text());
          break;
        }
        const code = err.type === "invalid_request_error" ? "bad_request" : err.code === "rate_limit_exceeded" ? "rate_limited" : "unavailable";
        this.fail(providerError(this.provider, code, err.message ?? "realtime error"));
        break;
      }
      default:
        break;
    }
  }

  protected sendAudio(pcm: Uint8Array): void {
    this.sendJson({ type: "input_audio_buffer.append", audio: toBase64(resamplePcm16(pcm, MIC_SAMPLE_RATE, OPENAI_PCM_RATE)) });
  }

  protected sendEnd(): void {
    this.#commitSent = true;
    this.sendJson({ type: "input_audio_buffer.commit" });
  }

  protected override fallbackFinalText(): string {
    return this.#text();
  }

  #text(): string {
    return [...this.#completed, this.#current].map((s) => s.trim()).filter(Boolean).join(" ");
  }
}

/** Streaming STT over the OpenAI Realtime API. Key from `OPENAI_API_KEY` (or `apiKeyEnv`). */
export class OpenAIRealtimeSttProvider implements SttProvider {
  readonly provider = "openai";
  readonly supportsAutoLanguage = true;
  readonly #options: OpenAIRealtimeSttOptions;

  constructor(options: OpenAIRealtimeSttOptions = {}) {
    this.#options = options;
  }

  async open(options: { locale: Locale; sampleRate: 16_000; hints?: string[] }): Promise<SttStream> {
    const key = requireApiKey(this.provider, this.#options, ["OPENAI_API_KEY"]);
    const url = this.#options.url ?? OPENAI_REALTIME_URL;
    return openWhenReady(new OpenAIRealtimeSttStream(url, key, options.locale, this.#options, options.hints));
  }
}
