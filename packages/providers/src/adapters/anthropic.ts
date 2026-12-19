/**
 * Anthropic Messages API adapter (streaming, tool use, images, prompt caching).
 *
 * Wire format: POST {baseUrl}/v1/messages with `stream: true`; SSE events
 * `message_start`, `content_block_start|delta|stop`, `message_delta`,
 * `message_stop`, `ping` and `error`.
 */
import type { ChatContentPart, ChatMessage } from "@freefall/protocol";
import { ProviderConfigError, streamError } from "../errors.ts";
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
  /**
   * Whether to send `temperature`. `auto` (default) omits it for models that reject it
   * (Claude 5 and later answer 400 "`temperature` is deprecated for this model").
   */
  temperature?: "auto" | "always" | "never";
  /**
   * `output_config.effort`: how much the model works (thinking included) before it answers.
   * Unset leaves the model's own default, which is `high` on Claude Sonnet 5.5. Sent only to
   * models that take the parameter.
   */
  effort?: AnthropicEffort;
  /**
   * `between_tools` asks for no thinking ahead of the answer. Only Claude Sonnet 5.5 takes it,
   * and only at effort `high` or below; for any other model the setting is left out.
   */
  thinking?: "adaptive" | "between_tools";
}

/** Effort levels of the Messages API. */
export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";
/** Every effort level, lowest first. */
export const ANTHROPIC_EFFORTS: readonly AnthropicEffort[] = ["low", "medium", "high", "xhigh", "max"];

function claudeVersion(model: string): { family: string; major: number; minor: number } | undefined {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:[-.]|$)/.exec(model);
  return m === null ? undefined : { family: m[1] as string, major: Number(m[2]), minor: m[3] === undefined ? 0 : Number(m[3]) };
}

/** True when the Messages API accepts `output_config.effort` for this model id. */
export function anthropicAcceptsEffort(model: string): boolean {
  const v = claudeVersion(model);
  if (v === undefined) return false; // unknown naming: do not risk a 400
  if (v.major >= 5) return true;
  return v.major === 4 && v.minor >= 6 && v.family !== "haiku";
}

/** True when the model takes `thinking: {type: "between_tools"}`. */
export function anthropicAcceptsBetweenTools(model: string): boolean {
  const v = claudeVersion(model);
  return v !== undefined && v.family === "sonnet" && v.major === 5 && v.minor === 5;
}

/**
 * True when the model takes a forced `tool_choice` (`any` or a named tool). Claude Sonnet 5.5,
 * Claude Opus 5.5 and Claude Fable and Mythos 5.1 and later answer 400 to both.
 */
export function anthropicAcceptsForcedToolChoice(model: string): boolean {
  const v = claudeVersion(model);
  if (v === undefined || v.major < 5) return true;
  if (v.major > 5) return false;
  if (v.family === "sonnet" || v.family === "opus") return v.minor < 5;
  if (v.family === "fable" || v.family === "mythos") return v.minor < 1;
  return true; // Claude Haiku 5.5 accepts it
}

/** True when the model thinks before it answers unless told otherwise; that thinking counts toward `max_tokens`. */
export function anthropicThinksByDefault(model: string): boolean {
  const v = claudeVersion(model);
  return v !== undefined && v.major >= 5;
}

/**
 * Smallest `max_tokens` sent to a model that thinks before it answers. Callers size their cap
 * for the visible answer (the guard asks for 120 tokens); without headroom the thinking alone
 * would use it up and the answer would be cut off.
 */
export const ANTHROPIC_THINKING_MIN_MAX_TOKENS = 2048;

const UNSUPPORTED_SCHEMA_KEYWORDS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "maxItems", "uniqueItems"];

/**
 * A JSON schema in the form `output_config.format` takes: every object closed with
 * `additionalProperties: false`, and the constraints the API rejects left out (callers still
 * validate the answer themselves). The input is not modified.
 */
export function anthropicOutputSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map((item) => anthropicOutputSchema(item));
  if (schema === null || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_SCHEMA_KEYWORDS.includes(key)) continue;
    if (key === "minItems" && typeof value === "number" && value > 1) continue;
    if (key === "properties" || key === "$defs" || key === "definitions") {
      // Keys here are names, not keywords: keep every one and convert its schema.
      out[key] = Object.fromEntries(Object.entries((value ?? {}) as Record<string, unknown>).map(([name, sub]) => [name, anthropicOutputSchema(sub)]));
    } else if (key === "enum" || key === "const" || key === "required" || key === "default") {
      out[key] = value;
    } else {
      out[key] = anthropicOutputSchema(value);
    }
  }
  if (out["type"] === "object" || out["properties"] !== undefined) out["additionalProperties"] = false;
  return out;
}

/** True when the Messages API accepts `temperature` for this model id. */
export function anthropicAcceptsTemperature(model: string): boolean {
  const m = /^claude-(?:[a-z]+-)?(\d+)(?:[-.]|$)/.exec(model);
  if (m === null) return true; // unknown naming (proxies, fine-tunes): keep the caller's setting
  return Number(m[1]) < 5;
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
    if (options.thinking === "between_tools" && (options.effort === "xhigh" || options.effort === "max")) {
      throw new ProviderConfigError(`thinking "between_tools" needs effort "high" or below, not "${options.effort}"`, this.provider);
    }
  }

  protected buildRequest(request: ChatRequest): HttpRequestSpec {
    const apiKey = requireApiKey(this.provider, this.#opts.apiKey);
    const betweenTools = this.#opts.thinking === "between_tools" && anthropicAcceptsBetweenTools(this.model);
    const maxTokens = request.maxTokens ?? this.#opts.defaultMaxTokens ?? 1024;
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: anthropicThinksByDefault(this.model) && !betweenTools ? Math.max(maxTokens, ANTHROPIC_THINKING_MIN_MAX_TOKENS) : maxTokens,
      messages: toAnthropicMessages(request.messages),
      stream: true,
    };
    const forced = anthropicAcceptsForcedToolChoice(this.model);
    const outputConfig: Record<string, unknown> = {};
    const tempMode = this.#opts.temperature ?? "auto";
    const sendTemperature = tempMode === "always" || (tempMode === "auto" && anthropicAcceptsTemperature(this.model));
    if (request.temperature !== undefined && sendTemperature) body.temperature = request.temperature;
    if (this.#opts.effort !== undefined && anthropicAcceptsEffort(this.model)) outputConfig["effort"] = this.#opts.effort;
    if (betweenTools) body.thinking = { type: "between_tools" };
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
    if (structured && !forced) {
      // No forced tool on this model: ask for the JSON as the answer itself. It streams as text.
      outputConfig["format"] = { type: "json_schema", schema: anthropicOutputSchema(request.responseSchema) };
    } else if (structured) {
      tools.push({
        name: ANTHROPIC_STRUCTURED_TOOL,
        description: "Return the response as a JSON object matching the schema.",
        input_schema: request.responseSchema,
      });
      body.tool_choice = { type: "tool", name: ANTHROPIC_STRUCTURED_TOOL };
    } else if (tools.length > 0 && request.toolChoice) {
      // Where a call cannot be forced, `required` is sent as `auto`: the caller has to check that a call came back.
      body.tool_choice = { type: request.toolChoice === "required" ? (forced ? "any" : "auto") : request.toolChoice };
    }
    if (Object.keys(outputConfig).length > 0) body.output_config = outputConfig;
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
  /** Every content block's type as sent, tools with their name: what a turn held when nothing of it could be used. */
  readonly #blockTypes: string[] = [];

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
        // Content is expected in the block events that follow; note any that arrives here instead.
        for (const block of Array.isArray(data.message?.content) ? data.message.content : []) this.#blockTypes.push(`message_start:${String(block?.type)}`);
        return [{ type: "usage", usage: usageFrom(u) }];
      }
      case "content_block_start": {
        const index: number = data.index;
        const block = data.content_block ?? {};
        this.#blockTypes.push(typeof block.name === "string" ? `${String(block.type)}:${block.name}` : String(block.type));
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
          out.push({ type: "stop", reason, raw, blocks: [...this.#blockTypes] });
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
