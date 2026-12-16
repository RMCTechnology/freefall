import type { Redactor } from "./types.ts";

/** Switches for the default redactor; all enabled by default. */
export interface RedactionOptions {
  cards?: boolean;
  iban?: boolean;
  email?: boolean;
  /** Turkish TC Kimlik numbers. */
  tcKimlik?: boolean;
  /** UK National Insurance numbers. */
  niNumber?: boolean;
}

/** Luhn checksum over a digit string. */
export function luhnValid(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return digits.length > 0 && sum % 10 === 0;
}

/** ISO 13616 mod-97 check on a compact IBAN. */
export function ibanValid(compact: string): boolean {
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const c of v) rem = (rem * 10 + (c.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

/** Turkish national ID (TC Kimlik No) checksum. */
export function tcKimlikValid(id: string): boolean {
  if (!/^[1-9]\d{10}$/.test(id)) return false;
  const d = [...id].map(Number) as number[];
  const odd = d[0]! + d[2]! + d[4]! + d[6]! + d[8]!;
  const even = d[1]! + d[3]! + d[5]! + d[7]!;
  const d10 = (((odd * 7 - even) % 10) + 10) % 10;
  if (d10 !== d[9]) return false;
  const d11 = d.slice(0, 10).reduce((a, b) => a + b, 0) % 10;
  return d11 === d[10];
}

const INVALID_NI_PREFIXES = new Set(["BG", "GB", "NK", "KN", "TN", "NT", "ZZ"]);

/** Mask all but the last four digits of a card number. */
function maskCard(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return `[CARD ****${digits.slice(-4)}]`;
}

const IBAN_RE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g;
const CARD_RE = /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g;
const EMAIL_RE = /\b([A-Za-z0-9._%+-])([A-Za-z0-9._%+-]*)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g;
const TCKN_RE = /(?<!\d)[1-9]\d{10}(?!\d)/g;
const NI_RE = /\b([A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]) ?(\d{2}) ?(\d{2}) ?(\d{2}) ?([A-D])\b/gi;

/**
 * Build the default redactor. It partially masks card numbers (Luhn-valid),
 * IBANs (mod-97 valid), e-mail addresses, TC Kimlik numbers (checksum valid)
 * and UK NI numbers. Validity checks keep false positives (order numbers,
 * phone numbers) low.
 */
export function createDefaultRedactor(options: RedactionOptions = {}): Redactor {
  const o = { cards: true, iban: true, email: true, tcKimlik: true, niNumber: true, ...options };
  return (input: string): string => {
    let text = input;
    if (o.iban) {
      text = text.replace(IBAN_RE, (m) => {
        const compact = m.replace(/ /g, "");
        return ibanValid(compact) ? `[IBAN ${compact.slice(0, 4)}…${compact.slice(-4)}]` : m;
      });
    }
    if (o.cards) {
      text = text.replace(CARD_RE, (m) => (luhnValid(m.replace(/\D/g, "")) ? maskCard(m) : m));
    }
    if (o.tcKimlik) {
      text = text.replace(TCKN_RE, (m) => (tcKimlikValid(m) ? `[TCKN *********${m.slice(-2)}]` : m));
    }
    if (o.niNumber) {
      text = text.replace(NI_RE, (m, prefix: string, _a, _b, _c, suffix: string) =>
        INVALID_NI_PREFIXES.has(prefix.toUpperCase()) ? m : `[NINO ${prefix.toUpperCase()} ** ** ** ${suffix.toUpperCase()}]`,
      );
    }
    if (o.email) {
      text = text.replace(EMAIL_RE, (_m, first: string, _rest: string, domain: string) => `${first}***@${domain}`);
    }
    return text;
  };
}

/** The default redactor with every rule enabled. */
export const defaultRedactor: Redactor = createDefaultRedactor();

/** Run several redactors in order. */
export function composeRedactors(...redactors: Redactor[]): Redactor {
  return (text) => redactors.reduce((t, r) => r(t), text);
}

/** Redact every string value (deeply) in a JSON-like structure. */
export function redactDeep<T>(value: T, redact: Redactor): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, redact)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, redact);
    return out as T;
  }
  return value;
}
