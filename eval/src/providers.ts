/**
 * Planner selection for benchmark runs.
 *
 * `mock` plays each task's scripted reference solution (deterministic, no
 * network, CI default). The other ids build a real planner through the
 * provider registry, with keys taken from the environment only:
 *
 * | id                  | key variable                   | default model       |
 * | ------------------- | ------------------------------ | ------------------- |
 * | `anthropic`         | `ANTHROPIC_API_KEY`            | `claude-sonnet-4-5` |
 * | `openai`            | `OPENAI_API_KEY`               | `gpt-4.1`           |
 * | `gemini`            | `GEMINI_API_KEY`/`GOOGLE_API_KEY` | `gemini-2.5-flash` |
 * | `openai-compatible` | `OPENAI_COMPATIBLE_API_KEY` (optional) | `FREEFALL_EVAL_MODEL` |
 *
 * `FREEFALL_EVAL_MODEL` overrides the model for any real provider;
 * `OPENAI_COMPATIBLE_BASE_URL` sets the endpoint of `openai-compatible`.
 */
import { ModelRegistry, type ChatProvider } from "@freefall/providers";
import type { ModelRef } from "@freefall/protocol";

/** Planner ids accepted by the CLI. */
export const PROVIDER_IDS = ["mock", "anthropic", "openai", "gemini", "openai-compatible"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

const DEFAULT_MODELS: Record<Exclude<ProviderId, "mock">, string | undefined> = {
  anthropic: "claude-sonnet-4-5",
  openai: "gpt-4.1",
  gemini: "gemini-2.5-flash",
  "openai-compatible": undefined,
};

const REGISTRY_IDS: Record<Exclude<ProviderId, "mock">, string> = {
  anthropic: "anthropic",
  openai: "openai",
  gemini: "google",
  "openai-compatible": "openai-compatible",
};

/** Thrown when a real provider is requested but not configured. */
export class ProviderSetupError extends Error {
  override readonly name = "ProviderSetupError";
}

/** True if `value` is a known provider id. */
export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

/** The model reference a real provider id resolves to, from the environment. */
export function modelRefFor(id: Exclude<ProviderId, "mock">, env: NodeJS.ProcessEnv = process.env): ModelRef {
  const model = env["FREEFALL_EVAL_MODEL"] ?? DEFAULT_MODELS[id];
  if (model === undefined || model === "") throw new ProviderSetupError(`set FREEFALL_EVAL_MODEL to the model to benchmark with "${id}"`);
  const ref: ModelRef = { provider: REGISTRY_IDS[id], model, hosting: "cloud" };
  if (id === "openai-compatible") {
    const endpoint = env["OPENAI_COMPATIBLE_BASE_URL"];
    if (endpoint === undefined || endpoint === "") throw new ProviderSetupError('set OPENAI_COMPATIBLE_BASE_URL to benchmark "openai-compatible"');
    ref.endpoint = endpoint;
  }
  return ref;
}

/** Whether a real provider has what it needs in the environment. */
export function isProviderConfigured(id: ProviderId, env: NodeJS.ProcessEnv = process.env): boolean {
  if (id === "mock") return true;
  try {
    modelRefFor(id, env);
  } catch {
    return false;
  }
  return new ModelRegistry({ env }).isConfigured(REGISTRY_IDS[id]);
}

/**
 * Build the chat provider for a real provider id. Throws
 * {@link ProviderSetupError} with an actionable message when the key or
 * model is missing. Keys are read from the environment, never from files.
 */
export function createRealPlanner(id: Exclude<ProviderId, "mock">, env: NodeJS.ProcessEnv = process.env): ChatProvider {
  const ref = modelRefFor(id, env);
  const registry = new ModelRegistry({ env });
  if (!registry.isConfigured(ref.provider)) {
    const vars = id === "gemini" ? "GEMINI_API_KEY or GOOGLE_API_KEY" : id === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
    throw new ProviderSetupError(`no API key for "${id}": set ${vars}`);
  }
  return registry.chat(ref);
}
