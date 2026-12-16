/**
 * Generic OpenAI-compatible Chat Completions adapter for EU-hosted and
 * on-prem open-weight models (vLLM, SGLang, TGI, Ollama, Mistral La Plateforme,
 * Qwen and GLM endpoints, LLM gateways). The base URL is mandatory; the API key
 * is optional because on-prem servers often run inside a private network.
 */
import { ProviderConfigError } from "../errors.ts";
import { OpenAIProvider, type OpenAIOptions } from "./openai.ts";

/** Options for an OpenAI-compatible endpoint. */
export interface OpenAICompatibleOptions extends Omit<OpenAIOptions, "api"> {
  /** Base URL including the API version prefix, e.g. `https://llm.eu.example.com/v1`. */
  baseUrl: string;
}

/** Mistral's hosted API (EU, OpenAI-compatible chat completions). */
export const MISTRAL_DEFAULT_BASE_URL = "https://api.mistral.ai/v1";

/** Streaming adapter for any OpenAI-compatible `/chat/completions` server. */
export class OpenAICompatibleProvider extends OpenAIProvider {
  constructor(options: OpenAICompatibleOptions) {
    const providerId = options.providerId ?? "openai-compatible";
    if (!options.baseUrl) throw new ProviderConfigError(`provider "${providerId}" requires an endpoint (base URL)`, providerId);
    let parsed: URL;
    try {
      parsed = new URL(options.baseUrl);
    } catch {
      throw new ProviderConfigError(`provider "${providerId}" has an invalid endpoint URL`, providerId);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new ProviderConfigError(`provider "${providerId}" endpoint must be http(s)`, providerId);
    }
    super({
      maxTokensField: "max_tokens",
      requireKey: false,
      ...options,
      api: "chat",
      providerId,
    });
  }
}
