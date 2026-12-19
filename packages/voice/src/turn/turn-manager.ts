/**
 * Turn manager: the server-side real-time voice front end (FR-02, FR-03,
 * FR-04, FR-12, NFR-01).
 *
 * Consumes microphone PCM16 16 kHz mono audio (and optional client VAD
 * hints), runs VAD + endpointing, streams each utterance (with pre-roll) to a
 * streaming STT provider, tracks the session language and emits:
 *
 * - `speechStart`  — user speech onset confirmed (flags barge-in)
 * - `bargeIn`      — speech started while the agent was speaking or acting
 * - `partialTranscript` — text, language and stable prefix (planner may act on it)
 * - `endOfTurn`    — end of phrase (silence, client VAD end, max duration, mute)
 * - `finalTranscript` — final text and language of the utterance
 * - `languageChange`, `utteranceDiscarded`, `error`
 */
import type { Clock, Lang, Locale, ProviderError, SttEvent, SttProvider, SttStream } from "@freefall/protocol";
import { systemClock } from "@freefall/protocol";
import { ByteFramer, MIC_SAMPLE_RATE, Pcm16Aligner, pcm16Bytes, pcm16ToSamples } from "../audio/pcm.ts";
import { toProviderError } from "../errors.ts";
import { LanguageTracker, type LanguageTrackerOptions } from "../lang/detector.ts";
import { TypedEmitter } from "../util/emitter.ts";
import { EnergyZcrClassifier, type FrameClassifier } from "../vad/classifier.ts";
import { EchoSuppressionGate, type EchoGateOptions } from "../vad/echo-gate.ts";
import { Endpointer, type EndpointerOptions, type EndpointEvent } from "../vad/endpointer.ts";
import { StablePrefixTracker, type StablePrefixOptions } from "./stable-prefix.ts";

/** Why a user turn ended. */
export type EndOfTurnReason = "silence" | "client_vad" | "max_duration" | "stt_final" | "mute" | "close" | "aborted";

/** Events emitted by {@link TurnManager}. */
export interface TurnEvents {
  speechStart: {
    utteranceId: string;
    /** Estimated speech onset (epoch ms). */
    at: number;
    /** When the onset was confirmed. */
    detectedAt: number;
    source: "vad" | "client";
    /** True when the agent was speaking or acting. */
    bargeIn: boolean;
  };
  bargeIn: {
    utteranceId: string;
    at: number;
    detectedAt: number;
    /** detectedAt - at; budget is `BARGE_IN_MS` (500 ms) end to end. */
    latencyMs: number;
    agentSpeaking: boolean;
    agentActing: boolean;
  };
  partialTranscript: {
    utteranceId: string;
    text: string;
    lang: Lang;
    /** Prefix of `text` that is unlikely to change (FR-12). */
    stablePrefix: string;
    stableWords: number;
    /** True if the stable prefix shrank or changed versus the previous partial. */
    revised: boolean;
    /** The speaker has paused after a phrase that reads as complete: `text` may be the whole utterance. */
    paused?: boolean;
    at: number;
  };
  endOfTurn: {
    utteranceId: string;
    /** End of the user's speech (epoch ms). */
    at: number;
    /** When the end was detected. */
    detectedAt: number;
    reason: EndOfTurnReason;
  };
  finalTranscript: {
    utteranceId: string;
    text: string;
    lang: Lang;
    confidence?: number;
    endOfSpeechAt: number;
    at: number;
  };
  languageChange: { from: Lang; to: Lang; at: number };
  /** The utterance produced no usable text (noise, cough, STT failure). No final follows. */
  utteranceDiscarded: { utteranceId: string; reason: "empty" | "error" | "aborted" };
  error: { utteranceId?: string; error: ProviderError };
}

/** Options for {@link TurnManager}. */
export interface TurnManagerOptions {
  /** Streaming STT provider (one stream per utterance). */
  stt: SttProvider;
  clock?: Clock;
  /** Requested locale; `auto` detects EN/TR. Default `auto`. */
  locale?: Locale;
  /** Frame classifier; default {@link EnergyZcrClassifier}. Plug a neural VAD here. */
  classifier?: FrameClassifier;
  endpointer?: Partial<EndpointerOptions>;
  echo?: Partial<EchoGateOptions>;
  stablePrefix?: Partial<StablePrefixOptions>;
  language?: Partial<Omit<LanguageTrackerOptions, "locale">>;
  /** VAD frame length, ms. Default 20. */
  frameMs?: number;
  /** Audio before the confirmed onset sent to STT, ms. Default 300. */
  preRollMs?: number;
  /** Extra end-of-phrase silence when the latest partial ends mid-sentence, ms. Default 400. */
  incompleteExtensionMs?: number;
  /**
   * Silence after a phrase that reads as complete before a partial transcript is repeated with
   * `paused`, so that planning can start ahead of the end of the utterance, ms. 0 turns it off. Default 120.
   */
  pauseHintMs?: number;
  /** Server-side safety-net silence for utterances started by the client VAD, ms. Default 1500. */
  clientUtteranceSilenceMs?: number;
  /** End utterances on client `vad.end`. Default true. */
  honorClientVadEnd?: boolean;
  /** Max wait for the STT final after end of turn, ms. Default 4000. */
  finalTimeoutMs?: number;
  /** Vocabulary hints passed to the STT provider. */
  hints?: string[];
  /** Prefix for server-generated utterance ids. Default `vu`. */
  idPrefix?: string;
}

/** Words after which a phrase is probably unfinished (EN/TR). */
const CONTINUATION_WORDS = new Set([
  "and", "or", "but", "then", "to", "the", "a", "an", "with", "of", "for", "in", "on", "so", "because", "if", "um", "uh",
  "ve", "veya", "ya", "ama", "fakat", "sonra", "ile", "için", "şey", "ee", "eee", "yani", "çünkü", "eğer", "hem", "da", "de",
]);

/** True if the transcript looks like the user is mid-sentence. */
export function looksIncomplete(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/[,;:–—-]$/.test(trimmed)) return true;
  const last = trimmed.split(/\s+/).pop()?.toLocaleLowerCase("tr").replace(/[^\p{L}]/gu, "") ?? "";
  return CONTINUATION_WORDS.has(last);
}

interface Utterance {
  id: string;
  source: "vad" | "client";
  startedAt: number;
  stream: SttStream | undefined;
  buffered: Uint8Array[];
  ended: boolean;
  endOfSpeechAt: number;
  finalized: boolean;
  failed: boolean;
  finalTimer: ReturnType<typeof setTimeout> | undefined;
  lastPartial: string;
  lastPartialLang: Lang | undefined;
  /** The partial text a pause was last reported for. */
  pausedOn: string | undefined;
  stable: StablePrefixTracker;
}

/** Provider capability probe: adapters set `supportsAutoLanguage: false` when they need a concrete language. */
function supportsAuto(provider: SttProvider): boolean {
  const flag = (provider as { supportsAutoLanguage?: unknown }).supportsAutoLanguage;
  return flag !== false;
}

export class TurnManager extends TypedEmitter<TurnEvents> {
  readonly echo: EchoSuppressionGate;
  readonly endpointer: Endpointer;
  readonly language: LanguageTracker;
  readonly #stt: SttProvider;
  readonly #clock: Clock;
  readonly #frameMs: number;
  readonly #frameBytes: number;
  readonly #preRollFrames: number;
  readonly #incompleteExtensionMs: number;
  readonly #pauseHintMs: number;
  readonly #clientUtteranceSilenceMs: number;
  readonly #honorClientVadEnd: boolean;
  readonly #finalTimeoutMs: number;
  readonly #hints: string[] | undefined;
  readonly #idPrefix: string;
  readonly #stableOptions: Partial<StablePrefixOptions>;
  readonly #aligner = new Pcm16Aligner();
  readonly #framer: ByteFramer;
  readonly #preRoll: Uint8Array[] = [];
  readonly #pending = new Set<Utterance>();
  #current: Utterance | undefined;
  #counter = 0;
  #muted = false;
  #acting = false;
  #closed = false;

  constructor(options: TurnManagerOptions) {
    super((error) => {
      // A throwing listener must not break the audio path; surface it as an internal error.
      queueMicrotask(() => {
        try {
          this.emit("error", { error: toProviderError("voice", error) });
        } catch {
          /* ignore */
        }
      });
    });
    this.#stt = options.stt;
    this.#clock = options.clock ?? systemClock;
    this.#frameMs = options.frameMs ?? 20;
    this.#frameBytes = pcm16Bytes(this.#frameMs, MIC_SAMPLE_RATE);
    this.#framer = new ByteFramer(this.#frameBytes);
    this.#preRollFrames = Math.ceil((options.preRollMs ?? 300) / this.#frameMs);
    this.#incompleteExtensionMs = options.incompleteExtensionMs ?? 400;
    this.#pauseHintMs = options.pauseHintMs ?? 120;
    this.#clientUtteranceSilenceMs = options.clientUtteranceSilenceMs ?? 1500;
    this.#honorClientVadEnd = options.honorClientVadEnd ?? true;
    this.#finalTimeoutMs = options.finalTimeoutMs ?? 4000;
    this.#hints = options.hints;
    this.#idPrefix = options.idPrefix ?? "vu";
    this.#stableOptions = options.stablePrefix ?? {};
    this.echo = new EchoSuppressionGate(options.echo, this.#clock);
    this.endpointer = new Endpointer(options.classifier ?? new EnergyZcrClassifier(), options.endpointer);
    this.language = new LanguageTracker({ ...options.language, locale: options.locale ?? "auto" });
  }

  /* ---------------------------- state ---------------------------- */

  /** Current session language (EN/TR). */
  get currentLanguage(): Lang {
    return this.language.current;
  }

  /** Id of the utterance currently being spoken, if any. */
  get currentUtteranceId(): string | undefined {
    return this.#current?.id;
  }

  /** True while the user is speaking (inside an utterance). */
  get userSpeaking(): boolean {
    return this.#current !== undefined;
  }

  /** True while the agent's audio is (estimated to be) playing. */
  get agentSpeaking(): boolean {
    return this.echo.isPlaying(this.#clock.now());
  }

  /** True while the agent is executing actions. */
  get agentActing(): boolean {
    return this.#acting;
  }

  /** Whether the microphone is muted. */
  get muted(): boolean {
    return this.#muted;
  }

  /* ---------------------------- inputs ---------------------------- */

  /**
   * Feed microphone audio (PCM16LE 16 kHz mono, any chunk size).
   * @param at Wall-clock time of the end of the chunk; default now.
   */
  pushAudio(pcm: Uint8Array, at: number = this.#clock.now()): void {
    if (this.#closed || this.#muted || pcm.byteLength === 0) return;
    const frames = this.#framer.push(this.#aligner.push(pcm));
    for (let i = 0; i < frames.length; i++) {
      this.#processFrame(frames[i] as Uint8Array, at - (frames.length - 1 - i) * this.#frameMs);
    }
  }

  /** Client VAD detected speech onset (`audio.control vad.start`). */
  clientVadStart(utteranceId?: string, at: number = this.#clock.now()): void {
    if (this.#closed || this.#muted || this.#current) return;
    const ev = this.endpointer.forceStart(at);
    this.endpointer.setEndOfPhraseMs(this.#clientUtteranceSilenceMs);
    this.#startUtterance("client", at, ev?.detectedAt ?? at, utteranceId);
  }

  /** Client VAD detected end of speech (`audio.control vad.end`). */
  clientVadEnd(_utteranceId?: string, at: number = this.#clock.now()): void {
    if (this.#closed || !this.#honorClientVadEnd || !this.#current) return;
    this.endpointer.forceEnd(at);
    this.#endUtterance("client_vad", at, at);
  }

  /** Mute/unmute the microphone. Muting ends the current utterance. */
  setMuted(muted: boolean): void {
    if (muted === this.#muted) return;
    if (muted && this.#current) {
      const now = this.#clock.now();
      this.endpointer.forceEnd(now);
      this.#endUtterance("mute", now, now);
    }
    this.#muted = muted;
    this.#aligner.reset();
    this.#framer.flush();
    this.#preRoll.length = 0;
    if (!muted) this.endpointer.reset();
  }

  /** Change the requested locale (`auto` re-enables detection). */
  setLocale(locale: Locale): void {
    const change = this.language.setLocale(locale);
    if (change.changed) this.emit("languageChange", { from: change.previous, to: change.lang, at: this.#clock.now() });
  }

  /** Whether the agent is executing UI actions (speech then counts as barge-in). */
  setActing(acting: boolean): void {
    this.#acting = acting;
  }

  /** Whether an agent utterance is in progress (drives echo suppression and barge-in). */
  setAgentSpeaking(speaking: boolean): void {
    this.echo.setSpeaking(speaking);
  }

  /** Record agent audio sent to the client (see {@link EchoSuppressionGate.notePlayback}). */
  notePlayback(durationMs: number, at: number = this.#clock.now()): void {
    this.echo.notePlayback(durationMs, at);
  }

  /** Agent audio was cut off (cancel / barge-in). */
  stopPlayback(at: number = this.#clock.now()): void {
    this.echo.stopPlayback(at);
  }

  /** Abort all STT streams and stop emitting. Idempotent. */
  async close(): Promise<void> {
    if (this.#closed) return;
    const now = this.#clock.now();
    if (this.#current) this.#endUtterance("close", now, now);
    this.#closed = true;
    for (const u of [...this.#pending]) this.#discard(u, "aborted");
    this.removeAllListeners();
  }

  /* --------------------------- internals --------------------------- */

  #processFrame(frame: Uint8Array, frameEnd: number): void {
    this.#preRoll.push(frame);
    if (this.#preRoll.length > this.#preRollFrames) this.#preRoll.shift();
    const samples = pcm16ToSamples(frame);
    const suppression = this.echo.suppressionDb(frameEnd);
    const outcome = this.endpointer.process(samples, frameEnd, this.#frameMs, suppression);
    const current = this.#current;
    if (current && !current.ended) this.#write(current, frame);
    for (const ev of outcome.events) this.#onEndpointEvent(ev);
    this.#hintPause();
  }

  /** Report a pause once per phrase: enough silence to plan on, not yet enough to end the utterance. */
  #hintPause(): void {
    const u = this.#current;
    if (this.#pauseHintMs <= 0 || !u || u.ended || u.source !== "vad" || u.lastPartial === "" || u.pausedOn === u.lastPartial) return;
    if (this.endpointer.trailingSilenceMs < this.#pauseHintMs || looksIncomplete(u.lastPartial)) return;
    u.pausedOn = u.lastPartial;
    const at = this.#clock.now();
    const stable = u.stable.update(u.lastPartial, at);
    this.emit("partialTranscript", {
      utteranceId: u.id,
      text: u.lastPartial,
      lang: this.language.estimate(u.lastPartial, u.lastPartialLang),
      stablePrefix: stable.text,
      stableWords: stable.words,
      revised: stable.revised,
      paused: true,
      at,
    });
  }

  #onEndpointEvent(ev: EndpointEvent): void {
    if (ev.type === "speech_start") {
      if (!this.#current) this.#startUtterance("vad", ev.at, ev.detectedAt);
      return;
    }
    if (!this.#current) return;
    const reason: EndOfTurnReason = ev.reason === "max_duration" ? "max_duration" : "silence";
    this.#endUtterance(reason, ev.at, ev.detectedAt);
  }

  #sttLocale(): Locale {
    if (this.language.locale !== "auto") return this.language.locale;
    return supportsAuto(this.#stt) ? "auto" : this.language.current;
  }

  #startUtterance(source: "vad" | "client", at: number, detectedAt: number, id?: string): void {
    const agentSpeaking = this.echo.isPlaying(detectedAt);
    const agentActing = this.#acting;
    const bargeIn = agentSpeaking || agentActing;
    const u: Utterance = {
      id: id ?? `${this.#idPrefix}${++this.#counter}`,
      source,
      startedAt: at,
      stream: undefined,
      buffered: [],
      ended: false,
      endOfSpeechAt: 0,
      finalized: false,
      failed: false,
      finalTimer: undefined,
      lastPartial: "",
      lastPartialLang: undefined,
      pausedOn: undefined,
      stable: new StablePrefixTracker(this.#stableOptions, this.#clock),
    };
    this.#current = u;
    this.#pending.add(u);
    for (const f of this.#preRoll) this.#write(u, f);
    this.#openStream(u);
    this.emit("speechStart", { utteranceId: u.id, at, detectedAt, source, bargeIn });
    if (bargeIn) {
      this.emit("bargeIn", { utteranceId: u.id, at, detectedAt, latencyMs: Math.max(0, detectedAt - at), agentSpeaking, agentActing });
    }
  }

  #openStream(u: Utterance): void {
    const options: { locale: Locale; sampleRate: 16_000; hints?: string[] } = { locale: this.#sttLocale(), sampleRate: 16_000 };
    if (this.#hints?.length) options.hints = this.#hints;
    let opening: Promise<SttStream>;
    try {
      opening = this.#stt.open(options);
    } catch (error) {
      opening = Promise.reject(error);
    }
    opening.then(
      (stream) => {
        if (u.finalized || this.#closed) {
          stream.abort();
          return;
        }
        u.stream = stream;
        for (const chunk of u.buffered) stream.write(chunk);
        u.buffered = [];
        if (u.ended) stream.end();
        void this.#consume(u, stream);
      },
      (error: unknown) => this.#fail(u, toProviderError(this.#stt.provider, error)),
    );
  }

  #write(u: Utterance, frame: Uint8Array): void {
    if (u.failed || u.finalized) return;
    if (u.stream) u.stream.write(frame);
    else u.buffered.push(frame);
  }

  async #consume(u: Utterance, stream: SttStream): Promise<void> {
    try {
      for await (const ev of stream.events) {
        if (u.finalized || this.#closed) break;
        this.#onSttEvent(u, ev);
      }
    } catch (error) {
      this.#fail(u, toProviderError(this.#stt.provider, error));
      return;
    }
    // Stream ended without a final: fall back to the last partial.
    if (!u.finalized && !u.failed) this.#finalizeFromPartial(u);
  }

  #onSttEvent(u: Utterance, ev: SttEvent): void {
    switch (ev.type) {
      case "partial": {
        const text = ev.text.trim();
        if (!text) return;
        const at = this.#clock.now();
        u.lastPartial = text;
        u.lastPartialLang = ev.lang;
        const lang = this.language.estimate(text, ev.lang);
        const stable = u.stable.update(text, at);
        if (u === this.#current && u.source === "vad") {
          const base = this.endpointer.options.endOfPhraseMs;
          this.endpointer.setEndOfPhraseMs(looksIncomplete(text) ? base + this.#incompleteExtensionMs : base);
        }
        this.emit("partialTranscript", {
          utteranceId: u.id,
          text,
          lang,
          stablePrefix: stable.text,
          stableWords: stable.words,
          revised: stable.revised,
          at,
        });
        return;
      }
      case "final":
        this.#finalize(u, ev.text, ev.lang, ev.confidence);
        return;
      case "error":
        this.#fail(u, ev.error);
        return;
      default:
        // Provider-side speech boundaries are advisory; our endpointer decides turns.
        return;
    }
  }

  #endUtterance(reason: EndOfTurnReason, at: number, detectedAt: number): void {
    const u = this.#current;
    if (!u || u.ended) return;
    u.ended = true;
    u.endOfSpeechAt = at;
    this.#current = undefined;
    this.emit("endOfTurn", { utteranceId: u.id, at, detectedAt, reason });
    if (u.finalized || u.failed) return;
    u.stream?.end();
    u.finalTimer = setTimeout(() => this.#finalizeFromPartial(u), this.#finalTimeoutMs);
  }

  #finalizeFromPartial(u: Utterance): void {
    if (u.finalized) return;
    if (u.lastPartial) this.#finalize(u, u.lastPartial, u.lastPartialLang);
    else this.#discard(u, "empty");
  }

  #finalize(u: Utterance, rawText: string, sttLang: Lang | undefined, confidence?: number): void {
    if (u.finalized) return;
    const text = rawText.trim();
    if (!u.ended) {
      // The provider finalised before our endpointer: treat it as the end of the turn.
      const now = this.#clock.now();
      this.endpointer.forceEnd(now);
      this.#endUtterance("stt_final", now, now);
    }
    if (!text) {
      this.#discard(u, "empty");
      return;
    }
    u.finalized = true;
    this.#cleanup(u);
    const at = this.#clock.now();
    const commit = this.language.commit(text, sttLang);
    if (commit.changed) this.emit("languageChange", { from: commit.previous, to: commit.lang, at });
    const event: TurnEvents["finalTranscript"] = { utteranceId: u.id, text, lang: commit.lang, endOfSpeechAt: u.endOfSpeechAt, at };
    if (confidence !== undefined) event.confidence = confidence;
    this.emit("finalTranscript", event);
  }

  #fail(u: Utterance, error: ProviderError): void {
    if (u.finalized || u.failed) return;
    u.failed = true;
    if (!this.#closed) this.emit("error", { utteranceId: u.id, error });
    // Keep whatever was recognised if the user already finished speaking.
    if (u.ended && u.lastPartial) {
      u.failed = false;
      this.#finalize(u, u.lastPartial, u.lastPartialLang);
      return;
    }
    this.#discard(u, "error");
  }

  #discard(u: Utterance, reason: "empty" | "error" | "aborted"): void {
    if (u.finalized) return;
    u.finalized = true;
    u.stream?.abort();
    this.#cleanup(u);
    if (this.#current === u && !u.ended) {
      // Still speaking but the utterance is unusable (STT failure): close the turn.
      const now = this.#clock.now();
      this.endpointer.forceEnd(now);
      u.ended = true;
      u.endOfSpeechAt = now;
      this.#current = undefined;
      if (!this.#closed) this.emit("endOfTurn", { utteranceId: u.id, at: now, detectedAt: now, reason: "aborted" });
    }
    if (!this.#closed) this.emit("utteranceDiscarded", { utteranceId: u.id, reason });
  }

  #cleanup(u: Utterance): void {
    clearTimeout(u.finalTimer);
    u.buffered = [];
    this.#pending.delete(u);
  }
}
