/**
 * Speech segmentation state machine on top of a {@link FrameClassifier}:
 * onset confirmation, hangover / end-of-phrase detection with configurable
 * silence, maximum utterance length, and echo-aware onset during playback.
 */
import type { FrameClassifier, FrameDecision } from "./classifier.ts";

/** Tuning for {@link Endpointer}. */
export interface EndpointerOptions {
  /** Speech needed to confirm an onset while the agent is silent, ms. Default 40. */
  minSpeechMs: number;
  /** Speech needed to confirm an onset while agent audio is audible (barge-in), ms. Default 100. */
  bargeInMinSpeechMs: number;
  /**
   * Trailing silence that ends a phrase, ms. The end-of-phrase event fires at
   * most one frame after this much silence. Default 280 (<= 300 ms endpointing).
   */
  endOfPhraseMs: number;
  /** Hard cap on one utterance, ms. Default 30000. */
  maxUtteranceMs: number;
  /** Single non-speech frames tolerated inside an onset run. Default 1. */
  onsetGapFrames: number;
}

/** Defaults for {@link Endpointer}. */
export const DEFAULT_ENDPOINTER_OPTIONS: EndpointerOptions = {
  minSpeechMs: 40,
  bargeInMinSpeechMs: 100,
  endOfPhraseMs: 280,
  maxUtteranceMs: 30_000,
  onsetGapFrames: 1,
};

/** Why a speech segment ended. */
export type EndReason = "silence" | "max_duration" | "forced";

/** Segmentation event produced while processing a frame. */
export type EndpointEvent =
  | { type: "speech_start"; /** Onset of the first speech frame. */ at: number; /** When the onset was confirmed. */ detectedAt: number }
  | { type: "speech_end"; /** End of the last speech frame. */ at: number; detectedAt: number; reason: EndReason };

/** Result of processing one frame. */
export interface FrameOutcome {
  decision: FrameDecision;
  events: EndpointEvent[];
  /** True while inside a speech segment (including hangover) after this frame. */
  inSpeech: boolean;
}

type State = "silence" | "onset" | "speech";

export class Endpointer {
  readonly options: EndpointerOptions;
  readonly classifier: FrameClassifier;
  #state: State = "silence";
  #onsetAt = 0;
  #onsetSpeechMs = 0;
  #onsetGaps = 0;
  #segmentStart = 0;
  #lastSpeechEnd = 0;
  #silenceMs = 0;
  #endOfPhraseMs: number;

  constructor(classifier: FrameClassifier, options: Partial<EndpointerOptions> = {}) {
    this.classifier = classifier;
    this.options = { ...DEFAULT_ENDPOINTER_OPTIONS, ...options };
    this.#endOfPhraseMs = this.options.endOfPhraseMs;
  }

  /** True while inside a speech segment. */
  get inSpeech(): boolean {
    return this.#state === "speech";
  }

  /** Effective end-of-phrase silence (may be temporarily extended). */
  get endOfPhraseMs(): number {
    return this.#endOfPhraseMs;
  }

  /**
   * Override the end-of-phrase silence for the current segment (adaptive
   * endpointing, e.g. when the partial transcript ends mid-sentence). Reset to
   * the configured default when the segment ends.
   */
  setEndOfPhraseMs(ms: number): void {
    this.#endOfPhraseMs = Math.max(0, ms);
  }

  /** Silence accumulated since the last speech frame of the current segment, ms. */
  get trailingSilenceMs(): number {
    return this.#state === "speech" ? this.#silenceMs : 0;
  }

  /**
   * Process one frame.
   * @param samples PCM16 mono samples of one frame.
   * @param frameEnd Wall-clock time (epoch ms) of the end of the frame.
   * @param frameMs Frame duration in ms.
   * @param suppressionDb Echo-suppression margin (0 when the agent is silent).
   */
  process(samples: Int16Array, frameEnd: number, frameMs: number, suppressionDb = 0): FrameOutcome {
    const decision = this.classifier.classify(samples, { suppressionDb });
    const events: EndpointEvent[] = [];
    const frameStart = frameEnd - frameMs;
    const needed = suppressionDb > 0 ? this.options.bargeInMinSpeechMs : this.options.minSpeechMs;

    switch (this.#state) {
      case "silence":
        if (decision.isSpeech) {
          this.#state = "onset";
          this.#onsetAt = frameStart;
          this.#onsetSpeechMs = frameMs;
          this.#onsetGaps = 0;
          this.#maybeConfirm(needed, frameEnd, events);
        }
        break;
      case "onset":
        if (decision.isSpeech) {
          this.#onsetSpeechMs += frameMs;
          this.#maybeConfirm(needed, frameEnd, events);
        } else if (++this.#onsetGaps > this.options.onsetGapFrames) {
          this.#state = "silence";
        }
        break;
      case "speech":
        if (decision.isSpeech) {
          this.#silenceMs = 0;
          this.#lastSpeechEnd = frameEnd;
        } else {
          this.#silenceMs += frameMs;
          if (this.#silenceMs >= this.#endOfPhraseMs) {
            events.push(this.#end(frameEnd, "silence"));
            break;
          }
        }
        if (frameEnd - this.#segmentStart >= this.options.maxUtteranceMs) events.push(this.#end(frameEnd, "max_duration"));
        break;
    }
    return { decision, events, inSpeech: this.#state === "speech" };
  }

  /** Enter the speech state without acoustic confirmation (e.g. client VAD start). */
  forceStart(at: number): EndpointEvent | undefined {
    if (this.#state === "speech") return undefined;
    this.#state = "speech";
    this.#segmentStart = at;
    this.#lastSpeechEnd = at;
    this.#silenceMs = 0;
    return { type: "speech_start", at, detectedAt: at };
  }

  /** End the current segment now (e.g. client VAD end, mute). */
  forceEnd(at: number): EndpointEvent | undefined {
    if (this.#state !== "speech") {
      this.#state = "silence";
      return undefined;
    }
    return this.#end(at, "forced");
  }

  /** Reset segmentation and classifier state. */
  reset(): void {
    this.#state = "silence";
    this.#silenceMs = 0;
    this.#endOfPhraseMs = this.options.endOfPhraseMs;
    this.classifier.reset();
  }

  #maybeConfirm(needed: number, frameEnd: number, events: EndpointEvent[]): void {
    if (this.#onsetSpeechMs < needed) return;
    this.#state = "speech";
    this.#segmentStart = this.#onsetAt;
    this.#lastSpeechEnd = frameEnd;
    this.#silenceMs = 0;
    events.push({ type: "speech_start", at: this.#onsetAt, detectedAt: frameEnd });
  }

  #end(detectedAt: number, reason: EndReason): EndpointEvent {
    this.#state = "silence";
    this.#silenceMs = 0;
    this.#endOfPhraseMs = this.options.endOfPhraseMs;
    const at = reason === "silence" ? this.#lastSpeechEnd : detectedAt;
    return { type: "speech_end", at, detectedAt, reason };
  }
}
