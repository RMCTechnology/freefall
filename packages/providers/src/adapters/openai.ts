/**
 * OpenAI adapters: Chat Completions (`/chat/completions`) and Responses
 * (`/responses`), both streamed over SSE. The Chat Completions variant is
 * also the base of the generic OpenAI-compatible adapter (vLLM, Mistral,
 * Qwen/GLM servers, EU-hosted gateways).
 */
import type { ChatContentPart, ChatMessage, ToolDefinition } from "@freefall/protocol";
import { streamError } from "../errors.ts";
import { type DecoderOutput, HttpChatAdapter, type HttpAdapterOptions, type HttpRequestSpec, requireApiKey, type StreamDecoder } from "../http-stream.ts";
import type { SseEvent } from "../sse.ts";
import type { ChatRequest, ChatUsage, StopReason } from "../types.ts";
import { joinUrl, toBase64, ToolCallAssembler } from "../util.ts";

/** Default public endpoint (includes the `/v1` prefix). */
export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

/** Which OpenAI wire API to use. */
export type OpenAIApi = "chat" | "responses";

/** Options for the OpenAI adapters. */
export interface OpenAIOptions extends HttpAdapterOptions {
  /** Wire API; defaults to `chat`. */
  api?: OpenAIApi;
  /** Name of the max-token field (`max_completion_tokens` for OpenAI, `max_tokens` for most compatible servers). */
  maxTokensField?: "max_completion_tokens" | "max_tokens";
  /** Send `stream_options.include_usage` (not every compatible server accepts it). Default true. */
  includeUsage?: boolean;
  /** Whether an API key is mandatory (on-prem servers often run without one). Default true. */
  requireKey?: boolean;
  /** Send `parallel_tool_calls` when tools are present. */
  parallelToolCalls?: boolean;
  /** Use strict JSON schema mode for `responseSchema`. Default false (schemas are not always strict-compatible). */
  strictSchema?: boolean;
}

/* ------------------------------------------------------------------ */
/* Chat Completions                                                    */
/* ------------------------------------------------------------------ */

type Json = Record<string, unknown>;

function chatContent(content: string | ChatContentPart[]): string | Json[] {
  if (typeof content === "string") return content;
  return content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${toBase64(part.data)}` } },
  );
}

/** Convert messages to Chat Completions format. */
export function toOpenAIChatMessages(system: string | undefined, messages: ChatMessage[]): Json[] {
  const out: Json[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const message of messages) {
    switch (message.role) {
      case "user":
        out.push({ role: "user", content: chatContent(message.content) });
        break;
      case "assistant": {
        const entry: Json = { role: "assistant", content: message.content.length > 0 ? message.content : null };
        if (message.toolCalls && message.toolCalls.length > 0) {
          entry.tool_calls = message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.arguments) },
          }));
        }
        out.push(entry);
        break;
      }
      case "tool":
        out.push({ role: "tool", tool_call_id: message.toolCallId, content: message.isError ? `ERROR: ${message.content}` : message.content });
        break;
    }
  }
  return out;
}

function chatTools(tools: ToolDefinition[]): Json[] {
  return tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  }));
}

function mapFinishReason(reason: string): StopReason {
  switch (reason) {
    case "tool_calls":
    case "function_call":
      return "tool_use";
    case "length":
      return "max_tokens";
    default:
      return "end"; // stop, content_filter, eos
  }
}

function chatUsage(u: Record<string, any>): Partial<ChatUsage> {
  const usage: Partial<ChatUsage> = {};
  if (typeof u.prompt_tokens === "number") usage.inputTokens = u.prompt_tokens;
  if (typeof u.completion_tokens === "number") usage.outputTokens = u.completion_tokens;
  const cached = u.prompt_tokens_details?.cached_tokens;
  if (typeof cached === "number") usage.cachedInputTokens = cached;
  return usage;
}

/** Streaming adapter for OpenAI Chat Completions and compatible servers. */
export class OpenAIProvider extends HttpChatAdapter {
  readonly provider: string;
  protected readonly opts: OpenAIOptions;

  constructor(options: OpenAIOptions) {
    super(options);
    this.provider = options.providerId ?? "openai";
    this.opts = options;
  }

  /** Base URL used when the options do not set one. */
  protected defaultBaseUrl(): string {
    return OPENAI_DEFAULT_BASE_URL;
  }

  protected authHeaders(): Record<string, string> {
    const key = this.opts.requireKey === false ? this.opts.apiKey : requireApiKey(this.provider, this.opts.apiKey);
    return key ? { authorization: `Bearer ${key}` } : {};
  }

  protected buildRequest(request: ChatRequest): HttpRequestSpec {
    const headers = { ...this.authHeaders(), ...this.opts.headers };
    const baseUrl = this.opts.baseUrl ?? this.defaultBaseUrl();
    if ((this.opts.api ?? "chat") === "responses") {
      return { url: joinUrl(baseUrl, "/responses"), headers, body: buildResponsesBody(this.model, request, this.opts) };
    }
    const body: Json = {
      model: this.model,
      messages: toOpenAIChatMessages(request.system, request.messages),
      stream: true,
    };
    if (this.opts.includeUsage !== false) body.stream_options = { include_usage: true };
    if (request.maxTokens !== undefined) body[this.opts.maxTokensField ?? "max_completion_tokens"] = request.maxTokens;
    if (request.temperature !== undefined) body.temperature = request.temperature;
    const tools = request.tools ?? [];
    if (tools.length > 0) {
      body.tools = chatTools(tools);
      if (request.toolChoice) body.tool_choice = request.toolChoice;
      if (this.opts.parallelToolCalls !== undefined) body.parallel_tool_calls = this.opts.parallelToolCalls;
    }
    if (request.responseSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: { name: "response", schema: request.responseSchema, strict: this.opts.strictSchema ?? false },
      };
    }
    return { url: joinUrl(baseUrl, "/chat/completions"), headers, body };
  }

  protected createDecoder(): StreamDecoder {
    return (this.opts.api ?? "chat") === "responses"
      ? new OpenAIResponsesDecoder(this.provider, this.model)
      : new OpenAIChatDecoder(this.provider, this.model);
  }
}

/**
 * Decodes Chat Completions chunks. Tool calls stream sequentially by `index`;
 * a call is closed as soon as a later index starts or the choice finishes, so
 * the agent can act on it before the turn ends.
 */
export class OpenAIChatDecoder implements StreamDecoder {
  readonly #tools = new ToolCallAssembler();
  /** Provider tool index currently open (sequential streaming). */
  #openIndex: number | undefined;
  /** Maps provider ids to keys for servers that omit `index`. */
  readonly #idToKey = new Map<string, number>();
  #nextSyntheticIndex = 0;

  constructor(
    private readonly provider: string,
    private readonly model: string,
  ) {}

  decode(sse: SseEvent): DecoderOutput[] {
    const raw = sse.data.trim();
    if (raw === "") return [];
    if (raw === "[DONE]") return [...this.#tools.endAll(), { type: "end" }];
    const data = JSON.parse(raw) as Record<string, any>;
    if (data.error) {
      const err = typeof data.error === "string" ? { message: data.error } : data.error;
      return [{ type: "failure", error: streamError(this.provider, this.model, err.type ?? err.code, err.message ?? "stream error") }];
    }
    const out: DecoderOutput[] = [];
    const choice = Array.isArray(data.choices) ? data.choices[0] : undefined;
    if (choice) {
      const delta = choice.delta ?? {};
      if (typeof delta.content === "string" && delta.content.length > 0) out.push({ type: "text.delta", text: delta.content });
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) out.push(...this.#toolDelta(tc));
      }
      if (choice.finish_reason) {
        out.push(...this.#tools.endAll());
        this.#openIndex = undefined;
        let reason = mapFinishReason(choice.finish_reason);
        // Some compatible servers report "stop" even when the turn ended in tool calls.
        if (reason === "end" && this.#tools.count > 0) reason = "tool_use";
        out.push({ type: "stop", reason, raw: choice.finish_reason });
      }
    }
    if (data.usage) out.push({ type: "usage", usage: chatUsage(data.usage) });
    return out;
  }

  #toolDelta(tc: Record<string, any>): DecoderOutput[] {
    const out: DecoderOutput[] = [];
    let index: number;
    if (typeof tc.index === "number") index = tc.index;
    else if (typeof tc.id === "string" && this.#idToKey.has(tc.id)) index = this.#idToKey.get(tc.id)!;
    else if (typeof tc.id === "string") index = 10_000 + this.#nextSyntheticIndex++;
    else index = this.#openIndex ?? 0;
    if (typeof tc.id === "string") this.#idToKey.set(tc.id, index);

    if (!this.#tools.has(index)) {
      // A new call: close the previous one first (calls stream one after another).
      if (this.#openIndex !== undefined && this.#openIndex !== index) {
        const end = this.#tools.end(this.#openIndex);
        if (end) out.push(end);
      }
      out.push(this.#tools.start(index, tc.id, tc.function?.name ?? ""));
      this.#openIndex = index;
    } else if (tc.function?.name) {
      this.#tools.rename(index, tc.function.name);
    }
    const args = tc.function?.arguments;
    if (typeof args === "string") {
      const event = this.#tools.delta(index, args);
      if (event) out.push(event);
    } else if (args && typeof args === "object") {
      // Some servers send arguments as an object.
      const event = this.#tools.delta(index, JSON.stringify(args));
      if (event) out.push(event);
    }
    return out;
  }

  finish(): DecoderOutput[] {
    return this.#tools.endAll();
  }
}

/* ------------------------------------------------------------------ */
/* Responses API                                                       */
/* ------------------------------------------------------------------ */

function responsesContent(content: string | ChatContentPart[]): Json[] {
  if (typeof content === "string") return [{ type: "input_text", text: content }];
  return content.map((part) =>
    part.type === "text"
      ? { type: "input_text", text: part.text }
      : { type: "input_image", image_url: `data:${part.mimeType};base64,${toBase64(part.data)}` },
  );
}

/** Convert messages to Responses API input items. */
export function toResponsesInput(messages: ChatMessage[]): Json[] {
  const out: Json[] = [];
  for (const message of messages) {
    switch (message.role) {
      case "user":
        out.push({ role: "user", content: responsesContent(message.content) });
        break;
      case "assistant":
        if (message.content.length > 0) out.push({ role: "assistant", content: [{ type: "output_text", text: message.content }] });
        for (const call of message.toolCalls ?? []) {
          out.push({ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments) });
        }
        break;
      case "tool":
        out.push({ type: "function_call_output", call_id: message.toolCallId, output: message.isError ? `ERROR: ${message.content}` : message.content });
        break;
    }
  }
  return out;
}

function buildResponsesBody(model: string, request: ChatRequest, opts: OpenAIOptions): Json {
  const body: Json = { model, input: toResponsesInput(request.messages), stream: true, store: false };
  if (request.system) body.instructions = request.system;
  if (request.maxTokens !== undefined) body.max_output_tokens = request.maxTokens;
  if (request.temperature !== undefined) body.temperature = request.temperature;
  const tools = request.tools ?? [];
  if (tools.length > 0) {
    body.tools = tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description, parameters: tool.inputSchema, strict: false }));
    if (request.toolChoice) body.tool_choice = request.toolChoice;
    if (opts.parallelToolCalls !== undefined) body.parallel_tool_calls = opts.parallelToolCalls;
  }
  if (request.responseSchema) {
    body.text = { format: { type: "json_schema", name: "response", schema: request.responseSchema, strict: opts.strictSchema ?? false } };
  }
  return body;
}

/** Decodes Responses API stream events. */
export class OpenAIResponsesDecoder implements StreamDecoder {
  readonly #tools = new ToolCallAssembler();

  constructor(
    private readonly provider: string,
    private readonly model: string,
  ) {}

  decode(sse: SseEvent): DecoderOutput[] {
    const raw = sse.data.trim();
    if (raw === "" || raw === "[DONE]") return raw === "[DONE]" ? [{ type: "end" }] : [];
    const data = JSON.parse(raw) as Record<string, any>;
    const type: string = data.type ?? sse.event ?? "";
    switch (type) {
      case "response.output_text.delta":
        return typeof data.delta === "string" && data.delta ? [{ type: "text.delta", text: data.delta }] : [];
      case "response.output_item.added": {
        const item = data.item ?? {};
        if (item.type !== "function_call") return [];
        const out: DecoderOutput[] = [this.#tools.start(item.id ?? data.output_index, item.call_id, item.name ?? "")];
        if (typeof item.arguments === "string" && item.arguments) {
          const d = this.#tools.delta(item.id ?? data.output_index, item.arguments);
          if (d) out.push(d);
        }
        return out;
      }
      case "response.function_call_arguments.delta": {
        const event = this.#tools.delta(data.item_id ?? data.output_index, data.delta ?? "");
        return event ? [event] : [];
      }
      case "response.output_item.done": {
        const item = data.item ?? {};
        if (item.type !== "function_call") return [];
        const event = this.#tools.end(item.id ?? data.output_index);
        return event ? [event] : [];
      }
      case "response.completed":
      case "response.incomplete": {
        const response = data.response ?? {};
        const out: DecoderOutput[] = [...this.#tools.endAll()];
        if (response.usage) out.push({ type: "usage", usage: responsesUsage(response.usage) });
        const hasCalls = Array.isArray(response.output) && response.output.some((item: any) => item?.type === "function_call");
        let reason: StopReason = hasCalls ? "tool_use" : "end";
        const incomplete: string | undefined = response.incomplete_details?.reason;
        if (type === "response.incomplete" && incomplete === "max_output_tokens") reason = "max_tokens";
        out.push({ type: "stop", reason, raw: incomplete ?? response.status ?? type }, { type: "end" });
        return out;
      }
      case "response.failed": {
        const err = data.response?.error ?? {};
        return [{ type: "failure", error: streamError(this.provider, this.model, err.code, err.message ?? "response failed") }];
      }
      case "error":
        return [{ type: "failure", error: streamError(this.provider, this.model, data.code ?? data.error?.type, data.message ?? data.error?.message ?? "stream error") }];
      default:
        return [];
    }
  }

  finish(): DecoderOutput[] {
    return this.#tools.endAll();
  }
}

function responsesUsage(u: Record<string, any>): Partial<ChatUsage> {
  const usage: Partial<ChatUsage> = {};
  if (typeof u.input_tokens === "number") usage.inputTokens = u.input_tokens;
  if (typeof u.output_tokens === "number") usage.outputTokens = u.output_tokens;
  const cached = u.input_tokens_details?.cached_tokens;
  if (typeof cached === "number") usage.cachedInputTokens = cached;
  return usage;
}
