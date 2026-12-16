/**
 * Echo-suppression gate driven by the agent's playback state.
 *
 * The server knows exactly how much agent audio it has sent; assuming the
 * client plays it in real time from first receipt, the gate models when the
 * agent is audible. While audible (plus a short acoustic tail) the VAD must
 * clear an extra margin and a longer onset before treating microphone energy
 * as user speech, so the agent's own TTS leaking into the mic is not mistaken
 * for a barge-in. Client-side AEC remains the first line of defence.
 */
import type { Clock } from "@freefall/protocol";
import { systemClock } from "@freefall/protocol";

/** Tuning for {@link EchoSuppressionGate}. */
export interface EchoGateOptions {
  /** Extra VAD margin while agent audio is audible, dB. Default 12. */
  suppressionDb: number;
  /** Time after playback ends during which echo may still arrive, ms. Default 250. */
  tailMs: number;
}

/** Defaults for {@link EchoSuppressionGate}. */
export const DEFAULT_ECHO_GATE_OPTIONS: EchoGateOptions = { suppressionDb: 12, tailMs: 250 };

export class EchoSuppressionGate {
  readonly options: EchoGateOptions;
  readonly #clock: Clock;
  #playbackUntil = Number.NEGATIVE_INFINITY;
  #speaking = false;

  constructor(options: Partial<EchoGateOptions> = {}, clock: Clock = systemClock) {
    this.options = { ...DEFAULT_ECHO_GATE_OPTIONS, ...options };
    this.#clock = clock;
  }

  /**
   * Record that `durationMs` of agent audio was sent at `at` (default now).
   * Playback is assumed to continue right after previously sent audio.
   */
  notePlayback(durationMs: number, at: number = this.#clock.now()): void {
    this.#playbackUntil = Math.max(this.#playbackUntil, at) + Math.max(0, durationMs);
  }

  /** Mark whether an agent utterance is in progress (covers synthesis gaps). */
  setSpeaking(speaking: boolean): void {
    this.#speaking = speaking;
  }

  /** Playback was cut (barge-in / cancel): the client stops immediately. */
  stopPlayback(at: number = this.#clock.now()): void {
    this.#speaking = false;
    this.#playbackUntil = Math.min(this.#playbackUntil, at);
  }

  /** True while agent audio is (estimated to be) playing at `at`. */
  isPlaying(at: number = this.#clock.now()): boolean {
    return this.#speaking || at < this.#playbackUntil;
  }

  /** True while playing or within the acoustic tail after playback. */
  isActive(at: number = this.#clock.now()): boolean {
    return this.#speaking || at < this.#playbackUntil + this.options.tailMs;
  }

  /** Extra VAD margin to apply at `at`, dB. */
  suppressionDb(at: number = this.#clock.now()): number {
    return this.isActive(at) ? this.options.suppressionDb : 0;
  }

  /** Estimated end of playback (epoch ms). */
  get playbackUntil(): number {
    return this.#playbackUntil;
  }
}
