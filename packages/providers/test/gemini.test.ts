import { describe, expect, it } from "vitest";
import { collectStream, GeminiProvider, type ChatStreamEvent } from "../src/index.ts";
import { drain, fakeFetch, fixture, sseResponse } from "./helpers.ts";

const tools = [{ name: "act", description: "Perform one UI action", inputSchema: { type: "object" } }];

describe("GeminiProvider", () => {
  it("decodes a recorded CRLF-delimited stream with complete function calls", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("gemini-tools.sse"), { chunkSize: 41 }));
    const provider = new GeminiProvider({ model: "gemini-test", apiKey: "g-key", fetch });
    const events = await drain(provider.stream({ messages: [{ role: "user", content: "Safari'yi aç" }], tools }));

    const text = events.filter((e) => e.type === "text.delta").map((e) => (e as { text: string }).text).join("");
    expect(text).toBe("Açıyorum, Safari başlatılıyor.");
    const sequence = events.filter((e) => e.type.startsWith("tool_call.")).map((e) => e.type);
    expect(sequence).toEqual(["tool_call.start", "tool_call.delta", "tool_call.end", "tool_call.start", "tool_call.delta", "tool_call.end"]);
    const ends = events.filter((e): e is Extract<ChatStreamEvent, { type: "tool_call.end" }> => e.type === "tool_call.end");
    expect(ends[0]?.call.id).toMatch(/^call_/); // generated when Gemini omits it
    expect(ends[0]?.call.arguments).toEqual({ type: "launch", bundleId: "com.apple.Safari" });
    expect(ends[1]?.call).toEqual({ id: "fc-given-id", name: "act", arguments: { type: "settle" } });
    expect(events.at(-1)).toMatchObject({
      type: "done",
      stopReason: "tool_use",
      rawStopReason: "STOP",
      usage: { inputTokens: 1530, outputTokens: 81, cachedInputTokens: 1024 },
    });
  });

  it("builds a streamGenerateContent request with tool config, images and function responses", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("gemini-tools.sse")));
    const provider = new GeminiProvider({ model: "gemini-test", apiKey: "g-key", fetch });
    await drain(
      provider.stream({
        system: "sys",
        toolChoice: "required",
        maxTokens: 256,
        temperature: 0.2,
        tools,
        messages: [
          { role: "user", content: [{ type: "text", text: "look" }, { type: "image", mimeType: "image/jpeg", data: new Uint8Array([1, 2]) }] },
          { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "act", arguments: { type: "settle" } }] },
          { role: "tool", toolCallId: "c1", content: "settled" },
        ],
      }),
    );
    const request = fetch.requests[0]!;
    expect(request.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse");
    expect(request.headers["x-goog-api-key"]).toBe("g-key");
    expect(request.body.systemInstruction).toEqual({ parts: [{ text: "sys" }] });
    expect(request.body.generationConfig).toEqual({ maxOutputTokens: 256, temperature: 0.2 });
    expect(request.body.toolConfig).toEqual({ functionCallingConfig: { mode: "ANY" } });
    expect(request.body.tools).toEqual([{ functionDeclarations: [{ name: "act", description: "Perform one UI action", parametersJsonSchema: { type: "object" } }] }]);
    expect(request.body.contents).toEqual([
      { role: "user", parts: [{ text: "look" }, { inlineData: { mimeType: "image/jpeg", data: "AQI=" } }] },
      { role: "model", parts: [{ functionCall: { id: "c1", name: "act", args: { type: "settle" } } }] },
      { role: "user", parts: [{ functionResponse: { id: "c1", name: "act", response: { output: "settled" } } }] },
    ]);
  });

  it("uses bearer auth for Vertex AI regional endpoints and JSON mode for responseSchema", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("gemini-tools.sse")));
    const base = "https://europe-west4-aiplatform.googleapis.com/v1/projects/p/locations/europe-west4/publishers/google";
    const provider = new GeminiProvider({ model: "gemini-test", apiKey: "ya29.token", fetch, baseUrl: base, auth: "bearer" });
    await drain(provider.stream({ messages: [{ role: "user", content: "x" }], responseSchema: { type: "object" } }));
    const request = fetch.requests[0]!;
    expect(request.url).toBe(`${base}/models/gemini-test:streamGenerateContent?alt=sse`);
    expect(request.headers.authorization).toBe("Bearer ya29.token");
    expect(request.headers["x-goog-api-key"]).toBeUndefined();
    expect(request.body.generationConfig).toEqual({ responseMimeType: "application/json", responseJsonSchema: { type: "object" } });
  });

  it("rejects tool results that reference an unknown call", async () => {
    const fetch = fakeFetch(() => sseResponse(fixture("gemini-tools.sse")));
    const provider = new GeminiProvider({ model: "gemini-test", apiKey: "k", fetch });
    const result = await collectStream(provider.stream({ messages: [{ role: "tool", toolCallId: "nope", content: "x" }] }));
    expect(result.error).toMatchObject({ kind: "config", code: "bad_request" });
    expect(fetch.requests).toHaveLength(0);
  });

  it("maps MAX_TOKENS and in-stream errors", async () => {
    const maxTokens = `data: {"candidates":[{"content":{"parts":[{"text":"partial"}],"role":"model"},"finishReason":"MAX_TOKENS"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":3}}\r\n\r\n`;
    const p1 = new GeminiProvider({ model: "g", apiKey: "k", fetch: fakeFetch(() => sseResponse(maxTokens)) });
    expect((await collectStream(p1.stream({ messages: [{ role: "user", content: "x" }] }))).stopReason).toBe("max_tokens");

    const error = `data: {"error":{"code":429,"message":"Resource has been exhausted","status":"RESOURCE_EXHAUSTED"}}\r\n\r\n`;
    const p2 = new GeminiProvider({ model: "g", apiKey: "k", fetch: fakeFetch(() => sseResponse(error)) });
    expect((await collectStream(p2.stream({ messages: [{ role: "user", content: "x" }] }))).error).toMatchObject({ code: "rate_limited" });
  });
});
