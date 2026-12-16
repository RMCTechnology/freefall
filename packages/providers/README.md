# @freefall/providers

Provider-neutral model layer (BRD FR-18, NFR-08). Every model call in Freefall goes through this package. No other package imports a vendor SDK.

## What it contains

| Module | Purpose |
| --- | --- |
| `types.ts` | `ChatProvider`, `ChatRequest`, `ChatStreamEvent` (`text.delta`, `tool_call.start/delta/end`, `usage`, `done`, `error`), `StreamMetrics` (TTFT), `collectStream()` |
| `http-stream.ts` | Shared fetch + SSE engine: timeouts (connect, first token, idle, total), instant cancellation, TTFT |
| `adapters/anthropic.ts` | Anthropic Messages API (tool use, images, prompt caching, forced-tool JSON output) |
| `adapters/openai.ts` | OpenAI Chat Completions and Responses API |
| `adapters/gemini.ts` | Gemini `streamGenerateContent` (Gemini API key or Vertex AI regional bearer token) |
| `adapters/openai-compatible.ts` | Any OpenAI-compatible server (vLLM, SGLang, Mistral, Qwen/GLM endpoints) with a configurable base URL |
| `mock.ts` | `MockProvider` (scripted streams, latency), `MockSttProvider`, `MockTtsProvider` |
| `registry.ts` | `ModelRegistry`: builds providers from `ModelRef`s; implements the `ProviderRegistry` port |
| `router.ts` | `ModelRouter`: per-workspace resolution, residency filter, fallback chain, retries, health, metering |
| `residency.ts` | Data-residency rules (`ResidencyPolicy`, `checkResidency`) |
| `health.ts` | Per-endpoint circuit breaker |
| `cost.ts` | Price table, `CostMeter` cost hooks |
| `catalog.ts` | Provider catalogue for `GET /v1/providers` |

## Usage

```ts
import { CostMeter, ModelRegistry, ModelRouter, priceTableFromEnv } from "@freefall/providers";

const registry = new ModelRegistry();                 // keys from process.env
const costs = new CostMeter({ prices: priceTableFromEnv() });
const router = new ModelRouter({ registry, costs, fallbacks: { planner: [/* ModelRef */] } });

const planner = router.planner(workspace, { sessionId });   // throws ResidencyViolationError if nothing is allowed
const controller = new AbortController();                   // abort on barge-in
for await (const event of planner.stream({ system, messages, tools, signal: controller.signal })) {
  if (event.type === "tool_call.end") dispatch(event.call);  // act before the turn ends
}
```

Use `router.llm(workspace, kind)` or `registry.llm(ref)` when you only need the protocol `LlmProvider` port.

## Router rules

- **Candidates:** the workspace's model for the component comes first (`injection` defaults to `guard`, `vision` to `planner`), followed by the deployment `fallbacks`. Duplicates are removed.
- **Residency:** any candidate that breaks the workspace's residency requirement is dropped. By default, UK and EU workspaces on the Business or Enterprise plan require residency. Global vendor endpoints (`api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`) never qualify. Every other endpoint must declare an allowed `region` (UK workspaces accept `uk` or `eu`; EU workspaces accept `eu`), or be `on_prem`, `on_device` or `mock`. If no candidate is left, `ResidencyViolationError` is thrown. The gateway should run `validateModelConfig()` before saving a workspace.
- **Retries:** connection errors (no response) are retried on the same endpoint with exponential backoff and equal jitter. The defaults are 2 retries, 100 ms base delay and a 1 s cap.
- **Fallback:** rate limits, 5xx, timeouts, auth or config failures and broken streams move to the next candidate. Bad requests do not.
- **No re-send:** once any text or tool-call event has been forwarded, a failure is reported as it is. The request is never re-sent.
- **Health:** after 3 consecutive provider failures an endpoint's circuit opens for 30 s and the endpoint moves to the end of the chain. It then gets one half-open trial.
- **Timeouts:** each component has its own defaults (`DEFAULT_KIND_TIMEOUTS`); the guard's are tight so it can fall back fast. Request-level `timeouts` override them.

## Environment variables

Secrets are only ever read from the environment, or injected through `ModelRegistry({ apiKeys })`, which is keyed by variable name. They are never logged. The model-credential policy in `@freefall/protocol` (`credentials.ts`, security review R-01) decides which variables a workspace's `ModelRef` may name and which endpoints may receive the platform keys.

| Variable | Used by |
| --- | --- |
| `ANTHROPIC_API_KEY` | `anthropic` |
| `OPENAI_API_KEY` | `openai`, `openai-responses` |
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | `google`; for Vertex AI endpoints, put an OAuth access token in the variable named by `apiKeyEnv` |
| `MISTRAL_API_KEY` | `mistral` |
| `OPENAI_COMPATIBLE_API_KEY` | `openai-compatible` / `vllm` (optional; on-prem servers often run without a key) |
| `FREEFALL_MODEL_KEY_*` (or a name in `FREEFALL_MODEL_KEY_ENV_ALLOWLIST`) | per-workspace key override via `ModelRef.apiKeyEnv` (e.g. `FREEFALL_MODEL_KEY_ACME_EU`). Any other name, including every gateway secret, is refused. |
| `FREEFALL_TRUSTED_MODEL_HOSTS` | comma-separated hosts (besides the vendors' own API hosts) that may receive the platform vendor keys above when a `ModelRef.endpoint` is set |
| `FREEFALL_PRICE_TABLE` | JSON price table for `priceTableFromEnv()`, e.g. `{"anthropic/<model>":{"inputPerMTok":0.8,"outputPerMTok":4,"currency":"GBP"},"openai-compatible/*":{"inputPerMTok":0.2,"outputPerMTok":0.6}}` |

## Provider ids

`anthropic`, `openai`, `openai-responses`, `google`, `mistral`, `openai-compatible`, `vllm` (alias) and `mock`. To add others, use `registry.registerChat(id, factory)`, `registerStt` or `registerTts`. Only `mock` exists for STT and TTS; real speech adapters (for example RMC's speech pipeline) are registered by the voice service.

## Privacy

Images (JPEG frames for the vision fallback) are base64-encoded in memory only for the request body. Nothing is persisted. Cost records hold token counts only, never content.
