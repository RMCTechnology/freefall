/**
 * Google Gemini adapter: `models/{model}:streamGenerateContent?alt=sse`.
 *
 * Works against the Gemini API (API key) and Vertex AI regional endpoints
 * (bearer token, e.g. `https://europe-west4-aiplatform.googleapis.com/v1/projects/P/locations/europe-west4/publishers/google`)
 * for EU residency. Gemini delivers each function call complete in one
 * chunk; the adapter expands it to start/delta/end events.
 */
import type { ChatContentPart, ChatMessage } from "@freefall/protocol";
import { ProviderConfigError, streamError } from "../errors.ts";
import { type DecoderOutput, HttpChatAdapter, type HttpAdapterOptions, type HttpRequestSpec, requireApiKey, type StreamDecoder } from "../http-stream.ts";
import type { SseEvent } from "../sse.ts";
import type { ChatRequest, ChatUsage, StopReason } from "../types.ts";
import { joinUrl, toBase64, ToolCallAssembler } from "../util.ts";

/** Default Gemini API endpoint (includes the API version). */
export const GEMINI_DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

/** Options for the Gemini adapter. */
export interface GeminiOptions extends HttpAdapterOptions {
  /** `api_key` sends `x-goog-api-key` (Gemini API); `bearer` sends an OAuth token (Vertex AI). Default `api_key`. */
  auth?: "api_key" | "bearer";
  /**
   * Field used for tool schemas: `parametersJsonSchema` accepts full JSON
   * Schema; `parameters` is the older OpenAPI subset. Default `parametersJsonSchema`.
   */
  schemaField?: "parametersJsonSchema" | "parameters";
}

type Json = Record<string, unknown>;

function parts(content: string | ChatContentPart[]): Json[] {
  if (typeof content === "string") return content.length > 0 ? [{ text: content }] : [];
  return content.map((part) =>
    part.type === "text" ? { text: part.text } : { inlineData: { mimeType: part.mimeType, data: toBase64(part.data) } },
  );
}

/** Convert messages to Gemini `contents`, merging consecutive same-role turns. */
export function toGeminiContents(messages: ChatMessage[]): Json[] {
  const out: { role: "user" | "model"; parts: Json[] }[] = [];
  const toolNames = new Map<string, string>();
  const push = (role: "user" | "model", p: Json[]): void => {
    if (p.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.parts.push(...p);
    else out.push({ role, parts: p });
  };
  for (const message of messages) {
    switch (message.role) {
      case "user":
        push("user", parts(message.content));
        break;
      case "assistant": {
        const p = parts(message.content);
        for (const call of message.toolCalls ?? []) {
          toolNames.set(call.id, call.name);
          p.push({ functionCall: { id: call.id, name: call.name, args: call.arguments } });
        }
        push("model", p);
        break;
      }
      case "tool": {
        const name = toolNames.get(message.toolCallId);
        if (!name) throw new ProviderConfigError(`tool result references unknown tool call "${message.toolCallId}"`, "google");
        const response = message.isError ? { error: message.content } : { output: message.content };
        push("user", [{ functionResponse: { id: message.toolCallId, name, response } }]);
        break;
      }
    }
  }
  return out;
}

function mapFinishReason(reason: string): StopReason {
  return reason === "MAX_TOKENS" ? "max_tokens" : "end";
}

/** Streaming adapter for Gemini `streamGenerateContent`. */
export class GeminiProvider extends HttpChatAdapter {
  readonly provider: string;
  readonly #opts: GeminiOptions;

  constructor(options: GeminiOptions) {
    super(options);
    this.provider = options.providerId ?? "google";
    this.#opts = options;
  }

  protected buildRequest(request: ChatRequest): HttpRequestSpec {
    const key = requireApiKey(this.provider, this.#opts.apiKey);
    const headers: Record<string, string> =
      (this.#opts.auth ?? "api_key") === "bearer" ? { authorization: `Bearer ${key}` } : { "x-goog-api-key": key };
    Object.assign(headers, this.#opts.headers);
    const body: Json = { contents: toGeminiContents(request.messages) };
    if (request.system) body.systemInstruction = { parts: [{ text: request.system }] };
    const generationConfig: Json = {};
    if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens;
    if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
    if (request.responseSchema) {
      generationConfig.responseMimeType = "application/json";
      generationConfig.responseJsonSchema = request.responseSchema;
    }
    if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;
    const tools = request.tools ?? [];
    if (tools.length > 0) {
      const field = this.#opts.schemaField ?? "parametersJsonSchema";
      body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, [field]: t.inputSchema })) }];
      if (request.toolChoice) {
        const mode = request.toolChoice === "required" ? "ANY" : request.toolChoice === "none" ? "NONE" : "AUTO";
        body.toolConfig = { functionCallingConfig: { mode } };
      }
    }
    const path = `/models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse`;
    return { url: joinUrl(this.#opts.baseUrl ?? GEMINI_DEFAULT_BASE_URL, path), headers, body };
  }

  protected createDecoder(): StreamDecoder {
    return new GeminiDecoder(this.provider, this.model);
  }
}

/** Decodes Gemini `GenerateContentResponse` chunks. Exported for fixture tests. */
export class GeminiDecoder implements StreamDecoder {
  readonly #tools = new ToolCallAssembler();

  constructor(
    private readonly provider: string,
    private readonly model: string,
  ) {}

  decode(sse: SseEvent): DecoderOutput[] {
    const raw = sse.data.trim();
    if (raw === "") return [];
    const data = JSON.parse(raw) as Record<string, any>;
    if (data.error) {
      return [{ type: "failure", error: streamError(this.provider, this.model, data.error.status, data.error.message ?? "stream error") }];
    }
    const out: DecoderOutput[] = [];
    const candidate = Array.isArray(data.candidates) ? data.candidates[0] : undefined;
    for (const part of candidate?.content?.parts ?? []) {
      if (part.thought) continue;
      if (typeof part.text === "string" && part.text.length > 0) out.push({ type: "text.delta", text: part.text });
      if (part.functionCall) out.push(...this.#tools.complete(part.functionCall.id, part.functionCall.name ?? "", part.functionCall.args ?? {}));
    }
    if (data.usageMetadata) out.push({ type: "usage", usage: geminiUsage(data.usageMetadata) });
    if (data.promptFeedback?.blockReason && !candidate) {
      out.push({ type: "stop", reason: "end", raw: `blocked:${data.promptFeedback.blockReason}` });
    }
    if (candidate?.finishReason) {
      let reason = mapFinishReason(candidate.finishReason);
      if (reason === "end" && this.#tools.count > 0) reason = "tool_use";
      out.push({ type: "stop", reason, raw: candidate.finishReason });
    }
    return out;
  }

  finish(): DecoderOutput[] {
    return this.#tools.endAll();
  }
}

function geminiUsage(u: Record<string, any>): Partial<ChatUsage> {
  const usage: Partial<ChatUsage> = {};
  if (typeof u.promptTokenCount === "number") usage.inputTokens = u.promptTokenCount;
  const candidates = typeof u.candidatesTokenCount === "number" ? u.candidatesTokenCount : 0;
  const thoughts = typeof u.thoughtsTokenCount === "number" ? u.thoughtsTokenCount : 0;
  if (typeof u.candidatesTokenCount === "number" || typeof u.thoughtsTokenCount === "number") usage.outputTokens = candidates + thoughts;
  if (typeof u.cachedContentTokenCount === "number") usage.cachedInputTokens = u.cachedContentTokenCount;
  return usage;
}
