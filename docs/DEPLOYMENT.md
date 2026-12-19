# Freefall deployment guide

Covers environments, regional deployments, gateway configuration, data residency
guarantees and the on-prem install. Infrastructure code lives in `infra/`, the image
in `services/gateway/Dockerfile`, CI in `.github/workflows/`. Nothing here applies
infrastructure automatically.

## 1. Environments

| Environment | Purpose | Auth | Storage | TLS |
|-------------|---------|------|---------|-----|
| Local dev | `docker compose up` or `pnpm --filter @freefall/gateway start` | Dev tokens (`FREEFALL_DEV_AUTH=true`) | SQLite in a volume or `memory` | none (loopback) |
| Staging | Pre-release checks, one per region you ship | JWT (HS256 or RS256) | SQLite on encrypted volume | TLS 1.3 at the load balancer |
| Production | Customer traffic, one stack per data-residency region | JWT | SQLite on encrypted volume | TLS 1.3 at the load balancer |
| On-prem | Customer-operated gateway and model server | Customer IdP JWT (RS256) | SQLite on a PVC | TLS 1.3 at ingress |

`NODE_ENV=production` makes the gateway refuse to start with dev auth or dev seeding
enabled, or without TLS files / `FREEFALL_TLS_TERMINATED_AT_PROXY=true`.

### Local development

```sh
docker compose up --build                   # gateway on http://localhost:8080
docker compose --profile vllm up --build    # plus vLLM (NVIDIA GPU required)
curl localhost:8080/healthz
```

Dev token: `dev.<userId>[:<workspaceId>[:<role>]]`. With the vLLM profile, an
`openai-compatible` provider reads `OPENAI_COMPATIBLE_BASE_URL` (defaults to the
`vllm` service). SQLite data persists in the `gateway-data` volume.

### Image

```sh
docker build -f services/gateway/Dockerfile -t freefall/gateway:<tag> .
```

Multi-stage, Node 22 slim, `pnpm deploy` pruned production tree, runs as the
unprivileged `node` user, writes only to `/data`, health check on `/healthz`.
Mirror the image to a registry inside the same jurisdiction as the deployment.

## 2. Regions

The gateway serves exactly one data-residency region (`FREEFALL_REGION`: `uk`, `eu`,
`tr`, `us`) and, with `FREEFALL_ENFORCE_REGION=true` (default), rejects sessions for
workspaces homed elsewhere.

| Stack | Terraform env | Cloud region | `FREEFALL_REGION` |
|-------|---------------|--------------|-------------------|
| EU (Frankfurt) | `infra/terraform/envs/eu-central` | eu-central-1 | `eu` |
| EU (Ireland) | `infra/terraform/envs/eu-west` | eu-west-1 | `eu` |
| UK (London) | `infra/terraform/envs/uk` | eu-west-2 | `uk` |

Provision per stack: ECS Fargate service, ALB with `ELBSecurityPolicy-TLS13-1-3-2021-06`
(TLS 1.3 only) and an HTTP-to-HTTPS redirect, encrypted EFS for SQLite, a
single-region KMS key, a log group with retention, and Secrets Manager references.
See `infra/terraform/README.md`. Route each workspace's users to the hostname of its
region (for example `uk.freefall.example`, `eu.freefall.example`); the macOS client's
gateway URL setting and the admin console's `VITE_GATEWAY_URL` select it.

Resume state (replay buffer, resume tokens, live agent session) is held in the gateway
process. Keep one task per region, or route `/v1/session` stickily by client/session,
until shared resume state exists. Deployments replace the single task (stop before
start) because SQLite must not be opened by two writers.

## 3. Gateway environment variables

All are validated at start (`services/gateway/src/config.ts`); an invalid value exits with code 2.
Secrets come only from the environment or a secrets manager.

| Variable | Default | Notes |
|----------|---------|-------|
| `NODE_ENV` | `development` | `production` disables dev auth and demands TLS settings |
| `HOST` / `PORT` | `0.0.0.0` / `8080` | |
| `FREEFALL_REGION` | `eu` | `uk`, `eu`, `tr`, `us` |
| `FREEFALL_ENFORCE_REGION` | `true` | reject sessions for other regions |
| `LOG_LEVEL` | `info` | `debug`..`silent`; content fields are never logged |
| `FREEFALL_STORAGE` | `sqlite` | or `memory` (tests only) |
| `FREEFALL_DATA_DIR` | `./data` (`/data` in the image) | SQLite location; mount an encrypted volume |
| `FREEFALL_TLS_CERT_FILE` / `FREEFALL_TLS_KEY_FILE` | unset | set together; gateway then serves TLS 1.3 only |
| `FREEFALL_TLS_TERMINATED_AT_PROXY` | `false` | `true` behind a TLS 1.3 load balancer |
| `FREEFALL_JWT_HS256_SECRET` | unset | secret, 32+ chars |
| `FREEFALL_JWT_RS256_PUBLIC_KEY` (or `_FILE`) | unset | PEM; preferred for IdP integration |
| `FREEFALL_JWT_ISSUER` / `FREEFALL_JWT_AUDIENCE` | unset | enforced when set |
| `FREEFALL_DEV_AUTH` / `FREEFALL_DEV_WORKSPACE_ID` / `FREEFALL_DEV_SEED` | `false` / `ws_demo` / `false` | development only |
| `FREEFALL_OPERATOR_TOKEN` | unset | secret, 16+ chars; workspace provisioning |
| `FREEFALL_METRICS_TOKEN` | unset | secret; protects `/metrics` |
| `FREEFALL_CORS_ORIGINS` | none | comma-separated, e.g. the admin console origin |
| `FREEFALL_MODEL_KEY_*` | unset | per-customer model keys that workspace admins may reference in `ModelRef.apiKeyEnv` |
| `FREEFALL_MODEL_KEY_ENV_ALLOWLIST` | none | extra comma-separated `apiKeyEnv` names admins may use (never `FREEFALL_*`) |
| `FREEFALL_TRUSTED_MODEL_HOSTS` | none | extra hosts that may receive the platform vendor keys when a model sets a custom endpoint |
| `FREEFALL_ANTHROPIC_EFFORT` | `medium` | effort of Anthropic models (`low`, `medium`, `high`, `xhigh`, `max`); lower answers sooner |
| `FREEFALL_RESUME_WINDOW_MS` | protocol default | reconnect grace window |
| `FREEFALL_IDLE_TIMEOUT_MS` | protocol default | |
| `FREEFALL_PING_INTERVAL_MS` | `10000` | |
| `FREEFALL_HANDSHAKE_TIMEOUT_MS` | `10000` | |
| `FREEFALL_MAX_SESSIONS_PER_USER` | `1` | |
| `FREEFALL_REPLAY_BUFFER_SIZE` | `2048` | |
| `FREEFALL_MAX_MESSAGE_BYTES` | 8 MiB | |
| `FREEFALL_MEDIA_HIGH_WATER_BYTES` | 512 KiB | audio frames dropped above this |
| `FREEFALL_SOCKET_HARD_LIMIT_BYTES` | 16 MiB | socket closed (4101) above this |
| `FREEFALL_MAX_INBOUND_PER_SECOND` | `400` | observation rate limit |
| `FREEFALL_METERING_FLUSH_MS` | `30000` | |
| `FREEFALL_OTLP_ENDPOINT` | unset | keep it inside the same region |
| `FREEFALL_TELEMETRY_FILE` / `FREEFALL_TELEMETRY_FLUSH_MS` | unset / `15000` | |
| `FREEFALL_PURGE_INTERVAL_MS` | `3600000` | retention purge |

Model provider keys are read from the environment by the provider registry:
`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`,
`OPENAI_COMPATIBLE_API_KEY` with `OPENAI_COMPATIBLE_BASE_URL`. Workspaces reference keys
by variable name, never by value.

Probes: `GET /healthz` (liveness), `GET /readyz` (readiness), `GET /metrics`
(Prometheus; use `FREEFALL_METRICS_TOKEN`). Shutdown is graceful on SIGTERM
(30 s stop timeout).

## 4. Data residency guarantees

What the deployment enforces, and what it does not.

- One region per stack. Terraform environments pin a single cloud region and contain
  no replication, global tables, cross-region KMS grants or peering. State backends
  must be in the same jurisdiction.
- The gateway refuses sessions and model configuration that violate residency
  (`FREEFALL_ENFORCE_REGION`, workspace region and model hosting are checked before a
  session starts). Choosing `cloud` models hosted outside the region is blocked for
  residency-restricted workspaces; use `eu-hosted` or `on-prem` models (for example
  the vLLM server) when inference must stay in region.
- Screen frames and audio are never persisted: they are processed in memory only.
  Persisted data is limited to redacted history, audit, usage and recipes in SQLite
  on an encrypted volume (KMS, same region), subject to workspace retention.
- Logs drop content fields; log groups are regional with limited retention.
- In transit: TLS 1.3 only at the load balancer (or in the gateway when it holds the
  certificate); HTTP is redirected.
- Limits: a customer-configured third-party model provider receives data outside our
  control. Residency is only as strong as the workspace's chosen model hosting.
  Telemetry endpoints, container registries and the IdP are operator choices and must
  also be placed in region. Backups, if you take them, must stay in region.

## 5. Secrets

Create secrets in the target region's secrets manager out of band and reference them
by ARN (`secret_arns` in Terraform, `gateway.existingSecret` in Helm). Rotate the JWT
secret by deploying the new value; existing sessions end at the next resume. Do not
commit `.env` files or `terraform.tfvars`. The macOS release uses CI secrets listed in
`.github/workflows/release-macos.yml`.

## 6. On-prem install

Prerequisites: Kubernetes 1.27+, an ingress controller with a TLS 1.3 certificate, a
RWO storage class, and (for local models) NVIDIA GPU nodes with the device plugin.

1. Mirror the gateway image (and the vLLM image if used) to your registry.
2. Create the secret (`FREEFALL_JWT_RS256_PUBLIC_KEY` from your IdP,
   `FREEFALL_OPERATOR_TOKEN`, optional `FREEFALL_METRICS_TOKEN`).
3. `helm upgrade --install freefall infra/onprem/freefall -n freefall --create-namespace
   --set gateway.image.repository=... --set ingress.host=... --set modelServer.enabled=true`.
4. Provision a workspace with the operator token (`POST /v1/workspaces`), then in the
   admin console set each component's model hosting to `on-prem` with the in-cluster
   endpoint `http://<release>-models:8000/v1`.
5. Keep the NetworkPolicy enabled so the gateway reaches only DNS, the model server
   and CIDRs you list. Point clients (macOS app gateway URL, admin console) at the ingress host.
6. Verify: `/readyz`, connect a client, run the eval smoke (`pnpm --filter @freefall/eval bench`).

## 7. CI/CD

- `ci.yml`: install, typecheck, test, admin and extension builds, eval smoke with the
  mock provider, `swift build`/`swift test` on Ubuntu (Swift 6) and macos-14, image build.
- `security.yml`: `pnpm audit`, gitleaks secret scanning, CodeQL, Trivy image scan (weekly too).
- `release-macos.yml`: tag `macos-vX.Y.Z`; builds, signs and notarises via
  `apps/macos/scripts/build-app.sh` and `notarize.sh`, publishes the zip.
