/**
 * Provider catalogue for the admin model picker (`GET /v1/providers`, FR-18).
 *
 * The model lists are product configuration: deployments override them with
 * `providerCatalog(registry, entries)` as vendors ship new models.
 */
import type { ProviderInfo } from "@freefall/protocol";

/** A catalogue entry before the runtime `configured` flag is filled in. */
export type CatalogEntry = Omit<ProviderInfo, "configured">;

/** Default catalogue. Open-weight / on-prem entries list no fixed models: admins type the served model id. */
export const DEFAULT_PROVIDER_CATALOG: readonly CatalogEntry[] = [
  {
    id: "anthropic",
    displayName: "Anthropic (Messages API)",
    kinds: ["planner", "guard", "injection", "vision"],
    hosting: ["cloud"],
    regions: ["us"],
    models: [
      { id: "claude-sonnet-5-5", kinds: ["planner", "vision"], displayName: "Claude Sonnet 5.5" },
      { id: "claude-opus-5-5", kinds: ["planner", "vision"], displayName: "Claude Opus 5.5" },
      { id: "claude-haiku-5-5", kinds: ["planner", "guard", "injection", "vision"], displayName: "Claude Haiku 5.5" },
      { id: "claude-sonnet-4-5", kinds: ["planner", "vision"], displayName: "Claude Sonnet 4.5" },
      { id: "claude-haiku-4-5", kinds: ["planner", "guard", "injection", "vision"], displayName: "Claude Haiku 4.5" },
    ],
    requiresEndpoint: false,
  },
  {
    id: "openai",
    displayName: "OpenAI (Chat Completions)",
    kinds: ["planner", "guard", "injection", "vision"],
    hosting: ["cloud"],
    regions: ["us"],
    models: [
      { id: "gpt-4.1", kinds: ["planner", "vision"], displayName: "GPT-4.1" },
      { id: "gpt-4.1-mini", kinds: ["planner", "guard", "injection", "vision"], displayName: "GPT-4.1 mini" },
    ],
    requiresEndpoint: false,
  },
  {
    id: "openai-responses",
    displayName: "OpenAI (Responses API)",
    kinds: ["planner", "guard", "injection", "vision"],
    hosting: ["cloud"],
    regions: ["us"],
    models: [{ id: "gpt-4.1", kinds: ["planner", "vision"], displayName: "GPT-4.1" }],
    requiresEndpoint: false,
  },
  {
    id: "google",
    displayName: "Google Gemini (Gemini API or Vertex AI regional endpoint)",
    kinds: ["planner", "guard", "injection", "vision"],
    hosting: ["cloud", "eu_hosted"],
    regions: ["us", "eu"],
    models: [
      { id: "gemini-2.5-flash", kinds: ["planner", "guard", "injection", "vision"], displayName: "Gemini 2.5 Flash" },
      { id: "gemini-2.5-pro", kinds: ["planner", "vision"], displayName: "Gemini 2.5 Pro" },
    ],
    requiresEndpoint: false,
  },
  {
    id: "mistral",
    displayName: "Mistral (EU-hosted)",
    kinds: ["planner", "guard", "injection", "vision"],
    hosting: ["eu_hosted"],
    regions: ["eu"],
    models: [
      { id: "mistral-large-latest", kinds: ["planner"], displayName: "Mistral Large" },
      { id: "mistral-small-latest", kinds: ["planner", "guard", "injection", "vision"], displayName: "Mistral Small" },
    ],
    requiresEndpoint: false,
  },
  {
    id: "openai-compatible",
    displayName: "OpenAI-compatible endpoint (vLLM, Qwen, GLM, Mistral open-weight; EU-hosted or on-prem)",
    kinds: ["planner", "guard", "injection", "vision"],
    hosting: ["eu_hosted", "on_prem"],
    regions: ["uk", "eu", "tr", "us"],
    models: [],
    requiresEndpoint: true,
  },
];

/** Fill in `configured` for each entry using the registry's credential check. */
export function providerCatalog(
  registry: { isConfigured(providerId: string): boolean },
  entries: readonly CatalogEntry[] = DEFAULT_PROVIDER_CATALOG,
): ProviderInfo[] {
  return entries.map((entry) => ({
    ...entry,
    kinds: [...entry.kinds],
    hosting: [...entry.hosting],
    regions: [...entry.regions],
    models: entry.models.map((m) => ({ ...m, kinds: [...m.kinds] })),
    configured: registry.isConfigured(entry.id),
  }));
}
