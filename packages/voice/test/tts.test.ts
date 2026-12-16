import { afterEach, describe, expect, it } from "vitest";
import { MediaFlags } from "@freefall/protocol";
import { samplesToPcm16 } from "../src/audio/pcm.ts";
import { sine } from "../src/audio/synthetic.ts";
import { ElevenLabsTtsProvider, GoogleTtsProvider, OpenAITtsProvider, RmcPipelineTtsProvider } from "../src/tts/adapters.ts";
import { SpeechPlayer, type AudioOutFrame } from "../src/tts/player.ts";
import { createTtsProvider } from "../src/providers.ts";
import type { FetchLike } from "../src/tts/http.ts";
import { FakeTtsProvider } from "./helpers.ts";
import { collect, startMockServer, type MockServer } from "./ws-server.ts";

interface Captured {
  url: string;
  init: RequestInit;
}

/** fetch double returning a streamed body made of `chunks`. */
function mockFetch(chunks: Uint8Array[], status = 200, captured: Captured[] = []): FetchLike {
  return async (url, init) => {
    captured.push({ url, init: init ?? {} });
    if (status !== 200) return new Response("nope", { status });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    });
    return new Response(body, { status: 200 });
  };
}

const opts = { lang: "en" as const, sampleRate: 24_000 as const };

describe("TTS adapters", () => {
  it("OpenAI: posts the speech request and yields sample-aligned PCM", async () => {
    const captured: Captured[] = [];
    const tts = new OpenAITtsProvider({ env: { OPENAI_API_KEY: "sk" }, fetch: mockFetch([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6, 7])], 200, captured), voices: { tr: "nova" } });
    const out = await collect(tts.synthesize("Merhaba", { lang: "tr", sampleRate: 24_000 }));
    expect(out.map((c) => c.byteLength)).toEqual([2, 4]);
    expect(captured[0]!.url).toBe("https://api.openai.com/v1/audio/speech");
    expect((captured[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer sk");
    expect(JSON.parse(captured[0]!.init.body as string)).toEqual({ model: "gpt-4o-mini-tts", input: "Merhaba", voice: "nova", response_format: "pcm" });
  });

  it("maps HTTP errors to provider error codes", async () => {
    const tts = new OpenAITtsProvider({ apiKey: "k", fetch: mockFetch([], 429) });
    await expect(collect(tts.synthesize("hi there", opts))).rejects.toMatchObject({ error: { code: "rate_limited", retryable: true } });
    const auth = new ElevenLabsTtsProvider({ apiKey: "k", voice: "v", fetch: mockFetch([], 401) });
    await expect(collect(auth.synthesize("hi there", opts))).rejects.toMatchObject({ error: { code: "auth" } });
    await expect(collect(new OpenAITtsProvider({ env: {} }).synthesize("hi", opts))).rejects.toMatchObject({ error: { code: "auth" } });
  });

  it("Google: decodes LINEAR16 WAV audioContent into 24 kHz PCM slices", async () => {
    const pcm = samplesToPcm16(sine(300, 500, { sampleRate: 24_000 }));
    const header = new Uint8Array(44);
    const v = new DataView(header.buffer);
    [..."RIFF"].forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
    v.setUint32(4, 36 + pcm.byteLength, true);
    [..."WAVEfmt "].forEach((c, i) => v.setUint8(8 + i, c.charCodeAt(0)));
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 24000, true);
    v.setUint32(28, 48000, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    [..."data"].forEach((c, i) => v.setUint8(36 + i, c.charCodeAt(0)));
    v.setUint32(40, pcm.byteLength, true);
    const wav = Buffer.concat([header, pcm]).toString("base64");
    const captured: { url: string; body: unknown }[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      captured.push({ url, body: JSON.parse(init?.body as string) });
      return new Response(JSON.stringify({ audioContent: wav }), { status: 200 });
    };
    const tts = new GoogleTtsProvider({ env: { GOOGLE_TTS_API_KEY: "gk" }, fetch: fetchImpl, voices: { tr: "tr-TR-Wavenet-A" } });
    const out = await collect(tts.synthesize("Tamam", { lang: "tr", sampleRate: 24_000 }));
    expect(out.reduce((n, c) => n + c.byteLength, 0)).toBe(pcm.byteLength);
    expect(out.length).toBe(3); // 500 ms in 200 ms slices
    expect(captured[0]!.url).toBe("https://texttospeech.googleapis.com/v1/text:synthesize?key=gk");
    expect(captured[0]!.body).toEqual({
      input: { text: "Tamam" },
      voice: { languageCode: "tr-TR", name: "tr-TR-Wavenet-A" },
      audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 24000 },
    });
  });

  it("ElevenLabs-compatible: streams pcm_24000 from a custom base URL", async () => {
    const captured: Captured[] = [];
    const tts = new ElevenLabsTtsProvider({ apiKey: "el", baseUrl: "https://tts.example.eu/", env: { ELEVENLABS_VOICE_ID: "voice1" }, fetch: mockFetch([new Uint8Array(8)], 200, captured) });
    const out = await collect(tts.synthesize("Hello", opts));
    expect(out[0]!.byteLength).toBe(8);
    expect(captured[0]!.url).toBe("https://tts.example.eu/v1/text-to-speech/voice1/stream?output_format=pcm_24000");
    expect((captured[0]!.init.headers as Record<string, string>)["xi-api-key"]).toBe("el");
    expect(JSON.parse(captured[0]!.init.body as string)).toEqual({ text: "Hello", model_id: "eleven_flash_v2_5", language_code: "en" });
  });

  it("stops streaming when aborted", async () => {
    let cancelled = false;
    const fetchImpl: FetchLike = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(100));
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    const controller = new AbortController();
    const tts = new OpenAITtsProvider({ apiKey: "k", fetch: fetchImpl });
    let n = 0;
    for await (const _ of tts.synthesize("long text here", opts, controller.signal)) {
      if (++n === 3) controller.abort();
    }
    expect(n).toBe(3);
    expect(cancelled).toBe(true);
  });

  it("factory builds TTS adapters", () => {
    expect(createTtsProvider({ provider: "elevenlabs", model: "eleven_flash_v2_5", hosting: "cloud" }).provider).toBe("elevenlabs");
    expect(createTtsProvider({ provider: "google", model: "standard", hosting: "cloud" }).provider).toBe("google");
    expect(createTtsProvider({ provider: "rmc", model: "tr", hosting: "on_prem" }).provider).toBe("rmc");
    expect(createTtsProvider({ provider: "openai", model: "gpt-4o-mini-tts", hosting: "cloud" }).provider).toBe("openai");
  });
});

describe("RMC pipeline TTS", () => {
  const servers: MockServer[] = [];
  afterEach(async () => {
    for (const s of servers.splice(0)) await s.close();
  });

  it("requests synthesis and yields binary chunks until done", async () => {
    const s = await startMockServer((c) => {
      void c.waitFor((m) => m.type === "synthesize").then(() => {
        c.socket.send(Buffer.alloc(3));
        c.socket.send(Buffer.alloc(5));
        c.socket.send(JSON.stringify({ type: "done" }));
      });
    });
    servers.push(s);
    const tts = new RmcPipelineTtsProvider({ env: { RMC_TTS_URL: s.url }, voices: { tr: "ayla" } });
    const out = await collect(tts.synthesize("Merhaba", { lang: "tr", sampleRate: 24_000 }));
    expect(out.map((c) => c.byteLength)).toEqual([2, 6]);
    expect(s.connections[0]!.json[0]).toEqual({ type: "synthesize", text: "Merhaba", lang: "tr", sampleRate: 24000, encoding: "pcm16le", voice: "ayla" });
  });

  it("sends cancel on abort and surfaces pipeline errors", async () => {
    const s = await startMockServer((c) => {
      void c.waitFor((m) => m.type === "synthesize").then(() => c.socket.send(Buffer.alloc(4)));
    });
    servers.push(s);
    const controller = new AbortController();
    const tts = new RmcPipelineTtsProvider({ endpoint: s.url });
    for await (const _ of tts.synthesize("hello", opts, controller.signal)) controller.abort();
    const conn = s.connections[0]!;
    await conn.waitFor((m) => m.type === "cancel");

    const s2 = await startMockServer((c) => {
      void c.waitFor((m) => m.type === "synthesize").then(() => c.socket.send(JSON.stringify({ type: "error", code: "unavailable", message: "gpu busy" })));
    });
    servers.push(s2);
    await expect(collect(new RmcPipelineTtsProvider({ endpoint: s2.url }).synthesize("x", opts))).rejects.toMatchObject({ error: { code: "unavailable", message: "gpu busy" } });
  });
});

describe("SpeechPlayer", () => {
  const clock = { now: () => Date.now() };

  it("starts synthesis with the first clause and frames audio with END on the last frame", async () => {
    const tts = new FakeTtsProvider({ msPerChar: 10, chunkMs: 100 });
    const frames: AudioOutFrame[] = [];
    const played: number[] = [];
    const player = new SpeechPlayer(tts, (f) => frames.push(f), { maxLeadMs: Infinity, clock, onAudio: (ms) => played.push(ms) });
    const result = await player.play({ text: "Alright then, I'm opening the downloads folder. It may take a second.", lang: "en", streamId: 9 });
    expect(result.status).toBe("completed");
    expect(tts.calls.map((c) => c.text)).toEqual(["Alright then,", "I'm opening the downloads folder.", "It may take a second."]);
    expect(frames.every((f) => f.streamId === 9)).toBe(true);
    expect(frames.map((f) => f.seq)).toEqual(frames.map((_, i) => i));
    expect(frames.at(-1)!.flags).toBe(MediaFlags.END);
    expect(frames.slice(0, -1).every((f) => f.flags === 0 && f.payload.byteLength === 1920)).toBe(true);
    const totalBytes = frames.reduce((n, f) => n + f.payload.byteLength, 0);
    expect(totalBytes).toBe(tts.calls.reduce((n, c) => n + Math.round(c.text.length * 10 * 24) * 2, 0));
    expect(result.audioMs).toBeCloseTo(totalBytes / 48, 5);
    expect(played.reduce((a, b) => a + b, 0)).toBeCloseTo(result.audioMs, 5);
    expect(result.firstAudioAt).toBeDefined();
  });

  it("accepts streamed text deltas", async () => {
    const tts = new FakeTtsProvider();
    const player = new SpeechPlayer(tts, () => undefined, { maxLeadMs: Infinity });
    async function* deltas() {
      yield "Tamam, ";
      yield "dosyayı açıyorum. Sonra";
      yield " kapatacağım.";
    }
    const result = await player.play({ text: deltas(), lang: "tr", streamId: 1 });
    expect(result.status).toBe("completed");
    expect(tts.calls.map((c) => c.text)).toEqual(["Tamam, dosyayı açıyorum.", "Sonra kapatacağım."]);
    expect(tts.calls.every((c) => c.lang === "tr")).toBe(true);
  });

  it("cancels instantly: no further frames, synthesis aborted, no END frame", async () => {
    const tts = new FakeTtsProvider({ msPerChar: 50, chunkMs: 40, delayMs: 5 });
    const frames: AudioOutFrame[] = [];
    const controller = new AbortController();
    const player = new SpeechPlayer(tts, (f) => {
      frames.push(f);
      if (frames.length === 5) controller.abort();
    }, { maxLeadMs: Infinity });
    const started = Date.now();
    const result = await player.play({ text: "This is a long answer that would take many seconds to speak. And more.", lang: "en", streamId: 2, signal: controller.signal });
    expect(result.status).toBe("cancelled");
    expect(Date.now() - started).toBeLessThan(500);
    expect(frames).toHaveLength(5);
    expect(frames.some((f) => f.flags & MediaFlags.END)).toBe(false);
    expect(tts.signals.every((s) => s.aborted)).toBe(true);
  });

  it("cancels while the provider is blocked", async () => {
    const tts = new FakeTtsProvider({ never: true });
    const controller = new AbortController();
    const player = new SpeechPlayer(tts, () => undefined);
    const p = player.play({ text: "Hello there, friend.", lang: "en", streamId: 3, signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    expect((await p).status).toBe("cancelled");
  });

  it("paces sending to the configured lead over real-time playback", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const tts = new FakeTtsProvider({ msPerChar: 20, chunkMs: 200 });
    const player = new SpeechPlayer(tts, () => undefined, {
      clock: { now: () => now },
      maxLeadMs: 200,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });
    const result = await player.play({ text: "Fifty characters of text for a one second answer.", lang: "en", streamId: 4 });
    expect(result.status).toBe("completed");
    expect(sleeps.length).toBeGreaterThan(0);
    // Total virtual time ≈ audio length minus the allowed lead.
    expect(now).toBeGreaterThanOrEqual(result.audioMs - 200 - 40);
  });

  it("reports synthesis failures and terminates the client stream", async () => {
    const tts = new FakeTtsProvider({ failOn: "boom" });
    const frames: AudioOutFrame[] = [];
    const player = new SpeechPlayer(tts, (f) => frames.push(f), { maxLeadMs: Infinity });
    const result = await player.play({ text: "Everything is fine here. Then boom happens.", lang: "en", streamId: 5 });
    expect(result.status).toBe("failed");
    expect(result.error).toMatchObject({ provider: "fake-tts", code: "unavailable" });
    expect(frames.at(-1)!.flags).toBe(MediaFlags.END);
  });
});
