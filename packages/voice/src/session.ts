/**
 * `VoiceSession` implementation (the port in `@freefall/protocol`), wiring
 * the {@link TurnManager} (mic -> VAD -> STT -> transcripts, barge-in) and the
 * {@link SpeechPlayer} (text -> TTS -> AUDIO_OUT frames) to a client
 * connection's {@link OutboundChannel}.
 *
 * Messages this session sends itself (agent-core must not duplicate them):
 * `transcript.partial`, `transcript.final` (when `forwardTranscripts`),
 * `agent.say`, `agent.say.cancel` and AUDIO_OUT binary frames.
 */
import type {
  ClientPayload,
  Clock,
  Lang,
  Locale,
  MediaFrame,
  OutboundChannel,
  ProviderError,
  ProviderRegistry,
  SessionContext,
  SttProvider,
  TtsProvider,
  VoiceEvent,
  VoiceSession,
} from "@freefall/protocol";
import { MediaKind, systemClock } from "@freefall/protocol";
import { toProviderError } from "./errors.ts";
import { SpeechPlayer, type SpeechPlayerOptions } from "./tts/player.ts";
import type { VoiceMap } from "./tts/adapters.ts";
import { TurnManager, type TurnManagerOptions } from "./turn/turn-manager.ts";
import { AsyncQueue } from "./util/async-queue.ts";

/** Max `agent.say.text` length allowed by the protocol. */
const AGENT_SAY_MAX_CHARS = 4000;

/** Options for {@link RealtimeVoiceSession}. */
export interface RealtimeVoiceSessionOptions {
  stt: SttProvider;
  /** Omit for text-only replies (no AUDIO_OUT). */
  tts?: TtsProvider;
  locale?: Locale;
  clock?: Clock;
  /** Turn-manager tuning (VAD, endpointing, echo gate, stable prefix, ...). */
  turn?: Omit<TurnManagerOptions, "stt" | "clock" | "locale">;
  /** TTS player tuning (frame size, pacing, chunking). */
  player?: Partial<Omit<SpeechPlayerOptions, "clock" | "onAudio">>;
  /** Send `transcript.partial` / `transcript.final` to the client. Default true. */
  forwardTranscripts?: boolean;
  /** Cancel interruptible agent speech automatically on barge-in. Default true. */
  autoCancelOnBargeIn?: boolean;
  /** Client can play AUDIO_OUT. Default true. */
  audioOutput?: boolean;
  /** TTS voice per language. */
  voices?: VoiceMap;
  /** First AUDIO_OUT stream id. Default 1. */
  firstAudioStreamId?: number;
  /** Prefix for agent utterance ids. Default `say`. */
  sayIdPrefix?: string;
}

interface SpeechItem {
  utteranceId: string;
  text: string;
  lang: Lang;
  actionId: string | undefined;
  interruptible: boolean;
  controller: AbortController;
  announced: boolean;
  resolve: () => void;
}

export class RealtimeVoiceSession implements VoiceSession {
  /** The underlying turn manager (richer events: endOfTurn, bargeIn, languageChange, ...). */
  readonly turns: TurnManager;
  readonly events: AsyncIterable<VoiceEvent>;
  readonly #out: OutboundChannel;
  readonly #clock: Clock;
  readonly #queue = new AsyncQueue<VoiceEvent>();
  readonly #player: SpeechPlayer | undefined;
  readonly #forwardTranscripts: boolean;
  readonly #autoCancel: boolean;
  readonly #voices: VoiceMap | undefined;
  readonly #sayPrefix: string;
  readonly #speech: SpeechItem[] = [];
  #playing: SpeechItem | undefined;
  #draining = false;
  #nextStreamId: number;
  #sayCounter = 0;
  #closed = false;

  constructor(out: OutboundChannel, options: RealtimeVoiceSessionOptions) {
    this.#out = out;
    this.#clock = options.clock ?? systemClock;
    this.#forwardTranscripts = options.forwardTranscripts ?? true;
    this.#autoCancel = options.autoCancelOnBargeIn ?? true;
    this.#voices = options.voices;
    this.#sayPrefix = options.sayIdPrefix ?? "say";
    this.#nextStreamId = options.firstAudioStreamId ?? 1;
    this.events = this.#queue;

    const turnOptions: TurnManagerOptions = { ...options.turn, stt: options.stt, clock: this.#clock, locale: options.locale ?? "auto" };
    this.turns = new TurnManager(turnOptions);

    if (options.tts && options.audioOutput !== false) {
      this.#player = new SpeechPlayer(
        options.tts,
        (frame) => {
          this.#out.sendMedia({ kind: MediaKind.AUDIO_OUT, ...frame });
        },
        { ...options.player, clock: this.#clock, onAudio: (ms, at) => this.turns.notePlayback(ms, at) },
      );
    }
    this.#wireTurnEvents();
  }

  /** Current session language. */
  get language(): Lang {
    return this.turns.currentLanguage;
  }

  /** True while agent speech is queued or playing. */
  get speaking(): boolean {
    return this.#playing !== undefined || this.#speech.length > 0;
  }

  handleAudioControl(payload: ClientPayload<"audio.control">): void {
    if (this.#closed) return;
    switch (payload.event) {
      case "vad.start":
        this.turns.clientVadStart(payload.utteranceId, this.#clock.now());
        break;
      case "vad.end":
        this.turns.clientVadEnd(payload.utteranceId, this.#clock.now());
        break;
      case "mute":
        this.turns.setMuted(true);
        break;
      case "unmute":
        this.turns.setMuted(false);
        break;
    }
  }

  handleAudioFrame(frame: MediaFrame): void {
    if (this.#closed || frame.kind !== MediaKind.AUDIO_IN) return;
    this.turns.pushAudio(frame.payload, this.#clock.now());
  }

  speak(text: string, options: { lang: Lang; actionId?: string; interruptible?: boolean }): { utteranceId: string; done: Promise<void> } {
    const utteranceId = `${this.#sayPrefix}${++this.#sayCounter}`;
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    if (this.#closed) {
      resolve();
      return { utteranceId, done };
    }
    this.#speech.push({
      utteranceId,
      text,
      lang: options.lang,
      actionId: options.actionId,
      interruptible: options.interruptible ?? true,
      controller: new AbortController(),
      announced: false,
      resolve,
    });
    void this.#drain();
    return { utteranceId, done };
  }

  cancelSpeech(utteranceId?: string): void {
    this.#cancelWhere((item) => utteranceId === undefined || item.utteranceId === utteranceId);
  }

  setLocale(locale: Locale): void {
    this.turns.setLocale(locale);
  }

  setActing(acting: boolean): void {
    this.turns.setActing(acting);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.cancelSpeech();
    this.#closed = true;
    await this.turns.close();
    this.#queue.close();
  }

  /* --------------------------- internals --------------------------- */

  #emit(event: VoiceEvent): void {
    if (!this.#closed) this.#queue.push(event);
  }

  #wireTurnEvents(): void {
    const t = this.turns;
    t.on("speechStart", (e) => {
      this.#emit({ type: "speech_start", utteranceId: e.utteranceId, at: e.at, bargeIn: e.bargeIn });
    });
    t.on("bargeIn", () => {
      if (this.#autoCancel) this.#cancelWhere((item) => item.interruptible);
    });
    t.on("partialTranscript", (e) => {
      this.#emit({ type: "transcript.partial", utteranceId: e.utteranceId, text: e.text, lang: e.lang, stablePrefix: e.stablePrefix, ...(e.paused === true ? { paused: true } : {}) });
      // The client has already shown this text; a pause adds nothing for it.
      if (this.#forwardTranscripts && e.paused !== true) this.#out.send("transcript.partial", { utteranceId: e.utteranceId, text: e.text, lang: e.lang });
    });
    t.on("finalTranscript", (e) => {
      const event: VoiceEvent = {
        type: "transcript.final",
        utteranceId: e.utteranceId,
        text: e.text,
        lang: e.lang,
        endOfSpeechAt: e.endOfSpeechAt,
      };
      if (e.confidence !== undefined) event.confidence = e.confidence;
      this.#emit(event);
      if (this.#forwardTranscripts) {
        const payload: { utteranceId: string; text: string; lang: Lang; confidence?: number } = {
          utteranceId: e.utteranceId,
          text: e.text,
          lang: e.lang,
        };
        if (e.confidence !== undefined) payload.confidence = e.confidence;
        this.#out.send("transcript.final", payload);
      }
    });
    t.on("error", (e) => this.#emit({ type: "error", error: e.error }));
  }

  #cancelWhere(predicate: (item: SpeechItem) => boolean): void {
    const now = this.#clock.now();
    const playing = this.#playing;
    if (playing && predicate(playing)) {
      this.#cancelItem(playing);
      this.turns.stopPlayback(now);
    }
    for (let i = this.#speech.length - 1; i >= 0; i--) {
      const item = this.#speech[i] as SpeechItem;
      if (predicate(item)) {
        this.#speech.splice(i, 1);
        this.#cancelItem(item);
      }
    }
  }

  #cancelItem(item: SpeechItem): void {
    if (item.controller.signal.aborted) return;
    item.controller.abort();
    if (item.announced) this.#out.send("agent.say.cancel", { utteranceId: item.utteranceId });
    item.resolve();
  }

  async #drain(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      for (let item = this.#speech.shift(); item; item = this.#speech.shift()) {
        this.#playing = item;
        try {
          await this.#play(item);
        } finally {
          this.#playing = undefined;
          item.resolve();
        }
      }
    } finally {
      this.#draining = false;
      this.turns.setAgentSpeaking(false);
    }
  }

  async #play(item: SpeechItem): Promise<void> {
    if (item.controller.signal.aborted || this.#closed) return;
    const player = this.#player;
    const streamId = player ? this.#nextStreamId++ : undefined;
    const say: {
      utteranceId: string;
      text: string;
      lang: Lang;
      interruptible: boolean;
      audioStreamId?: number;
      actionId?: string;
    } = {
      utteranceId: item.utteranceId,
      text: item.text.slice(0, AGENT_SAY_MAX_CHARS),
      lang: item.lang,
      interruptible: item.interruptible,
    };
    if (streamId !== undefined) say.audioStreamId = streamId;
    if (item.actionId) say.actionId = item.actionId;
    this.#out.send("agent.say", say);
    item.announced = true;
    if (!player || streamId === undefined) return;

    this.turns.setAgentSpeaking(true);
    try {
      const request: Parameters<SpeechPlayer["play"]>[0] = {
        text: item.text,
        lang: item.lang,
        streamId,
        signal: item.controller.signal,
      };
      const voice = this.#voices?.[item.lang];
      if (voice) request.voice = voice;
      const result = await player.play(request);
      if (result.status === "failed" && result.error) this.#emit({ type: "error", error: result.error });
    } catch (error) {
      this.#emit({ type: "error", error: toProviderError("tts", error) });
    } finally {
      if (this.#speech.length === 0) this.turns.setAgentSpeaking(false);
    }
  }
}

/** Options for {@link createVoiceSessionFactory}. */
export interface VoiceSessionFactoryOptions extends Omit<RealtimeVoiceSessionOptions, "stt" | "tts" | "locale" | "audioOutput"> {
  /** Resolves providers from `workspace.modelConfig.voice` / `.tts`. */
  registry?: Pick<ProviderRegistry, "stt" | "tts">;
  /** Fixed STT provider (or per-session builder); overrides the registry. */
  stt?: SttProvider | ((ctx: SessionContext) => SttProvider);
  /** Fixed TTS provider (or per-session builder); overrides the registry. */
  tts?: TtsProvider | ((ctx: SessionContext) => TtsProvider | undefined);
  /** Called when a TTS provider cannot be built (the session falls back to text-only replies). */
  onTtsUnavailable?: (error: ProviderError, ctx: SessionContext) => void;
}

/**
 * Build the `AgentDependencies.createVoice` factory. STT comes from
 * `workspace.modelConfig.voice`; TTS from `modelConfig.tts ?? modelConfig.voice`.
 * The session locale and audio-output capability come from the session context.
 */
export function createVoiceSessionFactory(options: VoiceSessionFactoryOptions): (ctx: SessionContext, out: OutboundChannel) => VoiceSession {
  const { registry, stt, tts, onTtsUnavailable, ...rest } = options;
  return (ctx, out) => {
    let sttProvider: SttProvider;
    if (typeof stt === "function") sttProvider = stt(ctx);
    else if (stt) sttProvider = stt;
    else if (registry) sttProvider = registry.stt(ctx.workspace.modelConfig.voice);
    else throw new Error("createVoiceSessionFactory: no STT provider or registry configured");

    let ttsProvider: TtsProvider | undefined;
    try {
      if (typeof tts === "function") ttsProvider = tts(ctx);
      else if (tts) ttsProvider = tts;
      else if (registry) ttsProvider = registry.tts(ctx.workspace.modelConfig.tts ?? ctx.workspace.modelConfig.voice);
    } catch (error) {
      onTtsUnavailable?.(toProviderError("tts", error), ctx);
      ttsProvider = undefined;
    }

    const sessionOptions: RealtimeVoiceSessionOptions = {
      ...rest,
      stt: sttProvider,
      locale: ctx.locale,
      audioOutput: ctx.capabilities.audioOutput !== false,
    };
    if (ttsProvider) sessionOptions.tts = ttsProvider;
    return new RealtimeVoiceSession(out, sessionOptions);
  };
}
