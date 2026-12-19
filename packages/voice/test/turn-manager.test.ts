import { describe, expect, it } from "vitest";
import { BARGE_IN_MS } from "@freefall/protocol";
import { silence, speechLike } from "../src/audio/synthetic.ts";
import { looksIncomplete, TurnManager, type TurnEvents, type TurnManagerOptions } from "../src/turn/turn-manager.ts";
import { feed, flush, ScriptedSttProvider, VirtualClock, type ScriptedUtterance } from "./helpers.ts";

type Recorded = { [K in keyof TurnEvents]: { name: K; e: TurnEvents[K] } }[keyof TurnEvents];

function setup(script: ScriptedUtterance[], options: Partial<TurnManagerOptions> = {}) {
  const clock = new VirtualClock();
  const stt = new ScriptedSttProvider(script, 3200);
  const tm = new TurnManager({ stt, clock, ...options });
  const events: Recorded[] = [];
  for (const name of ["speechStart", "bargeIn", "partialTranscript", "endOfTurn", "finalTranscript", "languageChange", "utteranceDiscarded", "error"] as const) {
    tm.on(name, (e) => events.push({ name, e } as Recorded));
  }
  const push = (samples: Int16Array) => feed((pcm, at) => tm.pushAudio(pcm, at), samples, clock);
  const of = <K extends keyof TurnEvents>(name: K) => events.filter((r) => r.name === name).map((r) => r.e as TurnEvents[K]);
  return { clock, stt, tm, events, push, of };
}

describe("TurnManager", () => {
  it("runs a full turn: speechStart -> partials (stable prefix) -> endOfTurn -> finalTranscript", async () => {
    const { clock, stt, push, of, events } = setup([
      { partials: ["reply", "reply to", "reply to Ay", "reply to Ayşe and"], final: "reply to Ayşe and say I'll call tomorrow", lang: "en", confidence: 0.9 },
    ]);
    const t0 = clock.t;
    push(silence(400));
    push(speechLike(1500));
    await flush();
    push(silence(1000));
    await flush();

    const start = of("speechStart")[0]!;
    expect(start.source).toBe("vad");
    expect(start.bargeIn).toBe(false);
    expect(Math.abs(start.at - (t0 + 400))).toBeLessThanOrEqual(20);
    expect(start.detectedAt - start.at).toBeLessThanOrEqual(60);

    const partials = of("partialTranscript");
    expect(partials.map((p) => p.text)).toEqual(["reply", "reply to", "reply to Ay", "reply to Ayşe and"]);
    expect(partials[2]!.stablePrefix).toBe("reply to");
    expect(partials.every((p) => p.lang === "en" && p.utteranceId === start.utteranceId)).toBe(true);

    const end = of("endOfTurn")[0]!;
    expect(end.reason).toBe("silence");
    // Partial ended with "and" -> adaptive endpointing extends the silence window.
    expect(end.detectedAt - end.at).toBeGreaterThan(300);

    const final = of("finalTranscript")[0]!;
    expect(final).toMatchObject({ utteranceId: start.utteranceId, text: "reply to Ayşe and say I'll call tomorrow", lang: "en", confidence: 0.9, endOfSpeechAt: end.at });
    expect(events.map((r) => r.name).filter((n) => n !== "partialTranscript")).toEqual(["speechStart", "endOfTurn", "finalTranscript"]);

    // Pre-roll: audio before the confirmed onset reached the STT stream.
    const speechAndTail = stt.streams[0]!.bytes;
    expect(speechAndTail).toBeGreaterThan((1500 / 1000) * 32000);
    expect(stt.opened).toEqual(["auto"]);
  });

  it("endpoints within 300 ms when the phrase looks complete", async () => {
    const { push, of } = setup([{ partials: ["open the", "open the downloads folder"], final: "open the downloads folder" }]);
    push(silence(300));
    push(speechLike(1200));
    await flush();
    push(silence(500));
    await flush();
    const end = of("endOfTurn")[0]!;
    expect(end.detectedAt - end.at).toBeLessThanOrEqual(300);
    expect(of("finalTranscript")).toHaveLength(1);
  });

  it("reports a pause once, ahead of the end of the turn, when the phrase reads as complete", async () => {
    const { push, of, events } = setup([{ partials: ["open the", "open the downloads folder"], final: "open the downloads folder" }]);
    push(silence(300));
    push(speechLike(1200));
    await flush();
    push(silence(500));
    await flush();
    const paused = of("partialTranscript").filter((p) => p.paused === true);
    expect(paused).toHaveLength(1);
    expect(paused[0]!.text).toBe("open the downloads folder");
    const end = of("endOfTurn")[0]!;
    expect(paused[0]!.at - end.at).toBeGreaterThanOrEqual(120);
    expect(paused[0]!.at).toBeLessThan(end.detectedAt - 100);
    const names = events.map((r) => (r.name === "partialTranscript" && r.e.paused === true ? "pause" : r.name));
    expect(names.indexOf("pause")).toBeLessThan(names.indexOf("endOfTurn"));
  });

  it("reports no pause mid-sentence or when turned off", async () => {
    const mid = setup([{ partials: ["reply to Ayşe and"], final: "reply to Ayşe and say hello" }]);
    mid.push(silence(300));
    mid.push(speechLike(1200));
    await flush();
    mid.push(silence(900));
    await flush();
    expect(mid.of("partialTranscript").some((p) => p.paused === true)).toBe(false);

    const off = setup([{ partials: ["open the downloads folder"], final: "open the downloads folder" }], { pauseHintMs: 0 });
    off.push(silence(300));
    off.push(speechLike(1200));
    await flush();
    off.push(silence(500));
    await flush();
    expect(off.of("partialTranscript").some((p) => p.paused === true)).toBe(false);
  });

  it("emits bargeIn within budget while the agent is speaking (echo gate active)", async () => {
    const { clock, tm, push, of } = setup([{ final: "wait, add Mehmet in cc" }]);
    push(silence(300));
    tm.setAgentSpeaking(true);
    tm.notePlayback(3000, clock.t);
    const onset = clock.t;
    push(speechLike(800));
    const start = of("speechStart")[0]!;
    expect(start.bargeIn).toBe(true);
    const barge = of("bargeIn")[0]!;
    expect(barge.agentSpeaking).toBe(true);
    expect(barge.agentActing).toBe(false);
    expect(barge.latencyMs).toBeLessThanOrEqual(150);
    expect(barge.detectedAt - onset).toBeLessThan(BARGE_IN_MS);
    tm.stopPlayback(clock.t);
    tm.setAgentSpeaking(false);
    push(silence(500));
    await flush();
    expect(of("finalTranscript")[0]!.text).toBe("wait, add Mehmet in cc");
  });

  it("flags speech during actions as barge-in", () => {
    const { tm, push, of } = setup([{ final: "stop" }]);
    tm.setActing(true);
    push(silence(200));
    push(speechLike(300));
    expect(of("bargeIn")[0]).toMatchObject({ agentActing: true, agentSpeaking: false });
    expect(tm.agentActing).toBe(true);
  });

  it("ignores the agent's own TTS echo during playback", () => {
    const { clock, tm, push, of } = setup([{ final: "x" }]);
    push(silence(300));
    tm.setAgentSpeaking(true);
    tm.notePlayback(2000, clock.t);
    push(speechLike(1500, { amplitude: 0.012 }));
    expect(of("speechStart")).toEqual([]);
    expect(tm.agentSpeaking).toBe(true);
  });

  it("follows client VAD hints (vad.start / vad.end) with the client's utterance id", async () => {
    const { clock, tm, push, of } = setup([{ partials: ["dosyayı"], final: "dosyayı aç", lang: "tr" }]);
    push(silence(200));
    tm.clientVadStart("u7", clock.t);
    push(speechLike(400, { amplitude: 0.01 })); // too quiet for the server VAD alone
    tm.clientVadEnd("u7", clock.t);
    await flush();
    expect(of("speechStart")[0]).toMatchObject({ utteranceId: "u7", source: "client" });
    expect(of("endOfTurn")[0]).toMatchObject({ utteranceId: "u7", reason: "client_vad" });
    expect(of("finalTranscript")[0]).toMatchObject({ utteranceId: "u7", text: "dosyayı aç", lang: "tr" });
    expect(of("languageChange")[0]).toMatchObject({ from: "en", to: "tr" });
    expect(tm.currentLanguage).toBe("tr");
  });

  it("switches language across utterances and back", async () => {
    const { push, of, tm } = setup([
      { final: "open the mail app", lang: "en" },
      { final: "yeni bir mesaj yaz ve Ahmet'e gönder" },
      { final: "send it now please" },
    ]);
    for (let i = 0; i < 3; i++) {
      push(silence(300));
      push(speechLike(600));
      push(silence(400));
      await flush();
    }
    expect(of("finalTranscript").map((f) => f.lang)).toEqual(["en", "tr", "en"]);
    expect(of("languageChange").map((c) => c.to)).toEqual(["tr", "en"]);
    expect(tm.currentLanguage).toBe("en");
  });

  it("passes the tracked language to providers without auto-detection", async () => {
    const { push, stt, tm } = setup([{ final: "tamam" }]);
    stt.supportsAutoLanguage = false;
    tm.setLocale("tr");
    tm.setLocale("auto");
    push(silence(200));
    push(speechLike(300));
    push(silence(400));
    await flush();
    expect(stt.opened).toEqual(["tr"]);
  });

  it("discards empty finals and reports STT failures", async () => {
    const { push, of, stt } = setup([{ final: "  " }]);
    push(silence(200));
    push(speechLike(300));
    push(silence(400));
    await flush();
    expect(of("utteranceDiscarded")[0]).toMatchObject({ reason: "empty" });
    expect(of("finalTranscript")).toEqual([]);

    stt.failOpen = true;
    push(speechLike(300));
    await flush();
    expect(of("error")[0]!.error).toMatchObject({ provider: "scripted", code: "unavailable" });
    expect(of("endOfTurn").at(-1)).toMatchObject({ reason: "aborted" });
    expect(of("utteranceDiscarded").at(-1)).toMatchObject({ reason: "error" });
  });

  it("falls back to the last partial when the final never arrives", async () => {
    const { push, of, stt } = setup([{ partials: ["send the report"], final: "unused" }], { finalTimeoutMs: 30 });
    push(silence(200));
    push(speechLike(400));
    await flush();
    // Make the stream swallow end() so no final is produced.
    stt.streams[0]!.end = () => undefined;
    push(silence(400));
    await new Promise((r) => setTimeout(r, 60));
    expect(of("finalTranscript")[0]).toMatchObject({ text: "send the report" });
  });

  it("mute ends the current utterance and drops audio until unmuted", async () => {
    const { push, of, tm } = setup([{ final: "hello there" }]);
    push(silence(200));
    push(speechLike(400));
    tm.setMuted(true);
    expect(of("endOfTurn")[0]).toMatchObject({ reason: "mute" });
    push(speechLike(400));
    expect(of("speechStart")).toHaveLength(1);
    tm.setMuted(false);
    push(silence(300));
    push(speechLike(400));
    expect(of("speechStart")).toHaveLength(2);
    await tm.close();
    await flush();
  });

  it("detects unfinished phrases", () => {
    expect(looksIncomplete("open the file and")).toBe(true);
    expect(looksIncomplete("dosyayı aç ve")).toBe(true);
    expect(looksIncomplete("send it,")).toBe(true);
    expect(looksIncomplete("send it")).toBe(false);
    expect(looksIncomplete("")).toBe(false);
  });
});
