/**
 * Anthropic Messages API adapter (streaming, tool use, images, prompt caching).
 *
 * Wire format: POST {baseUrl}/v1/messages with `stream: true`; SSE events
 * `message_start`, `content_block_start|delta|stop`, `message_delta`,
 * `message_stop`, `ping` and `error`.
 */
import type { ChatContentPart, ChatMessage } from "@freefall/protocol";
import { streamError } from "../errors.ts";
import { type DecoderOutput, HttpChatAdapter, type HttpAdapterOptions, type HttpRequestSpec, requireApiKey, type StreamDecoder } from "../http-stream.ts";
import type { SseEvent } from "../sse.ts";
import type { ChatRequest, ChatUsage, StopReason } from "../types.ts";
import { joinUrl, toBase64, ToolCallAssembler } from "../util.ts";

/** Default public endpoint. */
export const ANTHROPIC_DEFAULT_BASE_URL = "https://api.anthropic.com";
/** API version header value. */
export const ANTHROPIC_API_VERSION = "2023-06-01";
/** Name of the synthetic tool used to force JSON output when `responseSchema` is set. */
export const ANTHROPIC_STRUCTURED_TOOL = "structured_output";

/** Options for the Anthropic adapter. */
export interface AnthropicOptions extends HttpAdapterOptions {
  /** Default `max_tokens` when the request does not set one (the API requires it). */
  defaultMaxTokens?: number;
  /** Optional `anthropic-beta` header value. */
  beta?: string;
}

type AnthropicBlock = Record<string, unknown>;
interface AnthropicMessage {
  role: "user" | "assistant";
  content: AnthropicBlock[];
}

/** Convert provider-neutral content to Anthropic content blocks. */
function contentBlocks(content: string | ChatContentPart[]): AnthropicBlock[] {
  if (typeof content === "string") return content.length > 0 ? [{ type: "text", text: content }] : [];
  return content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : { type: "image", source: { type: "base64", media_type: part.mimeType, data: toBase64(part.data) } },
  );
}

/** Convert messages, merging consecutive same-role turns (the API requires alternation). */
export function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  const push = (role: "user" | "assistant", blocks: AnthropicBlock[]): void => {
    if (blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const message of messages) {
    switch (message.role) {
      case "user":
        push("user", contentBlocks(message.content));
        break;
      case "assistant": {
        const blocks = contentBlocks(message.content);
        for (const call of message.toolCalls ?? []) {
          blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
        }
        push("assistant", blocks);
        break;
      }
      case "tool": {
        const block: AnthropicBlock = { type: "tool_result", tool_use_id: message.toolCallId, content: message.content };
        if (message.isError) block.is_error = true;
        push("user", [block]);
        break;
      }
    }
  }
  return out;
}

function mapStopReason(reason: string | null | undefined): StopReason {
  switch (reason) {
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    default:
      // end_turn, stop_sequence, pause_turn, refusal
      return "end";
  }
}

/** Streaming adapter for the Anthropic Messages API. */
export class AnthropicProvider extends HttpChatAdapter {
  readonly provider: string;
  readonly #opts: AnthropicOptions;

  constructor(options: AnthropicOptions) {
    super(options);
    this.provider = options.providerId ?? "anthropic";
    this.#opts = options;
  }

  protected buildRequest(request: ChatRequest): HttpRequestSpec {
    const apiKey = requireApiKey(this.provider, this.#opts.apiKey);
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: request.maxTokens ?? this.#opts.defaultMaxTokens ?? 1024,
      messages: toAnthropicMessages(request.messages),
      stream: true,
    };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.system) {
      const system: AnthropicBlock = { type: "text", text: request.system };
      if (request.cacheStaticPrefix) system.cache_control = { type: "ephemeral" };
      body.system = [system];
    }
    const tools: AnthropicBlock[] = (request.tools ?? []).map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));
    const structured = request.responseSchema !== undefined && tools.length === 0;
    if (structured) {
      tools.push({
        name: ANTHROPIC_STRUCTURED_TOOL,
        description: "Return the response as a JSON object matching the schema.",
        input_schema: request.responseSchema,
      });
      body.tool_choice = { type: "tool", name: ANTHROPIC_STRUCTURED_TOOL };
    } else if (tools.length > 0 && request.toolChoice) {
      body.tool_choice = { type: request.toolChoice === "required" ? "any" : request.toolChoice };
    }
    if (tools.length > 0) {
      const last = tools[tools.length - 1];
      if (request.cacheStaticPrefix && last) last.cache_control = { type: "ephemeral" };
      body.tools = tools;
    }
    const headers: Record<string, string> = {
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_API_VERSION,
      ...this.#opts.headers,
    };
    if (this.#opts.beta) headers["anthropic-beta"] = this.#opts.beta;
    return { url: joinUrl(this.#opts.baseUrl ?? ANTHROPIC_DEFAULT_BASE_URL, "/v1/messages"), headers, body };
  }

  protected createDecoder(request: ChatRequest): StreamDecoder {
    const structured = request.responseSchema !== undefined && (request.tools ?? []).length === 0;
    return new AnthropicDecoder(this.provider, this.model, structured);
  }
}

/** Decodes Anthropic SSE events. Exported for fixture tests. */
export class AnthropicDecoder implements StreamDecoder {
  readonly #tools = new ToolCallAssembler();
  /** Content block index -> kind. */
  readonly #blocks = new Map<number, "text" | "tool" | "structured" | "other">();

  constructor(
    private readonly provider: string,
    private readonly model: string,
    /** When true, the forced structured-output tool is surfaced as text deltas. */
    private readonly structured: boolean,
  ) {}

  decode(sse: SseEvent): DecoderOutput[] {
    if (!sse.data) return [];
    const data = JSON.parse(sse.data) as Record<string, any>;
    const type: string = data.type ?? sse.event ?? "";
    switch (type) {
      case "message_start": {
        const u = data.message?.usage ?? {};
        return [{ type: "usage", usage: usageFrom(u) }];
      }
      case "content_block_start": {
        const index: number = data.index;
        const block = data.content_block ?? {};
        if (block.type === "text") {
          this.#blocks.set(index, "text");
          return typeof block.text === "string" && block.text ? [{ type: "text.delta", text: block.text }] : [];
        }
        if (block.type === "tool_use") {
          if (this.structured && block.name === ANTHROPIC_STRUCTURED_TOOL) {
            this.#blocks.set(index, "structured");
            return [];
          }
          this.#blocks.set(index, "tool");
          return [this.#tools.start(index, block.id, block.name)];
        }
        this.#blocks.set(index, "other"); // thinking, redacted_thinking, server tools
        return [];
      }
      case "content_block_delta": {
        const index: number = data.index;
        const delta = data.delta ?? {};
        const kind = this.#blocks.get(index);
        if (delta.type === "text_delta" && kind === "text") return delta.text ? [{ type: "text.delta", text: delta.text }] : [];
        if (delta.type === "input_json_delta") {
          if (kind === "structured") return delta.partial_json ? [{ type: "text.delta", text: delta.partial_json }] : [];
          const event = this.#tools.delta(index, delta.partial_json ?? "");
          return event ? [event] : [];
        }
        return [];
      }
      case "content_block_stop": {
        const index: number = data.index;
        if (this.#blocks.get(index) === "tool") {
          const event = this.#tools.end(index);
          return event ? [event] : [];
        }
        return [];
      }
      case "message_delta": {
        const out: DecoderOutput[] = [];
        if (data.usage) {
          const usage = usageFrom(data.usage);
          // message_delta usage is cumulative; only trust input counts when cache counts come with them.
          if (data.usage.cache_read_input_tokens === undefined) {
            delete usage.inputTokens;
            delete usage.cachedInputTokens;
          }
          out.push({ type: "usage", usage });
        }
        const raw: string | undefined = data.delta?.stop_reason ?? undefined;
        if (raw) {
          // The forced structured tool reports tool_use; to the caller it is plain text.
          const reason = this.structured && raw === "tool_use" ? "end" : mapStopReason(raw);
          out.push({ type: "stop", reason, raw });
        }
        return out;
      }
      case "message_stop":
        return [...this.#tools.endAll(), { type: "end" }];
      case "error": {
        const err = data.error ?? {};
        return [{ type: "failure", error: streamError(this.provider, this.model, err.type, err.message ?? "stream error") }];
      }
      default:
        return []; // ping and future event types
    }
  }

  finish(): DecoderOutput[] {
    return this.#tools.endAll();
  }
}

function usageFrom(u: Record<string, any>): Partial<ChatUsage> {
  const usage: Partial<ChatUsage> = {};
  const input = typeof u.input_tokens === "number" ? u.input_tokens : undefined;
  const cacheRead = typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0;
  const cacheWrite = typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0;
  // Anthropic's input_tokens excludes cache reads/writes; normalise to "all input tokens".
  if (input !== undefined) {
    usage.inputTokens = input + cacheRead + cacheWrite;
    usage.cachedInputTokens = cacheRead;
    if (cacheWrite > 0) usage.cacheWriteInputTokens = cacheWrite;
  }
  if (typeof u.output_tokens === "number") usage.outputTokens = u.output_tokens;
  return usage;
}
