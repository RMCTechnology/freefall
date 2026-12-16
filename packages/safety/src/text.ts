/**
 * Text normalisation shared by the classifier, hard blocks, guard and
 * injection detector.
 *
 * All keyword tables in this package are written in *folded* form: lower-case
 * ASCII with Turkish letters mapped to their base letter (`Gönder` -> `gonder`,
 * `SİL` -> `sil`, `Şifre` -> `sifre`). Folding the input the same way makes
 * matching independent of case, diacritics and the dotted/dotless i problem.
 */

const FOLD_MAP: Readonly<Record<string, string>> = {
  ı: "i",
  İ: "i",
  I: "i",
  ş: "s",
  Ş: "s",
  ğ: "g",
  Ğ: "g",
  ü: "u",
  Ü: "u",
  ö: "o",
  Ö: "o",
  ç: "c",
  Ç: "c",
  â: "a",
  Â: "a",
  î: "i",
  Î: "i",
  û: "u",
  Û: "u",
  "’": "'",
  "‘": "'",
  "`": "'",
  "“": '"',
  "”": '"',
};

const COMBINING_MARKS = /\p{M}/gu;

/** True for zero-width and other invisible formatting characters (excluding bidi controls and tag characters). */
export function isZeroWidth(codePoint: number): boolean {
  return (
    codePoint === 0x200b ||
    codePoint === 0x200c ||
    codePoint === 0x200d ||
    codePoint === 0x2060 ||
    codePoint === 0x2061 ||
    codePoint === 0x2062 ||
    codePoint === 0x2063 ||
    codePoint === 0x2064 ||
    codePoint === 0xfeff ||
    codePoint === 0x00ad ||
    codePoint === 0x180e
  );
}

/** True for bidirectional override/isolate controls, which can visually reorder text. */
export function isBidiControl(codePoint: number): boolean {
  return (
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2066 && codePoint <= 0x2069) ||
    codePoint === 0x200e ||
    codePoint === 0x200f
  );
}

/** True for Unicode "tag" characters (U+E0000..U+E007F), an invisible copy of ASCII used to smuggle text. */
export function isTagCharacter(codePoint: number): boolean {
  return codePoint >= 0xe0000 && codePoint <= 0xe007f;
}

/** Fold one character (code point) to lower-case base-letter form. May return more than one character. */
function foldChar(ch: string): string {
  const mapped = FOLD_MAP[ch];
  if (mapped !== undefined) return mapped;
  const code = ch.codePointAt(0) ?? 0;
  if (code < 0x80) return ch.toLowerCase();
  return ch.normalize("NFKD").replace(COMBINING_MARKS, "").toLowerCase();
}

/**
 * Fold text to the canonical matching form: lower-case, Turkish letters and
 * other diacritics reduced to base letters, invisible characters removed,
 * whitespace collapsed and trimmed.
 */
export function fold(text: string): string {
  return foldWithMap(text).text.trim();
}

/** Result of {@link foldWithMap}. */
export interface FoldedText {
  /** Folded text (not trimmed). */
  text: string;
  /**
   * For every UTF-16 code unit of `text`, the index in the original string of
   * the character it came from. Has one extra trailing entry equal to the
   * original length, so `[start, end)` spans map back safely.
   */
  map: number[];
}

/**
 * Like {@link fold} but keeps an index map back to the original string, so
 * that matches found in folded text can be reported as spans of the original.
 * Invisible characters are dropped and Unicode tag characters are decoded to
 * the ASCII they shadow (so hidden instructions become visible to matchers).
 */
export function foldWithMap(text: string): FoldedText {
  let out = "";
  const map: number[] = [];
  let lastWasSpace = true;
  let i = 0;
  while (i < text.length) {
    const code = text.codePointAt(i) ?? 0;
    const width = code > 0xffff ? 2 : 1;
    let piece: string;
    if (isTagCharacter(code)) {
      const ascii = code - 0xe0000;
      piece = ascii >= 0x20 && ascii < 0x7f ? String.fromCharCode(ascii).toLowerCase() : "";
    } else if (isZeroWidth(code) || isBidiControl(code)) {
      piece = "";
    } else {
      piece = foldChar(String.fromCodePoint(code));
    }
    for (const ch of piece) {
      const isSpace = /\s/u.test(ch);
      if (isSpace) {
        if (lastWasSpace) continue;
        out += " ";
        map.push(i);
        lastWasSpace = true;
      } else {
        out += ch;
        for (let k = 0; k < ch.length; k++) map.push(i);
        lastWasSpace = false;
      }
    }
    i += width;
  }
  map.push(text.length);
  return { text: out, map };
}

/**
 * Split folded text into word tokens (letters and digits). Apostrophes inside
 * words are removed so `don't` becomes `dont` and `Trash'i` becomes `trashi`.
 */
export function tokenize(text: string): string[] {
  const folded = fold(text).replace(/(?<=[\p{L}\p{N}])'(?=[\p{L}\p{N}])/gu, "");
  return folded.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 0);
}

/**
 * A compiled keyword phrase: a sequence of token patterns. A pattern ending in
 * `*` matches any token with that prefix (used for Turkish suffixes).
 */
export interface Phrase {
  readonly source: string;
  readonly parts: readonly { readonly stem: string; readonly prefix: boolean }[];
}

/** Compile a folded phrase such as `"satin al*"` or `"move to trash"`. */
export function phrase(source: string): Phrase {
  const parts = source
    .split(/\s+/)
    .filter((p) => p.length > 0)
    .map((p) => (p.endsWith("*") ? { stem: p.slice(0, -1), prefix: true } : { stem: p, prefix: false }));
  return { source, parts };
}

/** Compile many phrases. */
export function phrases(sources: readonly string[]): Phrase[] {
  return sources.map(phrase);
}

/** Index of the first token position at which `p` matches, or -1. */
export function findPhrase(tokens: readonly string[], p: Phrase): number {
  const n = p.parts.length;
  if (n === 0) return -1;
  outer: for (let i = 0; i + n <= tokens.length; i++) {
    for (let j = 0; j < n; j++) {
      const part = p.parts[j]!;
      const token = tokens[i + j]!;
      if (part.prefix ? !token.startsWith(part.stem) : token !== part.stem) continue outer;
    }
    return i;
  }
  return -1;
}

/** First phrase of `list` that occurs in `tokens`, if any. */
export function matchAny(tokens: readonly string[], list: readonly Phrase[]): Phrase | undefined {
  for (const p of list) {
    if (findPhrase(tokens, p) >= 0) return p;
  }
  return undefined;
}

/** Truncate to at most `max` characters, appending an ellipsis when cut. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}
