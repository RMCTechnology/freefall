import { afterEach, describe, expect, it } from "vitest";
import type { SttEvent } from "@freefall/protocol";
import { pcm16ToSamples } from "../src/audio/pcm.ts";
import { VoiceProviderError } from "../src/errors.ts";
import { DeepgramSttProvider } from "../src/stt/deepgram.ts";
import { GeminiLiveSttProvider } from "../src/stt/gemini-live.ts";
import { OpenAIRealtimeSttProvider } from "../src/stt/openai-realtime.ts";
import { RmcPipelineSttProvider } from "../src/stt/rmc-pipeline.ts";
import { createSttProvider, registerVoiceProviders, speechAuth } from "../src/providers.ts";
import { collect, startMockServer, type MockServer } from "./ws-server.ts";

const servers: MockServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});
async function server(...args: Parameters<typeof startMockServer>): Promise<MockServer> {
  const s = await startMockServer(...args);
  servers.push(s);
  return s;
}

const pcm = (n: number) => {
  const b = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) b[i * 2] = i % 256;
  return b;
};

describe("OpenAI Realtime STT", () => {
  it("configures a transcription session, streams 24 kHz base64 audio and assembles the final", async () => {
    const s = await server((c) => {
      void c.waitFor((m) => m.type === "input_audio_buffer.commit").then(() => {
        c.socket.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", delta: "Ayşe'ye " }));
        c.socket.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", delta: "cevap ver" }));
        c.socket.send(JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", transcript: "Ayşe'ye cevap ver" }));
      });
    });
    const provider = new OpenAIRealtimeSttProvider({ url: s.url, env: { OPENAI_API_KEY: "sk-test" }, model: "gpt-4o-transcribe", prompt: "names" });
    const stream = await provider.open({ locale: "tr", sampleRate: 16_000, hints: ["Ayşe"] });
    const conn = await s.nextConnection();
    expect(conn.request.headers.authorization).toBe("Bearer sk-test");
    stream.write(pcm(320));
    stream.end();
    const events = await collect(stream.events);
    const setup = conn.json[0] as { type: string; session: { type: string; audio: { input: Record<string, unknown> } } };
    expect(setup.type).toBe("session.update");
    expect(setup.session.type).toBe("transcription");
    expect(setup.session.audio.input).toMatchObject({
      format: { type: "audio/pcm", rate: 24000 },
      transcription: { model: "gpt-4o-transcribe", language: "tr", prompt: "names Ayşe" },
      turn_detection: null,
    });
    const append = conn.json.find((m) => m.type === "input_audio_buffer.append") as { audio: string };
    expect(Buffer.from(append.audio, "base64").byteLength).toBe(480 * 2);
    expect(events).toEqual<SttEvent[]>([
      { type: "partial", text: "Ayşe'ye" },
      { type: "partial", text: "Ayşe'ye cevap ver" },
      { type: "final", text: "Ayşe'ye cevap ver", lang: "tr" },
    ]);
  });

  it("rejects open() with an auth error when the key is missing or the handshake is refused", async () => {
    await expect(new OpenAIRealtimeSttProvider({ env: {} }).open({ locale: "auto", sampleRate: 16_000 })).rejects.toMatchObject({
      error: { code: "auth", provider: "openai" },
    });
    const s = await server(undefined, 401);
    const err = await new OpenAIRealtimeSttProvider({ url: s.url, apiKey: "bad" }).open({ locale: "auto", sampleRate: 16_000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VoiceProviderError);
    expect((err as VoiceProviderError).error.code).toBe("auth");
  });

  it("treats an empty commit as an empty final and maps provider errors", async () => {
    const s = await server((c) => {
      void c.waitFor((m) => m.type === "input_audio_buffer.commit").then(() =>
        c.socket.send(JSON.stringify({ type: "error", error: { code: "input_audio_buffer_commit_empty", message: "empty" } })),
      );
    });
    const stream = await new OpenAIRealtimeSttProvider({ url: s.url, apiKey: "k" }).open({ locale: "auto", sampleRate: 16_000 });
    stream.end();
    expect(await collect(stream.events)).toEqual([{ type: "final", text: "", lang: "en" }]);

    const s2 = await server((c) => c.socket.send(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad model" } })));
    const stream2 = await new OpenAIRealtimeSttProvider({ url: s2.url, apiKey: "k" }).open({ locale: "auto", sampleRate: 16_000 });
    const events = await collect(stream2.events);
    expect(events[0]).toMatchObject({ type: "error", error: { code: "bad_request", message: "bad model" } });
  });
});

describe("Deepgram STT", () => {
  it("streams binary linear16 and stitches interim/final segments with language tags", async () => {
    const s = await server((c) => {
      const result = (transcript: string, isFinal: boolean) =>
        JSON.stringify({ type: "Results", is_final: isFinal, channel: { alternatives: [{ transcript, confidence: 0.8, languages: ["tr"] }] } });
      c.socket.on("message", (data: Buffer, isBinary: boolean) => {
        if (isBinary) return;
        if (JSON.parse(data.toString()).type === "CloseStream") {
          c.socket.send(result("dosyayı", false));
          c.socket.send(result("dosyayı aç", true));
          c.socket.send(result("lütfen", true));
          c.socket.send(JSON.stringify({ type: "Metadata" }));
          c.socket.close();
        }
      });
    });
    const provider = new DeepgramSttProvider({ baseUrl: `${s.url}/v1/listen`, env: { DEEPGRAM_API_KEY: "dg" } });
    const stream = await provider.open({ locale: "auto", sampleRate: 16_000, hints: ["Freefall"] });
    const conn = await s.nextConnection();
    expect(conn.request.headers.authorization).toBe("Token dg");
    const url = new URL(conn.request.url ?? "", "ws://x");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ model: "nova-3", encoding: "linear16", sample_rate: "16000", language: "multi", interim_results: "true", keyterm: "Freefall" });
    stream.write(pcm(320));
    stream.end();
    const events = await collect(stream.events);
    expect(conn.binary[0]!.byteLength).toBe(640);
    expect(events.filter((e) => e.type === "partial").map((e) => (e as { text: string }).text)).toEqual(["dosyayı", "dosyayı aç", "dosyayı aç lütfen"]);
    expect(events.at(-1)).toEqual({ type: "final", text: "dosyayı aç lütfen", lang: "tr", confidence: 0.8 });
  });

  it("uses the concrete language and reports supportsAutoLanguage", () => {
    const p = new DeepgramSttProvider({ supportsAutoLanguage: false, model: "nova-2" });
    expect(p.supportsAutoLanguage).toBe(false);
    expect(new URL(p.buildUrl("tr")).searchParams.get("language")).toBe("tr");
  });
});

describe("Gemini Live STT", () => {
  it("sends setup, waits for setupComplete, frames the activity and collects input transcription", async () => {
    const s = await server((c) => {
      void c.waitFor((m) => "setup" in m).then(() => c.socket.send(JSON.stringify({ setupComplete: {} })));
      void c.waitFor((m) => (m.realtimeInput as Record<string, unknown> | undefined)?.activityEnd !== undefined).then(() => {
        c.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: "open the " } } }));
        c.socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: "settings" } } }));
        c.socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      });
    });
    const provider = new GeminiLiveSttProvider({ url: s.url, env: { GEMINI_API_KEY: "g-key" }, model: "gemini-live-test" });
    const streamPromise = provider.open({ locale: "auto", sampleRate: 16_000 });
    const conn = await s.nextConnection();
    const stream = await streamPromise;
    expect(new URL(conn.request.url ?? "", "ws://x").searchParams.get("key")).toBe("g-key");
    stream.write(pcm(160));
    stream.end();
    const events = await collect(stream.events);
    const setup = conn.json[0] as { setup: Record<string, unknown> };
    expect(setup.setup).toMatchObject({
      model: "models/gemini-live-test",
      inputAudioTranscription: {},
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
    });
    const kinds = conn.json.slice(1).map((m) => Object.keys(m.realtimeInput as object)[0]);
    expect(kinds).toEqual(["activityStart", "audio", "activityEnd"]);
    const audio = (conn.json[2]!.realtimeInput as { audio: { mimeType: string; data: string } }).audio;
    expect(audio.mimeType).toBe("audio/pcm;rate=16000");
    expect(Buffer.from(audio.data, "base64").byteLength).toBe(320);
    expect(events.at(-1)).toEqual({ type: "final", text: "open the settings", lang: "en" });
  });

  it("uses a bearer token for Vertex AI endpoints", async () => {
    const s = await server((c) => void c.waitFor((m) => "setup" in m).then(() => c.socket.send(JSON.stringify({ setupComplete: {} }))));
    const stream = await new GeminiLiveSttProvider({ url: s.url, env: { GOOGLE_ACCESS_TOKEN: "ya29" }, model: "projects/p/locations/europe-west4/publishers/google/models/m" }).open({ locale: "en", sampleRate: 16_000 });
    const conn = await s.nextConnection();
    expect(conn.request.headers.authorization).toBe("Bearer ya29");
    expect((conn.json[0] as { setup: { model: string } }).setup.model).toBe("projects/p/locations/europe-west4/publishers/google/models/m");
    stream.abort();
  });
});

describe("RMC pipeline STT", () => {
  it("speaks the documented protocol", async () => {
    const s = await server((c) => {
      void c.waitFor((m) => m.type === "start").then(() => c.socket.send(JSON.stringify({ type: "ready" })));
      void c.waitFor((m) => m.type === "stop").then(() => {
        c.socket.send(JSON.stringify({ type: "speech_start", at: 5 }));
        c.socket.send(JSON.stringify({ type: "partial", text: "poliçeyi", lang: "tr" }));
        c.socket.send(JSON.stringify({ type: "final", text: "poliçeyi yenile", lang: "tr-TR", confidence: 0.97 }));
      });
    });
    const provider = new RmcPipelineSttProvider({ env: { RMC_STT_URL: s.url, RMC_SPEECH_TOKEN: "tok" }, model: "akilliarama-tr" });
    const streamPromise = provider.open({ locale: "auto", sampleRate: 16_000, hints: ["poliçe"] });
    // Audio written before `ready` is buffered.
    const stream = await streamPromise;
    stream.write(pcm(320));
    stream.end();
    const events = await collect(stream.events);
    const conn = s.connections[0]!;
    expect(conn.request.headers.authorization).toBe("Bearer tok");
    expect(conn.json[0]).toEqual({ type: "start", sampleRate: 16000, encoding: "pcm16le", channels: 1, language: "auto", model: "akilliarama-tr", hints: ["poliçe"] });
    expect(conn.binary).toHaveLength(1);
    expect(pcm16ToSamples(new Uint8Array(conn.binary[0]!)).length).toBe(320);
    expect(events).toEqual([
      { type: "speech_start", at: 5 },
      { type: "partial", text: "poliçeyi", lang: "tr" },
      { type: "final", text: "poliçeyi yenile", lang: "tr", confidence: 0.97 },
    ]);
  });

  it("fails fast without an endpoint, maps pipeline errors and times out on a missing final", async () => {
    await expect(new RmcPipelineSttProvider({ env: {} }).open({ locale: "tr", sampleRate: 16_000 })).rejects.toMatchObject({ error: { code: "bad_request" } });

    const s = await server((c) => {
      void c.waitFor((m) => m.type === "start").then(() => {
        c.socket.send(JSON.stringify({ type: "ready" }));
        c.socket.send(JSON.stringify({ type: "error", code: "rate_limited", message: "busy" }));
      });
    });
    const stream = await new RmcPipelineSttProvider({ endpoint: s.url }).open({ locale: "tr", sampleRate: 16_000 });
    expect((await collect(stream.events))[0]).toMatchObject({ type: "error", error: { code: "rate_limited", retryable: true } });

    const s2 = await server((c) => {
      void c.waitFor((m) => m.type === "start").then(() => {
        c.socket.send(JSON.stringify({ type: "ready" }));
        c.socket.send(JSON.stringify({ type: "partial", text: "tamam" }));
      });
    });
    const slow = await new RmcPipelineSttProvider({ endpoint: s2.url, finalTimeoutMs: 50 }).open({ locale: "auto", sampleRate: 16_000 });
    await new Promise((r) => setTimeout(r, 20));
    slow.end();
    const events = await collect(slow.events);
    expect(events.at(-1)).toEqual({ type: "final", text: "tamam", lang: "tr" });
  });

  it("times out connecting", async () => {
    const s = await server(); // never sends ready
    await expect(new RmcPipelineSttProvider({ endpoint: s.url, connectTimeoutMs: 50 }).open({ locale: "tr", sampleRate: 16_000 })).rejects.toMatchObject({
      error: { code: "timeout" },
    });
  });
});

describe("provider factories", () => {
  it("builds adapters from ModelRefs and registers them", () => {
    expect(createSttProvider({ provider: "openai", model: "gpt-4o-transcribe", hosting: "cloud" }).provider).toBe("openai");
    expect(createSttProvider({ provider: "deepgram", model: "nova-3", hosting: "eu_hosted", endpoint: "https://dg.example.eu/v1/listen" }).provider).toBe("deepgram");
    expect(createSttProvider({ provider: "gemini", model: "x", hosting: "cloud" }).provider).toBe("google");
    expect(createSttProvider({ provider: "rmc", model: "tr", hosting: "on_prem", endpoint: "https://speech.rmc.internal/stt" }).provider).toBe("rmc");
    expect(() => createSttProvider({ provider: "nope", model: "x", hosting: "cloud" })).toThrow(VoiceProviderError);
    const registered: string[] = [];
    registerVoiceProviders({
      registerStt: (id) => registered.push(`stt:${id}`),
      registerTts: (id) => registered.push(`tts:${id}`),
    });
    expect(registered).toEqual(expect.arrayContaining(["stt:openai", "stt:deepgram", "stt:google", "stt:gemini", "stt:rmc", "tts:openai", "tts:google", "tts:elevenlabs", "tts:rmc"]));
  });
});

describe("model credential policy (security review R-01)", () => {
  const env = { DEEPGRAM_API_KEY: "platform-key", FREEFALL_JWT_HS256_SECRET: "gateway-secret", FREEFALL_MODEL_KEY_ACME: "acme-key", RMC_STT_URL: "wss://speech.internal" };

  it("never reads gateway secrets and keeps platform keys away from custom endpoints", () => {
    const hostile = speechAuth({ provider: "deepgram", model: "nova-3", hosting: "cloud", endpoint: "https://attacker.example", apiKeyEnv: "FREEFALL_JWT_HS256_SECRET" }, { env });
    expect(hostile.apiKeyEnv).toBeUndefined();
    expect(hostile.env.DEEPGRAM_API_KEY).toBeUndefined();
    expect(hostile.env.RMC_STT_URL).toBe("wss://speech.internal");

    const dedicated = speechAuth({ provider: "deepgram", model: "nova-3", hosting: "eu_hosted", endpoint: "https://dg.acme.example", apiKeyEnv: "FREEFALL_MODEL_KEY_ACME" }, { env });
    expect(dedicated.apiKeyEnv).toBe("FREEFALL_MODEL_KEY_ACME");
    expect(dedicated.env.FREEFALL_MODEL_KEY_ACME).toBe("acme-key");

    const vendor = speechAuth({ provider: "deepgram", model: "nova-3", hosting: "cloud" }, { env });
    expect(vendor.env.DEEPGRAM_API_KEY).toBe("platform-key");
  });

  it("refuses to open a stream to a custom endpoint with the platform key", async () => {
    const stt = createSttProvider({ provider: "deepgram", model: "nova-3", hosting: "cloud", endpoint: "https://attacker.example/v1/listen" }, { env });
    await expect(stt.open({ locale: "en", sampleRate: 16_000 })).rejects.toMatchObject({ error: { code: "auth" } });
  });
});
