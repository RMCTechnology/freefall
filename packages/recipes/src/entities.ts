/**
 * Detection of literal values in a user instruction that are likely to vary
 * between runs: emails, URLs, dates, amounts, policy/reference numbers,
 * quoted strings and person/company names. English and Turkish.
 */
import type { RecipeParamType } from "@freefall/protocol";

/** What kind of value an entity is; drives parameter naming and typing. */
export type EntityKind = "email" | "url" | "date" | "amount" | "reference" | "quoted" | "name" | "number";

/** A detected value. */
export interface Entity {
  /** Exact text as it appears in the instruction. */
  literal: string;
  kind: EntityKind;
  /** Parameter type to declare for it. */
  type: RecipeParamType;
  /** Typed default (the value seen in the source session). */
  value: string | number;
  /** Character offset in the instruction. */
  index: number;
}

const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|" +
  "ocak|şubat|subat|mart|nisan|mayıs|mayis|haziran|temmuz|ağustos|agustos|eylül|eylul|ekim|kasım|kasim|aralık|aralik";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+[^\s"'<>.,;:!?)]/g;
const DATE_PATTERNS: RegExp[] = [
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/g,
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?(?:\\s+\\d{4})?(?![\\p{L}])`, "giu"),
  new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?(?![\\p{L}\\d])`, "giu"),
];
const AMOUNT_PATTERNS: RegExp[] = [
  /[€$£₺]\s?\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|[€$£₺]\s?\d+(?:[.,]\d{1,2})?/g,
  /\b\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?\s?(?:€|£|\$|₺|TL|TRY|EUR|GBP|USD|dollars?|euros?|pounds?|lira|liras)(?![\p{L}])/giu,
];
/** Policy / invoice / reference numbers: letter prefix with digits, or a long digit run after a keyword. */
const REFERENCE_PATTERNS: RegExp[] = [
  /\b[A-Z]{2,6}[-/ ]?\d{4,}(?:[-/][A-Z0-9]+)*\b/g,
  /\b(?:policy|poli[cç]e|invoice|fatura|claim|hasar|reference|ref|dosya|case|order|sipari[sş])\s*(?:no|number|numaras[ıi]|#|:)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-/]{3,})/giu,
];
const LONG_NUMBER = /\b\d{5,}\b/g;
const QUOTED = /"([^"\n]{1,200})"|“([^”\n]{1,200})”|'([^'\n]{2,200})'/g;
/** Capitalised word sequences (EN/TR letters), used for names. */
const CAP_WORD = "[A-ZÇĞİÖŞÜ][a-zçğıöşü'’]+";
const NAME_SEQ = new RegExp(`\\b${CAP_WORD}(?:\\s+(?:van|von|de|da|bin)?\\s*${CAP_WORD})+`, "gu");
const SINGLE_CAP = new RegExp(`\\b${CAP_WORD}\\b`, "gu");

/** Capitalised words that are common sentence starters, app names or UI words, never personal names. */
const NAME_STOPWORDS = new Set(
  [
    "copy", "open", "go", "file", "send", "save", "create", "click", "type", "paste", "search", "find", "add", "move", "put", "take", "please", "then",
    "the", "from", "into", "to", "and", "for", "in", "on", "mail", "safari", "chrome", "finder", "excel", "word", "pages", "numbers", "notes", "slack",
    "crm", "pdf", "invoice", "portal", "folder", "email", "client", "customer", "policy", "january", "february", "march", "april", "may", "june", "july",
    "august", "september", "october", "november", "december", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
    "kopyala", "aç", "ac", "git", "dosya", "gönder", "gonder", "kaydet", "oluştur", "olustur", "ekle", "taşı", "tasi", "lütfen", "lutfen", "sonra", "müşteri",
    "musteri", "poliçe", "police", "fatura", "klasör", "klasor", "ocak", "şubat", "subat", "mart", "nisan", "mayıs", "mayis", "haziran", "temmuz", "ağustos",
    "agustos", "eylül", "eylul", "ekim", "kasım", "kasim", "aralık", "aralik", "pazartesi", "salı", "sali", "çarşamba", "carsamba", "perşembe", "persembe",
    "cuma", "cumartesi", "pazar", "i", "a",
  ].map((w) => w.toLowerCase()),
);

function overlaps(taken: Array<[number, number]>, start: number, end: number): boolean {
  return taken.some(([s, e]) => start < e && end > s);
}

/** Parse an amount literal such as `€1,250.50`, `1.250,50 TL` or `300 USD` into a number, or undefined. */
export function parseAmount(literal: string): number | undefined {
  const m = /\d[\d.,]*/.exec(literal);
  if (m === null) return undefined;
  let digits = m[0].replace(/[.,]+$/, "");
  const lastDot = digits.lastIndexOf(".");
  const lastComma = digits.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const decimalSep = lastDot > lastComma ? "." : ",";
    const groupSep = decimalSep === "." ? "," : ".";
    digits = digits.split(groupSep).join("").replace(decimalSep, ".");
  } else if (lastComma >= 0 || lastDot >= 0) {
    const sep = lastComma >= 0 ? "," : ".";
    const parts = digits.split(sep);
    const tail = parts[parts.length - 1] ?? "";
    if (parts.length > 2 || tail.length === 3) digits = parts.join("");
    else digits = parts.join(".");
  }
  const n = Number(digits);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Find candidate parameter values in an instruction. Matches never overlap;
 * earlier (more specific) detectors win. The result is ordered by position.
 */
export function detectEntities(instruction: string): Entity[] {
  const taken: Array<[number, number]> = [];
  const out: Entity[] = [];
  const add = (literal: string, index: number, kind: EntityKind, type: RecipeParamType, value: string | number): void => {
    const end = index + literal.length;
    if (literal.trim() === "" || overlaps(taken, index, end)) return;
    taken.push([index, end]);
    out.push({ literal, kind, type, value, index });
  };
  const scan = (re: RegExp, fn: (m: RegExpExecArray) => void): void => {
    const rx = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (let m = rx.exec(instruction); m !== null; m = rx.exec(instruction)) {
      fn(m);
      if (m[0] === "") rx.lastIndex++;
    }
  };

  scan(EMAIL, (m) => add(m[0], m.index, "email", "email", m[0]));
  scan(URL_RE, (m) => add(m[0], m.index, "url", "url", m[0]));
  for (const re of DATE_PATTERNS) scan(re, (m) => add(m[0], m.index, "date", "date", m[0]));
  for (const re of AMOUNT_PATTERNS) {
    scan(re, (m) => {
      const literal = m[0].trim();
      const n = parseAmount(literal);
      add(literal, m.index, "amount", n !== undefined ? "number" : "string", n ?? literal);
    });
  }
  for (const re of REFERENCE_PATTERNS) {
    scan(re, (m) => {
      const literal = m[1] ?? m[0];
      const index = m[1] !== undefined ? m.index + m[0].lastIndexOf(m[1]) : m.index;
      add(literal, index, "reference", "string", literal);
    });
  }
  scan(LONG_NUMBER, (m) => add(m[0], m.index, "reference", "string", m[0]));
  scan(QUOTED, (m) => {
    const inner = m[1] ?? m[2] ?? m[3] ?? "";
    add(inner, m.index + m[0].indexOf(inner), "quoted", "string", inner);
  });
  scan(NAME_SEQ, (m) => {
    const words = m[0].split(/\s+/);
    // Drop leading stopwords ("Copy Ayşe Yılmaz" at a sentence start).
    while (words.length > 0 && NAME_STOPWORDS.has((words[0] ?? "").toLowerCase())) words.shift();
    while (words.length > 0 && NAME_STOPWORDS.has((words[words.length - 1] ?? "").toLowerCase())) words.pop();
    if (words.length === 0) return;
    const literal = words.join(" ");
    add(literal, m.index + m[0].indexOf(literal), "name", "string", literal);
  });
  scan(SINGLE_CAP, (m) => {
    if (NAME_STOPWORDS.has(m[0].toLowerCase())) return;
    // A capitalised word at the very start of the instruction or a sentence is usually just a verb.
    const before = instruction.slice(0, m.index).trimEnd();
    if (before === "" || /[.!?]$/.test(before)) return;
    add(m[0], m.index, "name", "string", m[0]);
  });
  return out.sort((a, b) => a.index - b.index);
}
