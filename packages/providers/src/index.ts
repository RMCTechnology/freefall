/**
 * @freefall/providers
 *
 * Provider-neutral model layer (FR-18, NFR-08): streaming chat with tool
 * calling over plain `fetch` + SSE for Anthropic, OpenAI (Chat Completions and
 * Responses), Google Gemini and any OpenAI-compatible endpoint (EU-hosted or
 * on-prem open-weight models); deterministic mocks; a registry implementing
 * the `ProviderRegistry` port; a router with residency enforcement, fallback,
 * health tracking and retries; and cost accounting hooks.
 *
 * Typical use (agent-core):
 *
 * ```ts
 * const registry = new ModelRegistry();
 * const router = new ModelRouter({ registry, costs: new CostMeter({ prices: priceTableFromEnv() }) });
 * const planner = router.planner(workspace, { sessionId });
 * for await (const event of planner.stream({ system, messages, tools, signal })) { ... }
 * ```
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/providers" as const;

export * from "./types.ts";
export * from "./errors.ts";
export { SseParser, parseSseText, type SseEvent } from "./sse.ts";
export {
  HttpChatAdapter,
  requireApiKey,
  type DecoderOutput,
  type FetchLike,
  type HttpAdapterOptions,
  type HttpRequestSpec,
  type StreamDecoder,
} from "./http-stream.ts";
export { ToolCallAssembler, parseToolArguments, toBase64, abortableSleep } from "./util.ts";
export * from "./adapters/anthropic.ts";
export * from "./adapters/openai.ts";
export * from "./adapters/openai-compatible.ts";
export * from "./adapters/gemini.ts";
export * from "./mock.ts";
export * from "./bridge.ts";
export * from "./health.ts";
export * from "./residency.ts";
export * from "./cost.ts";
export * from "./registry.ts";
export * from "./router.ts";
export * from "./catalog.ts";
