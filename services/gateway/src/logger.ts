/**
 * Structured JSON logging without content.
 *
 * Log records carry ids, enums, counts and durations only: never transcripts,
 * screen text, typed text, audio, frames or tokens. Field names that look like
 * secrets or content are dropped defensively before a record is written.
 */
import { redact } from "@freefall/safety";

/** Log severity. */
export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVELS: Record<LogLevel | "silent", number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

/** Primitive field values only: no nested objects that could smuggle content. */
export type LogFields = Record<string, string | number | boolean | null | undefined>;

/** Minimal structured logger. */
export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** A logger that adds `fields` to every record. */
  child(fields: LogFields): Logger;
}

/** Keys never written, whatever the caller passes. */
const FORBIDDEN_KEYS = /token|secret|password|authorization|apikey|api_key|text|transcript|content|payload|excerpt|value|audio|frame|jpeg/i;

/** Max length of any string field (ids, codes, short messages). */
const MAX_FIELD_CHARS = 200;

/** Options for {@link createLogger}. */
export interface LoggerOptions {
  level?: LogLevel | "silent";
  /** Sink for serialized lines. Default: stdout (stderr for warn/error). */
  write?: (line: string, level: LogLevel) => void;
  now?: () => number;
  base?: LogFields;
}

function sanitize(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || FORBIDDEN_KEYS.test(key)) continue;
    out[key] = typeof value === "string" && value.length > MAX_FIELD_CHARS ? `${value.slice(0, MAX_FIELD_CHARS)}…` : value;
  }
  return out;
}

/** Create a JSON-lines logger. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const threshold = LEVELS[options.level ?? "info"];
  const now = options.now ?? Date.now;
  const write =
    options.write ??
    ((line: string, level: LogLevel) => {
      (level === "warn" || level === "error" ? process.stderr : process.stdout).write(`${line}\n`);
    });
  const make = (base: LogFields): Logger => {
    const log = (level: LogLevel, event: string, fields: LogFields = {}): void => {
      if (LEVELS[level] < threshold) return;
      const record = { ts: new Date(now()).toISOString(), level, event, ...sanitize(base), ...sanitize(fields) };
      try {
        write(JSON.stringify(record), level);
      } catch {
        // Logging must never break request handling.
      }
    };
    return {
      debug: (e, f) => log("debug", e, f),
      info: (e, f) => log("info", e, f),
      warn: (e, f) => log("warn", e, f),
      error: (e, f) => log("error", e, f),
      child: (fields) => make({ ...base, ...fields }),
    };
  };
  return make(options.base ?? {});
}

/** A logger that discards everything. */
export const silentLogger: Logger = createLogger({ level: "silent" });

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** Mask secrets, card/bank/identity numbers and email addresses in an error message, then truncate it. */
export function scrubMessage(message: string): string {
  return redact(message.slice(0, MAX_FIELD_CHARS * 2))
    .replace(EMAIL, "[email]")
    .slice(0, MAX_FIELD_CHARS);
}

/** Content-free description of an error for logs: class name and, for known codes, the code. */
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    // Messages can echo third-party response bodies: mask secrets and personal data before they reach a log.
    return { errorName: error.name, ...(typeof code === "string" ? { errorCode: code } : {}), errorMessage: scrubMessage(error.message) };
  }
  return { errorName: typeof error };
}
