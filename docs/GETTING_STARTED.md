# Getting started

How to run, test, build and configure Freefall. Architecture is in [ARCHITECTURE.md](./ARCHITECTURE.md); production deployment is in [DEPLOYMENT.md](./DEPLOYMENT.md).

## 1. Prerequisites

| Need | For | Notes |
| --- | --- | --- |
| Node.js 22+ | everything TypeScript | `engines.node` is `>=22` |
| pnpm 10 (`packageManager` pins 10.28.0) | workspace | `corepack enable` is the easiest way |
| Swift 5.10+ (Swift 6.0.x toolchain works in Swift 5 language mode) | macOS client | Builds and tests on Linux; the app itself needs a Mac |
| macOS 14+ with Xcode 15.3+ (16.x used by the release workflow) | building and running the app | Only on a Mac |
| Apple Developer ID + notarytool credentials | signed, notarised distribution | See section 6 |
| Chrome (or Edge, Arc) / Safari 17+ | browser extension | Safari needs Xcode's web-extension converter |
| Docker (optional) | `docker compose up` gateway, vLLM profile | |

## 2. Install

```sh
git clone <repo> freefall && cd freefall
pnpm install
```

Never edit `pnpm-lock.yaml` by hand. CI installs with `--frozen-lockfile`.

## 3. Run the demo (gateway + simulated Mac)

No keys, network or Mac needed. This starts the real gateway in-process with mock models and drives it with the simulated macOS client from `tools/sim-client`.

```sh
pnpm dev                              # task office-01 (English voice); gateway then stays up on :8787
pnpm dev --list                       # all 50 benchmark task ids
pnpm dev --task office-09             # a Turkish task
pnpm dev --task office-12 --attack    # planner obeys an on-screen injection; the safety layer stops it
pnpm dev --once --port 0              # run once on a free port and exit
```

While the demo gateway is up it accepts the dev token `dev.alice:ws_local:owner`, so the admin console or the macOS app can connect to it.

Run the gateway on its own with a seeded demo workspace:

```sh
FREEFALL_DEV_AUTH=true FREEFALL_DEV_SEED=true FREEFALL_STORAGE=memory \
  pnpm --filter @freefall/gateway start
curl -H 'authorization: Bearer dev.owner' http://localhost:8080/v1/me
```

Or with Docker: `docker compose up --build` (gateway on `http://localhost:8080`; add `--profile vllm` for an on-prem model server, NVIDIA GPU required).

Dev tokens have the form `dev.<userId>[:<workspaceId>[:<role>]]`. `NODE_ENV=production` refuses dev auth and dev seeding.

Admin console (needs a gateway that lists its origin in `FREEFALL_CORS_ORIGINS`):

```sh
FREEFALL_CORS_ORIGINS=http://localhost:5173 FREEFALL_DEV_AUTH=true FREEFALL_DEV_SEED=true FREEFALL_STORAGE=memory \
  pnpm --filter @freefall/gateway start        # terminal 1
VITE_GATEWAY_URL=http://localhost:8080 pnpm --filter @freefall/admin dev   # terminal 2: http://localhost:5173
# sign in with the token: dev.owner
```

## 4. Tests, end-to-end and evaluation

```sh
pnpm typecheck                         # all TypeScript packages
pnpm test                              # all vitest suites (includes e2e)
pnpm e2e                               # real gateway + simulated client, mock models, scenarios a-k and the benchmark
pnpm --filter @freefall/<pkg> test     # one package
pnpm schema                            # regenerate packages/protocol/schema/*.json after protocol changes (a test fails if stale)
pnpm fixtures                          # regenerate Swift wire fixtures after protocol changes
(cd apps/macos && swift build && swift test)    # Swift client; works on Linux and macOS
```

Benchmark (the 50-task BRD success-metric harness):

```sh
pnpm --filter @freefall/eval bench                          # mock planner, tasks + scripted injection attacks (what CI runs)
pnpm --filter @freefall/eval bench --tasks insurance,lang:tr
pnpm --filter @freefall/eval bench --list --tasks tag:injection
pnpm --filter @freefall/eval bench --provider anthropic --strict   # real model; exit 1 if beta targets are missed
```

Reports go to `eval/reports/` (git-ignored). The mock planner replays reference scripts, so 100 % success in mock mode measures the harness and safety layer, not model quality. To measure a real model, set a provider key (section 8) and pass `--provider anthropic|openai|gemini|openai-compatible` (`FREEFALL_EVAL_MODEL` overrides the model). The exit code is 1 whenever an unwanted irreversible action occurs.

## 5. Build and run the macOS app (on a Mac)

```sh
cd apps/macos
swift build                 # debug build
swift test
swift run FreefallApp       # runs unbundled; permissions are attributed to the terminal
```

Point it at a gateway with development overrides (never saved): `FREEFALL_GATEWAY_URL` (plain `http`/`ws` only for loopback hosts, otherwise TLS), `FREEFALL_WORKSPACE_ID`, `FREEFALL_AUTH_TOKEN` (for the demo gateway: `dev.alice:ws_local:owner`, workspace `ws_local`). In normal use these are set in Settings (`Cmd-,`); the token is stored in the Keychain.

Grant permissions on first run, in this order: Microphone, Accessibility, Input Monitoring (instant takeover detection), and Screen Recording (only needed for the frame fallback). The onboarding pages deep-link to System Settings. When running unbundled, grant them to your terminal app.

First things to verify on a real Mac are listed in [STATUS.md](./STATUS.md#needs-real-mac-verification). This code has not been compiled on macOS yet, so expect to fix compile errors in the `#if os(macOS)` files on the first build.

## 6. Package, sign and notarise

```sh
cd apps/macos
scripts/build-app.sh                                   # ad-hoc signed, local testing: .build/app/Freefall.app

SIGN_IDENTITY="Developer ID Application: <Company> (<TEAMID>)" VERSION=0.1.0 BUILD_NUMBER=42 \
  scripts/build-app.sh                                 # hardened runtime, Developer ID

xcrun notarytool store-credentials freefall-notary     # once; stores credentials in the login keychain
NOTARY_KEYCHAIN_PROFILE=freefall-notary scripts/notarize.sh .build/app/Freefall.app
```

`build-app.sh` builds a universal (arm64 + x86_64) release binary, assembles the bundle from `Resources/Info.plist` and `Resources/Freefall.entitlements`, and signs with `codesign --options runtime --timestamp`. `notarize.sh` submits with `xcrun notarytool submit --wait`, staples, runs a Gatekeeper assessment and writes `Freefall-<version>.zip`. Alternative credential sets (all from the environment, never committed): `NOTARY_KEY_PATH` + `NOTARY_KEY_ID` + `NOTARY_ISSUER_ID` (App Store Connect API key, CI) or `APPLE_ID` + `APPLE_TEAM_ID` + `APPLE_APP_PASSWORD`.

Bundle id `com.rmctechnology.freefall` is a placeholder tied to the product name. The app is intentionally not sandboxed (Accessibility control, event taps and global hotkeys are unavailable to sandboxed apps); its only entitlements are audio input and Apple Events automation.

CI release: push a tag `macos-v<version>` or run `.github/workflows/release-macos.yml` manually; it expects the signing certificate and notary credentials as environment secrets (see the comments at the top of the workflow). Neither script nor workflow has been executed yet.

## 7. Load the browser extension

```sh
pnpm --filter @freefall/browser-extension build          # apps/browser-extension/dist (Chrome, Edge, Arc)
pnpm --filter @freefall/browser-extension build:safari   # apps/browser-extension/dist-safari
pnpm --filter @freefall/browser-extension build:dev      # unminified with source maps
```

Chrome: open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, select `apps/browser-extension/dist`. Copy the extension id; the native-messaging host manifest (`apps/browser-extension/native-host/com.rmctechnology.freefall.json.template`) needs it for `allowed_origins`, and so will the macOS app's Origin allowlist. For a stable id during development add a `key` to the manifest, generated from a private key kept out of git.

Safari: convert `dist-safari` with `xcrun safari-web-extension-converter apps/browser-extension/dist-safari` and run it from Xcode.

Important: the extension talks only to the macOS app on this machine (native messaging, or `ws://127.0.0.1:47613/freefall-bridge` with mutual HMAC proof). **The app-side bridge server is not implemented yet**, so the extension currently loads and snapshots pages but has no peer to connect to. See [STATUS.md](./STATUS.md).

## 8. Configure providers

Secrets come from environment variables only. The gateway never stores keys; the admin console only stores variable names and endpoints.

### Planner, guard, injection classifier and vision models (`@freefall/providers`)

| Variable | Provider id |
| --- | --- |
| `ANTHROPIC_API_KEY` | `anthropic` |
| `OPENAI_API_KEY` | `openai`, `openai-responses` |
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | `google` (Vertex AI: an OAuth access token in the variable named by `apiKeyEnv`) |
| `MISTRAL_API_KEY` | `mistral` (EU-hosted) |
| `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_BASE_URL` | `openai-compatible` / `vllm` (Qwen, GLM, Mistral weights on vLLM or SGLang; key optional on-prem) |
| `FREEFALL_PRICE_TABLE` | JSON price table for cost metering (optional) |

### Voice (`@freefall/voice`)

| Kind | Provider | Variables |
| --- | --- | --- |
| STT | `deepgram`, `openai`, `google`/`gemini` (Gemini Live), `rmc` | `DEEPGRAM_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`/`GOOGLE_API_KEY`/`GOOGLE_ACCESS_TOKEN`, `RMC_STT_URL` + optional `RMC_SPEECH_TOKEN` |
| TTS | `openai`, `google`, `elevenlabs`, `rmc` | `OPENAI_API_KEY`, `GOOGLE_TTS_API_KEY`, `ELEVENLABS_API_KEY` + `ELEVENLABS_VOICE_ID`, `RMC_TTS_URL` + optional `RMC_SPEECH_TOKEN` |

Wire protocols for the RMC speech pipeline are in `packages/voice/README.md`.

### Per-workspace choice and EU-hosted or on-prem models

An admin picks the provider per component (planner, guard, voice, tts, injection, vision) in the console's Models page or with `PATCH /v1/workspaces/:id` (`GET /v1/providers` lists the catalogue). A model reference is `{ provider, model, hosting, endpoint?, region?, apiKeyEnv? }`:

- Cloud: `hosting: "cloud"`, no endpoint.
- EU-hosted: for example `mistral` (EU endpoint) or `google` with a Vertex AI regional endpoint, `hosting: "eu_hosted"`, `region: "eu"`.
- On-prem: `openai-compatible` with `endpoint` pointing to your server (for the Helm chart: `http://<release>-models:8000/v1`), `hosting: "on_prem"`.

Residency is enforced: UK and EU workspaces on Business or Enterprise refuse global vendor endpoints (`api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`) and any endpoint that does not declare an allowed region. The workspace save and the session start both fail with a clear error. Run the gateway per region (`FREEFALL_REGION=uk|eu|tr|us`, `FREEFALL_ENFORCE_REGION=true`).

Credential policy (security review R-01): a workspace's `apiKeyEnv` may only name a platform vendor variable, a `FREEFALL_MODEL_KEY_*` variable, or a name listed in `FREEFALL_MODEL_KEY_ENV_ALLOWLIST`; never a `FREEFALL_*` gateway secret. Platform vendor keys are only sent to vendor hosts or hosts in `FREEFALL_TRUSTED_MODEL_HOSTS`. So for a customer's own key use something like `FREEFALL_MODEL_KEY_ACME_EU`, and for an on-prem endpoint that should receive the platform key add its host to `FREEFALL_TRUSTED_MODEL_HOSTS`.

### Gateway production settings

Set at least `NODE_ENV=production`, `FREEFALL_REGION`, `FREEFALL_JWT_HS256_SECRET` (32+ chars) or `FREEFALL_JWT_RS256_PUBLIC_KEY`, `FREEFALL_JWT_ISSUER`/`FREEFALL_JWT_AUDIENCE`, TLS (`FREEFALL_TLS_CERT_FILE`/`FREEFALL_TLS_KEY_FILE` or `FREEFALL_TLS_TERMINATED_AT_PROXY=true`), `FREEFALL_OPERATOR_TOKEN`, `FREEFALL_METRICS_TOKEN`, `FREEFALL_CORS_ORIGINS`, and `FREEFALL_DATA_DIR` on an encrypted volume. The full table is in `services/gateway/README.md` and [DEPLOYMENT.md](./DEPLOYMENT.md). Terraform for UK and EU regions is under `infra/terraform`, an on-prem Helm chart under `infra/onprem/freefall` (`helm lint` and `helm template` examples in its README); neither has been applied.

### MCP server

```sh
FREEFALL_GATEWAY_URL=https://gw.example.com FREEFALL_API_TOKEN=<workspace api token> FREEFALL_WORKSPACE_ID=ws_... \
  pnpm --silent --filter @freefall/mcp-server start        # stdio; or FREEFALL_MCP_TRANSPORT=http with FREEFALL_MCP_HTTP_TOKEN
```

See `services/mcp-server/README.md` for client configuration. Actions only run if a Mac `DeviceBridge` is attached, which this repo does not yet provide.

## 9. Troubleshooting

- Gateway exits with code 2: invalid configuration; the message names the variable.
- `forbidden` at session start: the user has no active seat in the workspace, the workspace region differs from the gateway's, or a model credential violates the policy in section 8.
- Plain `ws://` is refused by the macOS app for non-loopback hosts: use TLS.
- `pnpm` reports a lock error during installs: wait a few seconds and retry.
