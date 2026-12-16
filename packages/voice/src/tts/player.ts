/**
 * Streaming speech player: chunks text into clauses/sentences, synthesises
 * them with one chunk of look-ahead (so the first audio starts after the
 * first clause and later chunks are ready in time), frames the PCM into
 * AUDIO_OUT frames and paces sending to at most `maxLeadMs` ahead of real-time
 * playback. Cancellation (barge-in) stops synthesis and sending immediately.
 */
import type { Clock, Lang, ProviderError, TtsProvider } from "@freefall/protocol";
import { MediaFlags, systemClock } from "@freefall/protocol";
import { ByteFramer, pcm16Bytes, SPEAKER_SAMPLE_RATE } from "../audio/pcm.ts";
import { toProviderError } from "../errors.ts";
import { abortableSleep } from "../util/abort.ts";
import { AsyncQueue } from "../util/async-queue.ts";
import { SentenceChunker, type ChunkerOptions } from "./chunker.ts";

/** One outbound audio frame (maps 1:1 onto an AUDIO_OUT `MediaFrame`). */
export interface AudioOutFrame {
  streamId: number;
  seq: number;
  timestamp: number;
  payload: Uint8Array;
  flags: number;
}

/** Receives outbound frames (e.g. `OutboundChannel.sendMedia`). */
export type AudioOutSink = (frame: AudioOutFrame) => void;

/** Tuning for {@link SpeechPlayer}. */
export interface SpeechPlayerOptions {
  /** Outbound frame duration, ms. Default 40. */
  frameMs: number;
  /** Max audio sent ahead of real-time playback, ms. Default 1000. `Infinity` disables pacing. */
  maxLeadMs: number;
  /** Chunks synthesised ahead of the one playing. Default 1. */
  prefetch: number;
  /** Text chunking. */
  chunker: Partial<ChunkerOptions>;
  clock: Clock;
  /** Abortable sleep used for pacing (injectable for tests). */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Called for every frame sent with its duration (drives the echo-suppression gate). */
  onAudio?: (durationMs: number, at: number) => void;
}

/** Defaults for {@link SpeechPlayer}. */
export const DEFAULT_SPEECH_PLAYER_OPTIONS: SpeechPlayerOptions = {
  frameMs: 40,
  maxLeadMs: 1000,
  prefetch: 1,
  chunker: {},
  clock: systemClock,
  sleep: abortableSleep,
};

/** One playback request. */
export interface PlayRequest {
  /** Complete text, or streamed text deltas (e.g. from an LLM). */
  text: string | AsyncIterable<string>;
  lang: Lang;
  voice?: string;
  /** AUDIO_OUT stream id (`agent.say.audioStreamId`). */
  streamId: number;
  /** Abort to cancel instantly. */
  signal?: AbortSignal;
}

/** Outcome of {@link SpeechPlayer.play}. */
export interface PlayResult {
  status: "completed" | "cancelled" | "failed";
  /** When play() was called. */
  startedAt: number;
  /** When the first audio frame was sent (undefined if none). */
  firstAudioAt?: number;
  /** Total audio sent, ms. */
  audioMs: number;
  /** Text chunks synthesised. */
  chunks: number;
  error?: ProviderError;
}

interface Job {
  queue: AsyncQueue<Uint8Array>;
}

export class SpeechPlayer {
  readonly options: SpeechPlayerOptions;
  readonly #tts: TtsProvider;
  readonly #sink: AudioOutSink;

  constructor(tts: TtsProvider, sink: AudioOutSink, options: Partial<SpeechPlayerOptions> = {}) {
    this.#tts = tts;
    this.#sink = sink;
    this.options = { ...DEFAULT_SPEECH_PLAYER_OPTIONS, ...options };
  }

  /** Synthesise and send `request.text`. Never rejects; see {@link PlayResult.status}. */
  async play(request: PlayRequest): Promise<PlayResult> {
    const { clock, frameMs, prefetch } = this.options;
    const startedAt = clock.now();
    const controller = new AbortController();
    const signal = request.signal ? AbortSignal.any([controller.signal, request.signal]) : controller.signal;
    const result: PlayResult = { status: "completed", startedAt, audioMs: 0, chunks: 0 };
    const jobs = new AsyncQueue<Job>();
    const active = new Set<AsyncQueue<Uint8Array>>();
    let inFlight = 0;
    let wakeProducer: (() => void) | undefined;

    const onAbort = () => {
      jobs.close();
      for (const q of active) q.close();
      wakeProducer?.();
    };
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });

    const startJob = (chunk: string): Job => {
      const queue = new AsyncQueue<Uint8Array>();
      active.add(queue);
      result.chunks++;
      void (async () => {
        try {
          const options: { lang: Lang; voice?: string; sampleRate: 24_000 } = { lang: request.lang, sampleRate: 24_000 };
          if (request.voice) options.voice = request.voice;
          for await (const pcm of this.#tts.synthesize(chunk, options, signal)) {
            if (signal.aborted) break;
            queue.push(pcm);
          }
          queue.close();
        } catch (error) {
          queue.fail(error);
        }
      })();
      return { queue };
    };

    const chunker = new SentenceChunker(this.options.chunker);
    const text = request.text;
    async function* chunks(): AsyncGenerator<string> {
      if (typeof text === "string") {
        yield* chunker.push(text);
      } else {
        for await (const delta of text) {
          if (signal.aborted) return;
          yield* chunker.push(delta);
        }
      }
      yield* chunker.flush();
    }

    const producer = (async () => {
      try {
        for await (const chunk of chunks()) {
          while (inFlight > prefetch && !signal.aborted) await new Promise<void>((r) => (wakeProducer = r));
          if (signal.aborted) break;
          inFlight++;
          jobs.push(startJob(chunk));
        }
        jobs.close();
      } catch (error) {
        jobs.fail(error);
      }
    })();

    const framer = new ByteFramer(pcm16Bytes(frameMs, SPEAKER_SAMPLE_RATE));
    let seq = 0;
    let playbackEnd = 0;
    const send = async (payload: Uint8Array, flags: number): Promise<void> => {
      const durationMs = (payload.byteLength / 2 / SPEAKER_SAMPLE_RATE) * 1000;
      const now = clock.now();
      const lead = playbackEnd - now;
      if (lead > this.options.maxLeadMs) {
        await this.options.sleep(lead - this.options.maxLeadMs, signal);
        if (signal.aborted) return;
      }
      const at = clock.now();
      playbackEnd = Math.max(at, playbackEnd) + durationMs;
      if (result.firstAudioAt === undefined && payload.byteLength > 0) result.firstAudioAt = at;
      result.audioMs += durationMs;
      this.#sink({ streamId: request.streamId, seq: seq++, timestamp: at, payload, flags });
      if (durationMs > 0) this.options.onAudio?.(durationMs, at);
    };

    try {
      for await (const job of jobs) {
        try {
          for await (const pcm of job.queue) {
            for (const frame of framer.push(pcm)) {
              if (signal.aborted) break;
              await send(frame, 0);
            }
            if (signal.aborted) break;
          }
        } finally {
          active.delete(job.queue);
          inFlight--;
          wakeProducer?.();
        }
        if (signal.aborted) break;
      }
      // The text source may still be pending after a cancel; never wait on it then.
      if (!signal.aborted) await producer;
      if (signal.aborted) {
        result.status = "cancelled";
      } else {
        await send(framer.flush(), MediaFlags.END);
      }
    } catch (error) {
      const providerError = toProviderError(this.#tts.provider, error);
      if (signal.aborted || providerError.code === "cancelled") {
        result.status = "cancelled";
      } else {
        result.status = "failed";
        result.error = providerError;
        // Terminate the client's stream so it does not wait for more audio.
        this.#sink({ streamId: request.streamId, seq: seq++, timestamp: clock.now(), payload: framer.flush(), flags: MediaFlags.END });
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      controller.abort();
    }
    return result;
  }
}
