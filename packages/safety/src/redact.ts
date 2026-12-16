/**
 * Server-side redaction, used as defence in depth before anything is written
 * to a transcript, session log, audit record or telemetry attribute.
 *
 * The client already redacts secure fields on device (NFR-07); these helpers
 * catch what slips through: secrets a user dictates, numbers visible in
 * non-secure fields, tokens in URLs and structured log payloads.
 */
import { foldWithMap } from "./text.ts";
import { findSensitiveData, type SensitiveKind } from "./validators.ts";

/** Kinds of redacted content. */
export type RedactionKind = SensitiveKind | "password" | "bearer_token" | "url_credential" | "email";

/** One redaction. Offsets index the *input* string. */
export interface Redaction {
  kind: RedactionKind;
  start: number;
  end: number;
}

/** Result of {@link redactText}. */
export interface RedactionResult {
  text: string;
  redactions: Redaction[];
}

/** Options for {@link redactText}. */
export interface RedactOptions {
  /** Also mask e-mail addresses. Default false (addresses are needed in the user-visible session log). */
  emails?: boolean;
  /** Replacement builder. Default `[REDACTED:<kind>]`. */
  mask?: (kind: RedactionKind) => string;
}

const defaultMask = (kind: RedactionKind): string => `[REDACTED:${kind}]`;

const SECRET_VALUE = `("[^"\\n]{1,200}"|'[^'\\n]{1,200}'|[^\\s,;"']{3,200})`;

/**
 * `password: hunter2`, `şifre = abc`, `api_key=...`, "my password is hunter2".
 * Runs on folded text; group 1 is the value.
 */
const KEYED_SECRET = new RegExp(
  "\\b(?:password|passwd|pwd|passcode|passphrase|secret|api[ _\\-]?key|access[ _\\-]?token|auth[ _\\-]?token|token|client[ _\\-]?secret|private[ _\\-]?key|pin(?: code| kodu)?|cvv2?|cvc2?|security code|verification code|otp|sifre\\w{0,6}|parola\\w{0,6}|guvenlik kodu\\w{0,3}|dogrulama kodu\\w{0,3}|onay kodu\\w{0,3}|gizli anahtar\\w{0,3}|api anahtar\\w{0,3})" +
    "\\s*(?:[:=]|:=|=>|->|\\bis\\b|\\bwas\\b)\\s*" +
    "(?!(?:required|protected|incorrect|wrong|invalid|correct|not|too|the|a|an|your|my|in|on|for|never|always|missing|empty|optional|weak|strong|expired|needed|gerekli|yanlis|hatali)\\b)" +
    SECRET_VALUE,
  "g",
);

/** Turkish possessive forms said aloud: "şifrem hunter2", "parolam abc123". Group 1 is the value. */
const SPOKEN_TR_SECRET = new RegExp(
  "\\b(?:sifrem|sifremiz|parolam|parolamiz|pin kodum|pinim|sifresi|parolasi)\\s+" +
    "(?!(?:ne|nedir|neydi|yok|var|calismiyor|yanlis|dogru|degisti|icin|ile|ve|bu|su|mi|cok|artik|hala|hatali|gecersiz|lazim|gerekiyor|gerekli|olarak|kayboldu)\\b)" +
    SECRET_VALUE,
  "g",
);

const BEARER = /\b(?:bearer|basic)\s+([A-Za-z0-9._~+/\-]{12,}={0,2})/gi;
const URL_CREDENTIAL = /\b[a-z][a-z0-9+.\-]*:\/\/[^\s/:@]+:([^\s/@]+)@/gi;
const URL_SECRET_PARAM = /[?&#](?:access_token|id_token|refresh_token|token|api_key|apikey|key|secret|password|passwd|pwd|signature|sig|code|session|sessionid|auth)=([^&#\s]+)/gi;
const EMAIL = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g;

/**
 * Mask secrets in free text: card numbers, IBANs, government ids, API keys
 * and tokens, private keys, bearer tokens, credentials in URLs, and values
 * that follow a password-like keyword (EN and TR).
 */
export function redactText(text: string, options: RedactOptions = {}): RedactionResult {
  if (text === "") return { text, redactions: [] };
  const mask = options.mask ?? defaultMask;
  const found: Redaction[] = [];

  for (const m of findSensitiveData(text, { anyCardIssuer: true })) found.push({ kind: m.kind, start: m.start, end: m.end });

  for (const m of text.matchAll(BEARER)) {
    const value = m[1]!;
    const start = m.index + m[0].length - value.length;
    found.push({ kind: "bearer_token", start, end: start + value.length });
  }
  for (const m of text.matchAll(URL_CREDENTIAL)) {
    const value = m[1]!;
    const start = m.index + m[0].length - 1 - value.length;
    found.push({ kind: "url_credential", start, end: start + value.length });
  }
  for (const m of text.matchAll(URL_SECRET_PARAM)) {
    const value = m[1]!;
    const start = m.index + m[0].length - value.length;
    found.push({ kind: "url_credential", start, end: start + value.length });
  }

  const folded = foldWithMap(text);
  for (const pattern of [KEYED_SECRET, SPOKEN_TR_SECRET]) {
    for (const m of folded.text.matchAll(pattern)) {
      const value = m[1]!;
      const foldedStart = m.index + m[0].length - value.length;
      const start = folded.map[foldedStart] ?? 0;
      const end = folded.map[foldedStart + value.length] ?? text.length;
      if (end > start) found.push({ kind: "password", start, end });
    }
  }

  if (options.emails === true) {
    for (const m of text.matchAll(EMAIL)) found.push({ kind: "email", start: m.index, end: m.index + m[0].length });
  }

  if (found.length === 0) return { text, redactions: [] };

  // Merge overlaps (earliest start, then longest) and rebuild the string.
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Redaction[] = [];
  for (const r of found) {
    const last = merged[merged.length - 1];
    if (last !== undefined && r.start < last.end) {
      last.end = Math.max(last.end, r.end);
      continue;
    }
    merged.push({ ...r });
  }
  let out = "";
  let cursor = 0;
  for (const r of merged) {
    out += text.slice(cursor, r.start) + mask(r.kind);
    cursor = r.end;
  }
  out += text.slice(cursor);
  return { text: out, redactions: merged };
}

/** Shorthand for `redactText(text, options).text`. */
export function redact(text: string, options?: RedactOptions): string {
  return redactText(text, options).text;
}

/** True if the text contains anything {@link redactText} would mask. */
export function containsSecrets(text: string): boolean {
  return redactText(text).redactions.length > 0;
}

const SENSITIVE_KEY =
  /^(?:.*[_\-.])?(?:password|passwd|pwd|passcode|passphrase|secret|token|apikey|api_key|api-key|authorization|auth|cookie|set-cookie|credential|credentials|private_key|privatekey|client_secret|session|sessionid|cvv|cvc|pin|otp|card_number|cardnumber|iban|ssn|sifre|parola)(?:[_\-.].*)?$/i;
const CAMEL_SENSITIVE_KEY = /(?:password|passwd|secret|token|apikey|authorization|cookie|credential|privatekey|cardnumber|sifre|parola)/i;

/** True if an object key names a secret (`password`, `authToken`, `x-api-key`, `Authorization`, `sifre`). */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || CAMEL_SENSITIVE_KEY.test(key);
}

/** Options for {@link redactDeep}. */
export interface RedactDeepOptions extends RedactOptions {
  /** Maximum nesting depth; deeper values are replaced by `[TRUNCATED]`. Default 12. */
  maxDepth?: number;
}

/**
 * Redact a structured value for logging: every string goes through
 * {@link redactText}; values under secret-looking keys are replaced whole;
 * binary data is replaced by a size marker (frames and audio are never
 * logged). Returns a deep copy; the input is not modified. Cycles are cut.
 */
export function redactDeep<T>(value: T, options: RedactDeepOptions = {}): T {
  const mask = options.mask ?? defaultMask;
  const maxDepth = options.maxDepth ?? 12;
  const seen = new WeakSet<object>();

  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return redactText(v, options).text;
    if (v === null || typeof v !== "object") return v;
    if (v instanceof Uint8Array || v instanceof ArrayBuffer) return `[BINARY:${v.byteLength} bytes]`;
    if (v instanceof Date) return new Date(v.getTime());
    if (v instanceof Error) return { name: v.name, message: redactText(v.message, options).text };
    if (seen.has(v)) return "[CIRCULAR]";
    if (depth >= maxDepth) return "[TRUNCATED]";
    seen.add(v);
    if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(v)) {
      if (isSensitiveKey(key) && item !== null && item !== undefined && typeof item !== "boolean") {
        out[key] = mask("password");
      } else {
        out[key] = walk(item, depth + 1);
      }
    }
    return out;
  };
  return walk(value, 0) as T;
}
