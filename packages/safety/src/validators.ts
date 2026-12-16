/**
 * Checksum validators and a scanner for sensitive identifiers: payment card
 * numbers (Luhn), IBANs (ISO 13616 mod-97), UK National Insurance numbers,
 * Turkish TC Kimlik numbers, US Social Security numbers and well-known
 * secret-token formats.
 *
 * Used by the hard blocks (the agent never types these) and by redaction.
 */

/** Kinds of sensitive data the scanner can find. */
export type SensitiveKind = "card_number" | "iban" | "uk_nino" | "tr_tckn" | "us_ssn" | "secret_token";

/** One sensitive value found in a text. Offsets are UTF-16 indices into the scanned string. */
export interface SensitiveMatch {
  kind: SensitiveKind;
  start: number;
  end: number;
}

/** Strip everything but ASCII digits. */
export function digitsOnly(text: string): string {
  return text.replace(/\D/g, "");
}

/** Luhn (mod-10) checksum over a string of digits. Rejects empty and non-digit input. */
export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

interface CardNetwork {
  name: string;
  lengths: readonly number[];
  test: (digits: string) => boolean;
}

const prefixInRange = (digits: string, len: number, lo: number, hi: number): boolean => {
  const p = Number(digits.slice(0, len));
  return p >= lo && p <= hi;
};

/** Issuer prefixes and lengths of the major card networks (including Troy and Mir). */
const CARD_NETWORKS: readonly CardNetwork[] = [
  { name: "amex", lengths: [15], test: (d) => d.startsWith("34") || d.startsWith("37") },
  { name: "troy", lengths: [16], test: (d) => d.startsWith("9792") || d.startsWith("65") },
  { name: "mir", lengths: [16, 17, 18, 19], test: (d) => prefixInRange(d, 4, 2200, 2204) },
  { name: "mastercard", lengths: [16], test: (d) => prefixInRange(d, 2, 51, 55) || prefixInRange(d, 4, 2221, 2720) },
  { name: "diners", lengths: [14, 16, 19], test: (d) => prefixInRange(d, 3, 300, 305) || d.startsWith("36") || d.startsWith("38") || d.startsWith("39") },
  { name: "jcb", lengths: [16, 17, 18, 19], test: (d) => prefixInRange(d, 4, 3528, 3589) },
  { name: "discover", lengths: [16, 17, 18, 19], test: (d) => d.startsWith("6011") || d.startsWith("65") || prefixInRange(d, 3, 644, 649) },
  { name: "unionpay", lengths: [16, 17, 18, 19], test: (d) => d.startsWith("62") },
  { name: "maestro", lengths: [12, 13, 14, 15, 16, 17, 18, 19], test: (d) => d.startsWith("50") || prefixInRange(d, 2, 56, 69) },
  { name: "visa", lengths: [13, 16, 19], test: (d) => d.startsWith("4") },
];

/** Card network name for a digit string, judged by issuer prefix and length only (no checksum). */
export function cardNetwork(digits: string): string | undefined {
  for (const n of CARD_NETWORKS) {
    if (n.lengths.includes(digits.length) && n.test(digits)) return n.name;
  }
  return undefined;
}

/**
 * True if `text` is a payment card number: 12-19 digits (spaces and dashes
 * allowed), a valid Luhn checksum and, unless `anyIssuer` is set, a known
 * issuer prefix with a matching length.
 */
export function isCardNumber(text: string, options: { anyIssuer?: boolean } = {}): boolean {
  if (!/^[\d \-]+$/.test(text.trim())) return false;
  const digits = digitsOnly(text);
  if (digits.length < 12 || digits.length > 19) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  if (!luhnValid(digits)) return false;
  return options.anyIssuer === true || cardNetwork(digits) !== undefined;
}

/** IBAN total length per country (ISO 13616 registry). */
export const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28,
  CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18,
  GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32,
  LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15,
  PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25,
  SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

/** Normalise an IBAN candidate: remove spaces/dashes and upper-case. */
export function normalizeIban(text: string): string {
  return text.replace(/[\s\-]/g, "").toUpperCase();
}

/** ISO 7064 mod-97-10 check used by IBANs. `normalized` must be upper-case alphanumeric. */
function ibanMod97(normalized: string): number {
  const rearranged = normalized.slice(4) + normalized.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else {
      // Letters expand to two digits: A=10 ... Z=35.
      remainder = (remainder * 100 + (code - 55)) % 97;
    }
  }
  return remainder;
}

/** True if `text` is a valid IBAN: known country, correct length and mod-97 remainder 1. */
export function isIban(text: string): boolean {
  const iban = normalizeIban(text);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const expected = IBAN_LENGTHS[iban.slice(0, 2)];
  if (expected === undefined || iban.length !== expected) return false;
  return ibanMod97(iban) === 1;
}

/**
 * True if `text` is a valid Turkish TC Kimlik No: 11 digits, first digit not
 * 0, 10th digit = ((d1+d3+d5+d7+d9)*7 - (d2+d4+d6+d8)) mod 10 and 11th digit =
 * (d1+...+d10) mod 10.
 */
export function isTcKimlik(text: string): boolean {
  const s = text.trim();
  if (!/^[1-9]\d{10}$/.test(s)) return false;
  const d = Array.from(s, (c) => c.charCodeAt(0) - 48);
  const odd = d[0]! + d[2]! + d[4]! + d[6]! + d[8]!;
  const even = d[1]! + d[3]! + d[5]! + d[7]!;
  const d10 = (((odd * 7 - even) % 10) + 10) % 10;
  if (d10 !== d[9]) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += d[i]!;
  return sum % 10 === d[10];
}

const NINO_PATTERN = /^(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/;

/** True if `text` is a well-formed UK National Insurance number (HMRC prefix rules, suffix A-D). Spaces allowed. */
export function isUkNino(text: string): boolean {
  return NINO_PATTERN.test(text.replace(/[\s\-]/g, "").toUpperCase());
}

/**
 * True if `text` is a plausible US Social Security number: `AAA-GG-SSSS` (or
 * nine bare digits) with area not 000/666/9xx, group not 00, serial not 0000.
 */
export function isUsSsn(text: string): boolean {
  const m = /^(\d{3})[- ]?(\d{2})[- ]?(\d{4})$/.exec(text.trim());
  if (!m) return false;
  const [, area, group, serial] = m;
  if (area === "000" || area === "666" || area!.startsWith("9")) return false;
  if (group === "00" || serial === "0000") return false;
  return true;
}

/** High-confidence secret-token formats (API keys, access tokens, private keys). */
export const SECRET_TOKEN_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: "private_key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { name: "sk_key", pattern: /\bsk-[A-Za-z0-9_\-]{20,}/g },
  { name: "stripe_key", pattern: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { name: "aws_access_key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "github_token", pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}/g },
  { name: "github_pat", pattern: /\bgithub_pat_[A-Za-z0-9_]{30,}/g },
  { name: "slack_token", pattern: /\bxox[abprs]-[A-Za-z0-9\-]{10,}/g },
  { name: "google_api_key", pattern: /\bAIza[0-9A-Za-z_\-]{35}\b/g },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_\-]{8,}\.eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}/g },
];

const CARD_CANDIDATE = /(?<![\d])(?:\d[ \-]?){11,18}\d(?![\d])/g;
const IBAN_CANDIDATE = /(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}(?:[ \-]?[A-Za-z0-9]){10,30}(?![A-Za-z0-9])/g;
const TCKN_CANDIDATE = /(?<![\d])[1-9]\d{10}(?![\d])/g;
const SSN_CANDIDATE = /(?<![\d\-])\d{3}-\d{2}-\d{4}(?![\d\-])/g;
const NINO_CANDIDATE = /(?<![A-Za-z0-9])[A-Za-z]{2} ?\d{2} ?\d{2} ?\d{2} ?[A-Da-d](?![A-Za-z0-9])/g;

/** Options for {@link findSensitiveData}. */
export interface FindSensitiveOptions {
  /** Accept any Luhn-valid 12-19 digit run as a card number, not only known issuers. Default false. */
  anyCardIssuer?: boolean;
}

/**
 * Scan free text for sensitive identifiers. Returns non-overlapping matches
 * sorted by position. Only checksum- or format-validated values are reported,
 * so ordinary numbers (phone numbers, order ids) rarely match.
 */
export function findSensitiveData(text: string, options: FindSensitiveOptions = {}): SensitiveMatch[] {
  const found: SensitiveMatch[] = [];
  const add = (kind: SensitiveKind, start: number, end: number): void => {
    found.push({ kind, start, end });
  };

  for (const { pattern } of SECRET_TOKEN_PATTERNS) {
    for (const m of text.matchAll(pattern)) add("secret_token", m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(IBAN_CANDIDATE)) {
    // The lazy candidate may include trailing words; try the longest valid prefix that ends at a group boundary.
    const raw = m[0];
    for (let end = raw.length; end >= 15; end--) {
      const piece = raw.slice(0, end);
      if (/[ \-]$/.test(piece)) continue;
      if (isIban(piece)) {
        add("iban", m.index, m.index + end);
        break;
      }
    }
  }
  for (const m of text.matchAll(CARD_CANDIDATE)) {
    if (isCardNumber(m[0], { anyIssuer: options.anyCardIssuer === true })) add("card_number", m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(TCKN_CANDIDATE)) {
    if (isTcKimlik(m[0])) add("tr_tckn", m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(SSN_CANDIDATE)) {
    if (isUsSsn(m[0])) add("us_ssn", m.index, m.index + m[0].length);
  }
  for (const m of text.matchAll(NINO_CANDIDATE)) {
    if (isUkNino(m[0])) add("uk_nino", m.index, m.index + m[0].length);
  }

  // Resolve overlaps: earliest start wins, then the longest match.
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const result: SensitiveMatch[] = [];
  let lastEnd = -1;
  for (const m of found) {
    if (m.start >= lastEnd) {
      result.push(m);
      lastEnd = m.end;
    }
  }
  return result;
}
