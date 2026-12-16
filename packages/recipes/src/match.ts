/**
 * Fuzzy recipe name matching for spoken commands, English and Turkish
 * ("run the invoice filing recipe", "fatura tarifini çalıştır").
 */
import { fold, similarity } from "./text.ts";

/** Words that introduce a command but are not part of the recipe name. */
const COMMAND_WORDS = new Set(
  [
    "run", "play", "start", "execute", "do", "use", "launch", "repeat", "the", "my", "a", "an", "please", "recipe", "recipes", "macro", "routine", "workflow", "task", "again", "for", "me",
    "calistir", "calistirir", "baslat", "yap", "uygula", "kullan", "tarif", "tarifi", "tarifini", "tarifi", "recete", "recetesi", "receteyi", "makro", "makroyu", "gorev", "gorevi", "lutfen", "tekrar", "benim", "bana", "bir",
  ].map(fold),
);

/** Strip command words and fold a spoken query down to the recipe-name part. */
export function normalizeQuery(query: string): string {
  const tokens = fold(query).split(" ").filter((t) => t !== "" && !COMMAND_WORDS.has(t));
  return tokens.join(" ");
}

/** Crude English stemmer (folded input): enough to relate "filing" to "file" and "invoices" to "invoice". */
function stem(t: string): string {
  if (t.length < 4) return t;
  const s = t.replace(/(ing|ed|es|s|e)$/, "");
  return s.length >= 3 ? s : t;
}

/** Light stemming for Turkish case suffixes and English inflections: compares on a shared prefix. */
function tokenScore(q: string, n: string): number {
  if (q === n) return 1;
  if (q.length >= 4 && n.length >= 4 && stem(q) === stem(n)) return 0.9;
  const min = Math.min(q.length, n.length);
  if (min >= 4 && (q.startsWith(n) || n.startsWith(q))) return 0.92;
  // Shared stem (e.g. "fatura" / "faturayi" / "faturalari").
  let common = 0;
  while (common < min && q[common] === n[common]) common++;
  if (common >= 4 && common / Math.max(q.length, n.length) >= 0.6) return 0.85;
  return similarity(q, n) >= 0.75 ? similarity(q, n) : 0;
}

/** Score in [0, 1] of how well a spoken query names a recipe. */
export function scoreName(query: string, name: string): number {
  const q = normalizeQuery(query);
  const n = fold(name);
  if (q === "" || n === "") return 0;
  if (q === n) return 1;
  const qt = q.split(" ");
  const nt = n.split(" ");
  const best = (t: string, pool: string[]): number => Math.max(0, ...pool.map((p) => tokenScore(t, p)));
  const queryCoverage = qt.reduce((s, t) => s + best(t, nt), 0) / qt.length;
  const nameCoverage = nt.reduce((s, t) => s + best(t, qt), 0) / nt.length;
  let score = 0.65 * queryCoverage + 0.35 * nameCoverage;
  if (n.includes(q) || q.includes(n)) score = Math.max(score, 0.9);
  return Math.min(1, score);
}

/** A scored candidate. */
export interface NameMatch<T> {
  item: T;
  score: number;
}

/** Rank items by name similarity to the query, best first, dropping scores under `minScore` (default 0.55). */
export function rankByName<T extends { name: string }>(query: string, items: readonly T[], minScore = 0.55): NameMatch<T>[] {
  return items
    .map((item) => ({ item, score: scoreName(query, item.name) }))
    .filter((m) => m.score >= minScore)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
}

/** Result of resolving a spoken name to one recipe. */
export type NameResolution<T> =
  | { status: "match"; item: T; score: number }
  | { status: "ambiguous"; candidates: NameMatch<T>[] }
  | { status: "none" };

/**
 * Pick the recipe a user means. If the runner-up scores within `margin`
 * (default 0.08) of the best and the best is not an exact match, the result
 * is `ambiguous` so the agent can ask which one.
 */
export function resolveByName<T extends { name: string }>(query: string, items: readonly T[], opts: { minScore?: number; margin?: number } = {}): NameResolution<T> {
  const ranked = rankByName(query, items, opts.minScore);
  const top = ranked[0];
  if (top === undefined) return { status: "none" };
  const second = ranked[1];
  if (second !== undefined && top.score < 1 && top.score - second.score < (opts.margin ?? 0.08)) {
    return { status: "ambiguous", candidates: ranked.slice(0, 4) };
  }
  return { status: "match", item: top.item, score: top.score };
}
