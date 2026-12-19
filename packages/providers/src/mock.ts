/**
 * Deterministic mock providers for tests and the eval harness.
 *
 * `MockProvider` replays scripted turns (text, tool calls, delays, failures)
 * with configurable latency and honours cancellation exactly like the network
 * adapters. `MockSttProvider` and `MockTtsProvider` implement the speech ports.
 * No mock performs I/O.
 */
import type { Lang, SttEvent, SttProvider, SttStream, TtsProvider, Locale } from "@freefall/protocol";
import { chatError } from "./errors.ts";
import type { ChatError, ChatErrorKind, ChatProvider, ChatRequest, ChatStreamEvent, ChatUsage, StopReason, StreamMetrics } from "./types.ts";
import { abortableSleep, generateToolCallId, monotonicNow, parseToolArguments } from "./util.ts";

/** One step of a scripted mock turn. */
export type MockStep =
  /** Emit text, split into deltas of `chunkSize` characters (default: provider setting). */
  | { type: "text"; text: string; chunkSize?: number }
  /** Emit a tool call; arguments stream in `chunks` fragments (default 3). Pass `rawArguments` to simulate invalid JSON. */
  | { type: "tool_call"; name: string; arguments?: Record<string, unknown>; rawArguments?: string; id?: string; chunks?: number }
  /** Pause. */
  | { type: "delay"; ms: number }
  /** Fail the stream (before or after content, depending on its position). */
  | { type: "error"; code: ChatError["code"]; kind?: ChatErrorKind; message?: string; retryable?: boolean; status?: number }
  /** Stall until the caller aborts (for cancellation and timeout tests). */
  | { type: "hang" };

/** A scripted response to one `stream()` call. */
export interface MockTurn {
  steps: MockStep[];
  /** Defaults to `tool_use` when the turn has tool calls, else `end`. */
  stopReason?: StopReason;
  /** The provider's own stop reason, such as `refusal`. */
  rawStopReason?: string;
  /** Defaults to an estimate of ~4 characters per token. */
  usage?: Partial<ChatUsage>;
  /** Overrides the provider's first-token latency for this turn. */
  firstTokenLatencyMs?: number;
}

/** Script: a fixed list of turns (consumed in order) or a function of the request. */
export type MockScript = MockTurn[] | ((request: ChatRequest, callIndex: number) => MockTurn);

/** Options for `MockProvider`. */
export interface MockProviderOptions {
  provider?: string;
  model?: string;
  script?: MockScript;
  /** Delay before the first content event. Default 0. */
  firstTokenLatencyMs?: number;
  /** Delay between content events. Default 0. */
  interTokenLatencyMs?: number;
  /** Characters per text delta. Default 8. */
  textChunkSize?: number;
  /** When a turn list is exhausted: repeat the last turn (`repeat`) or answer with empty text (`empty`). Default `empty`. */
  whenExhausted?: "repeat" | "empty";
  /** Injected monotonic clock. */
  now?: () => number;
}

/** Scripted, latency-configurable chat provider. */
export class MockProvider implements ChatProvider {
  readonly provider: string;
  readonly model: string;
  /** Every request received, in order (for assertions). */
  readonly requests: ChatRequest[] = [];
  readonly #turns: MockTurn[];
  readonly #fn: ((request: ChatRequest, callIndex: number) => MockTurn) | undefined;
  readonly #opts: MockProviderOptions;
  #calls = 0;

  constructor(options: MockProviderOptions = {}) {
    this.provider = options.provider ?? "mock";
    this.model = options.model ?? "mock-model";
    this.#opts = options;
    if (typeof options.script === "function") {
      this.#fn = options.script;
      this.#turns = [];
    } else {
      this.#fn = undefined;
      this.#turns = [...(options.script ?? [])];
    }
  }

  /** Number of `stream()` calls so far. */
  get calls(): number {
    return this.#calls;
  }

  /** Append turns to the script. */
  enqueue(...turns: MockTurn[]): this {
    this.#turns.push(...turns);
    return this;
  }

  stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    const index = this.#calls++;
    this.requests.push(request);
    const turn = this.#nextTurn(request, index);
    return this.#run(request, turn, signal);
  }

  #nextTurn(request: ChatRequest, index: number): MockTurn {
    if (this.#fn) return this.#fn(request, index);
    const turn = this.#turns.shift();
    if (turn) {
      if (this.#turns.length === 0 && this.#opts.whenExhausted === "repeat") this.#turns.push(turn);
      return turn;
    }
    return { steps: [] };
  }

  async *#run(request: ChatRequest, turn: MockTurn, extraSignal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
    const now = this.#opts.now ?? monotonicNow;
    const started = now();
    const signals = [request.signal, extraSignal].filter((s): s is AbortSignal => s !== undefined);
    const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
    const metrics: StreamMetrics = { ttftMs: null, connectMs: 0, durationMs: 0, attempts: 1 };
    const snapshot = (): StreamMetrics => ({ ...metrics, durationMs: now() - started });
    const usage: ChatUsage = {
      inputTokens: turn.usage?.inputTokens ?? estimateInputTokens(request),
      outputTokens: 0,
    };
    if (turn.usage?.cachedInputTokens !== undefined) usage.cachedInputTokens = turn.usage.cachedInputTokens;
    const cancelled = (): ChatStreamEvent => ({ type: "done", stopReason: "cancelled", usage: { ...usage }, metrics: snapshot(), provider: this.provider, model: this.model });
    const interToken = this.#opts.interTokenLatencyMs ?? 0;
    let outputChars = 0;
    let toolIndex = 0;
    let first = true;

    // Wait before the first content event; returns false if aborted.
    const pace = async (): Promise<boolean> => {
      const ms = first ? (turn.firstTokenLatencyMs ?? this.#opts.firstTokenLatencyMs ?? 0) : interToken;
      if (!(await abortableSleep(ms, signal))) return false;
      if (signal?.aborted) return false;
      if (first) {
        metrics.ttftMs = now() - started;
        first = false;
      }
      return true;
    };

    if (signal?.aborted) {
      yield cancelled();
      return;
    }

    for (const step of turn.steps) {
      switch (step.type) {
        case "delay":
          if (!(await abortableSleep(step.ms, signal))) {
            yield cancelled();
            return;
          }
          break;
        case "hang":
          await new Promise<void>((resolve) => {
            if (!signal) return; // Without a signal a hang never ends; tests always pass one.
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", () => resolve(), { once: true });
          });
          yield cancelled();
          return;
        case "error": {
          const extra: { status?: number; retryable?: boolean; model: string } = { model: this.model };
          if (step.status !== undefined) extra.status = step.status;
          if (step.retryable !== undefined) extra.retryable = step.retryable;
          const error = chatError(this.provider, step.kind ?? "http", step.code, step.message ?? `mock ${step.code}`, extra);
          usage.outputTokens = Math.ceil(outputChars / 4);
          yield { type: "error", error, metrics: snapshot(), usage: { ...usage } };
          return;
        }
        case "text": {
          const size = Math.max(1, step.chunkSize ?? this.#opts.textChunkSize ?? 8);
          for (let i = 0; i < step.text.length; i += size) {
            if (!(await pace())) {
              yield cancelled();
              return;
            }
            const text = step.text.slice(i, i + size);
            outputChars += text.length;
            yield { type: "text.delta", text };
          }
          break;
        }
        case "tool_call": {
          const index = toolIndex++;
          const id = step.id ?? generateToolCallId();
          const raw = step.rawArguments ?? JSON.stringify(step.arguments ?? {});
          if (!(await pace())) {
            yield cancelled();
            return;
          }
          yield { type: "tool_call.start", index, id, name: step.name };
          const chunks = Math.max(1, step.chunks ?? 3);
          const size = Math.max(1, Math.ceil(raw.length / chunks));
          for (let i = 0; i < raw.length; i += size) {
            if (!(await pace())) {
              yield cancelled();
              return;
            }
            yield { type: "tool_call.delta", index, id, argumentsDelta: raw.slice(i, i + size) };
          }
          outputChars += raw.length + step.name.length;
          const parsed = parseToolArguments(raw);
          if (signal?.aborted) {
            yield cancelled();
            return;
          }
          yield parsed.ok
            ? { type: "tool_call.end", index, call: { id, name: step.name, arguments: parsed.value }, rawArguments: raw }
            : { type: "tool_call.end", index, call: { id, name: step.name, arguments: {} }, rawArguments: raw, parseError: parsed.error };
          break;
        }
      }
    }
    if (signal?.aborted) {
      yield cancelled();
      return;
    }
    usage.outputTokens = turn.usage?.outputTokens ?? Math.ceil(outputChars / 4);
    const stopReason = turn.stopReason ?? (toolIndex > 0 ? "tool_use" : "end");
    yield { type: "usage", usage: { ...usage } };
    const done: ChatStreamEvent = { type: "done", stopReason, usage: { ...usage }, metrics: snapshot(), provider: this.provider, model: this.model };
    if (turn.rawStopReason !== undefined) done.rawStopReason = turn.rawStopReason;
    yield done;
  }
}

/** Rough token estimate (~4 characters per token) used by mocks. */
export function estimateInputTokens(request: ChatRequest): number {
  let chars = request.system?.length ?? 0;
  for (const message of request.messages) {
    if (typeof message.content === "string") chars += message.content.length;
    else for (const part of message.content) chars += part.type === "text" ? part.text.length : 1000;
  }
  for (const tool of request.tools ?? []) chars += tool.name.length + tool.description.length + JSON.stringify(tool.inputSchema).length;
  return Math.ceil(chars / 4);
}

/* ------------------------------------------------------------------ */
/* Speech mocks                                                        */
/* ------------------------------------------------------------------ */

/** Minimal async queue backing mock streams. */
class AsyncQueue<T> implements AsyncIterable<T> {
  readonly #items: T[] = [];
  readonly #waiters: ((result: IteratorResult<T>) => void)[] = [];
  #closed = false;

  push(item: T): void {
    if (this.#closed) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.#items.push(item);
  }

  close(): void {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.#items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.#closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

/** Scripted utterance for `MockSttProvider`. */
export interface MockUtterance {
  text: string;
  lang?: Lang;
  confidence?: number;
}

/** Options for `MockSttProvider`. */
export interface MockSttOptions {
  /** One utterance per `open()` call, in order; the last repeats. */
  utterances?: MockUtterance[];
  /** Emit word-by-word partials before the final. Default true. */
  partials?: boolean;
  now?: () => number;
}

/** Mock streaming speech-to-text. Emits `speech_start` on the first audio and the scripted final on `end()`. */
export class MockSttProvider implements SttProvider {
  readonly provider = "mock";
  /** Locales passed to `open()`, for assertions. */
  readonly opened: Locale[] = [];
  readonly #opts: MockSttOptions;
  #count = 0;

  constructor(options: MockSttOptions = {}) {
    this.#opts = options;
  }

  async open(options: { locale: Locale; sampleRate: 16_000; hints?: string[] }): Promise<SttStream> {
    this.opened.push(options.locale);
    const utterances = this.#opts.utterances ?? [{ text: "" }];
    const utterance = utterances[Math.min(this.#count++, utterances.length - 1)] ?? { text: "" };
    const now = this.#opts.now ?? Date.now;
    const queue = new AsyncQueue<SttEvent>();
    const lang: Lang = utterance.lang ?? (options.locale === "tr" ? "tr" : "en");
    const partials = this.#opts.partials ?? true;
    let started = false;
    let finished = false;
    return {
      write: (pcm: Uint8Array) => {
        if (finished || pcm.byteLength === 0) return;
        if (!started) {
          started = true;
          queue.push({ type: "speech_start", at: now() });
        }
      },
      end: () => {
        if (finished) return;
        finished = true;
        if (partials) {
          const words = utterance.text.split(/\s+/).filter(Boolean);
          for (let i = 1; i < words.length; i++) queue.push({ type: "partial", text: words.slice(0, i).join(" "), lang });
        }
        queue.push({ type: "speech_end", at: now() });
        const final: SttEvent = { type: "final", text: utterance.text, lang };
        if (utterance.confidence !== undefined) final.confidence = utterance.confidence;
        queue.push(final);
        queue.close();
      },
      abort: () => {
        finished = true;
        queue.close();
      },
      events: queue,
    };
  }
}

/** Options for `MockTtsProvider`. */
export interface MockTtsOptions {
  /** Audio produced per character of text. Default 60 ms. */
  msPerChar?: number;
  /** Chunk duration. Default 20 ms. */
  chunkMs?: number;
  /** Real-time pacing between chunks in ms (0 = as fast as possible). Default 0. */
  paceMs?: number;
}

/** Mock text-to-speech yielding PCM16LE 24 kHz mono silence proportional to the text length. */
export class MockTtsProvider implements TtsProvider {
  readonly provider = "mock";
  /** Texts synthesised, for assertions. */
  readonly spoken: string[] = [];
  readonly #opts: MockTtsOptions;

  constructor(options: MockTtsOptions = {}) {
    this.#opts = options;
  }

  async *synthesize(text: string, options: { lang: Lang; voice?: string; sampleRate: 24_000 }, signal?: AbortSignal): AsyncIterable<Uint8Array> {
    this.spoken.push(text);
    const totalMs = text.length * (this.#opts.msPerChar ?? 60);
    const chunkMs = this.#opts.chunkMs ?? 20;
    const bytesPerChunk = Math.round((options.sampleRate * chunkMs) / 1000) * 2;
    for (let ms = 0; ms < totalMs; ms += chunkMs) {
      if (signal?.aborted) return;
      if (this.#opts.paceMs && !(await abortableSleep(this.#opts.paceMs, signal))) return;
      yield new Uint8Array(bytesPerChunk);
    }
  }
}
