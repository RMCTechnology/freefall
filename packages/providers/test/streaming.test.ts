import { describe, expect, it } from "vitest";
import { collectStream, OpenAIProvider, type ChatStreamEvent } from "../src/index.ts";
import { fakeFetch, fixture, refusingFetch, sseResponse, type StreamProbe } from "./helpers.ts";

const textChunk = (text: string) => `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}},"finish_reason":null}]}\n\n`;
const user = [{ role: "user" as const, content: "hi" }];

describe("HTTP streaming engine", () => {
  it("stops immediately on abort mid-stream (barge-in) and cancels the body", async () => {
    const probe: StreamProbe = { cancelled: false, chunksSent: 0 };
    const fetch = fakeFetch(() => sseResponse(textChunk("Hello") + textChunk(" world"), { hang: true }, probe));
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];
    let abortedAt = 0;
    for await (const event of provider.stream({ messages: user, signal: controller.signal })) {
      events.push(event);
      if (event.type === "text.delta" && event.text === " world") {
        // The body now hangs forever; abort from "elsewhere" (the voice pipeline).
        setTimeout(() => {
          abortedAt = performance.now();
          controller.abort();
        }, 20);
      }
    }
    const latency = performance.now() - abortedAt;
    expect(latency).toBeLessThan(50);
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "cancelled" });
    expect(events.filter((e) => e.type === "done" || e.type === "error")).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 5));
    expect(probe.cancelled).toBe(true);
  });

  it("cancels promptly even when fetch ignores the abort signal", async () => {
    const fetch = fakeFetch(() => new Promise<Response>(() => {}), { ignoreSignal: true });
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const started = performance.now();
    const result = await collectStream(provider.stream({ messages: user }, controller.signal));
    expect(performance.now() - started).toBeLessThan(60);
    expect(result.stopReason).toBe("cancelled");
  });

  it("returns cancelled without any request when already aborted", async () => {
    const fetch = fakeFetch(() => sseResponse(""));
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
    const result = await collectStream(provider.stream({ messages: user, signal: AbortSignal.abort() }));
    expect(result.stopReason).toBe("cancelled");
    expect(fetch.requests).toHaveLength(0);
  });

  it("cancels the body when the consumer stops iterating", async () => {
    const probe: StreamProbe = { cancelled: false, chunksSent: 0 };
    const fetch = fakeFetch(() => sseResponse(fixture("openai-chat-tools.sse"), { chunkSize: 16 }, probe));
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
    for await (const event of provider.stream({ messages: user })) {
      if (event.type === "text.delta") break;
    }
    await new Promise((r) => setTimeout(r, 5));
    expect(probe.cancelled).toBe(true);
  });

  it("measures time to first token", async () => {
    const fetch = fakeFetch(() => sseResponse(textChunk("a") + `data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`, { delayMs: 30 }));
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
    const result = await collectStream(provider.stream({ messages: user }));
    expect(result.metrics?.ttftMs).toBeGreaterThanOrEqual(25);
    expect(result.metrics?.connectMs).not.toBeNull();
    expect(result.metrics!.durationMs).toBeGreaterThanOrEqual(result.metrics!.ttftMs!);
  });

  it("times out waiting for the first token", async () => {
    const fetch = fakeFetch(() => sseResponse(": keep-alive\n\n", { hang: true }));
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch, timeouts: { firstTokenMs: 30 } });
    const result = await collectStream(provider.stream({ messages: user }));
    expect(result.error).toMatchObject({ code: "timeout", kind: "stream", retryable: true });
    expect(result.error?.message).toContain("first token");
  });

  it("times out on an idle stream after tokens", async () => {
    const fetch = fakeFetch(() => sseResponse(textChunk("partial"), { hang: true }));
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
    const result = await collectStream(provider.stream({ messages: user, timeouts: { idleMs: 30 } }));
    expect(result.text).toBe("partial");
    expect(result.error).toMatchObject({ code: "timeout", kind: "stream" });
  });

  it("classifies connect timeouts and refused connections as connection errors", async () => {
    const slow = fakeFetch(() => new Promise<Response>(() => {}));
    const p1 = new OpenAIProvider({ model: "m", apiKey: "k", fetch: slow, timeouts: { connectMs: 20 } });
    expect((await collectStream(p1.stream({ messages: user }))).error).toMatchObject({ kind: "connection", code: "timeout", retryable: true });

    const refused = refusingFetch();
    const p2 = new OpenAIProvider({ model: "m", apiKey: "k", fetch: refused });
    const error = (await collectStream(p2.stream({ messages: user }))).error;
    expect(error).toMatchObject({ kind: "connection", code: "unavailable", retryable: true });
    expect(error?.message).toContain("ECONNREFUSED");
  });

  it("reports a stream that ends before the model finished", async () => {
    const fetch = fakeFetch(() => sseResponse(textChunk("cut")));
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
    const result = await collectStream(provider.stream({ messages: user }));
    expect(result.error).toMatchObject({ kind: "stream", code: "unavailable" });
  });

  it("reports malformed JSON events as non-retryable stream errors", async () => {
    const fetch = fakeFetch(() => sseResponse("data: {not json\n\n"));
    const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
    const result = await collectStream(provider.stream({ messages: user }));
    expect(result.error).toMatchObject({ kind: "stream", code: "internal", retryable: false });
  });

  it("maps HTTP status codes", async () => {
    const cases: [number, string][] = [
      [401, "auth"],
      [400, "bad_request"],
      [429, "rate_limited"],
      [503, "unavailable"],
      [529, "unavailable"],
      [500, "internal"],
    ];
    for (const [status, code] of cases) {
      const fetch = fakeFetch(() => sseResponse(`{"error":{"message":"status ${status}"}}`, { status }));
      const provider = new OpenAIProvider({ model: "m", apiKey: "k", fetch });
      const result = await collectStream(provider.stream({ messages: user }));
      expect(result.error).toMatchObject({ kind: "http", status, code });
      expect(result.error?.message).toBe(`status ${status}`);
    }
  });
});
