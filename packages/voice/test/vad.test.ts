import { describe, expect, it } from "vitest";
import { concatSamples, mixSamples, silence, sine, speechLike, toPcmFrames, whiteNoise } from "../src/audio/synthetic.ts";
import { pcm16ToSamples } from "../src/audio/pcm.ts";
import { EnergyZcrClassifier } from "../src/vad/classifier.ts";
import { EchoSuppressionGate } from "../src/vad/echo-gate.ts";
import { Endpointer, type EndpointEvent, type EndpointerOptions } from "../src/vad/endpointer.ts";

const T0 = 10_000;

/** Run samples through an endpointer in 20 ms frames; frame i ends at T0 + (i+1)*20. */
function run(samples: Int16Array, options: Partial<EndpointerOptions> = {}, suppression: (t: number) => number = () => 0) {
  const ep = new Endpointer(new EnergyZcrClassifier(), options);
  const events: EndpointEvent[] = [];
  let t = T0;
  const speechFrames: boolean[] = [];
  for (const frame of toPcmFrames(samples)) {
    t += 20;
    const out = ep.process(pcm16ToSamples(frame), t, 20, suppression(t));
    speechFrames.push(out.decision.isSpeech);
    events.push(...out.events);
  }
  return { events, ep, speechFrames };
}

describe("EnergyZcrClassifier + Endpointer", () => {
  it("stays silent on digital silence and on stationary noise", () => {
    expect(run(silence(2000)).events).toEqual([]);
    expect(run(whiteNoise(3000, { amplitude: 0.05 })).events).toEqual([]);
  });

  it("rejects a sudden broadband noise onset quickly", () => {
    const { events } = run(concatSamples(silence(500), whiteNoise(4000, { amplitude: 0.02 })));
    // An energy VAD may briefly take the onset for speech, but the floor adapts fast.
    expect(events.filter((e) => e.type === "speech_start").length).toBeLessThanOrEqual(1);
    const end = events.find((e) => e.type === "speech_end");
    if (end) expect(end.detectedAt).toBeLessThan(T0 + 500 + 1000);
  });

  it("detects speech onset within 60 ms and endpoints within 300 ms of silence", () => {
    const audio = concatSamples(silence(500), speechLike(1200), silence(800));
    const { events } = run(audio);
    expect(events.map((e) => e.type)).toEqual(["speech_start", "speech_end"]);
    const start = events[0] as Extract<EndpointEvent, { type: "speech_start" }>;
    const end = events[1] as Extract<EndpointEvent, { type: "speech_end" }>;
    expect(Math.abs(start.at - (T0 + 500))).toBeLessThanOrEqual(20);
    expect(start.detectedAt - start.at).toBeLessThanOrEqual(60);
    expect(end.reason).toBe("silence");
    // End of speech is near 1700 ms (the last syllable may end slightly earlier).
    expect(end.at).toBeGreaterThan(T0 + 1500);
    expect(end.at).toBeLessThanOrEqual(T0 + 1720);
    // Endpointing latency (silence detection) within the 300 ms target.
    expect(end.detectedAt - end.at).toBeLessThanOrEqual(300);
    expect(end.detectedAt - (T0 + 1700)).toBeLessThanOrEqual(300);
  });

  it("bridges intra-utterance syllable gaps (hangover)", () => {
    const audio = concatSamples(silence(300), speechLike(3000, { syllableHz: 3, gapFraction: 0.35 }), silence(600));
    const { events } = run(audio);
    expect(events.filter((e) => e.type === "speech_start")).toHaveLength(1);
    expect(events.filter((e) => e.type === "speech_end")).toHaveLength(1);
  });

  it("honours a configurable end-of-phrase silence", () => {
    const audio = concatSamples(silence(300), speechLike(800), silence(1500));
    const { events } = run(audio, { endOfPhraseMs: 700 });
    const end = events.find((e) => e.type === "speech_end")!;
    expect(end.detectedAt - end.at).toBeGreaterThanOrEqual(700);
    expect(end.detectedAt - end.at).toBeLessThanOrEqual(720);
  });

  it("detects speech over background noise and adapts the noise floor", () => {
    const noise = whiteNoise(4000, { amplitude: 0.03, seed: 3 });
    const speech = concatSamples(silence(1500), speechLike(1000, { amplitude: 0.4 }), silence(1500));
    const { events, ep } = run(mixSamples(noise, speech));
    expect(events.map((e) => e.type)).toEqual(["speech_start", "speech_end"]);
    expect(Math.abs((events[0] as { at: number }).at - (T0 + 1500))).toBeLessThanOrEqual(40);
    const floor = (ep.classifier as EnergyZcrClassifier).noiseFloorDb!;
    // Uniform noise at 0.03 FS is about -35 dBFS.
    expect(floor).toBeGreaterThan(-40);
    expect(floor).toBeLessThan(-30);
  });

  it("recovers when the environment gets louder (stale floor)", () => {
    const hum = sine(120, 8000, { amplitude: 0.03 });
    const audio = concatSamples(silence(1000), hum);
    const { events } = run(audio);
    // A sudden steady hum may be taken for speech briefly, but the floor recovers and it ends.
    const starts = events.filter((e) => e.type === "speech_start");
    const ends = events.filter((e) => e.type === "speech_end");
    expect(starts.length).toBe(ends.length);
    const lastEnd = ends.at(-1);
    if (lastEnd) expect(lastEnd.detectedAt).toBeLessThan(T0 + 6000);
  });

  it("forces the hard utterance cap", () => {
    const { events } = run(concatSamples(silence(200), speechLike(3000)), { maxUtteranceMs: 1000 });
    const end = events.find((e) => e.type === "speech_end") as Extract<EndpointEvent, { type: "speech_end" }>;
    expect(end.reason).toBe("max_duration");
    expect(end.detectedAt - (T0 + 200)).toBeLessThanOrEqual(1040);
  });

  it("supports forced start/end (client VAD)", () => {
    const ep = new Endpointer(new EnergyZcrClassifier());
    expect(ep.forceStart(5)).toEqual({ type: "speech_start", at: 5, detectedAt: 5 });
    expect(ep.forceStart(6)).toBeUndefined();
    expect(ep.forceEnd(9)).toMatchObject({ type: "speech_end", reason: "forced", at: 9 });
    expect(ep.forceEnd(10)).toBeUndefined();
  });

  it("echo suppression rejects agent-level echo but keeps loud user speech (barge-in onset 100 ms)", () => {
    const echo = concatSamples(silence(300), speechLike(1500, { amplitude: 0.012 }), silence(500));
    expect(run(echo).events.length).toBeGreaterThan(0); // would trigger without the gate
    expect(run(echo, {}, () => 12).events).toEqual([]);

    const user = concatSamples(silence(300), speechLike(1000, { amplitude: 0.3 }), silence(500));
    const { events } = run(user, {}, () => 12);
    const start = events[0] as Extract<EndpointEvent, { type: "speech_start" }>;
    expect(start.type).toBe("speech_start");
    expect(start.detectedAt - start.at).toBeGreaterThanOrEqual(100);
    expect(start.detectedAt - start.at).toBeLessThanOrEqual(140);
  });
});

describe("EchoSuppressionGate", () => {
  it("models playback from sent audio with an acoustic tail", () => {
    const clock = { t: 0, now() { return this.t; } };
    const gate = new EchoSuppressionGate({ tailMs: 200, suppressionDb: 10 }, clock);
    expect(gate.isActive(0)).toBe(false);
    gate.notePlayback(500, 100);
    gate.notePlayback(500, 150); // queued behind the first chunk
    expect(gate.playbackUntil).toBe(1100);
    expect(gate.isPlaying(1000)).toBe(true);
    expect(gate.isPlaying(1150)).toBe(false);
    expect(gate.isActive(1250)).toBe(true);
    expect(gate.suppressionDb(1350)).toBe(0);
    gate.stopPlayback(400);
    expect(gate.isPlaying(450)).toBe(false);
    expect(gate.suppressionDb(450)).toBe(10);
    gate.setSpeaking(true);
    expect(gate.isPlaying(5000)).toBe(true);
  });
});
