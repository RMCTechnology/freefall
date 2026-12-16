/**
 * Provider error normalisation for speech adapters. Every failure surfaces as
 * a {@link ProviderError} (the shared port type) wrapped in
 * {@link VoiceProviderError} when thrown.
 */
import type { ProviderError } from "@freefall/protocol";
import { isAbortError } from "./util/abort.ts";

/** Error carrying a normalised {@link ProviderError}. */
export class VoiceProviderError extends Error {
  override readonly name = "VoiceProviderError";
  readonly error: ProviderError;

  constructor(error: ProviderError) {
    super(`${error.provider}: ${error.code}: ${error.message}`);
    this.error = error;
  }
}

/** Build a {@link ProviderError}. */
export function providerError(provider: string, code: ProviderError["code"], message: string, retryable?: boolean): ProviderError {
  return {
    provider,
    code,
    message,
    retryable: retryable ?? (code === "rate_limited" || code === "unavailable" || code === "timeout"),
  };
}

/** Map an HTTP status to a provider error code. */
export function errorCodeForStatus(status: number): ProviderError["code"] {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limited";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "unavailable";
  if (status >= 400) return "bad_request";
  return "internal";
}

/** Normalise any thrown value into a {@link ProviderError}. */
export function toProviderError(provider: string, error: unknown): ProviderError {
  if (error instanceof VoiceProviderError) return error.error;
  if (isAbortError(error)) return providerError(provider, "cancelled", "request aborted", false);
  const message = error instanceof Error ? error.message : String(error);
  return providerError(provider, "unavailable", message);
}

/** Credential configuration shared by adapters. Keys only ever come from config or the environment. */
export interface AdapterAuth {
  /** Explicit key (e.g. injected by the provider registry). */
  apiKey?: string;
  /** Environment variable holding the key (e.g. `ModelRef.apiKeyEnv`). */
  apiKeyEnv?: string;
  /** Environment to read from. Default `process.env`. */
  env?: Record<string, string | undefined>;
}

/**
 * Resolve an API key: explicit key, then `apiKeyEnv`, then the provider's
 * default variables in order. Returns undefined when none is set.
 */
export function resolveApiKey(auth: AdapterAuth, defaults: readonly string[]): string | undefined {
  if (auth.apiKey) return auth.apiKey;
  const env = auth.env ?? process.env;
  const names = auth.apiKeyEnv ? [auth.apiKeyEnv, ...defaults] : defaults;
  for (const name of names) {
    const value = env[name];
    if (value) return value;
  }
  return undefined;
}

/** Like {@link resolveApiKey} but throws an `auth` {@link VoiceProviderError} when missing. */
export function requireApiKey(provider: string, auth: AdapterAuth, defaults: readonly string[]): string {
  const key = resolveApiKey(auth, defaults);
  if (!key) {
    const names = auth.apiKeyEnv ? [auth.apiKeyEnv, ...defaults] : defaults;
    throw new VoiceProviderError(providerError(provider, "auth", `missing API key (set ${names.join(" or ")})`, false));
  }
  return key;
}
