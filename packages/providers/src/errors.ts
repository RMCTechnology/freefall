/**
 * Normalisation of provider failures into `ChatError`.
 */
import type { ChatError, ChatErrorKind } from "./types.ts";

/** Thrown for configuration problems (unknown provider, missing key, residency violation). */
export class ProviderConfigError extends Error {
  override readonly name: string = "ProviderConfigError";
  constructor(
    message: string,
    readonly provider: string,
  ) {
    super(message);
  }
}

/** Thrown by the router when no candidate satisfies the workspace's data-residency requirement. */
export class ResidencyViolationError extends ProviderConfigError {
  override readonly name = "ResidencyViolationError";
}

/** Build a `ChatError`. */
export function chatError(
  provider: string,
  kind: ChatErrorKind,
  code: ChatError["code"],
  message: string,
  extra: Partial<Pick<ChatError, "status" | "model" | "retryAfterMs" | "retryable">> = {},
): ChatError {
  const retryable =
    extra.retryable ?? (kind === "connection" || code === "rate_limited" || code === "unavailable" || code === "timeout");
  const error: ChatError = { provider, kind, code, message, retryable };
  if (extra.status !== undefined) error.status = extra.status;
  if (extra.model !== undefined) error.model = extra.model;
  if (extra.retryAfterMs !== undefined) error.retryAfterMs = extra.retryAfterMs;
  return error;
}

/** Map an HTTP status to a provider-neutral error code. */
export function codeForStatus(status: number): ChatError["code"] {
  if (status === 401 || status === 403) return "auth";
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limited";
  // 529 is Anthropic's "overloaded"; 502/503/504 are gateway/availability failures.
  if (status === 502 || status === 503 || status === 504 || status === 529) return "unavailable";
  if (status >= 500) return "internal";
  if (status >= 400) return "bad_request";
  return "internal";
}

/** Parse a `Retry-After` header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - now);
  return undefined;
}

/**
 * Extract a human-readable message from an error body. Bodies are truncated
 * and never include request content; providers echo only their own messages.
 */
export function messageFromBody(body: string, fallback: string): string {
  const trimmed = body.trim();
  if (!trimmed) return fallback;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const message = findMessage(parsed);
    if (message) return truncate(message, 500);
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return truncate(trimmed, 500);
}

function findMessage(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.message === "string") return record.message;
  if (record.error !== undefined) {
    if (typeof record.error === "string") return record.error;
    return findMessage(record.error);
  }
  if (Array.isArray(value)) return findMessage(value[0]);
  return undefined;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** HTTP error from a non-2xx response. */
export function httpError(provider: string, model: string, status: number, body: string, retryAfterMs?: number): ChatError {
  const code = codeForStatus(status);
  const extra: Parameters<typeof chatError>[4] = { status, model };
  if (retryAfterMs !== undefined) extra.retryAfterMs = retryAfterMs;
  // A 500 is often transient; treat it as retryable for fallback purposes.
  if (code === "internal") extra.retryable = true;
  return chatError(provider, "http", code, messageFromBody(body, `HTTP ${status}`), extra);
}

/** Error reported inside an otherwise successful stream (e.g. Anthropic `event: error`). */
export function streamError(provider: string, model: string, type: string | undefined, message: string): ChatError {
  let code: ChatError["code"] = "internal";
  const t = (type ?? "").toLowerCase();
  if (t.includes("overloaded") || t.includes("unavailable")) code = "unavailable";
  else if (t.includes("rate") || t.includes("resource_exhausted") || t.includes("quota")) code = "rate_limited";
  else if (t.includes("auth") || t.includes("permission")) code = "auth";
  else if (t.includes("invalid") || t.includes("bad_request")) code = "bad_request";
  else if (t.includes("timeout")) code = "timeout";
  return chatError(provider, "stream", code, message, { model, retryable: code !== "bad_request" && code !== "auth" });
}

/** True when `error` looks like an abort (DOMException AbortError or our own abort reason). */
export function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    ((error as { name: unknown }).name === "AbortError" || (error as { name: unknown }).name === "TimeoutError")
  );
}

/** Safe description of an unknown thrown value (no stack, no request data). */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    const causeText = cause instanceof Error ? `: ${cause.message}` : "";
    return `${error.message}${causeText}`;
  }
  return String(error);
}
