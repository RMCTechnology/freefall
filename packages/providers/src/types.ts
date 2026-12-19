/**
 * Provider-neutral streaming chat types.
 *
 * `ChatProvider` is the rich internal interface every adapter implements. It
 * is a superset of the `LlmProvider` port in `@freefall/protocol`: it streams
 * tool calls incrementally (start / argument deltas / end), reports usage and
 * time-to-first-token, and accepts the abort signal inside the request.
 * `toLlmProvider()` (bridge.ts) narrows it to the port for consumers that only
 * need complete tool calls.
 */
import type { ChatMessage, LlmRequest, LlmUsage, ProviderError, ToolCall, ToolDefinition } from "@freefall/protocol";

export type { ChatMessage, ToolCall, ToolDefinition };

/** Per-stream timeouts, all in milliseconds. `0` disables a timeout. */
export interface StreamTimeouts {
  /** Time from request start until response headers arrive. */
  connectMs: number;
  /** Time from request start until the first content token (text or tool call). */
  firstTokenMs: number;
  /** Maximum silence between two body chunks once streaming. */
  idleMs: number;
  /** Hard cap on the whole stream. */
  totalMs: number;
}

/** Defaults tuned for interactive planning; callers tighten them per component. */
export const DEFAULT_STREAM_TIMEOUTS: StreamTimeouts = {
  connectMs: 5_000,
  firstTokenMs: 15_000,
  idleMs: 15_000,
  totalMs: 120_000,
};

/** One streaming chat request. Extends the protocol `LlmRequest`. */
export interface ChatRequest extends LlmRequest {
  /** Aborting ends the stream immediately with `done{stopReason:"cancelled"}`. */
  signal?: AbortSignal;
  /** Per-request timeout overrides (merged over the adapter defaults). */
  timeouts?: Partial<StreamTimeouts>;
  /** Opaque labels forwarded to cost hooks (never sent to the provider). */
  labels?: Record<string, string>;
}

/** Why a successful stream ended. */
export type StopReason = "end" | "tool_use" | "max_tokens" | "cancelled";

/** Token usage, including prompt-cache writes where the provider reports them. */
export interface ChatUsage extends LlmUsage {
  /** Input tokens written to the prompt cache (billed at a premium by some providers). */
  cacheWriteInputTokens?: number;
}

/** Timing of one stream. All values are milliseconds relative to the `stream()` call. */
export interface StreamMetrics {
  /** Time to the first content event (text delta or tool call start); null if none arrived. */
  ttftMs: number | null;
  /** Time until response headers arrived; null if the request never connected. */
  connectMs: number | null;
  /** Total stream duration. */
  durationMs: number;
  /** Number of attempts made (retries and fallbacks included). Adapters report 1. */
  attempts: number;
}

/**
 * How a failure happened; drives retry and fallback decisions.
 * - `connection`: the request never produced a response (DNS, refused, reset, connect timeout).
 * - `http`: the server answered with a non-2xx status.
 * - `stream`: the stream broke or reported an error after headers.
 * - `config`: the request could not be built (missing key, unknown provider, residency).
 * - `cancelled`: the caller aborted.
 */
export type ChatErrorKind = "connection" | "http" | "stream" | "config" | "cancelled";

/** A normalised provider failure with the extra context the router needs. */
export interface ChatError extends ProviderError {
  kind: ChatErrorKind;
  /** HTTP status when `kind === "http"`. */
  status?: number;
  /** Model that failed. */
  model?: string;
  /** Server-suggested wait before retrying, if any. */
  retryAfterMs?: number;
}

/** Streaming event emitted by a `ChatProvider`. A stream ends with exactly one `done` or `error`. */
export type ChatStreamEvent =
  | { type: "text.delta"; text: string }
  /** A tool call began; `index` is its position in this turn. */
  | { type: "tool_call.start"; index: number; id: string; name: string }
  /** A fragment of the tool call's JSON arguments, exactly as streamed. */
  | { type: "tool_call.delta"; index: number; id: string; argumentsDelta: string }
  /**
   * The tool call is complete. `call.arguments` is the parsed object; when the
   * model produced invalid JSON, `parseError` is set and `call.arguments` is `{}`.
   */
  | { type: "tool_call.end"; index: number; call: ToolCall; rawArguments: string; parseError?: string }
  /** Final token usage of the stream; emitted once, immediately before `done`. */
  | { type: "usage"; usage: ChatUsage }
  | {
      type: "done";
      stopReason: StopReason;
      usage: ChatUsage;
      metrics: StreamMetrics;
      /** Provider and model that served the stream (differs from the primary after a fallback). */
      provider: string;
      model: string;
      /** Provider-specific stop reason, for diagnostics. */
      rawStopReason?: string;
      /** The response's content block types in order, as the provider named them (diagnostics; names only, no content). */
      contentBlocks?: string[];
    }
  | { type: "error"; error: ChatError; metrics: StreamMetrics; usage?: ChatUsage };

/** Events that carry model output; once one is emitted a request can no longer be re-sent. */
export type ChatContentEvent = Extract<ChatStreamEvent, { type: "text.delta" | "tool_call.start" | "tool_call.delta" | "tool_call.end" }>;

/** True for events that carry model output. */
export function isContentEvent(event: ChatStreamEvent): event is ChatContentEvent {
  return event.type === "text.delta" || event.type.startsWith("tool_call.");
}

/** A streaming chat model with tool calling. */
export interface ChatProvider {
  /** Registry id of the provider, e.g. `anthropic`, `openai-compatible`. */
  readonly provider: string;
  readonly model: string;
  /**
   * Stream one completion. The iterable always terminates with exactly one
   * `done` or `error`. Aborting `request.signal` (or the `signal` argument,
   * accepted for `LlmProvider` compatibility) ends the stream immediately with
   * `done{stopReason:"cancelled"}`. Breaking out of the iteration also aborts
   * the underlying request.
   */
  stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent>;
}

/** Convenience: an empty usage record. */
export function emptyUsage(): ChatUsage {
  return { inputTokens: 0, outputTokens: 0 };
}

/** Collected result of a stream, see `collectStream()`. */
export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
  stopReason: StopReason | null;
  usage: ChatUsage;
  metrics: StreamMetrics | null;
  error: ChatError | null;
  provider: string | null;
  model: string | null;
}

/** Drain a stream into a single result (handy for the guard and for tests). */
export async function collectStream(events: AsyncIterable<ChatStreamEvent>): Promise<ChatResult> {
  const result: ChatResult = {
    text: "",
    toolCalls: [],
    stopReason: null,
    usage: emptyUsage(),
    metrics: null,
    error: null,
    provider: null,
    model: null,
  };
  for await (const event of events) {
    switch (event.type) {
      case "text.delta":
        result.text += event.text;
        break;
      case "tool_call.end":
        result.toolCalls.push(event.call);
        break;
      case "done":
        result.stopReason = event.stopReason;
        result.usage = event.usage;
        result.metrics = event.metrics;
        result.provider = event.provider;
        result.model = event.model;
        break;
      case "error":
        result.error = event.error;
        result.metrics = event.metrics;
        if (event.usage) result.usage = event.usage;
        break;
      default:
        break;
    }
  }
  return result;
}
