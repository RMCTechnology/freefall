/**
 * Frame-level voice activity classification.
 *
 * {@link FrameClassifier} is the pluggable seam: the default
 * {@link EnergyZcrClassifier} combines frame energy against an adaptive noise
 * floor with the zero-crossing rate; a neural VAD (e.g. a Silero-style ONNX
 * model) can implement the same interface and be passed to the turn manager.
 */
import { levelDbfs, zeroCrossingRate } from "../audio/pcm.ts";

/** Per-frame classification context supplied by the endpointer. */
export interface ClassifyContext {
  /**
   * Extra margin (dB) the frame must clear while the agent's own speech may
   * leak into the microphone (echo suppression). 0 when the agent is silent.
   * Neural classifiers should raise their probability threshold accordingly.
   */
  suppressionDb: number;
}

/** Result for one audio frame. */
export interface FrameDecision {
  isSpeech: boolean;
  /** Speech likelihood 0..1 (heuristic for the energy classifier). */
  probability: number;
  /** Frame RMS level in dBFS. */
  levelDb: number;
  /** Current noise floor estimate in dBFS (if the classifier tracks one). */
  noiseFloorDb?: number;
  /** Zero-crossing rate 0..1 (if computed). */
  zcr?: number;
}

/** Pluggable frame classifier (energy, neural, ...). Frames are PCM16 mono samples. */
export interface FrameClassifier {
  readonly name: string;
  classify(samples: Int16Array, context: ClassifyContext): FrameDecision;
  /** Forget adaptive state (e.g. after a long mute). */
  reset(): void;
}

/** Tuning for {@link EnergyZcrClassifier}. */
export interface EnergyZcrOptions {
  /** Required margin of frame level over the noise floor, dB. Default 9. */
  marginDb: number;
  /** Frames quieter than this are never speech, dBFS. Default -55. */
  absoluteMinDb: number;
  /** Lowest noise floor estimate, dBFS. Default -80. */
  minFloorDb: number;
  /** Upper bound for the initial floor estimate, dBFS. Default -45. */
  initialFloorCeilingDb: number;
  /**
   * Zero-crossing rate above which a frame looks like broadband noise; such
   * frames need `strongMarginDb` instead of `marginDb`. Default 0.35.
   */
  maxVoicedZcr: number;
  /** Margin required for noise-like (high ZCR) frames, dB. Default 20. */
  strongMarginDb: number;
  /** Floor smoothing when the level falls below it (per frame, 0..1). Default 0.3. */
  fallRate: number;
  /** Floor smoothing toward louder non-speech frames (per frame). Default 0.05. */
  riseRate: number;
  /** Floor smoothing toward louder speech frames (per frame, very slow). Default 0.002. */
  speechRiseRate: number;
  /**
   * Window for stale-floor recovery, in frames. If no frame within the window
   * came near the floor (e.g. a fan switched on), the floor jumps toward the
   * window minimum. Default 100 (2 s of 20 ms frames).
   */
  recoveryWindowFrames: number;
}

/** Defaults for {@link EnergyZcrClassifier}. */
export const DEFAULT_ENERGY_ZCR_OPTIONS: EnergyZcrOptions = {
  marginDb: 9,
  absoluteMinDb: -55,
  minFloorDb: -80,
  initialFloorCeilingDb: -45,
  maxVoicedZcr: 0.35,
  strongMarginDb: 20,
  fallRate: 0.3,
  riseRate: 0.05,
  speechRiseRate: 0.002,
  recoveryWindowFrames: 100,
};

/**
 * Energy + zero-crossing VAD with an adaptive noise floor.
 *
 * The floor follows quiet frames quickly and loud frames slowly (very slowly
 * while speech is detected), and recovers from a stale low estimate using the
 * minimum level over a sliding window.
 */
export class EnergyZcrClassifier implements FrameClassifier {
  readonly name = "energy-zcr";
  readonly options: EnergyZcrOptions;
  #floor: number | undefined;
  #window: number[] = [];

  constructor(options: Partial<EnergyZcrOptions> = {}) {
    this.options = { ...DEFAULT_ENERGY_ZCR_OPTIONS, ...options };
  }

  /** Current noise floor estimate (dBFS), undefined before the first frame. */
  get noiseFloorDb(): number | undefined {
    return this.#floor;
  }

  classify(samples: Int16Array, context: ClassifyContext): FrameDecision {
    const o = this.options;
    const level = levelDbfs(samples);
    const zcr = zeroCrossingRate(samples);
    if (this.#floor === undefined) {
      this.#floor = Math.max(o.minFloorDb, Math.min(level, o.initialFloorCeilingDb));
    }
    const floor = this.#floor;
    const noiseLike = zcr > o.maxVoicedZcr;
    const threshold = Math.max(o.absoluteMinDb, floor + (noiseLike ? o.strongMarginDb : o.marginDb)) + Math.max(0, context.suppressionDb);
    const isSpeech = level >= threshold;
    // Logistic mapping of the distance to the threshold: 0.5 at threshold, ~0.95 at +6 dB.
    const probability = 1 / (1 + Math.exp(-(level - threshold) / 2));
    // Broadband (noise-like) frames adapt the floor at the normal rate even when
    // loud: fricatives are short, so persistent noise-like energy is background.
    this.#updateFloor(level, isSpeech && !noiseLike);
    return { isSpeech, probability, levelDb: level, noiseFloorDb: floor, zcr };
  }

  reset(): void {
    this.#floor = undefined;
    this.#window = [];
  }

  #updateFloor(level: number, isSpeech: boolean): void {
    const o = this.options;
    let floor = this.#floor ?? level;
    if (level < floor) floor += (level - floor) * o.fallRate;
    else floor += (level - floor) * (isSpeech ? o.speechRiseRate : o.riseRate);

    this.#window.push(level);
    if (this.#window.length > o.recoveryWindowFrames) this.#window.shift();
    if (this.#window.length >= o.recoveryWindowFrames) {
      let min = Infinity;
      for (const v of this.#window) if (v < min) min = v;
      // Nothing near the floor for the whole window: the environment got louder.
      if (min > floor + o.marginDb) floor += (min - floor) * 0.2;
    }
    this.#floor = Math.max(o.minFloorDb, floor);
  }
}
