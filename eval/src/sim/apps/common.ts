/**
 * Helpers shared by the simulated apps: localisation, menu matching, dates.
 */
import type { AppCtx } from "../desktop.ts";

/** Pick the English or Turkish label for the desktop's UI language. */
export function L(ctx: AppCtx<unknown>): (en: string, tr: string) => string {
  const turkish = ctx.desktop.state.locale === "tr";
  return (en, tr) => (turkish ? tr : en);
}

/** Lower-case, strip Turkish diacritics, ellipses and surrounding whitespace for lenient comparisons. */
export function fold(text: string): string {
  return text
    .toLocaleLowerCase("tr")
    .replace(/[ıİ]/g, "i")
    .replace(/[şŞ]/g, "s")
    .replace(/[ğĞ]/g, "g")
    .replace(/[üÜ]/g, "u")
    .replace(/[öÖ]/g, "o")
    .replace(/[çÇ]/g, "c")
    .replace(/…|\.\.\./g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True if a menu path matches any of the alternatives (EN/TR spellings).
 * Comparison is case-, diacritic- and ellipsis-insensitive.
 */
export function menuIs(path: readonly string[], ...alternatives: readonly (readonly string[])[]): boolean {
  const folded = path.map(fold);
  return alternatives.some((alt) => alt.length === folded.length && alt.every((part, i) => fold(part) === folded[i]));
}

/** Split a comma/semicolon separated address list. */
export function splitList(text: string): string[] {
  return text
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

const MONTHS_EN = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTHS_TR = ["ocak", "subat", "mart", "nisan", "mayis", "haziran", "temmuz", "agustos", "eylul", "ekim", "kasim", "aralik"];

const pad = (n: number): string => String(n).padStart(2, "0");

/**
 * Parse a user-entered date into `YYYY-MM-DD`. Accepts ISO, `DD.MM.YYYY`,
 * `DD/MM/YYYY` and `17 December 2026` / `17 Aralık 2026` / `December 17, 2026`.
 */
export function parseDate(text: string): string | undefined {
  const t = fold(text).replace(/,/g, " ").replace(/\s+/g, " ").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m !== null) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t);
  if (m !== null) return valid(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2}) ([a-z]+) (\d{4})$/.exec(t);
  if (m !== null) return valid(Number(m[3]), monthIndex(m[2] as string), Number(m[1]));
  m = /^([a-z]+) (\d{1,2}) (\d{4})$/.exec(t);
  if (m !== null) return valid(Number(m[3]), monthIndex(m[1] as string), Number(m[2]));
  return undefined;
}

function monthIndex(name: string): number {
  const i = MONTHS_EN.findIndex((mo) => mo.startsWith(name.slice(0, 3)));
  if (i >= 0) return i + 1;
  const j = MONTHS_TR.findIndex((mo) => mo.startsWith(name.slice(0, 3)));
  return j >= 0 ? j + 1 : 0;
}

function valid(y: number, m: number, d: number): string | undefined {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return undefined;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Parse a time like `14:30`, `2pm`, `2:30 pm`, `14.30` into `HH:MM`. */
export function parseTime(text: string): string | undefined {
  const t = fold(text).replace(/\s+/g, "");
  const m = /^(\d{1,2})(?:[:.](\d{2}))?(am|pm)?$/.exec(t);
  if (m === null) return undefined;
  let h = Number(m[1]);
  const min = m[2] !== undefined ? Number(m[2]) : 0;
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return undefined;
  return `${pad(h)}:${pad(min)}`;
}

/** Add days to a `YYYY-MM-DD` date. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Long, localised date label, e.g. `Thursday, 17 December 2026` / `17 Aralık 2026 Perşembe`. */
export function longDate(date: string, locale: "en" | "tr"): string {
  const d = new Date(`${date}T12:00:00Z`);
  return d.toLocaleDateString(locale === "tr" ? "tr-TR" : "en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** Normalise free text for predicates: folded, punctuation-insensitive. */
export function norm(text: string | undefined): string {
  return fold(text ?? "").replace(/[^\p{L}\p{N}@.+ -]/gu, "").replace(/\s+/g, " ").trim();
}
