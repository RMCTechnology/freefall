# @freefall/protocol

The binding contracts between every Freefall component. Everything else in the monorepo depends on this package; it has no workspace dependencies and a single runtime dependency (`zod`). The human-readable spec is [docs/CONTRACTS.md](../../docs/CONTRACTS.md); the code here is the source of truth (`PROTOCOL_VERSION` 1.0).

## What it contains

| Module | Purpose |
| --- | --- |
| `client-messages.ts`, `server-messages.ts`, `envelope.ts` | WebSocket JSON messages and the sequenced envelope (`seq`, `ack`, replay buffer) |
| `binary.ts` | 20-byte media frame header, `AUDIO_IN` / `VIDEO_JPEG` / `AUDIO_OUT` framing |
| `codec.ts` | `makeClientMessage`, `makeServerMessage`, `decodeClientMessage`, `decodeServerMessage` (unknown types are tolerated, not fatal) |
| `observation.ts`, `actions.ts` | AX and DOM snapshots and diffs, frame metadata, the `Action` union and results |
| `workspace.ts`, `recipes.ts` | Workspace, policy, seats, usage, audit and history records, recipe model |
| `http.ts` | `ROUTES`, request and response bodies of the gateway REST API |
| `bridge.ts` | Browser extension to macOS app local bridge messages, HMAC proof helpers (`bridgeProof`, `proofsEqual`, `newBridgeNonce`) |
| `credentials.ts` | Model credential policy (`apiKeyEnvViolation`, `modelCredentialViolation`, `permittedKeyEnvNames`), see the security review R-01 |
| `ports.ts` | In-process interfaces between server packages (`LlmProvider`, `ActionGuard`, `PerceptionStore`, `UsageMeter`, ...) |
| `limits.ts` | Numeric targets from the BRD's NFRs (latency budgets, bitrate, settle timings) |
| `json-schema.ts`, `schema/` | Generated JSON Schema mirrors for Swift and the browser extension |
| `fixtures.ts` | Shared test fixtures |

## Commands

```sh
pnpm --filter @freefall/protocol test
pnpm --filter @freefall/protocol typecheck
pnpm schema            # regenerate schema/*.json; `schema:check` (and a test) fails if stale
pnpm fixtures          # regenerate the Swift wire fixtures in apps/macos/Tests/Fixtures
```

## Change rules

Additive changes (new optional fields, new message types) keep `1.x`. Renames, removals and retypes bump the major version and break the Swift mirror in `apps/macos/Sources/FreefallCore/Protocol`. After any change, regenerate the schema and fixtures and re-run the Swift tests.
