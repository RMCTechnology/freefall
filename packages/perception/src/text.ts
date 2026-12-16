/**
 * Text helpers shared by the serialisers, the resolver and the diff summaries:
 * whitespace collapsing, safe quoting for the planner, EN/TR diacritic-
 * insensitive normalisation and a fast token estimator.
 */

/** Collapse runs of whitespace (including newlines) to single spaces and trim. */
export function collapseWhitespace(text: string): string {
  // Fast path: most UI labels have no special whitespace.
  if (!/[\s\u00a0]{2,}|[\n\r\t\u00a0]/.test(text)) return text.trim();
  return text.replace(/[\s\u00a0]+/g, " ").trim();
}

/**
 * Truncate to at most `maxChars` characters (code units), appending an
 * ellipsis and the number of hidden characters so the planner knows text was cut.
 */
export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const hidden = text.length - maxChars;
  return `${text.slice(0, Math.max(0, maxChars))}…(+${hidden} chars)`;
}

/**
 * Quote screen text for the planner: whitespace collapsed, truncated, JSON
 * string escaping, and `<`/`>` escaped so screen text can never close the
 * untrusted-data block it is rendered inside.
 */
export function quoteText(text: string, maxChars = 160): string {
  const json = JSON.stringify(truncateText(collapseWhitespace(text), maxChars));
  if (json.indexOf("<") === -1 && json.indexOf(">") === -1) return json;
  return json.replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

const COMBINING_MARKS = /[\u0300-\u036f]/g;
const NON_ALNUM = /[^\p{L}\p{N}]+/gu;

/**
 * Normalise text for matching, insensitive to case, diacritics and
 * punctuation, with Turkish dotted/dotless i folded together:
 * `"İleri Şifre Değiştir…"` → `"ileri sifre degistir"`.
 *
 * Folds ı/İ/I → i, ş → s, ğ → g, ç → c, ö → o, ü → u (and every other
 * Latin diacritic via Unicode decomposition).
 */
export function normalizeForMatch(text: string): string {
  if (text.length === 0) return "";
  let s = text.replace(/[İIı]/g, "i").toLowerCase();
  // Only pay for decomposition when non-ASCII is present.
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]/.test(s)) s = s.normalize("NFD").replace(COMBINING_MARKS, "").replace(/ı/g, "i");
  return s.replace(NON_ALNUM, " ").trim();
}

/** Split normalised text into words. */
export function tokenizeForMatch(text: string): string[] {
  const n = normalizeForMatch(text);
  return n.length === 0 ? [] : n.split(" ");
}

/**
 * Estimate LLM tokens for a string without a tokenizer.
 *
 * Calibrated to be slightly conservative for BPE tokenizers on UI text:
 * ASCII letters/digits ≈ 4 per token, spaces nearly free, punctuation and
 * brackets ≈ 1–2 per token, non-ASCII (Turkish letters, symbols) ≈ 1.5 per
 * token. Runs in a single pass with no allocation.
 */
export function estimateTokens(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57)) units += 1;
    else if (c === 32) units += 0.5;
    else if (c < 128) units += 2.5;
    else units += 2.7;
  }
  return Math.ceil(units / 4);
}

/**
 * Edit distance (optimal string alignment: insertions, deletions,
 * substitutions and adjacent transpositions each cost 1) with an early exit
 * once `max` is exceeded (returns `max + 1`).
 */
export function editDistance(a: string, b: string, max = Number.POSITIVE_INFINITY): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev2 = new Array<number>(b.length + 1).fill(0);
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let v = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) v = Math.min(v, prev2[j - 2]! + 1);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, curr] = [prev, curr, prev2];
  }
  return prev[b.length]!;
}

/** Similarity in [0, 1] derived from edit distance (1 = identical). */
export function similarity(a: string, b: string): number {
  const len = Math.max(a.length, b.length);
  if (len === 0) return 1;
  return 1 - editDistance(a, b) / len;
}
