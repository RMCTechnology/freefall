/**
 * Adapter from the rich `ChatProvider` to the `LlmProvider` port in
 * `@freefall/protocol` (which only carries complete tool calls).
 */
import type { LlmProvider, LlmRequest, LlmStreamEvent } from "@freefall/protocol";
import type { ChatProvider, ChatRequest, ChatStreamEvent } from "./types.ts";

/** Map one rich event to its port equivalent (or nothing). */
export function toLlmEvent(event: ChatStreamEvent): LlmStreamEvent | undefined {
  switch (event.type) {
    case "text.delta":
      return { type: "text.delta", text: event.text };
    case "tool_call.end":
      // Invalid JSON arrives as `{}` arguments; Action validation downstream rejects it.
      return { type: "tool_call", call: event.call };
    case "done":
      return { type: "done", stopReason: event.stopReason, usage: event.usage };
    case "error": {
      const { provider, code, message, retryable } = event.error;
      return { type: "error", error: { provider, code, message, retryable } };
    }
    default:
      return undefined;
  }
}

/** Expose a `ChatProvider` as the protocol's `LlmProvider` port. */
export function toLlmProvider(chat: ChatProvider): LlmProvider {
  return {
    provider: chat.provider,
    model: chat.model,
    async *stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamEvent> {
      const chatRequest: ChatRequest = signal ? { ...request, signal } : request;
      for await (const event of chat.stream(chatRequest)) {
        const mapped = toLlmEvent(event);
        if (mapped) yield mapped;
      }
    },
  };
}
