/**
 * Model-credential policy (NFR-09, security review R-01).
 *
 * `ModelRef.apiKeyEnv` and `ModelRef.endpoint` are set by workspace admins,
 * but the variables they name live in the *server's* environment, next to the
 * gateway's own secrets and the platform's shared vendor keys. Without a
 * policy, an admin could point a model at their own endpoint and name any
 * variable (e.g. the JWT signing secret) as its "API key", and the server
 * would send that secret to them as a bearer token.
 *
 * The rules, applied by every component that resolves a model key
 * (`@freefall/providers`, `@freefall/voice`) and by the gateway when a model
 * configuration is saved:
 *
 * 1. `apiKeyEnv` may only name
 *    - a platform vendor key variable ({@link PLATFORM_API_KEY_ENV}),
 *    - a variable starting with {@link MODEL_KEY_ENV_PREFIX}
 *      (operator-provisioned, customer-specific keys), or
 *    - a variable listed in {@link MODEL_KEY_ENV_ALLOWLIST_VAR}
 *      (comma-separated; names starting with `FREEFALL_` are never accepted
 *      there, so gateway secrets cannot be allow-listed by mistake).
 * 2. Platform vendor keys (named explicitly or used as a provider default) are
 *    only ever sent to a trusted endpoint: the provider's default endpoint
 *    (no `endpoint` set), a well-known vendor host ({@link VENDOR_MODEL_HOSTS})
 *    or a host listed in {@link TRUSTED_MODEL_HOSTS_VAR}.
 */

/** Prefix of operator-provisioned, customer-specific model key variables. */
export const MODEL_KEY_ENV_PREFIX = "FREEFALL_MODEL_KEY_";

/** Server variable listing extra `apiKeyEnv` names an operator allows (comma-separated). */
export const MODEL_KEY_ENV_ALLOWLIST_VAR = "FREEFALL_MODEL_KEY_ENV_ALLOWLIST";

/** Server variable listing extra hosts that may receive platform vendor keys (comma-separated). */
export const TRUSTED_MODEL_HOSTS_VAR = "FREEFALL_TRUSTED_MODEL_HOSTS";

/** The platform's shared vendor key variables (chat, speech-to-text and text-to-speech providers). */
export const PLATFORM_API_KEY_ENV: readonly string[] = Object.freeze([
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_ACCESS_TOKEN",
  "GOOGLE_TTS_API_KEY",
  "MISTRAL_API_KEY",
  "OPENAI_COMPATIBLE_API_KEY",
  "DEEPGRAM_API_KEY",
  "ELEVENLABS_API_KEY",
  "RMC_SPEECH_TOKEN",
]);

/** Vendor API hosts that may receive the platform vendor keys. */
export const VENDOR_MODEL_HOSTS: readonly string[] = Object.freeze([
  "api.anthropic.com",
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "texttospeech.googleapis.com",
  "api.mistral.ai",
  "api.deepgram.com",
  "api.elevenlabs.io",
]);

/** An environment map (`process.env` by default). */
export type CredentialEnv = Readonly<Record<string, string | undefined>>;

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

function defaultEnv(): CredentialEnv {
  return typeof process !== "undefined" && process.env !== undefined ? process.env : {};
}

function listVar(env: CredentialEnv, name: string): string[] {
  return (env[name] ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

/** True for the platform's shared vendor key variables. */
export function isPlatformApiKeyEnv(name: string): boolean {
  return PLATFORM_API_KEY_ENV.includes(name);
}

/**
 * Why `name` may not be used as `ModelRef.apiKeyEnv`, or undefined when it
 * may. Platform vendor keys are allowed here; whether they may be sent to a
 * given endpoint is decided by {@link modelCredentialViolation}.
 */
export function apiKeyEnvViolation(name: string, env: CredentialEnv = defaultEnv()): string | undefined {
  if (!ENV_NAME.test(name)) return `apiKeyEnv "${name.slice(0, 64)}" is not an environment variable name`;
  if (isPlatformApiKeyEnv(name)) return undefined;
  if (name.startsWith(MODEL_KEY_ENV_PREFIX) && name.length > MODEL_KEY_ENV_PREFIX.length) return undefined;
  if (!name.startsWith("FREEFALL_") && listVar(env, MODEL_KEY_ENV_ALLOWLIST_VAR).includes(name)) return undefined;
  return `apiKeyEnv "${name}" is not permitted: use a provider key variable, a ${MODEL_KEY_ENV_PREFIX}* variable or one listed in ${MODEL_KEY_ENV_ALLOWLIST_VAR}`;
}

/** True when `name` may be used as `ModelRef.apiKeyEnv` (see {@link apiKeyEnvViolation}). */
export function isPermittedApiKeyEnv(name: string, env: CredentialEnv = defaultEnv()): boolean {
  return apiKeyEnvViolation(name, env) === undefined;
}

/**
 * True when platform vendor keys may be sent to `endpoint`: no endpoint (the
 * provider default), an https URL on a vendor host, or a host the operator
 * listed in {@link TRUSTED_MODEL_HOSTS_VAR}.
 */
export function isTrustedModelEndpoint(endpoint: string | undefined, env: CredentialEnv = defaultEnv()): boolean {
  if (endpoint === undefined || endpoint === "") return true;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (listVar(env, TRUSTED_MODEL_HOSTS_VAR).some((h) => h.toLowerCase() === host)) return true;
  const secure = url.protocol === "https:" || url.protocol === "wss:";
  return secure && VENDOR_MODEL_HOSTS.includes(host);
}

/** Fields of a `ModelRef` the credential policy looks at. */
export interface CredentialRef {
  apiKeyEnv?: string | undefined;
  endpoint?: string | undefined;
}

/**
 * Why a model reference's credential configuration is not acceptable, or
 * undefined. Used to reject model configurations when they are saved.
 */
export function modelCredentialViolation(ref: CredentialRef, env: CredentialEnv = defaultEnv()): string | undefined {
  if (ref.apiKeyEnv === undefined || ref.apiKeyEnv === "") return undefined;
  const violation = apiKeyEnvViolation(ref.apiKeyEnv, env);
  if (violation !== undefined) return violation;
  if (isPlatformApiKeyEnv(ref.apiKeyEnv) && !isTrustedModelEndpoint(ref.endpoint, env)) {
    return `platform key ${ref.apiKeyEnv} cannot be sent to a custom endpoint; use a ${MODEL_KEY_ENV_PREFIX}* variable or list the host in ${TRUSTED_MODEL_HOSTS_VAR}`;
  }
  return undefined;
}

/**
 * The environment variable names a model key may be read from, in order,
 * after applying the policy: an explicit `apiKeyEnv` (when permitted for this
 * endpoint), then — when `fallbackToDefaults` or no `apiKeyEnv` is set — the
 * provider's default variables, but only for a trusted endpoint.
 */
export function permittedKeyEnvNames(
  ref: CredentialRef,
  defaults: readonly string[],
  options: { env?: CredentialEnv; fallbackToDefaults?: boolean } = {},
): string[] {
  const env = options.env ?? defaultEnv();
  const trusted = isTrustedModelEndpoint(ref.endpoint, env);
  const names: string[] = [];
  const explicit = ref.apiKeyEnv !== undefined && ref.apiKeyEnv !== "" ? ref.apiKeyEnv : undefined;
  if (explicit !== undefined && modelCredentialViolation(ref, env) === undefined) names.push(explicit);
  if (explicit === undefined || options.fallbackToDefaults === true) {
    if (trusted) for (const name of defaults) if (!names.includes(name)) names.push(name);
  }
  return names;
}
