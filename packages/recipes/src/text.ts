/**
 * Text helpers shared by recipe name matching and element locator scoring:
 * case and diacritic folding for English and Turkish (ı/i, ş/s, ğ/g, ç/c,
 * ö/o, ü/u) and a small edit-distance similarity.
 */

/** Fold a string for matching: lower-case, strip diacritics (incl. Turkish), collapse punctuation to spaces. */
export function fold(input: string): string {
  return input
    .replace(/İ/g, "i")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Levenshtein distance, bounded by the shorter of the two lengths for speed on short strings. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

/** Normalised similarity in [0, 1] between two already-folded strings. */
export function similarity(a: string, b: string): number {
  if (a === "" || b === "") return 0;
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  return 1 - editDistance(a, b) / max;
}
