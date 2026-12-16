/**
 * Google speech adapter over the Gemini Live API (BidiGenerateContent
 * WebSocket), used for transcription only.
 *
 * Google Cloud Speech-to-Text v2 streaming recognition is gRPC-only; Gemini
 * Live is Google's WebSocket streaming option and also serves EU/regional
 * deployments through Vertex AI (set `url` and `accessToken`). Automatic
 * activity detection is disabled (our endpointer frames the turn with
 * `activityStart`/`activityEnd`) and input-audio transcription is enabled;
 * the model's own reply is capped to a single token and ignored.
 */
import type { Locale, SttProvider, SttStream } from "@freefall/protocol";
import { requireApiKey, providerError, resolveApiKey, type AdapterAuth } from "../errors.ts";
import { toBase64 } from "../audio/pcm.ts";
import { openWhenReady, safeJson, WebSocketSttStream, wsDataToString, type WsData, type WsSttConnection } from "./ws-stream.ts";

/** Default Gemini Developer API endpoint. */
export const GEMINI_LIVE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

/** Options for {@link GeminiLiveSttProvider}. */
export interface GeminiLiveSttOptions extends AdapterAuth {
  /** Live model, with or without the `models/` prefix (Vertex: full resource name). */
  model?: string;
  /** Endpoint override (e.g. a regional Vertex AI `LlmBidiService` URL for EU residency). */
  url?: string;
  /**
   * OAuth access token for Vertex AI (sent as `Authorization: Bearer`).
   * Read from `GOOGLE_ACCESS_TOKEN` when not given. When set, no API key is used.
   */
  accessToken?: string;
  connectTimeoutMs?: number;
  finalTimeoutMs?: number;
}

class GeminiLiveSttStream extends WebSocketSttStream {
  readonly #model: string;
  readonly #hints: string[] | undefined;
  #text = "";
  #activityStarted = false;

  constructor(connection: WsSttConnection, model: string, hints?: string[]) {
    super(connection);
    this.#model = model;
    this.#hints = hints;
  }

  protected onOpen(): void {
    const setup: Record<string, unknown> = {
      model: this.#model,
      generationConfig: { responseModalities: ["TEXT"], maxOutputTokens: 1 },
      inputAudioTranscription: {},
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
    };
    const instructions = [
      "You are a transcription front-end. Do not answer.",
      this.locale !== "auto" ? `The speaker uses ${this.locale === "tr" ? "Turkish" : "English"}.` : "The speaker uses English or Turkish.",
      this.#hints?.length ? `Vocabulary: ${this.#hints.join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    setup.systemInstruction = { parts: [{ text: instructions }] };
    this.sendJson({ setup });
  }

  protected onMessage(data: WsData): void {
    const msg = safeJson(wsDataToString(data)) as Record<string, unknown> | undefined;
    if (!msg) return;
    if ("setupComplete" in msg) {
      this.sendJson({ realtimeInput: { activityStart: {} } });
      this.#activityStarted = true;
      this.markReady();
      return;
    }
    const content = msg.serverContent as
      | { inputTranscription?: { text?: string }; turnComplete?: boolean; interrupted?: boolean }
      | undefined;
    if (content?.inputTranscription?.text) {
      this.#text += content.inputTranscription.text;
      this.emitPartial(this.#text.trim());
    }
    if (content?.turnComplete && this.ending) this.emitFinal(this.#text);
    if ("goAway" in msg && !this.ending) {
      this.fail(providerError(this.provider, "unavailable", "server requested disconnect (goAway)"));
    }
    if ("error" in msg) {
      const err = msg.error as { message?: string } | undefined;
      this.fail(providerError(this.provider, "unavailable", err?.message ?? "gemini live error"));
    }
  }

  protected sendAudio(pcm: Uint8Array): void {
    this.sendJson({ realtimeInput: { audio: { data: toBase64(pcm), mimeType: "audio/pcm;rate=16000" } } });
  }

  protected sendEnd(): void {
    if (this.#activityStarted) this.sendJson({ realtimeInput: { activityEnd: {} } });
  }

  protected override fallbackFinalText(): string {
    return this.#text;
  }
}

/**
 * Streaming STT via Gemini Live. Key from `GEMINI_API_KEY` / `GOOGLE_API_KEY`
 * (or `apiKeyEnv`), or a Vertex AI bearer token.
 */
export class GeminiLiveSttProvider implements SttProvider {
  readonly provider = "google";
  readonly supportsAutoLanguage = true;
  readonly #options: GeminiLiveSttOptions;

  constructor(options: GeminiLiveSttOptions = {}) {
    this.#options = options;
  }

  async open(options: { locale: Locale; sampleRate: 16_000; hints?: string[] }): Promise<SttStream> {
    const env = this.#options.env ?? process.env;
    const token = this.#options.accessToken ?? env.GOOGLE_ACCESS_TOKEN;
    const url = new URL(this.#options.url ?? GEMINI_LIVE_URL);
    const headers: Record<string, string> = {};
    if (token && !resolveApiKey(this.#options, [])) headers.Authorization = `Bearer ${token}`;
    else url.searchParams.set("key", requireApiKey(this.provider, this.#options, ["GEMINI_API_KEY", "GOOGLE_API_KEY"]));
    const rawModel = this.#options.model ?? "gemini-live-2.5-flash-preview";
    const model = rawModel.includes("/") ? rawModel : `models/${rawModel}`;
    const conn: WsSttConnection = { provider: this.provider, url: url.toString(), locale: options.locale, headers };
    if (this.#options.connectTimeoutMs !== undefined) conn.connectTimeoutMs = this.#options.connectTimeoutMs;
    if (this.#options.finalTimeoutMs !== undefined) conn.finalTimeoutMs = this.#options.finalTimeoutMs;
    return openWhenReady(new GeminiLiveSttStream(conn, model, options.hints));
  }
}
