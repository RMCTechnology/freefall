/**
 * Stable-prefix heuristic for streaming partial transcripts (FR-12).
 *
 * Streaming recognisers revise the tail of their hypothesis as more audio
 * arrives ("reply to Ay" -> "reply to Ayşe"). The planner may start acting on
 * the part that is unlikely to change. A word is considered stable when it is
 * not the last word of the current hypothesis and has been identical at the
 * same position in at least `minAgreement` consecutive hypotheses, or when it
 * has been unchanged for `stableAfterMs` (which also lets the final word
 * stabilise once the user pauses). The prefix is contiguous from the start.
 */
import type { Clock } from "@freefall/protocol";
import { systemClock } from "@freefall/protocol";

/** Tuning for {@link StablePrefixTracker}. */
export interface StablePrefixOptions {
  /** Consecutive identical hypotheses needed for a word. Default 2. */
  minAgreement: number;
  /** Age after which an unchanged word is stable regardless of agreement, ms. Default 400. */
  stableAfterMs: number;
}

/** Defaults for {@link StablePrefixTracker}. */
export const DEFAULT_STABLE_PREFIX_OPTIONS: StablePrefixOptions = { minAgreement: 2, stableAfterMs: 400 };

/** Stable-prefix result for one hypothesis. */
export interface StablePrefix {
  /** Stable words joined with single spaces (original casing/punctuation of the current hypothesis). */
  text: string;
  /** Number of stable words. */
  words: number;
  /** True if this prefix is shorter than or contradicts a previously reported one. */
  revised: boolean;
}

interface WordState {
  key: string;
  since: number;
  agreement: number;
}

/** Comparison key: lowercase without surrounding punctuation. */
function wordKey(word: string): string {
  return word.toLocaleLowerCase("tr").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

export class StablePrefixTracker {
  readonly options: StablePrefixOptions;
  readonly #clock: Clock;
  #words: WordState[] = [];
  #lastPrefixKeys: string[] = [];

  constructor(options: Partial<StablePrefixOptions> = {}, clock: Clock = systemClock) {
    this.options = { ...DEFAULT_STABLE_PREFIX_OPTIONS, ...options };
    this.#clock = clock;
  }

  /** Feed the next partial hypothesis; returns its stable prefix. */
  update(text: string, at: number = this.#clock.now()): StablePrefix {
    const tokens = text.split(/\s+/).filter(Boolean);
    const next: WordState[] = [];
    let diverged = false;
    for (let i = 0; i < tokens.length; i++) {
      const key = wordKey(tokens[i] ?? "");
      const prev = this.#words[i];
      if (!diverged && prev && prev.key === key) next.push({ key, since: prev.since, agreement: prev.agreement + 1 });
      else {
        diverged = true;
        next.push({ key, since: at, agreement: 1 });
      }
    }
    this.#words = next;

    let count = 0;
    for (let i = 0; i < next.length; i++) {
      const w = next[i] as WordState;
      const isLast = i === next.length - 1;
      const agreed = !isLast && w.agreement >= this.options.minAgreement;
      const aged = at - w.since >= this.options.stableAfterMs;
      if (!(agreed || aged)) break;
      count++;
    }

    const keys = next.slice(0, count).map((w) => w.key);
    let revised = keys.length < this.#lastPrefixKeys.length;
    for (let i = 0; !revised && i < Math.min(keys.length, this.#lastPrefixKeys.length); i++) {
      if (keys[i] !== this.#lastPrefixKeys[i]) revised = true;
    }
    this.#lastPrefixKeys = keys;
    return { text: tokens.slice(0, count).join(" "), words: count, revised };
  }

  /** Forget all hypotheses (new utterance). */
  reset(): void {
    this.#words = [];
    this.#lastPrefixKeys = [];
  }
}
