import { describe, expect, it } from "vitest";
import { MediaFlags, MediaKind, type MediaFrame, type SessionContext, type VoiceEvent } from "@freefall/protocol";
import { fixtureWorkspace, fixturePolicy, FIXTURE_NOW } from "@freefall/protocol/fixtures";
import { silence, speechLike, toPcmFrames } from "../src/audio/synthetic.ts";
import { createVoiceSessionFactory, RealtimeVoiceSession, type RealtimeVoiceSessionOptions } from "../src/session.ts";
import { FakeTtsProvider, flush, RecordingChannel, ScriptedSttProvider, VirtualClock, type ScriptedUtterance } from "./helpers.ts";

function setup(script: ScriptedUtterance[], options: Partial<RealtimeVoiceSessionOptions> = {}) {
  const clock = new VirtualClock();
  const out = new RecordingChannel();
  const stt = new ScriptedSttProvider(script, 3200);
  const tts = new FakeTtsProvider({ msPerChar: 10, chunkMs: 100, delayMs: 2 });
  const session = new RealtimeVoiceSession(out, { stt, tts, clock, player: { maxLeadMs: Infinity }, ...options });
  const events: VoiceEvent[] = [];
  void (async () => {
    for await (const e of session.events) events.push(e);
  })();
  let seq = 0;
  const mic = (samples: Int16Array) => {
    for (const payload of toPcmFrames(samples)) {
      clock.advance(20);
      const frame: MediaFrame = { kind: MediaKind.AUDIO_IN, flags: 0, streamId: 1, seq: seq++, timestamp: clock.t, payload };
      session.handleAudioFrame(frame);
    }
  };
  return { clock, out, stt, tts, session, events, mic };
}

describe("RealtimeVoiceSession", () => {
  it("turns microphone audio into voice events and forwards transcripts to the client", async () => {
    const { out, events, mic, session } = setup([{ partials: ["open", "open the"], final: "open the downloads folder", lang: "en" }]);
    mic(silence(300));
    mic(speechLike(1000));
    await flush();
    mic(silence(900)); // the last partial ends with "the": adaptive endpointing waits longer
    await flush(10);
    expect(events.map((e) => e.type)).toEqual(["speech_start", "transcript.partial", "transcript.partial", "transcript.final"]);
    const start = events[0] as Extract<VoiceEvent, { type: "speech_start" }>;
    expect(start.bargeIn).toBe(false);
    const partial = events[2] as Extract<VoiceEvent, { type: "transcript.partial" }>;
    expect(partial).toMatchObject({ text: "open the", lang: "en", stablePrefix: "open" });
    const final = events[3] as Extract<VoiceEvent, { type: "transcript.final" }>;
    expect(final).toMatchObject({ utteranceId: start.utteranceId, text: "open the downloads folder", lang: "en" });
    expect(final.endOfSpeechAt).toBeGreaterThan(start.at);
    expect(out.ofType("transcript.partial")).toEqual([
      { utteranceId: start.utteranceId, text: "open", lang: "en" },
      { utteranceId: start.utteranceId, text: "open the", lang: "en" },
    ]);
    expect(out.ofType("transcript.final")).toEqual([{ utteranceId: start.utteranceId, text: "open the downloads folder", lang: "en" }]);
    expect(session.language).toBe("en");
    await session.close();
  });

  it("speaks: agent.say then AUDIO_OUT frames on the announced stream, END last", async () => {
    const { out, session, tts } = setup([{ final: "x" }], { voices: { tr: "ayla" } });
    const { utteranceId, done } = session.speak("Tamam, e-postayı gönderiyorum.", { lang: "tr", actionId: "a20", interruptible: false });
    await done;
    const say = out.ofType("agent.say")[0]!;
    expect(say).toEqual({ utteranceId, text: "Tamam, e-postayı gönderiyorum.", lang: "tr", interruptible: false, audioStreamId: 1, actionId: "a20" });
    expect(out.media.length).toBeGreaterThan(1);
    expect(out.media.every((m) => m.kind === MediaKind.AUDIO_OUT && m.streamId === 1)).toBe(true);
    expect(out.media.at(-1)!.flags).toBe(MediaFlags.END);
    expect(tts.calls[0]).toMatchObject({ lang: "tr", voice: "ayla" });
    expect(session.speaking).toBe(false);

    // Sequential utterances get new stream ids.
    await session.speak("Second one is here.", { lang: "en" }).done;
    expect(out.ofType("agent.say")[1]).toMatchObject({ audioStreamId: 2, interruptible: true });
  });

  it("barge-in: user speech while the agent talks cancels interruptible speech within budget", async () => {
    const { out, session, mic, events, clock } = setup([{ final: "wait, add Mehmet in cc" }], {
      tts: new FakeTtsProvider({ msPerChar: 50, chunkMs: 40, never: false, delayMs: 20 }),
    });
    mic(silence(300));
    const said = session.speak("I'm sending the email to Ayşe now, and then I will archive the thread.", { lang: "en" });
    await new Promise((r) => setTimeout(r, 60));
    expect(out.ofType("agent.say")).toHaveLength(1);
    expect(session.speaking).toBe(true);
    const onset = clock.t;
    mic(speechLike(300, { amplitude: 0.3 }));
    // Cancel is sent synchronously with detection, before any await.
    const cancelledSync = out.ofType("agent.say.cancel").length;
    await flush();
    const start = events.find((e) => e.type === "speech_start") as Extract<VoiceEvent, { type: "speech_start" }>;
    expect(start.bargeIn).toBe(true);
    expect(cancelledSync).toBe(1);
    expect(out.ofType("agent.say.cancel")).toEqual([{ utteranceId: said.utteranceId }]);
    expect(clock.t - onset).toBeLessThan(500);
    await said.done;
    const framesAfterCancel = out.media.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(out.media.length).toBe(framesAfterCancel);
    expect(out.media.some((m) => (m.flags ?? 0) & MediaFlags.END)).toBe(false);
    expect(session.speaking).toBe(false);
  });

  it("does not auto-cancel non-interruptible speech (confirmation prompts) but still flags barge-in", async () => {
    const { out, session, mic, events } = setup([{ final: "stop" }], { tts: new FakeTtsProvider({ msPerChar: 30, chunkMs: 40, delayMs: 15 }) });
    mic(silence(200));
    const said = session.speak("I'll send the email in 3 seconds. Say stop to cancel.", { lang: "en", actionId: "a1", interruptible: false });
    await new Promise((r) => setTimeout(r, 40));
    mic(speechLike(300, { amplitude: 0.3 }));
    await flush();
    expect((events.find((e) => e.type === "speech_start") as { bargeIn?: boolean }).bargeIn).toBe(true);
    expect(out.ofType("agent.say.cancel")).toEqual([]);
    session.cancelSpeech(said.utteranceId);
    expect(out.ofType("agent.say.cancel")).toEqual([{ utteranceId: said.utteranceId }]);
    await said.done;
  });

  it("client vad.start during speech is a barge-in; queued speech is dropped without announcing", async () => {
    const { out, session, clock } = setup([{ final: "hayır", lang: "tr" }], { tts: new FakeTtsProvider({ msPerChar: 30, chunkMs: 40, delayMs: 15 }) });
    const first = session.speak("First sentence is rather long, really.", { lang: "en" });
    const second = session.speak("Second sentence.", { lang: "en" });
    await new Promise((r) => setTimeout(r, 40));
    session.handleAudioControl({ event: "vad.start", utteranceId: "u2", streamId: 1, at: clock.t });
    await Promise.all([first.done, second.done]);
    expect(out.ofType("agent.say").map((s) => s.utteranceId)).toEqual([first.utteranceId]);
    expect(out.ofType("agent.say.cancel")).toEqual([{ utteranceId: first.utteranceId }]);
    session.handleAudioControl({ event: "vad.end", utteranceId: "u2", at: clock.t });
    await flush();
    expect(out.ofType("transcript.final")).toEqual([{ utteranceId: "u2", text: "hayır", lang: "tr" }]);
  });

  it("flags speech during actions via setActing and supports mute", async () => {
    const { session, mic, events } = setup([{ final: "dur" }]);
    session.setActing(true);
    mic(silence(200));
    mic(speechLike(200));
    await flush();
    expect((events[0] as { bargeIn?: boolean }).bargeIn).toBe(true);
    session.handleAudioControl({ event: "mute", at: 0 });
    mic(silence(400));
    session.handleAudioControl({ event: "unmute", at: 0 });
    await flush();
    expect(session.turns.muted).toBe(false);
  });

  it("text-only replies when the client cannot play audio", async () => {
    const { out, session } = setup([{ final: "x" }], { audioOutput: false });
    await session.speak("Done.", { lang: "en" }).done;
    expect(out.ofType("agent.say")[0]).not.toHaveProperty("audioStreamId");
    expect(out.media).toEqual([]);
  });

  it("reports TTS failures as error events", async () => {
    const { session, events } = setup([{ final: "x" }], { tts: new FakeTtsProvider({ failOn: "fail" }) });
    await session.speak("This will fail now.", { lang: "en" }).done;
    await flush();
    expect(events.at(-1)).toMatchObject({ type: "error", error: { code: "unavailable" } });
  });

  it("setLocale forces recognition language", async () => {
    const { session, stt, mic } = setup([{ final: "open it" }]);
    session.setLocale("tr");
    mic(silence(200));
    mic(speechLike(300));
    mic(silence(400));
    await flush();
    expect(stt.opened).toEqual(["tr"]);
    expect(session.language).toBe("tr");
    await session.close();
    await session.close();
    expect(session.speak("x", { lang: "en" }).utteranceId).toMatch(/^say/);
  });
});

describe("createVoiceSessionFactory", () => {
  function ctx(overrides: Partial<SessionContext> = {}): SessionContext {
    const workspace = fixtureWorkspace();
    return {
      sessionId: "s1",
      userId: "u1",
      workspace,
      policy: fixturePolicy(),
      locale: "auto",
      mode: "act",
      client: { platform: "macos", appVersion: "1.0.0", osVersion: "14.5" } as SessionContext["client"],
      capabilities: { audioOutput: true } as SessionContext["capabilities"],
      plan: {} as SessionContext["plan"],
      startedAt: FIXTURE_NOW,
      ...overrides,
    };
  }

  it("resolves STT/TTS from the workspace model config via the registry", async () => {
    const stt = new ScriptedSttProvider([{ final: "x" }]);
    const tts = new FakeTtsProvider();
    const refs: string[] = [];
    const factory = createVoiceSessionFactory({
      registry: {
        stt: (ref) => (refs.push(`stt:${ref.provider}`), stt),
        tts: (ref) => (refs.push(`tts:${ref.provider}`), tts),
      },
    });
    const out = new RecordingChannel();
    const c = ctx({ locale: "tr" });
    const session = factory(c, out) as RealtimeVoiceSession;
    const ws = c.workspace.modelConfig;
    expect(refs).toEqual([`stt:${ws.voice.provider}`, `tts:${(ws.tts ?? ws.voice).provider}`]);
    expect(session.language).toBe("tr");
    await session.speak("Merhaba.", { lang: "tr" }).done;
    expect(out.media.length).toBeGreaterThan(0);
    await session.close();
  });

  it("falls back to text-only when TTS cannot be built or audio output is off", async () => {
    const stt = new ScriptedSttProvider([{ final: "x" }]);
    const failures: string[] = [];
    const factory = createVoiceSessionFactory({
      stt,
      tts: () => {
        throw new Error("no tts configured");
      },
      onTtsUnavailable: (e) => failures.push(e.message),
    });
    const out = new RecordingChannel();
    const session = factory(ctx(), out);
    await session.speak("Hello.", { lang: "en" }).done;
    expect(failures).toEqual(["no tts configured"]);
    expect(out.media).toEqual([]);

    const factory2 = createVoiceSessionFactory({ stt, tts: new FakeTtsProvider() });
    const out2 = new RecordingChannel();
    await factory2(ctx({ capabilities: { audioOutput: false } as SessionContext["capabilities"] }), out2).speak("Hello.", { lang: "en" }).done;
    expect(out2.media).toEqual([]);
    expect(() => createVoiceSessionFactory({})(ctx(), out2)).toThrow(/no STT provider/);
  });
});
