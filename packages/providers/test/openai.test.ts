import { describe, expect, it } from "vitest";
import { collectStream, OpenAICompatibleProvider, OpenAIProvider, ProviderConfigError, type ChatStreamEvent } from "../src/index.ts";
import { drain, fakeFetch, fixture, sseResponse } from "./helpers.ts";

const tools = [{ name: "act", description: "Perform one UI action", inputSchema: { type: "object" } }];
type ToolEnd = Extract<ChatStreamEvent, { type: "tool_call.end" }>;

describe("OpenAIProvider (Chat Completions)", () => {
  it("decodes a recorded stream with two sequential tool calls", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("openai-chat-tools.sse"), { chunkSize: 50 }));
    const provider = new OpenAIProvider({ model: "gpt-test", apiKey: "sk-test", fetch });
    const events = await drain(provider.stream({ messages: [{ role: "user", content: "Type a greeting and send" }], tools }));

    const text = events.filter((e) => e.type === "text.delta").map((e) => (e as { text: string }).text).join("");
    expect(text).toBe("Sure, typing it now.");
    const ends = events.filter((e): e is ToolEnd => e.type === "tool_call.end");
    expect(ends.map((e) => e.call)).toEqual([
      { id: "call_q1W2e3R4t5Y6u7I8", name: "act", arguments: { type: "type", target: { ref: "e7" }, text: "Merhaba Ayşe" } },
      { id: "call_Z9x8C7v6B5n4M3a2", name: "act", arguments: { type: "key", keys: ["cmd", "enter"] } },
    ]);
    // Call 0 ends as soon as call 1 starts, not at the end of the turn.
    const secondStart = events.findIndex((e) => e.type === "tool_call.start" && e.index === 1);
    expect(events.indexOf(ends[0]!)).toBeLessThan(secondStart);

    const done = events.at(-1);
    expect(done).toMatchObject({ type: "done", stopReason: "tool_use", usage: { inputTokens: 2210, outputTokens: 64, cachedInputTokens: 1920 } });
    expect(events.at(-2)?.type).toBe("usage");
  });

  it("builds a Chat Completions request", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("openai-chat-tools.sse")));
    const provider = new OpenAIProvider({ model: "gpt-test", apiKey: "sk-test", fetch });
    await drain(
      provider.stream({
        system: "sys",
        maxTokens: 300,
        toolChoice: "auto",
        tools,
        responseSchema: { type: "object" },
        messages: [
          { role: "user", content: [{ type: "image", mimeType: "image/jpeg", data: new Uint8Array([255]) }] },
          { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "act", arguments: { type: "settle" } }] },
          { role: "tool", toolCallId: "c1", content: "element not found", isError: true },
        ],
      }),
    );
    const request = fetch.requests[0]!;
    expect(request.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(request.headers.authorization).toBe("Bearer sk-test");
    expect(request.body).toMatchObject({
      model: "gpt-test",
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: 300,
      tool_choice: "auto",
      response_format: { type: "json_schema", json_schema: { name: "response", schema: { type: "object" }, strict: false } },
    });
    expect(request.body.tools[0]).toEqual({ type: "function", function: { name: "act", description: "Perform one UI action", parameters: { type: "object" } } });
    expect(request.body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,/w==" } }] },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "act", arguments: '{"type":"settle"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "ERROR: element not found" },
    ]);
  });

  it("reports invalid tool-call JSON without throwing", async () => {
    const sse =
      `data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c9","function":{"name":"act","arguments":"{\\"type\\": \\"cli"}}]},"finish_reason":null}]}\n\n` +
      `data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`;
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch: fakeFetch(() => sseResponse(sse)) });
    const events = await drain(provider.stream({ messages: [{ role: "user", content: "x" }] }));
    const end = events.find((e): e is ToolEnd => e.type === "tool_call.end");
    expect(end?.parseError).toMatch(/invalid tool arguments JSON/);
    expect(end?.call.arguments).toEqual({});
    expect(end?.rawArguments).toBe('{"type": "cli');
  });

  it("decodes in-stream error chunks", async () => {
    const sse = `data: {"error":{"message":"The server had an error while processing your request.","type":"server_error"}}\n\n`;
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch: fakeFetch(() => sseResponse(sse)) });
    const result = await collectStream(provider.stream({ messages: [{ role: "user", content: "x" }] }));
    expect(result.error).toMatchObject({ kind: "stream", code: "internal" });
  });
});

describe("OpenAIProvider (Responses API)", () => {
  it("decodes a recorded Responses stream", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("openai-responses-tools.sse"), { chunkSize: 90 }));
    const provider = new OpenAIProvider({ model: "gpt-test", apiKey: "sk", fetch, api: "responses" });
    const result = await collectStream(provider.stream({ system: "sys", messages: [{ role: "user", content: "scroll" }], tools, maxTokens: 100 }));
    expect(result.text).toBe("Scrolling down.");
    expect(result.toolCalls).toEqual([{ id: "call_Rsp0001", name: "act", arguments: { type: "scroll", dy: 600 } }]);
    expect(result.stopReason).toBe("tool_use");
    expect(result.usage).toEqual({ inputTokens: 980, outputTokens: 31, cachedInputTokens: 512 });

    const request = fetch.requests[0]!;
    expect(request.url).toBe("https://api.openai.com/v1/responses");
    expect(request.body).toMatchObject({ model: "gpt-test", instructions: "sys", stream: true, store: false, max_output_tokens: 100 });
    expect(request.body.input).toEqual([{ role: "user", content: [{ type: "input_text", text: "scroll" }] }]);
    expect(request.body.tools[0]).toMatchObject({ type: "function", name: "act", parameters: { type: "object" } });
  });

  it("maps tool history to function_call items", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("openai-responses-tools.sse")));
    const provider = new OpenAIProvider({ model: "gpt-test", apiKey: "sk", fetch, api: "responses" });
    await drain(
      provider.stream({
        messages: [
          { role: "user", content: [{ type: "image", mimeType: "image/jpeg", data: new Uint8Array([0]) }] },
          { role: "assistant", content: "ok", toolCalls: [{ id: "c1", name: "act", arguments: {} }] },
          { role: "tool", toolCallId: "c1", content: "done" },
        ],
      }),
    );
    expect(fetch.requests[0]!.body.input).toEqual([
      { role: "user", content: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==" }] },
      { role: "assistant", content: [{ type: "output_text", text: "ok" }] },
      { type: "function_call", call_id: "c1", name: "act", arguments: "{}" },
      { type: "function_call_output", call_id: "c1", output: "done" },
    ]);
  });
});

describe("OpenAICompatibleProvider", () => {
  it("streams a vLLM fixture against a configurable base URL without an API key", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("vllm-tools.sse"), { chunkSize: 23 }));
    const provider = new OpenAICompatibleProvider({ model: "Qwen/Qwen3-32B", baseUrl: "https://llm.eu.example.com/v1/", fetch });
    const result = await collectStream(provider.stream({ messages: [{ role: "user", content: "new mail" }], tools, maxTokens: 64 }));
    expect(result.toolCalls).toEqual([{ id: "chatcmpl-tool-4b1e", name: "act", arguments: { type: "menu", path: ["File", "New Message"] } }]);
    expect(result.usage).toEqual({ inputTokens: 1712, outputTokens: 33 });
    expect(result.provider).toBe("openai-compatible");
    const request = fetch.requests[0]!;
    expect(request.url).toBe("https://llm.eu.example.com/v1/chat/completions");
    expect(request.headers.authorization).toBeUndefined();
    expect(request.body.max_tokens).toBe(64);
    expect(request.body.max_completion_tokens).toBeUndefined();
  });

  it("handles Mistral-style tool calls without an index, delivered whole", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("mistral-tools.sse")));
    const provider = new OpenAICompatibleProvider({ model: "mistral-small-latest", baseUrl: "https://api.mistral.ai/v1", apiKey: "mk", fetch, providerId: "mistral" });
    const result = await collectStream(provider.stream({ messages: [{ role: "user", content: "wait" }], tools }));
    expect(result.toolCalls).toEqual([{ id: "D681PevKs", name: "act", arguments: { type: "wait", ms: 250 } }]);
    expect(result.stopReason).toBe("tool_use");
    expect(result.usage).toEqual({ inputTokens: 640, outputTokens: 21 });
    expect(fetch.requests[0]!.headers.authorization).toBe("Bearer mk");
  });

  it("requires a valid http(s) base URL", () => {
    expect(() => new OpenAICompatibleProvider({ model: "m", baseUrl: "" })).toThrow(ProviderConfigError);
    expect(() => new OpenAICompatibleProvider({ model: "m", baseUrl: "ftp://x" })).toThrow(ProviderConfigError);
  });
});
