/**
 * Planner trace for real-provider runs.
 *
 * Wraps a chat provider and records, per planner turn, the results of the
 * previous turn's tool calls, the notes and screen the model was shown
 * (truncated), the tool calls it answered with and where the turn's time
 * went (see `timing`). The benchmark CLI writes
 * one trace file per task so failures on real models can be diagnosed
 * without re-running them.
 */
import type { ChatMessage } from "@freefall/protocol";
import type { ChatProvider, ChatRequest, ChatStreamEvent, StreamMetrics } from "@freefall/providers";

/** Limits that keep a trace readable. */
export interface TraceLimits {
  /** Characters of the latest user message (notes and screen) kept per turn. */
  screenChars: number;
  /** Characters of each tool call's arguments and each tool result. */
  valueChars: number;
}

const DEFAULT_LIMITS: TraceLimits = { screenChars: 6_000, valueChars: 400 };

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}… (${text.length - max} more chars)` : text;
}

function textOf(message: ChatMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
}

/** Where a turn's time went: waiting for the service, then for the first text or tool call (thinking comes before it), then the rest. */
function timing(metrics: StreamMetrics): string {
  const ms = (value: number | null): string => (value === null ? "never" : `${Math.round(value)} ms`);
  return `connected after ${ms(metrics.connectMs)}, first output after ${ms(metrics.ttftMs)}, done after ${ms(metrics.durationMs)}`;
}

/** Collects trace lines for one task. */
export class PlannerTrace {
  readonly lines: string[] = [];
  readonly #limits: TraceLimits;
  readonly #now: () => number;
  readonly #startedAt: number;
  #turn = 0;

  constructor(now: () => number, limits: Partial<TraceLimits> = {}) {
    this.#limits = { ...DEFAULT_LIMITS, ...limits };
    this.#now = now;
    this.#startedAt = now();
  }

  /** Add a free-form line (spoken text, confirmations, the outcome). */
  note(text: string): void {
    this.lines.push(text);
  }

  /** Wrap a provider so every stream is recorded. */
  wrap(inner: ChatProvider): ChatProvider {
    const trace = this;
    return {
      provider: inner.provider,
      model: inner.model,
      stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
        return trace.#record(inner, request, signal);
      },
    };
  }

  async *#record(inner: ChatProvider, request: ChatRequest, signal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
    this.#turn++;
    const at = ((this.#now() - this.#startedAt) / 1000).toFixed(1);
    const { valueChars, screenChars } = this.#limits;
    this.lines.push("", `## Turn ${this.#turn} (t=${at} s)`, "");
    const messages = request.messages;
    // Results of the previous turn: the tool messages after the last assistant message.
    let lastAssistant = -1;
    messages.forEach((m, i) => {
      if (m.role === "assistant") lastAssistant = i;
    });
    if (lastAssistant >= 0) {
      for (const m of messages.slice(lastAssistant + 1)) {
        if (m.role !== "tool") continue;
        this.lines.push(`- result${m.isError === true ? " (error)" : ""}: ${clip(textOf(m).replace(/\s+/g, " "), valueChars)}`);
      }
    }
    const last = messages[messages.length - 1];
    if (last !== undefined && last.role === "user") {
      this.lines.push("", "Shown to the model:", "```", clip(textOf(last), screenChars), "```");
    }
    this.lines.push("", "Model:");
    let text = "";
    let calls = 0;
    const startedAt = this.#now();
    try {
      for await (const event of inner.stream(request, signal)) {
        switch (event.type) {
          case "text.delta":
            text += event.text;
            break;
          case "tool_call.end":
            calls++;
            // The offset is when the call was complete, which is when the agent can start acting on it.
            this.lines.push(`- call ${event.call.name} ${clip(JSON.stringify(event.call.arguments), valueChars)}${event.parseError !== undefined ? ` (invalid JSON: ${event.parseError})` : ""} (+${Math.round(this.#now() - startedAt)} ms)`);
            break;
          case "done":
            if (text.trim() !== "") this.lines.push(`- text: ${clip(text.trim(), valueChars)}`);
            this.lines.push(`- stop: ${event.stopReason}${event.rawStopReason !== undefined && event.rawStopReason !== event.stopReason && !(event.stopReason === "end" && event.rawStopReason === "end_turn") ? ` (${event.rawStopReason})` : ""}, ${event.usage.inputTokens} in${event.usage.cachedInputTokens !== undefined ? ` (${event.usage.cachedInputTokens} from cache)` : ""} / ${event.usage.outputTokens} out tokens; ${timing(event.metrics)}`);
            // A turn that gave nothing to act on: name what the provider did send.
            if (calls === 0 && text.trim() === "" && event.contentBlocks !== undefined) this.lines.push(`- nothing usable in the response; its content blocks: ${event.contentBlocks.join(", ") || "none"}`);
            break;
          case "error":
            this.lines.push(`- error: ${event.error.code}: ${clip(event.error.message, valueChars)}`);
            break;
          default:
            break;
        }
        yield event;
      }
    } catch (err) {
      this.lines.push(`- threw: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }
}
