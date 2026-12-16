/**
 * Incremental sentence/clause chunker for streaming TTS.
 *
 * To minimise time-to-first-audio, the first chunk is cut at the first clause
 * boundary (comma, semicolon, colon, dash) once it has a few words; later
 * chunks are whole sentences (bounded by `maxChars`, split at whitespace).
 * Abbreviations (EN and TR) and decimal numbers do not end sentences.
 */

/** Tuning for {@link SentenceChunker}. */
export interface ChunkerOptions {
  /** Minimum characters for the first (clause) chunk. Default 12. */
  minFirstChars: number;
  /** Minimum characters for later chunks; shorter sentences are merged. Default 24. */
  minChars: number;
  /** Maximum characters per chunk. Default 280. */
  maxChars: number;
}

/** Defaults for {@link SentenceChunker}. */
export const DEFAULT_CHUNKER_OPTIONS: ChunkerOptions = { minFirstChars: 12, minChars: 24, maxChars: 280 };

const ABBREVIATIONS = new Set([
  "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "approx", "no", "fig", "inc", "ltd", "co",
  "sn", "sayın", "vb", "vs", "örn", "bkz", "yy", "av", "doç", "yrd", "müh", "cad", "sok", "mah", "apt", "tel", "no",
]);

const SENTENCE_END = /[.!?…。]+["')\]]*$/;
const CLAUSE_END = /[,;:–—]$/;

export class SentenceChunker {
  readonly options: ChunkerOptions;
  #buffer = "";
  #emitted = 0;

  constructor(options: Partial<ChunkerOptions> = {}) {
    this.options = { ...DEFAULT_CHUNKER_OPTIONS, ...options };
  }

  /** Append streamed text; returns chunks that are ready to synthesise. */
  push(text: string): string[] {
    this.#buffer += text;
    const out: string[] = [];
    for (;;) {
      const cut = this.#findCut(false);
      if (cut === undefined) break;
      this.#take(cut, out);
    }
    return out;
  }

  /** End of text: return whatever is left (possibly split by `maxChars`). */
  flush(): string[] {
    const out: string[] = [];
    for (;;) {
      const cut = this.#findCut(true);
      if (cut === undefined) break;
      this.#take(cut, out);
    }
    const rest = this.#buffer.trim();
    this.#buffer = "";
    if (rest) {
      out.push(rest);
      this.#emitted++;
    }
    return out;
  }

  /** Chunk a complete text in one call. */
  static chunk(text: string, options: Partial<ChunkerOptions> = {}): string[] {
    const c = new SentenceChunker(options);
    return [...c.push(text), ...c.flush()];
  }

  #take(cut: number, out: string[]): void {
    const chunk = this.#buffer.slice(0, cut).trim();
    this.#buffer = this.#buffer.slice(cut);
    if (chunk) {
      out.push(chunk);
      this.#emitted++;
    }
  }

  /** Index after which to cut, or undefined if no cut is ready yet. */
  #findCut(final: boolean): number | undefined {
    const buf = this.#buffer;
    const first = this.#emitted === 0;
    const min = first ? this.options.minFirstChars : this.options.minChars;
    // A boundary is only certain once followed by whitespace (or at the end when flushing).
    const re = /\s+/g;
    let match: RegExpExecArray | null;
    let lastSpace: number | undefined;
    while ((match = re.exec(buf)) !== null) {
      const end = match.index;
      if (end > this.options.maxChars) break;
      lastSpace = end;
      const before = buf.slice(0, end);
      if (before.trim().length < min) continue;
      const token = before.slice(before.search(/\S+$/));
      if (this.#isSentenceEnd(token, buf.slice(end + match[0].length))) return end + match[0].length;
      if (first && CLAUSE_END.test(token)) return end + match[0].length;
    }
    if (buf.length > this.options.maxChars) {
      // Over-long run without a boundary: split at the last whitespace (or hard split).
      return lastSpace !== undefined && lastSpace > 0 ? lastSpace : this.options.maxChars;
    }
    if (final && buf.trim().length > 0) {
      const token = buf.trimEnd().slice(buf.trimEnd().search(/\S+$/));
      if (buf.trim().length >= min && this.#isSentenceEnd(token, "")) return buf.length;
    }
    return undefined;
  }

  #isSentenceEnd(token: string, following: string): boolean {
    if (!SENTENCE_END.test(token)) return false;
    if (/[!?…]/.test(token)) return true;
    const word = token.replace(/["')\]]+$/, "").replace(/\.+$/, "").toLocaleLowerCase("tr").replace(/^["'(\[]+/, "");
    if (ABBREVIATIONS.has(word)) return false;
    // Single letters ("J. Smith") and ordinals ("3." in Turkish dates) followed by lowercase are not ends.
    if (/^\p{L}$/u.test(word)) return false;
    if (/^\d+$/.test(word) && /^\p{Ll}/u.test(following)) return false;
    return true;
  }
}
