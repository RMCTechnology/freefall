import { describe, expect, it } from "vitest";
import { AnthropicProvider, anthropicAcceptsBetweenTools, anthropicAcceptsEffort, anthropicAcceptsForcedToolChoice, anthropicOutputSchema, ANTHROPIC_THINKING_MIN_MAX_TOKENS, anthropicAcceptsTemperature, ANTHROPIC_STRUCTURED_TOOL, collectStream, ModelRegistry, ProviderConfigError, type AnthropicOptions, type ChatStreamEvent } from "../src/index.ts";
import { drain, fakeFetch, fixture, sseResponse } from "./helpers.ts";

const tools = [{ name: "act", description: "Perform one UI action", inputSchema: { type: "object" } }];

describe("AnthropicProvider", () => {
  it("decodes a recorded tool-use stream into text, incremental tool calls, usage and done", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse"), { chunkSize: 37 }));
    const provider = new AnthropicProvider({ model: "claude-test", apiKey: "sk-test", fetch });
    const events = await drain(provider.stream({ messages: [{ role: "user", content: "Compose a new mail" }], tools }));

    const types = events.map((e) => e.type);
    expect(types[0]).toBe("text.delta");
    expect(types.slice(-2)).toEqual(["usage", "done"]);
    expect(events.filter((e) => e.type === "text.delta").map((e) => (e as { text: string }).text).join("")).toBe("Opening the Compose window.");

    const starts = events.filter((e) => e.type === "tool_call.start");
    expect(starts).toEqual([
      { type: "tool_call.start", index: 0, id: "toolu_01T1x1fJ34qAmk2tNTrN7Up6", name: "act" },
      { type: "tool_call.start", index: 1, id: "toolu_01ABCDEF0123456789abcdef", name: "settle" },
    ]);
    const deltas = events.filter((e) => e.type === "tool_call.delta");
    expect(deltas).toHaveLength(3);
    const ends = events.filter((e): e is Extract<ChatStreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end");
    expect(ends[0]?.call).toEqual({ id: "toolu_01T1x1fJ34qAmk2tNTrN7Up6", name: "act", arguments: { type: "click", target: { ref: "e12" } } });
    expect(ends[1]?.call.arguments).toEqual({});
    // The first call completes before the second starts: the agent can act early.
    expect(events.indexOf(ends[0]!)).toBeLessThan(events.indexOf(starts[1]!));

    const done = events.at(-1) as Extract<ChatStreamEvent, { type: "done" }>;
    expect(done.stopReason).toBe("tool_use");
    expect(done.rawStopReason).toBe("tool_use");
    expect(done.contentBlocks?.some((b) => b.startsWith("tool_use:"))).toBe(true);
    // input_tokens excludes cache reads; normalised usage includes them.
    expect(done.usage).toEqual({ inputTokens: 2212, cachedInputTokens: 1800, outputTokens: 89 });
    expect(done.metrics.ttftMs).not.toBeNull();
    expect(done.metrics.attempts).toBe(1);
    expect(done.provider).toBe("anthropic");
  });

  it("builds a Messages API request with caching, images, tool results and tool choice", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse")));
    const provider = new AnthropicProvider({ model: "claude-test", apiKey: "sk-test", fetch, baseUrl: "https://proxy.example.com/" });
    await drain(
      provider.stream({
        system: "You operate a Mac.",
        cacheStaticPrefix: true,
        toolChoice: "required",
        maxTokens: 512,
        temperature: 0,
        tools,
        messages: [
          { role: "user", content: [{ type: "text", text: "What is on screen?" }, { type: "image", mimeType: "image/jpeg", data: new Uint8Array([1, 2, 3]) }] },
          { role: "assistant", content: "", toolCalls: [{ id: "toolu_1", name: "act", arguments: { type: "wait", ms: 10 } }] },
          { role: "tool", toolCallId: "toolu_1", content: "ok" },
          { role: "user", content: "continue" },
        ],
      }),
    );
    const [request] = fetch.requests;
    expect(request?.url).toBe("https://proxy.example.com/v1/messages");
    expect(request?.headers["x-api-key"]).toBe("sk-test");
    expect(request?.headers["anthropic-version"]).toBe("2023-06-01");
    const body = request?.body;
    expect(body.stream).toBe(true);
    expect(body.max_tokens).toBe(512);
    expect(body.temperature).toBe(0);
    expect(body.system).toEqual([{ type: "text", text: "You operate a Mac.", cache_control: { type: "ephemeral" } }]);
    expect(body.tools[0]).toEqual({ name: "act", description: "Perform one UI action", input_schema: { type: "object" }, cache_control: { type: "ephemeral" } });
    expect(body.tool_choice).toEqual({ type: "any" });
    expect(body.messages[0].content[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AQID" } });
    expect(body.messages[1]).toEqual({ role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "act", input: { type: "wait", ms: 10 } }] });
    // Tool result and the following user text merge into one user turn.
    expect(body.messages[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_1", content: "ok" },
        { type: "text", text: "continue" },
      ],
    });
  });

  it("omits temperature for Claude 5+ models, which reject it with a 400", async () => {
    expect(anthropicAcceptsTemperature("claude-sonnet-5-5")).toBe(false);
    expect(anthropicAcceptsTemperature("claude-fable-5-2")).toBe(false);
    expect(anthropicAcceptsTemperature("claude-haiku-5-5")).toBe(false);
    expect(anthropicAcceptsTemperature("claude-sonnet-4-5")).toBe(true);
    expect(anthropicAcceptsTemperature("claude-3-5-sonnet-20241022")).toBe(true);
    expect(anthropicAcceptsTemperature("my-proxy-model")).toBe(true);
    const send = async (model: string, mode?: "auto" | "always" | "never") => {
      const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse")));
      const provider = new AnthropicProvider({ model, apiKey: "sk-test", fetch, ...(mode !== undefined ? { temperature: mode } : {}) });
      await drain(provider.stream({ temperature: 0, messages: [{ role: "user", content: "hi" }] }));
      return fetch.requests[0]?.body;
    };
    expect(await send("claude-sonnet-5-5")).not.toHaveProperty("temperature");
    expect((await send("claude-sonnet-4-5")).temperature).toBe(0);
    expect((await send("claude-sonnet-5-5", "always")).temperature).toBe(0);
    expect(await send("claude-sonnet-4-5", "never")).not.toHaveProperty("temperature");
  });

  it("sends effort and between-tools thinking only when set, and only to models that take them", async () => {
    expect(anthropicAcceptsEffort("claude-sonnet-5-5")).toBe(true);
    expect(anthropicAcceptsEffort("claude-haiku-5-5")).toBe(true);
    expect(anthropicAcceptsEffort("claude-opus-4-6")).toBe(true);
    expect(anthropicAcceptsEffort("claude-haiku-4-5")).toBe(false);
    expect(anthropicAcceptsEffort("claude-sonnet-4-5")).toBe(false);
    expect(anthropicAcceptsEffort("claude-3-5-sonnet-20241022")).toBe(false);
    expect(anthropicAcceptsEffort("my-proxy-model")).toBe(false);
    expect(anthropicAcceptsBetweenTools("claude-sonnet-5-5")).toBe(true);
    expect(anthropicAcceptsBetweenTools("claude-sonnet-5")).toBe(false);
    expect(anthropicAcceptsBetweenTools("claude-opus-5-5")).toBe(false);
    expect(anthropicAcceptsBetweenTools("claude-haiku-5-5")).toBe(false);
    const send = async (model: string, options: Pick<AnthropicOptions, "effort" | "thinking"> = {}) => {
      const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse")));
      await drain(new AnthropicProvider({ model, apiKey: "sk-test", fetch, ...options }).stream({ messages: [{ role: "user", content: "hi" }] }));
      return fetch.requests[0]?.body;
    };
    // Unset: the request carries neither field, so the model keeps its own defaults.
    const plain = await send("claude-sonnet-5-5");
    expect(plain).not.toHaveProperty("output_config");
    expect(plain).not.toHaveProperty("thinking");
    const tuned = await send("claude-sonnet-5-5", { effort: "low", thinking: "between_tools" });
    expect(tuned.output_config).toEqual({ effort: "low" });
    expect(tuned.thinking).toEqual({ type: "between_tools" });
    expect(await send("claude-sonnet-5-5", { thinking: "adaptive" })).not.toHaveProperty("thinking");
    const haiku = await send("claude-haiku-5-5", { effort: "medium", thinking: "between_tools" });
    expect(haiku.output_config).toEqual({ effort: "medium" });
    expect(haiku).not.toHaveProperty("thinking");
    const old = await send("claude-sonnet-4-5", { effort: "low", thinking: "between_tools" });
    expect(old).not.toHaveProperty("output_config");
    expect(old).not.toHaveProperty("thinking");
  });

  it("refuses between-tools thinking above high effort, which the API rejects", () => {
    expect(() => new AnthropicProvider({ model: "claude-sonnet-5-5", apiKey: "k", effort: "xhigh", thinking: "between_tools" })).toThrow(ProviderConfigError);
    expect(() => new AnthropicProvider({ model: "claude-sonnet-5-5", apiKey: "k", effort: "high", thinking: "between_tools" })).not.toThrow();
  });

  it("applies the registry's Anthropic settings to the models it builds", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse")));
    const registry = new ModelRegistry({ env: { ANTHROPIC_API_KEY: "test-key" }, fetch, anthropic: { effort: "low" } });
    await drain(registry.chat({ provider: "anthropic", model: "claude-sonnet-5-5", hosting: "cloud" }).stream({ messages: [{ role: "user", content: "hi" }] }));
    expect(fetch.requests[0]?.body.output_config).toEqual({ effort: "low" });
  });

  it("surfaces responseSchema output as text via a forced tool", async () => {
    const sse = [
      `event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":50,"output_tokens":1}}}`,
      `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_s","name":"${ANTHROPIC_STRUCTURED_TOOL}","input":{}}}`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"verdict\\":"}}`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"allow\\"}"}}`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":0}`,
      `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":9}}`,
      `event: message_stop\ndata: {"type":"message_stop"}`,
    ].join("\n\n") + "\n\n";
    const fetch = fakeFetch(() => sseResponse(sse));
    const provider = new AnthropicProvider({ model: "guard", apiKey: "k", fetch });
    const result = await collectStream(provider.stream({ messages: [{ role: "user", content: "check" }], responseSchema: { type: "object" } }));
    expect(fetch.requests[0]?.body.tool_choice).toEqual({ type: "tool", name: ANTHROPIC_STRUCTURED_TOOL });
    expect(JSON.parse(result.text)).toEqual({ verdict: "allow" });
    expect(result.toolCalls).toEqual([]);
    expect(result.stopReason).toBe("end");
  });

  it("reports a refusal as the provider's stop reason instead of an ordinary end", async () => {
    // A request declined before any output: HTTP 200, no content, stop_reason "refusal".
    const sse = [
      `event: message_start\ndata: {"type":"message_start","message":{"id":"m","usage":{"input_tokens":900,"output_tokens":0}}}`,
      `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"refusal"},"usage":{"output_tokens":0}}`,
      `event: message_stop\ndata: {"type":"message_stop"}`,
    ].join("\n\n") + "\n\n";
    const provider = new AnthropicProvider({ model: "claude-sonnet-5-5", apiKey: "k", fetch: fakeFetch(() => sseResponse(sse)) });
    const events = await drain(provider.stream({ messages: [{ role: "user", content: "x" }], tools }));
    const done = events.at(-1) as Extract<ChatStreamEvent, { type: "done" }>;
    expect(done).toMatchObject({ type: "done", stopReason: "end", rawStopReason: "refusal", contentBlocks: [] });
  });

  it("asks models that reject a forced tool for the JSON as the answer itself", async () => {
    expect(anthropicAcceptsForcedToolChoice("claude-sonnet-5-5")).toBe(false);
    expect(anthropicAcceptsForcedToolChoice("claude-opus-5-5")).toBe(false);
    expect(anthropicAcceptsForcedToolChoice("claude-fable-5-2")).toBe(false);
    expect(anthropicAcceptsForcedToolChoice("claude-fable-5-1")).toBe(false);
    expect(anthropicAcceptsForcedToolChoice("claude-fable-5")).toBe(true);
    expect(anthropicAcceptsForcedToolChoice("claude-opus-5")).toBe(true);
    expect(anthropicAcceptsForcedToolChoice("claude-sonnet-5")).toBe(true);
    expect(anthropicAcceptsForcedToolChoice("claude-haiku-5-5")).toBe(true);
    expect(anthropicAcceptsForcedToolChoice("claude-haiku-4-5")).toBe(true);
    expect(anthropicAcceptsForcedToolChoice("guard")).toBe(true);
    // The answer arrives as ordinary text blocks, after a thinking block that is not surfaced.
    const sse = [
      `event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":50,"output_tokens":1}}}`,
      `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":0}`,
      `event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"{\\"verdict\\":"}}`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"\\"confirm\\"}"}}`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":1}`,
      `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":40}}`,
      `event: message_stop\ndata: {"type":"message_stop"}`,
    ].join("\n\n") + "\n\n";
    const fetch = fakeFetch(() => sseResponse(sse));
    const provider = new AnthropicProvider({ model: "claude-sonnet-5-5", apiKey: "k", fetch, effort: "low" });
    const schema = { type: "object", properties: { verdict: { type: "string", enum: ["allow", "confirm", "block"] }, score: { type: "number", minimum: 0, maximum: 1 } }, required: ["verdict"] };
    const result = await collectStream(provider.stream({ messages: [{ role: "user", content: "check" }], responseSchema: schema, maxTokens: 120 }));
    const body = fetch.requests[0]?.body;
    expect(body).not.toHaveProperty("tool_choice");
    expect(body).not.toHaveProperty("tools");
    expect(body.output_config).toEqual({
      effort: "low",
      format: {
        type: "json_schema",
        schema: { type: "object", properties: { verdict: { type: "string", enum: ["allow", "confirm", "block"] }, score: { type: "number" } }, required: ["verdict"], additionalProperties: false },
      },
    });
    // 120 tokens was sized for the answer; the model's thinking needs room on top.
    expect(body.max_tokens).toBe(ANTHROPIC_THINKING_MIN_MAX_TOKENS);
    expect(JSON.parse(result.text)).toEqual({ verdict: "confirm" });
    expect(result.toolCalls).toEqual([]);
    expect(schema.properties.score).toHaveProperty("minimum"); // the caller's schema is left as it was
  });

  it("closes nested objects and keeps property names that look like keywords", () => {
    const out = anthropicOutputSchema({
      type: "object",
      properties: { maximum: { type: "integer", maximum: 9 }, items: { type: "array", minItems: 1, maxItems: 5, items: { type: "object", properties: { name: { type: "string", maxLength: 10 } } } } },
      required: ["maximum"],
    });
    expect(out).toEqual({
      type: "object",
      properties: {
        maximum: { type: "integer" },
        items: { type: "array", minItems: 1, items: { type: "object", properties: { name: { type: "string" } }, additionalProperties: false } },
      },
      required: ["maximum"],
      additionalProperties: false,
    });
  });

  it("sends a required tool call as auto where it cannot be forced", async () => {
    const send = async (model: string, toolChoice: "auto" | "required" | "none") => {
      const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse")));
      await drain(new AnthropicProvider({ model, apiKey: "k", fetch }).stream({ messages: [{ role: "user", content: "hi" }], tools, toolChoice }));
      return fetch.requests[0]?.body;
    };
    expect((await send("claude-sonnet-5-5", "required")).tool_choice).toEqual({ type: "auto" });
    expect((await send("claude-haiku-5-5", "required")).tool_choice).toEqual({ type: "any" });
    expect((await send("claude-sonnet-4-5", "required")).tool_choice).toEqual({ type: "any" });
    expect((await send("claude-sonnet-5-5", "none")).tool_choice).toEqual({ type: "none" });
  });

  it("leaves room for thinking only on models that think before they answer", async () => {
    const send = async (model: string, maxTokens: number, options: Pick<AnthropicOptions, "effort" | "thinking"> = {}) => {
      const fetch = fakeFetch(() => sseResponse(fixture("anthropic-tool-use.sse")));
      await drain(new AnthropicProvider({ model, apiKey: "k", fetch, ...options }).stream({ messages: [{ role: "user", content: "hi" }], maxTokens }));
      return fetch.requests[0]?.body.max_tokens;
    };
    expect(await send("claude-sonnet-5-5", 120)).toBe(ANTHROPIC_THINKING_MIN_MAX_TOKENS);
    expect(await send("claude-haiku-5-5", 20)).toBe(ANTHROPIC_THINKING_MIN_MAX_TOKENS);
    expect(await send("claude-sonnet-5-5", 4096)).toBe(4096);
    expect(await send("claude-sonnet-5-5", 120, { thinking: "between_tools" })).toBe(120);
    expect(await send("claude-sonnet-4-5", 120)).toBe(120);
    expect(await send("my-proxy-model", 120)).toBe(120);
  });

  it("reports an in-stream overloaded error as a retryable unavailable error", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("anthropic-overloaded.sse")));
    const provider = new AnthropicProvider({ model: "claude-test", apiKey: "k", fetch });
    const events = await drain(provider.stream({ messages: [{ role: "user", content: "hi" }] }));
    const last = events.at(-1);
    expect(last?.type).toBe("error");
    if (last?.type !== "error") throw new Error("unreachable");
    expect(last.error).toMatchObject({ code: "unavailable", kind: "stream", retryable: true, provider: "anthropic" });
    expect(last.usage?.inputTokens).toBe(25);
  });

  it("maps HTTP errors with Retry-After", async () => {
    const fetch = fakeFetch(() =>
      sseResponse(`{"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your rate limit"}}`, {
        status: 429,
        headers: { "retry-after": "2" },
      }),
    );
    const provider = new AnthropicProvider({ model: "claude-test", apiKey: "k", fetch });
    const result = await collectStream(provider.stream({ messages: [{ role: "user", content: "hi" }] }));
    expect(result.error).toMatchObject({ code: "rate_limited", kind: "http", status: 429, retryAfterMs: 2000, retryable: true });
    expect(result.error?.message).toContain("rate limit");
  });

  it("fails fast with a config error when no API key is configured", async () => {
    const fetch = fakeFetch(() => sseResponse(""));
    const provider = new AnthropicProvider({ model: "claude-test", fetch });
    const result = await collectStream(provider.stream({ messages: [{ role: "user", content: "hi" }] }));
    expect(result.error).toMatchObject({ kind: "config", code: "bad_request", retryable: false });
    expect(fetch.requests).toHaveLength(0);
  });
});
