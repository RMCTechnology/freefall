/**
 * Planner selection for benchmark runs.
 *
 * `mock` plays each task's scripted reference solution (deterministic, no
 * network, CI default). The other ids build a real planner through the
 * provider registry, with keys taken from the environment only:
 *
 * | id                  | key variable                   | default model       |
 * | ------------------- | ------------------------------ | ------------------- |
 * | `anthropic`         | `ANTHROPIC_API_KEY`            | `claude-sonnet-5-5` |
 * | `openai`            | `OPENAI_API_KEY`               | `gpt-4.1`           |
 * | `gemini`            | `GEMINI_API_KEY`/`GOOGLE_API_KEY` | `gemini-2.5-flash` |
 * | `openai-compatible` | `OPENAI_COMPATIBLE_API_KEY` (optional) | `FREEFALL_EVAL_MODEL` |
 *
 * `FREEFALL_EVAL_MODEL` overrides the model for any real provider;
 * `OPENAI_COMPATIBLE_BASE_URL` sets the endpoint of `openai-compatible`.
 *
 * Two more variables tune how much an Anthropic model thinks before it acts,
 * which is most of the wait before the first action:
 * `FREEFALL_EVAL_EFFORT` (`low`, `medium`, `high`, `xhigh` or `max`; unset
 * leaves the model's own default) and `FREEFALL_EVAL_THINKING=between_tools`
 * (no thinking ahead of the answer; Claude Sonnet 5.5 only).
 */
import { ANTHROPIC_EFFORTS, anthropicAcceptsBetweenTools, anthropicAcceptsEffort, ModelRegistry, type AnthropicEffort, type ChatProvider } from "@freefall/providers";
import type { ModelRef } from "@freefall/protocol";

/** Planner ids accepted by the CLI. */
export const PROVIDER_IDS = ["mock", "anthropic", "openai", "gemini", "openai-compatible"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

const DEFAULT_MODELS: Record<Exclude<ProviderId, "mock">, string | undefined> = {
  anthropic: "claude-sonnet-5-5",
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

/** Effort and thinking settings for Anthropic models, from the environment. */
export interface PlannerTuning {
  effort?: AnthropicEffort;
  thinking?: "between_tools";
}

/** The effort a run uses when `FREEFALL_EVAL_EFFORT` is unset: the gateway's own default (`FREEFALL_ANTHROPIC_EFFORT`). */
export const DEFAULT_EVAL_EFFORT: AnthropicEffort = "medium";

/**
 * Read `FREEFALL_EVAL_EFFORT` and `FREEFALL_EVAL_THINKING` for a provider.
 * With no effort set, an Anthropic model that takes one runs at
 * {@link DEFAULT_EVAL_EFFORT}, as it does behind the gateway.
 * Throws {@link ProviderSetupError} for a value the model would not honour,
 * so a run never reports a setting that was silently left out.
 */
export function plannerTuningFor(id: Exclude<ProviderId, "mock">, env: NodeJS.ProcessEnv = process.env): PlannerTuning {
  const effort = env["FREEFALL_EVAL_EFFORT"] ?? "";
  const thinking = env["FREEFALL_EVAL_THINKING"] ?? "";
  if (id !== "anthropic") {
    if (effort === "" && thinking === "") return {};
    throw new ProviderSetupError(`FREEFALL_EVAL_EFFORT and FREEFALL_EVAL_THINKING only apply to "anthropic", not "${id}"`);
  }
  const model = modelRefFor(id, env).model;
  const tuning: PlannerTuning = {};
  if (effort === "") {
    if (anthropicAcceptsEffort(model)) tuning.effort = DEFAULT_EVAL_EFFORT;
  } else {
    if (!(ANTHROPIC_EFFORTS as readonly string[]).includes(effort)) throw new ProviderSetupError(`FREEFALL_EVAL_EFFORT must be one of ${ANTHROPIC_EFFORTS.join(", ")}, not "${effort}"`);
    if (!anthropicAcceptsEffort(model)) throw new ProviderSetupError(`${model} does not take an effort setting: unset FREEFALL_EVAL_EFFORT`);
    tuning.effort = effort as AnthropicEffort;
  }
  if (thinking !== "") {
    if (thinking !== "between_tools") throw new ProviderSetupError(`FREEFALL_EVAL_THINKING must be between_tools, not "${thinking}"`);
    if (!anthropicAcceptsBetweenTools(model)) throw new ProviderSetupError(`${model} does not take FREEFALL_EVAL_THINKING=between_tools (Claude Sonnet 5.5 only): unset it`);
    if (tuning.effort === "xhigh" || tuning.effort === "max") throw new ProviderSetupError(`FREEFALL_EVAL_THINKING=between_tools needs FREEFALL_EVAL_EFFORT high or below, not "${tuning.effort}"`);
    tuning.thinking = "between_tools";
  }
  return tuning;
}

/**
 * What a run's planner was, for the console and the report: the provider id
 * for `mock`, else the model with any effort and thinking settings, e.g.
 * `anthropic claude-sonnet-5-5 (effort low, thinking between_tools)`.
 */
export function plannerLabel(id: ProviderId, env: NodeJS.ProcessEnv = process.env): string {
  if (id === "mock") return id;
  const tuning = plannerTuningFor(id, env);
  const settings = [...(tuning.effort !== undefined ? [`effort ${tuning.effort}`] : []), ...(tuning.thinking !== undefined ? [`thinking ${tuning.thinking}`] : [])];
  return `${id} ${modelRefFor(id, env).model}${settings.length > 0 ? ` (${settings.join(", ")})` : ""}`;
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
  const registry = new ModelRegistry({ env, anthropic: plannerTuningFor(id, env) });
  if (!registry.isConfigured(ref.provider)) {
    const vars = id === "gemini" ? "GEMINI_API_KEY or GOOGLE_API_KEY" : id === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
    throw new ProviderSetupError(`no API key for "${id}": set ${vars}`);
  }
  return registry.chat(ref);
}
