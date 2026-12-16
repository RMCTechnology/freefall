/**
 * Simulated model latency for the mock planner.
 *
 * `MockProvider` paces itself with real timers; under virtual time the
 * harness instead delays the start of each stream on the injected
 * {@link TimeSource}, so time-to-first-token is part of the measured
 * voice-to-first-action latency without slowing CI down.
 */
import type { ChatProvider, ChatRequest, ChatStreamEvent } from "@freefall/providers";
import type { TimeSource } from "../time.ts";

/** Wraps a chat provider and delays each stream by `latencyMs()` on the given time source. */
export class DelayedChatProvider implements ChatProvider {
  readonly provider: string;
  readonly model: string;
  readonly #inner: ChatProvider;
  readonly #time: TimeSource;
  readonly #latencyMs: () => number;

  constructor(inner: ChatProvider, time: TimeSource, latencyMs: () => number) {
    this.#inner = inner;
    this.#time = time;
    this.#latencyMs = latencyMs;
    this.provider = inner.provider;
    this.model = inner.model;
  }

  stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    return this.#run(request, signal);
  }

  async *#run(request: ChatRequest, signal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
    const abort = request.signal ?? signal;
    const started = this.#time.now();
    const ok = await this.#time.sleep(this.#latencyMs(), abort);
    if (!ok) {
      yield {
        type: "done",
        stopReason: "cancelled",
        usage: { inputTokens: 0, outputTokens: 0 },
        metrics: { ttftMs: null, connectMs: null, durationMs: this.#time.now() - started, attempts: 1 },
        provider: this.provider,
        model: this.model,
      };
      return;
    }
    yield* this.#inner.stream(request, signal);
  }
}
