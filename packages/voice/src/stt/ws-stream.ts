/**
 * Shared WebSocket plumbing for streaming STT adapters: connection with
 * timeout and HTTP-status error mapping, buffering of audio written before
 * the provider is ready, end-of-audio handling with a final-result timeout,
 * and conversion of everything into `SttEvent`s.
 */
import type { Lang, Locale, ProviderError, SttEvent, SttStream } from "@freefall/protocol";
import WebSocket from "ws";
import { providerError, errorCodeForStatus, VoiceProviderError } from "../errors.ts";
import { resolveLang } from "../lang/detector.ts";
import { AsyncQueue } from "../util/async-queue.ts";

/** Connection settings for {@link WebSocketSttStream}. */
export interface WsSttConnection {
  provider: string;
  url: string;
  headers?: Record<string, string>;
  locale: Locale;
  /** Connection + provider-ready timeout, ms. Default 5000. */
  connectTimeoutMs?: number;
  /** Max wait for the final result after `end()`, ms. Default 3000. */
  finalTimeoutMs?: number;
}

/** Raw WebSocket payload as delivered by `ws`. */
export type WsData = Buffer | ArrayBuffer | Buffer[];

/** Convert any `ws` payload to a UTF-8 string. */
export function wsDataToString(data: WsData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return data.toString("utf8");
}

/** Convert any `ws` payload to bytes. */
export function wsDataToBytes(data: WsData): Uint8Array {
  const buf = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data;
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Parse JSON, returning undefined on malformed input. */
export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Base class for WebSocket STT streams. Subclasses implement the provider
 * wire protocol in {@link onOpen}, {@link onMessage}, {@link sendAudio} and
 * {@link sendEnd}, and report results with {@link emitPartial},
 * {@link emitFinal} and {@link fail}.
 */
export abstract class WebSocketSttStream implements SttStream {
  /** Resolves once the provider accepts audio; rejects with {@link VoiceProviderError}. */
  readonly ready: Promise<void>;
  readonly events: AsyncIterable<SttEvent>;
  protected readonly provider: string;
  protected readonly locale: Locale;
  protected readonly ws: WebSocket;
  readonly #queue = new AsyncQueue<SttEvent>();
  readonly #finalTimeoutMs: number;
  #pending: Uint8Array[] = [];
  #isReady = false;
  #ending = false;
  #done = false;
  #resolveReady!: () => void;
  #rejectReady!: (e: VoiceProviderError) => void;
  #connectTimer: ReturnType<typeof setTimeout> | undefined;
  #finalTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(connection: WsSttConnection) {
    this.provider = connection.provider;
    this.locale = connection.locale;
    this.events = this.#queue;
    this.#finalTimeoutMs = connection.finalTimeoutMs ?? 3000;
    this.ready = new Promise<void>((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });
    // Avoid unhandled rejections when nobody awaits `ready`.
    this.ready.catch(() => undefined);
    this.ws = new WebSocket(connection.url, { headers: connection.headers ?? {} });
    this.ws.binaryType = "nodebuffer";
    this.#connectTimer = setTimeout(() => {
      this.#failConnect(providerError(this.provider, "timeout", "connection timed out"));
    }, connection.connectTimeoutMs ?? 5000);

    this.ws.on("open", () => {
      try {
        this.onOpen();
      } catch (error) {
        this.fail(providerError(this.provider, "internal", error instanceof Error ? error.message : String(error)));
      }
    });
    this.ws.on("message", (data: WsData, isBinary: boolean) => {
      if (this.#done) return;
      try {
        this.onMessage(data, isBinary);
      } catch (error) {
        this.fail(providerError(this.provider, "internal", error instanceof Error ? error.message : String(error)));
      }
    });
    this.ws.on("unexpected-response", (_req, res) => {
      const status = res.statusCode ?? 0;
      this.#failConnect(providerError(this.provider, errorCodeForStatus(status), `handshake rejected with HTTP ${status}`));
      res.resume();
    });
    this.ws.on("error", (error: Error) => {
      if (!this.#isReady) this.#failConnect(providerError(this.provider, "unavailable", error.message));
      else this.fail(providerError(this.provider, "unavailable", error.message));
    });
    this.ws.on("close", (code: number, reason: Buffer) => {
      if (this.#done) return;
      if (!this.#isReady) {
        this.#failConnect(providerError(this.provider, "unavailable", `closed before ready (${code})`));
        return;
      }
      if (this.#ending) this.emitFinal(this.fallbackFinalText());
      else this.fail(providerError(this.provider, code === 1008 ? "auth" : "unavailable", `connection closed (${code} ${reason.toString("utf8")})`));
    });
  }

  /** Send provider setup; call {@link markReady} once audio may flow (now or after an ack). */
  protected abstract onOpen(): void;
  /** Handle one provider message. */
  protected abstract onMessage(data: WsData, isBinary: boolean): void;
  /** Send one chunk of PCM16LE 16 kHz mono audio. */
  protected abstract sendAudio(pcm: Uint8Array): void;
  /** Tell the provider audio has ended so it produces a final result. */
  protected abstract sendEnd(): void;

  /** Text used for the final result when the provider gives none in time. */
  protected fallbackFinalText(): string {
    return "";
  }

  /** True after `end()` was called. */
  protected get ending(): boolean {
    return this.#ending;
  }

  /** True once a final, error or abort finished the stream. */
  protected get finished(): boolean {
    return this.#done;
  }

  /** Flush buffered audio; the stream now accepts audio directly. */
  protected markReady(): void {
    if (this.#isReady || this.#done) return;
    this.#isReady = true;
    clearTimeout(this.#connectTimer);
    this.#resolveReady();
    for (const chunk of this.#pending) this.sendAudio(chunk);
    this.#pending = [];
    if (this.#ending) this.sendEnd();
  }

  write(pcm: Uint8Array): void {
    if (this.#done || this.#ending || pcm.byteLength === 0) return;
    if (this.#isReady) this.sendAudio(pcm);
    else this.#pending.push(pcm.slice());
  }

  end(): void {
    if (this.#done || this.#ending) return;
    this.#ending = true;
    if (this.#isReady) this.sendEnd();
    this.#finalTimer = setTimeout(() => this.emitFinal(this.fallbackFinalText()), this.#finalTimeoutMs);
  }

  abort(): void {
    if (this.#done) return;
    this.#done = true;
    this.#cleanup();
    this.#queue.close();
    if (!this.#isReady) this.#rejectReady(new VoiceProviderError(providerError(this.provider, "cancelled", "aborted", false)));
  }

  /** Emit a speech boundary reported by the provider. */
  protected emitBoundary(type: "speech_start" | "speech_end", at = Date.now()): void {
    if (!this.#done) this.#queue.push({ type, at });
  }

  /** Emit a partial hypothesis (full text so far, not a delta). */
  protected emitPartial(text: string, lang?: Lang): void {
    if (this.#done || text.length === 0) return;
    const event: SttEvent = { type: "partial", text };
    if (lang) event.lang = lang;
    this.#queue.push(event);
  }

  /** Emit the final result and close the stream. */
  protected emitFinal(text: string, tag?: Lang, confidence?: number): void {
    if (this.#done) return;
    this.#done = true;
    const trimmed = text.trim();
    const event: SttEvent = { type: "final", text: trimmed, lang: resolveLang(trimmed, this.locale, tag) };
    if (confidence !== undefined && Number.isFinite(confidence)) event.confidence = Math.max(0, Math.min(1, confidence));
    this.#queue.push(event);
    this.#queue.close();
    this.#cleanup();
  }

  /** Report a failure and close the stream. */
  protected fail(error: ProviderError): void {
    if (this.#done) return;
    this.#done = true;
    this.#queue.push({ type: "error", error });
    this.#queue.close();
    this.#cleanup();
  }

  /** Send a JSON message if the socket is open. */
  protected sendJson(message: unknown): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  /** Send binary data if the socket is open. */
  protected sendBinary(data: Uint8Array): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(data);
  }

  #failConnect(error: ProviderError): void {
    if (this.#isReady || this.#done) return;
    this.#done = true;
    this.#cleanup();
    this.#queue.close();
    this.#rejectReady(new VoiceProviderError(error));
  }

  #cleanup(): void {
    clearTimeout(this.#connectTimer);
    clearTimeout(this.#finalTimer);
    this.#pending = [];
    if (this.ws.readyState === WebSocket.OPEN) this.ws.close(1000, "done");
    else if (this.ws.readyState === WebSocket.CONNECTING) this.ws.terminate();
  }
}

/** Await readiness and return the stream, so `open()` rejects on connection failure. */
export async function openWhenReady<T extends WebSocketSttStream>(stream: T): Promise<T> {
  await stream.ready;
  return stream;
}

/** Map a BCP-47-ish code ("tr-TR", "en", "eng") to an EN/TR {@link Lang}. */
export function langFromCode(code: string | undefined): Lang | undefined {
  if (!code) return undefined;
  const c = code.toLowerCase();
  if (c.startsWith("tr") || c === "tur") return "tr";
  if (c.startsWith("en") || c === "eng") return "en";
  return undefined;
}
