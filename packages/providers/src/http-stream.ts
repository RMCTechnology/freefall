/**
 * Shared HTTP + SSE streaming engine used by every network adapter.
 *
 * Adapters only describe the request and decode provider events; this module
 * owns fetch, timeouts, cancellation, time-to-first-token and the terminal
 * `usage` / `done` / `error` events, so latency behaviour is identical across
 * providers. Cancellation never waits on the network: every await is raced
 * against an interrupt promise that settles the moment the caller aborts.
 */
import { chatError, describeError, httpError, parseRetryAfter, ProviderConfigError } from "./errors.ts";
import { type SseEvent, SseParser } from "./sse.ts";
import {
  type ChatContentEvent,
  type ChatError,
  type ChatProvider,
  type ChatRequest,
  type ChatStreamEvent,
  type ChatUsage,
  DEFAULT_STREAM_TIMEOUTS,
  type StopReason,
  type StreamMetrics,
  type StreamTimeouts,
} from "./types.ts";
import { monotonicNow } from "./util.ts";

/** What a decoder can report for one SSE event. */
export type DecoderOutput =
  | ChatContentEvent
  /** Partial usage; fields present override earlier values. */
  | { type: "usage"; usage: Partial<ChatUsage> }
  /** The model finished generating. */
  | { type: "stop"; reason: StopReason; raw?: string; /** Content block types of the response, in order (diagnostics). */ blocks?: string[] }
  /** The provider reported an error inside the stream. */
  | { type: "failure"; error: ChatError }
  /** Explicit end-of-stream marker (e.g. `[DONE]`, `message_stop`). */
  | { type: "end" };

/** Turns provider SSE events into provider-neutral outputs. One instance per stream. */
export interface StreamDecoder {
  decode(event: SseEvent): DecoderOutput[];
  /** Called when the body ends; flush open tool calls etc. */
  finish(): DecoderOutput[];
}

/** A fully described HTTP request. */
export interface HttpRequestSpec {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** The `fetch` signature adapters use (injectable for tests). */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Options common to all HTTP adapters. */
export interface HttpAdapterOptions {
  /** Model id sent to the provider. */
  model: string;
  /** Override the base URL (EU-hosted, on-prem, proxies). */
  baseUrl?: string;
  /** API key. Never logged. */
  apiKey?: string;
  /** Extra headers (e.g. organisation ids, gateway auth). */
  headers?: Record<string, string>;
  /** Default timeouts for this adapter. */
  timeouts?: Partial<StreamTimeouts>;
  /** Injected fetch (defaults to global fetch). */
  fetch?: FetchLike;
  /** Injected monotonic clock in ms (defaults to `performance.now`). */
  now?: () => number;
  /** Registry id reported in events (defaults to the adapter's own id). */
  providerId?: string;
}

/** Maximum bytes of an error body we read (to build a message). */
const MAX_ERROR_BODY_BYTES = 16 * 1024;

const INTERRUPTED = Symbol("interrupted");
type Interrupted = typeof INTERRUPTED;

/** Base class for adapters that speak HTTP + SSE. */
export abstract class HttpChatAdapter implements ChatProvider {
  abstract readonly provider: string;
  readonly model: string;
  protected readonly options: HttpAdapterOptions;

  constructor(options: HttpAdapterOptions) {
    this.model = options.model;
    this.options = options;
  }

  /** Build the HTTP request. May throw `ProviderConfigError`. */
  protected abstract buildRequest(request: ChatRequest): HttpRequestSpec;

  /** Create a decoder for one stream. */
  protected abstract createDecoder(request: ChatRequest): StreamDecoder;

  stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    return runHttpStream(this, request, signal);
  }

  /** @internal Used by the engine. */
  _build(request: ChatRequest): HttpRequestSpec {
    return this.buildRequest(request);
  }

  /** @internal Used by the engine. */
  _decoder(request: ChatRequest): StreamDecoder {
    return this.createDecoder(request);
  }

  /** @internal Used by the engine. */
  get _options(): HttpAdapterOptions {
    return this.options;
  }
}

/** Combine two optional signals. */
function combineSignals(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  if (!a) return b;
  if (!b || a === b) return a;
  return AbortSignal.any([a, b]);
}

function mergeUsage(target: ChatUsage, patch: Partial<ChatUsage>): void {
  if (patch.inputTokens !== undefined) target.inputTokens = patch.inputTokens;
  if (patch.outputTokens !== undefined) target.outputTokens = patch.outputTokens;
  if (patch.cachedInputTokens !== undefined) target.cachedInputTokens = patch.cachedInputTokens;
  if (patch.cacheWriteInputTokens !== undefined) target.cacheWriteInputTokens = patch.cacheWriteInputTokens;
}

async function* runHttpStream(
  adapter: HttpChatAdapter,
  request: ChatRequest,
  extraSignal: AbortSignal | undefined,
): AsyncGenerator<ChatStreamEvent> {
  const options = adapter._options;
  const now = options.now ?? monotonicNow;
  const provider = adapter.provider;
  const model = adapter.model;
  const startedAt = now();
  const signal = combineSignals(request.signal, extraSignal);
  const metrics: StreamMetrics = { ttftMs: null, connectMs: null, durationMs: 0, attempts: 1 };
  const usage: ChatUsage = { inputTokens: 0, outputTokens: 0 };
  const snapshot = (): StreamMetrics => ({ ...metrics, durationMs: now() - startedAt });
  const cancelled = (): ChatStreamEvent => ({ type: "done", stopReason: "cancelled", usage: { ...usage }, metrics: snapshot(), provider, model });

  if (signal?.aborted) {
    yield cancelled();
    return;
  }

  let spec: HttpRequestSpec;
  let decoder: StreamDecoder;
  try {
    spec = adapter._build(request);
    decoder = adapter._decoder(request);
  } catch (error) {
    const message = error instanceof ProviderConfigError ? error.message : describeError(error);
    yield { type: "error", error: chatError(provider, "config", "bad_request", message, { model, retryable: false }), metrics: snapshot() };
    return;
  }

  const timeouts: StreamTimeouts = { ...DEFAULT_STREAM_TIMEOUTS, ...options.timeouts, ...request.timeouts };
  const controller = new AbortController();
  let timeoutReason: "connect" | "first_token" | "idle" | "total" | null = null;
  let wake: () => void = () => {};
  const interrupt = new Promise<Interrupted>((resolve) => {
    wake = () => resolve(INTERRUPTED);
  });
  const onAbort = (): void => {
    controller.abort();
    wake();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const arm = (name: "connect" | "first_token" | "idle" | "total", ms: number): void => {
    disarm(name);
    if (ms <= 0) return;
    timers.set(
      name,
      setTimeout(() => {
        if (timeoutReason === null && !signal?.aborted) {
          timeoutReason = name;
          controller.abort();
          wake();
        }
      }, ms),
    );
  };
  const disarm = (name: string): void => {
    const timer = timers.get(name);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(name);
    }
  };
  const race = <T>(promise: Promise<T>): Promise<T | Interrupted> => {
    // Swallow late rejections of the losing promise.
    promise.catch(() => {});
    return Promise.race([promise, interrupt]);
  };
  const interruptedEvent = (): ChatStreamEvent => {
    if (signal?.aborted || timeoutReason === null) return cancelled();
    const reason = timeoutReason as "connect" | "first_token" | "idle" | "total";
    const kind = reason === "connect" ? "connection" : "stream";
    const error = chatError(provider, kind, "timeout", `${reason.replace("_", " ")} timeout`, { model, retryable: true });
    return { type: "error", error, metrics: snapshot(), usage: { ...usage } };
  };

  arm("connect", timeouts.connectMs);
  arm("first_token", timeouts.firstTokenMs);
  arm("total", timeouts.totalMs);

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let completed = false;
  try {
    const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
    let response: Response | Interrupted;
    try {
      response = await race(
        doFetch(spec.url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream", ...spec.headers },
          body: JSON.stringify(spec.body),
          signal: controller.signal,
        }),
      );
    } catch (error) {
      if (signal?.aborted || timeoutReason !== null) {
        yield interruptedEvent();
        return;
      }
      yield {
        type: "error",
        error: chatError(provider, "connection", "unavailable", `connection failed: ${describeError(error)}`, { model, retryable: true }),
        metrics: snapshot(),
      };
      return;
    }
    if (response === INTERRUPTED) {
      yield interruptedEvent();
      return;
    }
    disarm("connect");
    metrics.connectMs = now() - startedAt;

    if (!response.ok) {
      const body = await race(readLimited(response, MAX_ERROR_BODY_BYTES));
      if (body === INTERRUPTED) {
        yield interruptedEvent();
        return;
      }
      const error = httpError(provider, model, response.status, body, parseRetryAfter(response.headers.get("retry-after")));
      yield { type: "error", error, metrics: snapshot() };
      return;
    }
    if (!response.body) {
      yield { type: "error", error: chatError(provider, "stream", "internal", "response has no body", { model }), metrics: snapshot() };
      return;
    }

    reader = response.body.getReader();
    const textDecoder = new TextDecoder();
    const parser = new SseParser();
    let stopReason: StopReason | null = null;
    let rawStop: string | undefined;
    let blocks: string[] | undefined;
    let failure: ChatError | null = null;
    let ended = false;

    // Returns the content events to emit; records stop/usage/failure.
    const absorb = (outputs: DecoderOutput[]): ChatContentEvent[] => {
      const content: ChatContentEvent[] = [];
      for (const out of outputs) {
        switch (out.type) {
          case "usage":
            mergeUsage(usage, out.usage);
            break;
          case "stop":
            stopReason = out.reason;
            rawStop = out.raw;
            blocks = out.blocks;
            break;
          case "failure":
            failure ??= out.error;
            break;
          case "end":
            ended = true;
            break;
          default:
            content.push(out);
        }
      }
      return content;
    };

    readLoop: while (true) {
      arm("idle", timeouts.idleMs);
      let chunk: Awaited<ReturnType<typeof reader.read>> | Interrupted;
      try {
        chunk = await race(reader.read());
      } catch (error) {
        if (signal?.aborted || timeoutReason !== null) {
          yield interruptedEvent();
          return;
        }
        failure = chatError(provider, "stream", "unavailable", `stream interrupted: ${describeError(error)}`, { model, retryable: true });
        break;
      }
      disarm("idle");
      if (chunk === INTERRUPTED) {
        yield interruptedEvent();
        return;
      }
      const sseEvents = chunk.done ? parser.push(textDecoder.decode()).concat(parser.flush()) : parser.push(textDecoder.decode(chunk.value, { stream: true }));
      for (const sse of sseEvents) {
        let outputs: DecoderOutput[];
        try {
          outputs = decoder.decode(sse);
        } catch (error) {
          failure = chatError(provider, "stream", "internal", `malformed stream event: ${describeError(error)}`, { model, retryable: false });
          break readLoop;
        }
        for (const event of absorb(outputs)) {
          if (signal?.aborted) {
            yield cancelled();
            return;
          }
          if (metrics.ttftMs === null) {
            metrics.ttftMs = now() - startedAt;
            disarm("first_token");
          }
          yield event;
        }
        if (failure || ended) break readLoop;
      }
      if (chunk.done) break;
    }

    if (!failure) {
      for (const event of absorb(decoder.finish())) {
        if (signal?.aborted) {
          yield cancelled();
          return;
        }
        if (metrics.ttftMs === null) metrics.ttftMs = now() - startedAt;
        yield event;
      }
    }
    if (signal?.aborted) {
      yield cancelled();
      return;
    }
    if (failure) {
      yield { type: "error", error: failure, metrics: snapshot(), usage: { ...usage } };
      return;
    }
    if (stopReason === null && !ended) {
      yield {
        type: "error",
        error: chatError(provider, "stream", "unavailable", "stream ended before the model finished", { model, retryable: true }),
        metrics: snapshot(),
        usage: { ...usage },
      };
      return;
    }
    completed = true;
    yield { type: "usage", usage: { ...usage } };
    const done: ChatStreamEvent = { type: "done", stopReason: stopReason ?? "end", usage: { ...usage }, metrics: snapshot(), provider, model };
    if (rawStop !== undefined) done.rawStopReason = rawStop;
    if (blocks !== undefined) done.contentBlocks = blocks;
    yield done;
  } finally {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    signal?.removeEventListener("abort", onAbort);
    if (!completed) controller.abort();
    if (reader) reader.cancel().catch(() => {});
  }
}

/** Read at most `maxBytes` of a response body as text. */
async function readLimited(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } catch {
    // Best effort: return what we have.
  } finally {
    reader.cancel().catch(() => {});
  }
  return text.slice(0, maxBytes);
}

/** Resolve the API key or throw a config error. */
export function requireApiKey(provider: string, apiKey: string | undefined): string {
  if (!apiKey) throw new ProviderConfigError(`no API key configured for provider "${provider}"`, provider);
  return apiKey;
}
