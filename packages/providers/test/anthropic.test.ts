import { describe, expect, it } from "vitest";
import { AnthropicProvider, ANTHROPIC_STRUCTURED_TOOL, collectStream, type ChatStreamEvent } from "../src/index.ts";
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
