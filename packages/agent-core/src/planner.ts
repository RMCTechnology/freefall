/**
 * Streaming planner: one tool-calling model turn at a time.
 *
 * Tool calls are surfaced as soon as their arguments are complete, while the
 * model is still streaming the rest of the turn, so the first action can be
 * dispatched before the turn ends (NFR-01). Aborting the signal ends the
 * stream at once (FR-03).
 */
import type { LlmProvider, LlmUsage, ProviderError, SessionMode, ToolCall } from "@freefall/protocol";
import type { ChatProvider, ChatRequest, StreamMetrics } from "@freefall/providers";
import { buildMessages, buildSystemPrompt, type ContextLimits, type PlannerContext } from "./prompt.ts";
import { parseToolCall, toolsForMode, type PlannerStep } from "./tools.ts";

/** A planner model: the rich `ChatProvider` or the narrower `LlmProvider` port. */
export type PlannerModel = ChatProvider | LlmProvider;

/** Events of one planner turn. A turn ends with exactly one `end` or `error`. */
export type PlannerEvent =
  /** First model output arrived (for time-to-first-token telemetry). */
  | { type: "first_token" }
  /** A complete, validated step. Emitted mid-stream. */
  | { type: "step"; step: PlannerStep }
  | { type: "end"; stopReason: "end" | "tool_use" | "max_tokens" | "cancelled"; text: string; usage: LlmUsage; metrics?: StreamMetrics; /** The provider's own stop reason where it says more, such as "refusal". */ rawStopReason?: string }
  | { type: "error"; error: ProviderError };

/** Options for {@link Planner}. */
export interface PlannerOptions {
  model: PlannerModel;
  maxTokens: number;
  temperature: number;
  limits: ContextLimits;
  /** Labels forwarded to cost hooks (never sent to the model). */
  labels?: Record<string, string>;
}

/** Builds planner requests and streams planner turns. */
export class Planner {
  readonly #options: PlannerOptions;
  readonly #systemByKey = new Map<string, string>();

  constructor(options: PlannerOptions) {
    this.#options = options;
  }

  /** Provider id and model name serving this planner. */
  get model(): { provider: string; model: string } {
    return { provider: this.#options.model.provider, model: this.#options.model.model };
  }

  /** Build the model request for a context. The system prompt and tools are a stable, cacheable prefix. */
  buildRequest(ctx: PlannerContext, signal?: AbortSignal): ChatRequest {
    const scripts = ctx.scripts !== false;
    const key = `${ctx.mode}:${scripts ? "scripts" : "no-scripts"}`;
    let system = this.#systemByKey.get(key);
    if (system === undefined) {
      system = buildSystemPrompt(ctx.mode, { scripts });
      this.#systemByKey.set(key, system);
    }
    const request: ChatRequest = {
      system,
      messages: buildMessages(ctx, this.#options.limits),
      tools: toolsForMode(ctx.mode, { scripts }),
      toolChoice: "auto",
      maxTokens: this.#options.maxTokens,
      temperature: this.#options.temperature,
      cacheStaticPrefix: true,
    };
    if (signal !== undefined) request.signal = signal;
    if (this.#options.labels !== undefined) request.labels = this.#options.labels;
    return request;
  }

  /**
   * Run one turn. Never throws: provider failures become an `error` event.
   * After `signal` aborts the turn ends with `end{stopReason:"cancelled"}`.
   */
  async *run(ctx: PlannerContext, signal: AbortSignal): AsyncGenerator<PlannerEvent> {
    const request = this.buildRequest(ctx, signal);
    let text = "";
    let sawOutput = false;
    let ended = false;
    const cancelledEnd = (): PlannerEvent => ({ type: "end", stopReason: "cancelled", text, usage: { inputTokens: 0, outputTokens: 0 } });
    const step = (call: ToolCall, parseError?: string): PlannerEvent => ({ type: "step", step: parseToolCall(call, ctx.mode, parseError) });
    try {
      // Both provider shapes accept (request, signal); the union of their events is handled below.
      const stream = (this.#options.model as ChatProvider).stream(request, signal) as AsyncIterable<{ type: string } & Record<string, unknown>>;
      for await (const event of stream) {
        if (signal.aborted) break;
        if (!sawOutput && (event.type === "text.delta" || event.type.startsWith("tool_call"))) {
          sawOutput = true;
          yield { type: "first_token" };
        }
        switch (event.type) {
          case "text.delta":
            text += event["text"] as string;
            break;
          case "tool_call.end":
            yield step(event["call"] as ToolCall, event["parseError"] as string | undefined);
            break;
          case "tool_call":
            yield step(event["call"] as ToolCall);
            break;
          case "done": {
            ended = true;
            const end: PlannerEvent = {
              type: "end",
              stopReason: event["stopReason"] as "end" | "tool_use" | "max_tokens" | "cancelled",
              text,
              usage: event["usage"] as LlmUsage,
            };
            if (event["metrics"] !== undefined) end.metrics = event["metrics"] as StreamMetrics;
            if (typeof event["rawStopReason"] === "string") end.rawStopReason = event["rawStopReason"];
            yield end;
            return;
          }
          case "error": {
            ended = true;
            const error = event["error"] as ProviderError;
            if (error.code === "cancelled" || signal.aborted) yield cancelledEnd();
            else yield { type: "error", error };
            return;
          }
          default:
            break;
        }
      }
    } catch (cause) {
      if (signal.aborted) {
        yield cancelledEnd();
        return;
      }
      yield {
        type: "error",
        error: { code: "internal", message: cause instanceof Error ? cause.message : "planner stream failed", retryable: false, provider: this.#options.model.provider },
      };
      return;
    }
    if (!ended) yield signal.aborted ? cancelledEnd() : { type: "end", stopReason: "end", text, usage: { inputTokens: 0, outputTokens: 0 } };
  }
}
