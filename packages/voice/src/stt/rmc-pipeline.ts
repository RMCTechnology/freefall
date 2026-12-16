/**
 * Adapter for RMC's internal speech pipeline (the AkilliArama / CCAgent
 * real-time speech stack), reached over a configurable WebSocket endpoint.
 *
 * Wire protocol (JSON text frames + binary audio):
 *
 * - client -> server `{"type":"start","sampleRate":16000,"encoding":"pcm16le","channels":1,"language":"auto"|"en"|"tr","hints":[...]}`
 * - server -> client `{"type":"ready"}` (audio may be sent from now on)
 * - client -> server binary frames: PCM16LE 16 kHz mono
 * - client -> server `{"type":"stop"}` (end of audio; a `final` follows)
 * - server -> client `{"type":"partial","text":"...","lang":"tr"}`
 * - server -> client `{"type":"final","text":"...","lang":"tr","confidence":0.93}`
 * - server -> client `{"type":"speech_start","at":<ms>}` / `{"type":"speech_end","at":<ms>}` (optional)
 * - server -> client `{"type":"error","code":"auth|rate_limited|unavailable|bad_request|internal","message":"..."}`
 *
 * Endpoint from `endpoint` / `ModelRef.endpoint` or `RMC_STT_URL`; optional
 * bearer token from `RMC_SPEECH_TOKEN` (or `apiKeyEnv`).
 */
import type { Locale, ProviderError, SttProvider, SttStream } from "@freefall/protocol";
import { providerError, resolveApiKey, VoiceProviderError, type AdapterAuth } from "../errors.ts";
import { langFromCode, openWhenReady, safeJson, WebSocketSttStream, wsDataToString, type WsData, type WsSttConnection } from "./ws-stream.ts";

/** Options for {@link RmcPipelineSttProvider}. */
export interface RmcPipelineSttOptions extends AdapterAuth {
  /** WebSocket URL of the pipeline's streaming recognition endpoint. */
  endpoint?: string;
  /** Pipeline model / profile name forwarded in `start`. */
  model?: string;
  connectTimeoutMs?: number;
  finalTimeoutMs?: number;
}

const ERROR_CODES = new Set<ProviderError["code"]>(["auth", "rate_limited", "unavailable", "bad_request", "timeout", "cancelled", "internal"]);

class RmcPipelineSttStream extends WebSocketSttStream {
  readonly #start: Record<string, unknown>;
  #partial = "";

  constructor(connection: WsSttConnection, start: Record<string, unknown>) {
    super(connection);
    this.#start = start;
  }

  protected onOpen(): void {
    this.sendJson(this.#start);
  }

  protected onMessage(data: WsData, isBinary: boolean): void {
    if (isBinary) return;
    const msg = safeJson(wsDataToString(data)) as Record<string, unknown> | undefined;
    if (!msg || typeof msg.type !== "string") return;
    const lang = langFromCode(typeof msg.lang === "string" ? msg.lang : undefined);
    switch (msg.type) {
      case "ready":
        this.markReady();
        break;
      case "partial":
        if (typeof msg.text === "string") {
          this.#partial = msg.text;
          this.emitPartial(msg.text, lang);
        }
        break;
      case "final":
        this.emitFinal(typeof msg.text === "string" ? msg.text : this.#partial, lang, typeof msg.confidence === "number" ? msg.confidence : undefined);
        break;
      case "speech_start":
      case "speech_end":
        this.emitBoundary(msg.type, typeof msg.at === "number" ? msg.at : Date.now());
        break;
      case "error": {
        const code = ERROR_CODES.has(msg.code as ProviderError["code"]) ? (msg.code as ProviderError["code"]) : "unavailable";
        this.fail(providerError(this.provider, code, typeof msg.message === "string" ? msg.message : "pipeline error"));
        break;
      }
      default:
        break;
    }
  }

  protected sendAudio(pcm: Uint8Array): void {
    this.sendBinary(pcm);
  }

  protected sendEnd(): void {
    this.sendJson({ type: "stop" });
  }

  protected override fallbackFinalText(): string {
    return this.#partial;
  }
}

/** Streaming STT over RMC's internal speech pipeline. */
export class RmcPipelineSttProvider implements SttProvider {
  readonly provider = "rmc";
  readonly supportsAutoLanguage = true;
  readonly #options: RmcPipelineSttOptions;

  constructor(options: RmcPipelineSttOptions = {}) {
    this.#options = options;
  }

  async open(options: { locale: Locale; sampleRate: 16_000; hints?: string[] }): Promise<SttStream> {
    const env = this.#options.env ?? process.env;
    const endpoint = this.#options.endpoint ?? env.RMC_STT_URL;
    if (!endpoint) {
      throw new VoiceProviderError(providerError(this.provider, "bad_request", "no RMC pipeline endpoint (set ModelRef.endpoint or RMC_STT_URL)", false));
    }
    const token = resolveApiKey(this.#options, ["RMC_SPEECH_TOKEN"]);
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const start: Record<string, unknown> = {
      type: "start",
      sampleRate: options.sampleRate,
      encoding: "pcm16le",
      channels: 1,
      language: options.locale,
    };
    if (this.#options.model) start.model = this.#options.model;
    if (options.hints?.length) start.hints = options.hints;
    const conn: WsSttConnection = { provider: this.provider, url: endpoint, locale: options.locale, headers };
    if (this.#options.connectTimeoutMs !== undefined) conn.connectTimeoutMs = this.#options.connectTimeoutMs;
    if (this.#options.finalTimeoutMs !== undefined) conn.finalTimeoutMs = this.#options.finalTimeoutMs;
    return openWhenReady(new RmcPipelineSttStream(conn, start));
  }
}
