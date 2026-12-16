/**
 * Deepgram live transcription adapter (`/v1/listen` WebSocket).
 *
 * Audio is sent as binary linear16 at 16 kHz; interim and final `Results`
 * segments are stitched into one utterance transcript. `CloseStream` at the
 * end makes Deepgram flush, then close; the stitched text becomes the final.
 */
import type { Lang, Locale, SttProvider, SttStream } from "@freefall/protocol";
import { requireApiKey, providerError, type AdapterAuth } from "../errors.ts";
import { langFromCode, openWhenReady, safeJson, WebSocketSttStream, wsDataToString, type WsData, type WsSttConnection } from "./ws-stream.ts";

/** Default endpoint (EU customers can point `baseUrl` at a dedicated/EU deployment). */
export const DEEPGRAM_LISTEN_URL = "wss://api.deepgram.com/v1/listen";

/** Options for {@link DeepgramSttProvider}. */
export interface DeepgramSttOptions extends AdapterAuth {
  /** Model. Default `nova-3`. Use a model with Turkish support for `tr`. */
  model?: string;
  /** Base URL override. */
  baseUrl?: string;
  /**
   * Deepgram `language` used when the requested locale is `auto`. Default
   * `multi` (code-switching). If the chosen model has no multilingual mode
   * that covers Turkish, set `supportsAutoLanguage: false` so the voice
   * session passes the tracked session language instead.
   */
  autoLanguage?: string;
  /** Whether `auto` locale is meaningful for this configuration. Default true. */
  supportsAutoLanguage?: boolean;
  /** Extra query parameters (e.g. `smart_format`). */
  query?: Record<string, string>;
  connectTimeoutMs?: number;
  finalTimeoutMs?: number;
}

interface DeepgramAlternative {
  transcript?: string;
  confidence?: number;
  languages?: string[];
}

class DeepgramSttStream extends WebSocketSttStream {
  #finals: string[] = [];
  #confidences: number[] = [];
  #interim = "";
  #lang: Lang | undefined;

  protected onOpen(): void {
    this.markReady();
  }

  protected onMessage(data: WsData, isBinary: boolean): void {
    if (isBinary) return;
    const msg = safeJson(wsDataToString(data)) as Record<string, unknown> | undefined;
    if (!msg) return;
    switch (msg.type) {
      case "Results": {
        const channel = msg.channel as { alternatives?: DeepgramAlternative[] } | undefined;
        const alt = channel?.alternatives?.[0];
        const text = (alt?.transcript ?? "").trim();
        const lang = langFromCode(alt?.languages?.[0]);
        if (lang) this.#lang = lang;
        if (msg.is_final === true) {
          if (text) {
            this.#finals.push(text);
            if (typeof alt?.confidence === "number") this.#confidences.push(alt.confidence);
          }
          this.#interim = "";
        } else {
          this.#interim = text;
        }
        this.emitPartial(this.#text(), this.#lang);
        break;
      }
      case "SpeechStarted":
        this.emitBoundary("speech_start");
        break;
      case "Metadata":
        if (this.ending) this.emitFinal(this.#finalText(), this.#lang, this.#confidence());
        break;
      case "Error":
      case "error":
        this.fail(providerError(this.provider, "unavailable", String(msg.description ?? msg.message ?? "deepgram error")));
        break;
      default:
        break;
    }
  }

  protected sendAudio(pcm: Uint8Array): void {
    this.sendBinary(pcm);
  }

  protected sendEnd(): void {
    this.sendJson({ type: "CloseStream" });
  }

  protected override fallbackFinalText(): string {
    return this.#text();
  }

  /** Close the stream with the stitched result when the socket closes after CloseStream. */
  protected override emitFinal(text: string, tag?: Lang, confidence?: number): void {
    super.emitFinal(text, tag ?? this.#lang, confidence ?? this.#confidence());
  }

  #finalText(): string {
    return this.#finals.join(" ");
  }

  #text(): string {
    return [...this.#finals, this.#interim].filter(Boolean).join(" ");
  }

  #confidence(): number | undefined {
    if (this.#confidences.length === 0) return undefined;
    return this.#confidences.reduce((a, b) => a + b, 0) / this.#confidences.length;
  }
}

/** Streaming STT over Deepgram. Key from `DEEPGRAM_API_KEY` (or `apiKeyEnv`). */
export class DeepgramSttProvider implements SttProvider {
  readonly provider = "deepgram";
  readonly supportsAutoLanguage: boolean;
  readonly #options: DeepgramSttOptions;

  constructor(options: DeepgramSttOptions = {}) {
    this.#options = options;
    this.supportsAutoLanguage = options.supportsAutoLanguage ?? true;
  }

  /** Build the listen URL for a locale (exposed for tests and diagnostics). */
  buildUrl(locale: Locale, hints?: string[]): string {
    const url = new URL(this.#options.baseUrl ?? DEEPGRAM_LISTEN_URL);
    const params = url.searchParams;
    params.set("model", this.#options.model ?? "nova-3");
    params.set("encoding", "linear16");
    params.set("sample_rate", "16000");
    params.set("channels", "1");
    params.set("interim_results", "true");
    params.set("punctuate", "true");
    params.set("vad_events", "true");
    params.set("language", locale === "auto" ? (this.#options.autoLanguage ?? "multi") : locale);
    for (const hint of hints ?? []) params.append("keyterm", hint);
    for (const [k, v] of Object.entries(this.#options.query ?? {})) params.set(k, v);
    return url.toString();
  }

  async open(options: { locale: Locale; sampleRate: 16_000; hints?: string[] }): Promise<SttStream> {
    const key = requireApiKey(this.provider, this.#options, ["DEEPGRAM_API_KEY"]);
    const conn: WsSttConnection = {
      provider: this.provider,
      url: this.buildUrl(options.locale, options.hints),
      locale: options.locale,
      headers: { Authorization: `Token ${key}` },
    };
    if (this.#options.connectTimeoutMs !== undefined) conn.connectTimeoutMs = this.#options.connectTimeoutMs;
    if (this.#options.finalTimeoutMs !== undefined) conn.finalTimeoutMs = this.#options.finalTimeoutMs;
    return openWhenReady(new DeepgramSttStream(conn));
  }
}
