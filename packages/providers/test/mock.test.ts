import { describe, expect, it } from "vitest";
import { collectStream, MockProvider, MockSttProvider, MockTtsProvider, toLlmProvider, type ChatStreamEvent } from "../src/index.ts";
import { drain } from "./helpers.ts";

const user = [{ role: "user" as const, content: "open mail" }];

describe("MockProvider", () => {
  it("replays scripted turns in order with incremental tool calls", async () => {
    const mock = new MockProvider({
      script: [
        { steps: [{ type: "text", text: "Opening Mail." }, { type: "tool_call", name: "act", arguments: { type: "launch", bundleId: "com.apple.mail" }, id: "c1" }] },
        { steps: [{ type: "text", text: "Done." }], usage: { inputTokens: 10, outputTokens: 2 } },
      ],
    });
    const first = await drain(mock.stream({ messages: user }));
    expect(first.filter((e) => e.type === "tool_call.delta").length).toBe(3);
    const r1 = await collectStream((async function* () { yield* first; })());
    expect(r1.text).toBe("Opening Mail.");
    expect(r1.toolCalls).toEqual([{ id: "c1", name: "act", arguments: { type: "launch", bundleId: "com.apple.mail" } }]);
    expect(r1.stopReason).toBe("tool_use");

    const r2 = await collectStream(mock.stream({ messages: user }));
    expect(r2).toMatchObject({ text: "Done.", stopReason: "end", usage: { inputTokens: 10, outputTokens: 2 } });
    expect(mock.calls).toBe(2);
    expect(mock.requests).toHaveLength(2);

    const r3 = await collectStream(mock.stream({ messages: user }));
    expect(r3).toMatchObject({ text: "", stopReason: "end" });
  });

  it("applies first-token and inter-token latency and reports ttft", async () => {
    const mock = new MockProvider({ firstTokenLatencyMs: 40, interTokenLatencyMs: 5, textChunkSize: 2, script: [{ steps: [{ type: "text", text: "abcdef" }] }] });
    const started = performance.now();
    const result = await collectStream(mock.stream({ messages: user }));
    expect(performance.now() - started).toBeGreaterThanOrEqual(45);
    expect(result.metrics?.ttftMs).toBeGreaterThanOrEqual(35);
  });

  it("stops within milliseconds when aborted during latency or hang", async () => {
    const mock = new MockProvider({ script: [{ steps: [{ type: "text", text: "a" }, { type: "hang" }] }, { steps: [{ type: "text", text: "x" }], firstTokenLatencyMs: 10_000 }] });
    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];
    let abortedAt = 0;
    for await (const event of mock.stream({ messages: user, signal: controller.signal })) {
      events.push(event);
      if (event.type === "text.delta") {
        setTimeout(() => {
          abortedAt = performance.now();
          controller.abort();
        }, 10);
      }
    }
    expect(performance.now() - abortedAt).toBeLessThan(50);
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "cancelled" });

    const c2 = new AbortController();
    setTimeout(() => c2.abort(), 10);
    const started = performance.now();
    const r = await collectStream(mock.stream({ messages: user }, c2.signal));
    expect(performance.now() - started).toBeLessThan(50);
    expect(r.stopReason).toBe("cancelled");
  });

  it("scripts errors and invalid tool JSON", async () => {
    const mock = new MockProvider({
      script: (_request, index) =>
        index === 0
          ? { steps: [{ type: "error", code: "rate_limited", status: 429 }] }
          : { steps: [{ type: "tool_call", name: "act", rawArguments: "{oops" }] },
    });
    const r1 = await collectStream(mock.stream({ messages: user }));
    expect(r1.error).toMatchObject({ code: "rate_limited", kind: "http", status: 429, retryable: true, provider: "mock" });
    const events = await drain(mock.stream({ messages: user }));
    expect(events.find((e) => e.type === "tool_call.end")).toMatchObject({ parseError: expect.stringContaining("invalid") });
  });

  it("bridges to the LlmProvider port with complete tool calls only", async () => {
    const mock = new MockProvider({ script: [{ steps: [{ type: "text", text: "hi" }, { type: "tool_call", name: "act", arguments: { type: "settle" }, id: "c" }] }] });
    const events = await drain(toLlmProvider(mock).stream({ messages: user }));
    expect(events.map((e) => e.type)).toEqual(["text.delta", "tool_call", "done"]);
    expect(events[1]).toEqual({ type: "tool_call", call: { id: "c", name: "act", arguments: { type: "settle" } } });
    expect(events[2]).toMatchObject({ type: "done", stopReason: "tool_use" });
  });
});

describe("speech mocks", () => {
  it("MockSttProvider emits speech_start, partials, speech_end and final", async () => {
    const stt = new MockSttProvider({ utterances: [{ text: "Yeni e-posta yaz", lang: "tr", confidence: 0.93 }], now: () => 42 });
    const stream = await stt.open({ locale: "auto", sampleRate: 16_000 });
    stream.write(new Uint8Array(640));
    stream.write(new Uint8Array(640));
    stream.end();
    const events = await drain(stream.events);
    expect(events).toEqual([
      { type: "speech_start", at: 42 },
      { type: "partial", text: "Yeni", lang: "tr" },
      { type: "partial", text: "Yeni e-posta", lang: "tr" },
      { type: "speech_end", at: 42 },
      { type: "final", text: "Yeni e-posta yaz", lang: "tr", confidence: 0.93 },
    ]);
    expect(stt.opened).toEqual(["auto"]);
  });

  it("MockSttProvider abort ends the stream without a final", async () => {
    const stt = new MockSttProvider({ utterances: [{ text: "x" }] });
    const stream = await stt.open({ locale: "en", sampleRate: 16_000 });
    stream.abort();
    expect(await drain(stream.events)).toEqual([]);
  });

  it("MockTtsProvider yields PCM16 24 kHz chunks and honours abort", async () => {
    const tts = new MockTtsProvider({ msPerChar: 20, chunkMs: 20 });
    const chunks = await drain(tts.synthesize("hello", { lang: "en", sampleRate: 24_000 }));
    expect(chunks).toHaveLength(5);
    expect(chunks[0]?.byteLength).toBe(960);
    const aborted = await drain(tts.synthesize("hello", { lang: "en", sampleRate: 24_000 }, AbortSignal.abort()));
    expect(aborted).toEqual([]);
    expect(tts.spoken).toEqual(["hello", "hello"]);
  });
});
