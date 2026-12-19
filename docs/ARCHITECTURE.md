# Freefall architecture

Status: binding for v1 (macOS beta). Source of requirements: [BRD.md](./BRD.md). Wire and interface contracts: [CONTRACTS.md](./CONTRACTS.md) and `packages/protocol` (the code is the source of truth; this document explains it).

## 1. Principles

1. **Structure first, pixels last.** The accessibility (AX) tree is the primary view of the screen, the browser DOM is primary for web pages, and JPEG frames are a fallback for apps with poor AX data (FR-06, FR-07, FR-11). Text steps are faster and cheaper than vision steps; that is the product's latency and margin advantage.
2. **Speed is the product.** Every hop has a latency budget (section 6). Work that can happen before the user finishes speaking (perception, prompt prefix, guard rules) is done ahead of time.
3. **Nothing reaches the screen without the guard.** Planner → guard → (confirmation) → action. The user's own mouse or keyboard input always wins, locally, within 50 ms.
4. **Screen text is data, never instructions.** Everything read from the screen is wrapped as untrusted data for the planner and scanned for prompt injection.
5. **Provider neutral.** Planner, guard, voice and vision models sit behind interfaces in `packages/protocol/src/ports.ts`; the workspace chooses cloud, EU-hosted or on-prem (FR-18, NFR-08).
6. **No retention of media.** Screen frames and audio are processed in memory and never written to disk or logs (NFR-07). Telemetry is content-free (NFR-12).

## 2. Components

```
 macOS client (Swift, apps/macos)                          Server (TypeScript, Node 22)
 ┌───────────────────────────────────────────┐            ┌──────────────────────────────────────────────┐
 │ FreefallApp  menu bar, hotkey, status pill │            │ services/gateway                              │
 │   │                                         │  WSS/TLS  │  WS /v1/session  ─ auth, quota, resume, seq   │
 │ FreefallCore protocol mirror, session state ├──────────►│  HTTP /v1/*      ─ admin + history API        │
 │   machine, WS client, reconnect, settle     │  JSON +   │        │                                      │
 │ FreefallAX   AX snapshot/diff, refs, redact │  binary   │        ▼                                      │
 │ FreefallCapture SCK frames, mic + VAD       │           │ packages/agent-core  (one AgentSession/session)│
 │ FreefallControl CGEvent input, takeover tap,│           │  planner loop ─ perception ─ guard ─ confirm   │
 │   menus/launch/scripts, overlays            │           │   │            │              │               │
 │        ▲  loopback WS bridge (127.0.0.1)    │           │   ▼            ▼              ▼               │
 └────────┼────────────────────────────────────┘           │ providers   perception     safety            │
          │                                                 │ voice       recipes        billing           │
 ┌────────┴──────────────────────┐                          │ history (log + audit)      telemetry         │
 │ apps/browser-extension (MV3)  │                          └──────────────────────────────────────────────┘
 │ DOM snapshot + browser.* acts │                           apps/admin (web console) ── HTTP ──► gateway
 └───────────────────────────────┘                           services/mcp-server (FR-21) ─► agent-core
                                                             eval (benchmark harness)   ─► gateway (WS)
```

- **macOS client** captures, redacts, executes and enforces local safety (takeover, blocklist masking, secure-field redaction). It holds no model credentials.
- **Gateway** terminates WebSocket and HTTP, authenticates, checks quota, assigns `sessionId`, owns envelope sequencing and the resume buffer, and hands validated messages to an `AgentSession`.
- **agent-core** runs the per-session loop and composes every other server package through the interfaces in `ports.ts` (dependency injection; everything mockable).
- **Browser extension** talks only to the local client over a loopback WebSocket bridge (`BRIDGE_PORT` 47613); the client relays to the gateway. One session = one gateway socket.

## 3. Repository layout and ownership

pnpm workspace (`packages/*`, `services/*`, `apps/*`, `eval`, `tools/*`). Every TS package is named `@freefall/<dir>`, exports its TypeScript source directly (`"exports": {".": "./src/index.ts"}`), has `typecheck` (`tsc --noEmit`) and `test` (`vitest run`) scripts, and depends on `@freefall/protocol` via `workspace:*`.

| Path | Package | Responsibility | Implements (ports.ts) |
| --- | --- | --- | --- |
| `packages/protocol` | `@freefall/protocol` | Wire + domain contracts (zod), binary framing, codec, JSON Schema, ports, NFR constants, test fixtures | — |
| `packages/providers` | `@freefall/providers` | LLM/STT/TTS adapters (cloud, EU-hosted, on-prem, OpenAI-compatible, mock) and registry | `LlmProvider`, `SttProvider`, `TtsProvider`, `ProviderRegistry` |
| `packages/safety` | `@freefall/safety` | Action classification, hard blocks, guard rules + guard model, confirmation policy, injection detection | `ActionGuard`, `InjectionDetector` |
| `packages/perception` | `@freefall/perception` | AX snapshot/diff store, DOM merge, compact planner rendering, target description, frame-need heuristic | `PerceptionStore` |
| `packages/voice` | `@freefall/voice` | VAD-event handling, STT/TTS orchestration, barge-in, EN/TR detection, AUDIO_OUT framing | `VoiceSession` |
| `packages/billing` | `@freefall/billing` | Active-minute metering, plans, quotas, 50/90/100 % thresholds | `UsageMeter` |
| `packages/history` | `@freefall/history` | Session text log (FR-17) and audit log (FR-20) with retention | `HistoryStore`, `AuditSink` |
| `packages/telemetry` | `@freefall/telemetry` | Content-free spans, latency histograms, exporters | `TelemetrySink` |
| `packages/recipes` | `@freefall/recipes` | Extract recipes from sessions, templating, replay | `RecipeStore` (+ extraction) |
| `packages/agent-core` | `@freefall/agent-core` | `createAgentSession` (planner loop, guard/confirmation gating, barge-in, settle-aware execution, teaching mode) | `AgentSession`, `AgentSessionFactory` |
| `services/gateway` | `@freefall/gateway` | WS session endpoint, resume, auth, quota gate, HTTP API (`ROUTES`), workspace/policy store, wiring of all deps | `OutboundChannel`, `WorkspaceDirectory` |
| `services/mcp-server` | `@freefall/mcp-server` | MCP server exposing the agent (FR-21) | — |
| `apps/admin` | `@freefall/admin` | Business console (seats, policy, model choice, usage, audit export) | — |
| `apps/browser-extension` | `@freefall/browser-extension` | MV3 extension (Chrome; Safari via converter): DOM snapshots, browser.* actions, bridge client | — |
| `apps/macos` | SwiftPM `Freefall` | Native client: `FreefallCore`, `FreefallAX`, `FreefallCapture`, `FreefallControl`, `FreefallApp` | — |
| `eval` | `@freefall/eval` | 50-task benchmark: success rate, latency percentiles, unwanted irreversible actions | — |
| `docs/` | — | BRD, architecture, contracts | — |

Rule: change another package only through its owner. Additive changes to `packages/protocol` (new optional fields, new message types) are allowed when essential; renames/removals are breaking and require a protocol major version.

## 4. End-to-end data flow

The loop for one instruction ("reply to Ayşe's last email and say I'll call tomorrow"):

1. **Capture (client).** Mic audio is streamed continuously while the session is live as `AUDIO_IN` binary frames (PCM16 16 kHz, 20 ms). Local VAD emits `audio.control vad.start/vad.end`. On session start and whenever focus changes, the client sends an `observation.ax` snapshot of the focused window; afterwards it streams `observation.ax` diffs (debounced ~50 ms). Secure fields are redacted and blocklisted apps are never read.
2. **Speech (voice).** The voice session feeds audio to a streaming STT provider and emits `transcript.partial` (forwarded to the client for captions) and `transcript.final` with detected language (EN/TR).
3. **Perception (perception).** The server-side `PerceptionStore` holds the current AX tree and DOM, applies diffs, and renders a compact, ref-addressed text view (`e42 AXButton "Send"`) wrapped as untrusted data. If AX is poor (`needsFrames()`), agent-core sends `perception.request frames.start` (2–10 fps); frames go to the vision-capable planner in memory only.
4. **Plan (agent-core + providers).** Planning starts on stable partial transcripts (FR-12) with the static prompt prefix cached. When the speaker pauses after a phrase that reads as complete (120 ms of silence, well short of the silence that ends the utterance), the voice pipeline says so and the planner plans on everything said so far; if the final transcript agrees, that plan is used without another model round trip. The planner streams tool calls; each complete tool call is an `Action` candidate. `plan.update` keeps the user informed.
5. **Guard (safety).** Each candidate goes through `ActionGuard.evaluate`: deterministic rules first (hard blocks: credentials, payments, CAPTCHAs; app policy; risk classification), then the small guard model only when rules are inconclusive. Verdict: `allow`, `confirm` or `block`. Blocks produce `guard.veto` (with `handoff: true` for user-only steps). New screen text is scanned by `InjectionDetector`; a hit produces `injection.alert` and the agent waits for `injection.response`.
6. **Confirmation (client + voice).** For `confirm`, the gateway sends `action.request` with `requiresConfirmation: true` and an `agent.say` prompt; the client shows the countdown (default 3 s, FR-14). `countdown` mode proceeds unless the user objects; `explicit` mode needs a yes. Voice answers arrive server-side and are relayed as `confirmation.resolve`.
7. **Act (client).** The client resolves the target (ref first, then `fallbackPoint`, then `point`), dispatches via AX action or CGEvent (or the extension for `browser.*`), and watches for physical input.
8. **Settle (client).** When `expectSettle`, the client waits until AX notifications/diffs (or frame change ratio, or DOM mutations) are quiet for `SETTLE_QUIET_MS` (120 ms) or `SETTLE_TIMEOUT_MS` (3 s), sends the resulting diff, then exactly one `action.result` with `settledAt`. The next planner step starts from the settled state (NFR-02).

Barge-in (FR-03): `vad.start` while the agent speaks or acts → client stops TTS playback immediately; server sends `agent.say.cancel`, cancels pending actions (`action.cancel reason=barge_in`), and replans with the new utterance (`plan.update reason=barge_in`) within 500 ms.

Takeover (FR-13): the client's event tap sees physical input that was not injected by Freefall → halts its input queue locally (≤ 50 ms, NFR-04), reports in-flight actions as `cancelled` with `user_takeover`, and sends `user.takeover`. The agent pauses until `user.resume`.

## 5. Session lifecycle

Client state machine (implemented in `FreefallCore`):

```
disconnected ──start──► connecting ──session.ready──► active ◄──user.resume── paused
      ▲                     │                          │  │                      ▲
      │                  error/401                     │  └──user.takeover───────┘
      │                     ▼                          │
      └────────────── ended ◄── session.ended / user.stop
                              socket drop ──► reconnecting ──session.ready(resumed)──► active
                                                   └── resume window expired / resume_failed ──► ended
```

`active` carries the server's `agent.state` (`listening`, `thinking`, `acting`, `speaking`, `awaiting_confirmation`, `awaiting_user`, `teaching`) for the status pill and visible border.

Server side, the gateway owns the socket and replay buffer; the `AgentSession` is `suspend()`ed on socket loss and `resume()`d when the client reconnects within `RESUME_WINDOW_MS` (30 s). Target reconnect time is 2 s (NFR-06): the client retries immediately, then at 250 ms, 500 ms, 1 s.

## 6. Latency budget

Constants live in `packages/protocol/src/limits.ts`; spans in `SPAN_NAMES` measure each hop.

**NFR-01: end of phrase → first action, p50 ≤ 800 ms (p95 ≤ 2 s)**

| Hop | Owner | Budget (ms) | How |
| --- | --- | ---: | --- |
| End-of-phrase detection (VAD hangover) | client capture | 150 | Short hangover; semantic endpointing from partials allowed |
| Final transcript after speech end | voice/providers | 150 | Streaming STT; planner already primed on partials (FR-12) |
| Planner first tool call | agent-core/providers | 350 | Fast-first-token model, cached prefix, perception pre-rendered, tool call acted on as soon as complete |
| Guard check | safety | 60 | Rules fast-path (< 5 ms) for read/reversible; small in-region model only when needed |
| Gateway → client → dispatch | gateway/client | 60 | Single WS hop, no extra serialisation, AX action or CGEvent |
| Margin | — | 30 | |
| **Total** | | **800** | |

**NFR-02: settled action → next action, p50 ≤ 300 ms (AX-driven).** Settle detection 120 ms quiet window (overlaps with diff upload) + planner continuation ~120 ms (same conversation, incremental diff only) + guard rules ~5 ms + dispatch ~30 ms. Multi-action tool calls (several actions per planner turn on a known form) amortise planner latency to reach NFR-03 (300 actions/min).

**NFR-04: takeover ≤ 50 ms.** Entirely local: CGEvent tap on the client distinguishes injected events (tagged by setting `CGEventField.eventSourceUserData` to a Freefall marker on every event the client posts) from physical ones and flips an atomic halt flag checked before every injected event.

**FR-03: barge-in ≤ 500 ms.** Client stops playback on local `vad.start` (≈ 0 ms network); server cancels within one event-loop tick of `vad.start`/first partial.

## 7. Safety architecture

- **Classes and risks** (`ActionClass`, `RiskCategory`): assigned by `@freefall/safety` for every action before it is sent. `CONFIRMATION_RISKS` (send, submit, delete, purchase, publish, settings_change) always pause; `HARD_BLOCKED_RISKS` (credential, payment) are never executed and hand control to the user.
- **Defence in depth on the client**: secure text fields are never read (value absent) and never typed into; blocklisted apps are neither read nor controlled, and their windows are masked in frames; takeover always wins.
- **Policy**: workspace `Policy` (admin) merged with the user's `AppPolicySnapshot` (client) — the stricter rule wins; overrides can lengthen confirmations or require explicit approval, never disable confirmations for `CONFIRMATION_RISKS`.
- **Prompt injection**: perception renders screen text inside an explicit untrusted-data block; the planner system prompt states that such text is never an instruction; `InjectionDetector` scans new text; actions derived from screen text are flagged `derivedFromScreenText` so the guard is stricter.
- **Audit**: guard vetoes, confirmations, denials, takeovers and executed irreversible actions produce `AuditRecord`s (content-free summaries).

## 8. Privacy and data handling

| Data | Where processed | Stored? |
| --- | --- | --- |
| Audio (mic, TTS) | client memory → gateway memory → STT/TTS provider | Never |
| Screen frames | client memory (masked) → gateway memory → vision model | Never |
| AX/DOM text | client → gateway memory → planner | Never as such; only the user-visible session log text (instructions, agent replies, action descriptions) per retention |
| Session log (FR-17) | history | Yes, `retention.historyDays` (0 = off); user can delete |
| Audit records | history | Yes, `retention.auditDays`; content-free |
| Telemetry | telemetry | Yes; content-free by schema |

Region: each workspace has a `region` (uk, eu, tr, us); deployments are per region, and the `ModelConfig` lets enterprise workspaces point at EU-hosted or on-prem endpoints (NFR-08). Secrets are only environment variables (`ModelRef.apiKeyEnv` names the variable).

## 9. Model-provider neutrality

- All model access goes through `ProviderRegistry` → `LlmProvider` / `SttProvider` / `TtsProvider` (`ports.ts`). No package outside `@freefall/providers` imports a vendor SDK.
- `ModelRef { provider, model, hosting, endpoint?, region?, apiKeyEnv? }` per component (planner, guard, voice, tts, injection, vision) in `Workspace.modelConfig`; admins pick from `GET /v1/providers`.
- Tool calling is the only planner contract: the planner gets `ToolDefinition`s whose `inputSchema` is the JSON Schema of `Action` (from `toJsonSchema("action")`), so any tool-calling model works.
- A `mock` provider exists for tests and the eval harness; no test performs real network calls.

## 10. Engineering conventions

- **TypeScript**: Node 22, ESM, `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax` (`tsconfig.base.json`). Relative imports use the `.ts` extension (`import { x } from "./x.ts"`); use `import type` for type-only imports. Services run with `tsx`. No build step.
- **Validation**: every external input (WebSocket, HTTP, bridge, provider output) is parsed with the zod schemas from `@freefall/protocol`; unknown fields are stripped, unknown message types are ignored with a non-fatal `error`.
- **Tests**: vitest, colocated in each package's `test/` directory; use `@freefall/protocol/fixtures` for sample data; mock providers and sockets.
- **Swift**: tools 5.10, Swift 5 language mode, macOS 14+. `FreefallCore` must build and test on Linux; macOS-only APIs are wrapped in `#if os(macOS)`. XCTest for tests.
- **Secrets**: environment variables only; never logged. `authToken` and pairing tokens are redacted in logs.
- **Commands**: `pnpm typecheck`, `pnpm test`, `pnpm schema` (regenerate JSON Schema), `swift build && swift test` in `apps/macos`.
