# Freefall

Real-time voice computer-use agent for macOS (working name; RMC Technology). You talk (English or Turkish) or type, and Freefall operates your Mac while you watch. It reads each app's accessibility tree first, the browser DOM for web pages, and streamed screen frames only as a fallback, so most steps need no vision model. Any mouse or keyboard input from you takes control back immediately.

Differentiators against OpenAI's Skydive (see the BRD): available in the UK and EU, a choice of models per workspace (cloud, EU-hosted, on-prem), and Turkish support.

> **Status: engineering build, not yet run on a Mac.** The server, protocol, safety layer, admin console, browser extension and the platform-independent macOS client logic are built and tested (2,614 TypeScript tests, 398 Swift tests, all green on Linux with mock models). The macOS-only code (Accessibility, ScreenCaptureKit, CGEvent takeover, audio, UI) and the app-side browser bridge have not been compiled or exercised on a real Mac or against real model providers. Read [docs/STATUS.md](docs/STATUS.md) before judging the build.

## How it works

```
macOS client (Swift)  ──WSS, JSON + binary media──►  gateway  ──►  agent-core: planner ─ perception ─ guard ─ confirmation
  AX tree, frames, mic, input, overlays                          ├─ providers (LLM)  ├─ voice (STT/TTS)  ├─ safety
browser extension ⇄ client (loopback bridge)                     └─ billing  history  recipes  telemetry
```

Nothing reaches the screen without passing the guard (classify, hard block, guard, confirmation). Text read from the screen is data, never instructions. Screen frames and audio are processed in memory and never stored. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Repository map

| Path | What |
| --- | --- |
| `docs/` | [BRD](docs/BRD.md), [architecture](docs/ARCHITECTURE.md), [contracts](docs/CONTRACTS.md), [deployment](docs/DEPLOYMENT.md), [traceability](docs/TRACEABILITY.md), [status](docs/STATUS.md), [getting started](docs/GETTING_STARTED.md), [security review and threat model](docs/security/), [compliance drafts](docs/compliance/) |
| `packages/protocol` | Shared contracts: zod schemas, binary framing, JSON Schema, ports, limits, credential policy |
| `packages/agent-core` | Per-session planner loop, action gate, barge-in, speculative start, teaching mode |
| `packages/safety` | Action classes, hard blocks, guard, confirmation policy, injection detection |
| `packages/perception` | AX/DOM state, compact planner rendering, settle and frame-need heuristics |
| `packages/voice` | VAD, STT/TTS orchestration, barge-in, EN/TR detection |
| `packages/providers` | Provider-neutral LLM adapters, residency-aware router |
| `packages/billing` | Active-minute metering, plans, quotas, warnings, Stripe request builders |
| `packages/history` | Session log, hash-chained audit log, retention, GDPR export and erasure |
| `packages/recipes` | Save and replay tasks as parameterised recipes |
| `packages/telemetry` | Content-free latency/outcome telemetry and SLO evaluation |
| `services/gateway` | WebSocket session endpoint and REST API |
| `services/mcp-server` | The agent as an MCP server |
| `apps/macos` | Native Swift menu-bar client (SwiftPM) |
| `apps/browser-extension` | Chrome/Safari MV3 extension (DOM access) |
| `apps/admin` | Business admin console (React) |
| `eval` | 50-task benchmark harness |
| `tools/sim-client` | Simulated macOS client and the local demo |
| `tests/e2e` | End-to-end scenarios against the real gateway |
| `infra/` | Terraform (UK, EU regions), on-prem Helm chart; `docker-compose.yml` for local use |

## Quick start

Requires Node 22+ and pnpm 10 (Swift 5.10+ for the client; a Mac with Xcode 15.3+ to run the app).

```sh
pnpm install
pnpm dev                 # gateway with mock models + simulated Mac demo (no keys, no network)
pnpm dev --attack        # same, with an on-screen prompt injection the safety layer stops
pnpm test                # all vitest suites, including e2e
pnpm --filter @freefall/eval bench     # 50-task benchmark with the mock planner
(cd apps/macos && swift build && swift test)
```

Building the signed app, loading the extension and configuring providers (including EU-hosted and on-prem models): [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md).

Secrets (provider API keys, JWT secrets, signing credentials) come from environment variables only.

## Links

- Requirements and traceability: [BRD](docs/BRD.md), [TRACEABILITY](docs/TRACEABILITY.md), [STATUS](docs/STATUS.md)
- Wire protocol: [CONTRACTS](docs/CONTRACTS.md) (source of truth `packages/protocol`)
- Operations: [DEPLOYMENT](docs/DEPLOYMENT.md), `infra/terraform/README.md`, `infra/onprem/README.md`
- Security: [REVIEW](docs/security/REVIEW.md), [THREAT_MODEL](docs/security/THREAT_MODEL.md)
- Package READMEs: [gateway](services/gateway/README.md), [mcp-server](services/mcp-server/README.md), [macOS client](apps/macos/README.md), [browser extension](apps/browser-extension/README.md), [admin](apps/admin/README.md), [providers](packages/providers/README.md), [voice](packages/voice/README.md), [safety](packages/safety/README.md), [perception](packages/perception/README.md), [agent-core](packages/agent-core/README.md), [protocol](packages/protocol/README.md), [billing](packages/billing/README.md), [history](packages/history/README.md), [recipes](packages/recipes/README.md), [telemetry](packages/telemetry/README.md), [eval](eval/README.md), [sim-client](tools/sim-client/README.md), [e2e](tests/e2e/README.md)
