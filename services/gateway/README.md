# @freefall/gateway

Realtime session gateway for Freefall: one WebSocket per desktop/browser session plus the
admin/self-service HTTP API. It authenticates the user, enforces workspace policy, data residency
and quotas, wires the session into the agent loop (`@freefall/agent-core`), voice
(`@freefall/voice`), safety, billing, history, telemetry and recipes, and survives network drops
with a resumable, replayable session (NFR-06).

```
client (macOS app / extension) ──ws /v1/session──▶ SessionSocketServer ──▶ GatewaySession
                                                                            ├─ AgentSession (agent-core)
admin console / CLI ──https /v1/...──▶ Router ──▶ stores & services         ├─ voice (STT/TTS)
                                                                            ├─ UsageService (billing)
                                                                            ├─ history / audit
                                                                            └─ telemetry / recipes
```

## Running

```bash
# Local development: dev tokens, seeded demo workspace with mock models, in-memory storage.
FREEFALL_DEV_AUTH=true FREEFALL_DEV_SEED=true FREEFALL_STORAGE=memory \
  pnpm --filter @freefall/gateway start

curl -H 'authorization: Bearer dev.owner' http://localhost:8080/v1/me
```

`src/server.ts` is the entry point (runs with `tsx`). It validates configuration at start-up (exit
code 2 on invalid config), and on `SIGINT`/`SIGTERM` ends live sessions with
`session.ended{reason:"server_shutdown"}`, flushes telemetry and closes storage (forced exit
after 10 s).

Programmatic use (tests, embedding):

```ts
import { createGateway, loadConfig } from "@freefall/gateway";

const gateway = createGateway(loadConfig(process.env, { port: 0, storage: "memory" }), {
  /* ServiceOverrides: clock, logger, registry, stores, createAgent, ... */
});
const { url, wsUrl } = await gateway.start();
await gateway.stop();
```

## Configuration

All configuration comes from environment variables (validated with zod; secrets are never
logged — `describeConfig` reports them as `set`/`unset`).

| Variable | Default | Meaning |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` forbids dev auth/seed and requires TLS or `FREEFALL_TLS_TERMINATED_AT_PROXY`. |
| `HOST` / `PORT` | `0.0.0.0` / `8080` | Listen address. |
| `FREEFALL_REGION` | `eu` | Region this deployment serves (`eu`, `uk`, `us`). |
| `FREEFALL_ENFORCE_REGION` | `true` | Refuse workspaces whose residency region differs from this deployment. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, `silent`. |
| `FREEFALL_STORAGE` | `sqlite` | `sqlite` (files in `FREEFALL_DATA_DIR`) or `memory`. |
| `FREEFALL_DATA_DIR` | `./data` | SQLite files: `workspaces.db`, `usage.db`, `history.db`, `recipes.db`. |
| `FREEFALL_TLS_CERT_FILE` / `FREEFALL_TLS_KEY_FILE` | – | Serve HTTPS/WSS directly (TLS 1.3 minimum). Both or neither. |
| `FREEFALL_TLS_TERMINATED_AT_PROXY` | `false` | Declare that a reverse proxy terminates TLS. |
| `FREEFALL_JWT_HS256_SECRET` | – | Shared secret (≥ 32 chars) for HS256 tokens. |
| `FREEFALL_JWT_RS256_PUBLIC_KEY` (`_FILE`) | – | PEM public key for RS256 tokens. |
| `FREEFALL_JWT_ISSUER` / `FREEFALL_JWT_AUDIENCE` | – | Required `iss` / `aud` when set. |
| `FREEFALL_DEV_AUTH` | `false` | Accept `dev.<userId>[:<workspaceId>[:<role>]]` tokens (never in production). |
| `FREEFALL_DEV_WORKSPACE_ID` | `ws_demo` | Workspace used by dev tokens without one. |
| `FREEFALL_DEV_SEED` | `false` | Create the demo workspace (business plan, mock models, owner `owner`). |
| `FREEFALL_OPERATOR_TOKEN` | – | Bearer token (≥ 16 chars) for `POST /v1/workspaces`. |
| `FREEFALL_METRICS_TOKEN` | – | When set, `/metrics` requires this bearer token. |
| `FREEFALL_CORS_ORIGINS` | – | Comma-separated origins allowed to call the HTTP API from a browser. |
| `FREEFALL_ANTHROPIC_EFFORT` | `medium` | `low`…`max`: how much Anthropic models work before they answer (planner, guard, vision). Lower is faster. |
| `FREEFALL_RESUME_WINDOW_MS` | `30000` | Grace window for reconnect + resume. |
| `FREEFALL_IDLE_TIMEOUT_MS` | protocol default | Session ends with `idle_timeout` after no user activity. |
| `FREEFALL_PING_INTERVAL_MS` | `10000` | WebSocket ping interval; a missed pong drops the socket (session stays resumable). |
| `FREEFALL_HANDSHAKE_TIMEOUT_MS` | `10000` | Time allowed for `session.start` / `session.resume`. |
| `FREEFALL_MAX_SESSIONS_PER_USER` | `1` | Oldest sessions over the limit end with `replaced`. |
| `FREEFALL_REPLAY_BUFFER_SIZE` | `2048` | Unacknowledged server messages kept for replay. |
| `FREEFALL_MAX_MESSAGE_BYTES` | `8 MiB` | Maximum WebSocket message size. |
| `FREEFALL_MEDIA_HIGH_WATER_BYTES` | `512 KiB` | Above this socket buffer, agent audio frames are dropped. |
| `FREEFALL_SOCKET_HARD_LIMIT_BYTES` | `16 MiB` | Above this, the socket is dropped (slow consumer, close 4101). |
| `FREEFALL_MAX_INBOUND_PER_SECOND` | `400` | Observation messages over this rate are dropped (control messages never). |
| `FREEFALL_METERING_FLUSH_MS` | `30000` | Active-minute meter flush interval. |
| `FREEFALL_OTLP_ENDPOINT` / `FREEFALL_TELEMETRY_FILE` | – | Telemetry exporters (spans and metrics, never content). |
| `FREEFALL_TELEMETRY_FLUSH_MS` | – | Telemetry flush interval. |
| `FREEFALL_PURGE_INTERVAL_MS` | – | History retention purge interval. |

Model provider credentials are read by `@freefall/providers` from its own environment variables;
the gateway never stores keys.

## Authentication and roles

Bearer JWTs (`Authorization: Bearer …` for HTTP, `session.start.payload.token` for WebSocket):

- Algorithms: HS256 (shared secret) and RS256 (public key). `none` and any other algorithm are
  rejected; the accepted algorithm is fixed by which key is configured.
- Claims: `sub` (user id), `wid` / `workspaceId` / `workspace_id`, `role` (`owner`, `admin`,
  `member`; informational), `email`, `exp` (required), `nbf`, `iss`, `aud`. 30 s clock skew.
- The effective role comes from the **seat** in the workspace, not from the token. A user without
  an active seat is refused (`forbidden`). An invited seat is claimed on first sign-in when the
  token's `email` matches.
- Admin routes need `owner` or `admin`; only owners can grant/revoke ownership, and the last
  active owner cannot be removed or demoted (409).

## WebSocket session (`/v1/session`)

Protocol: `@freefall/protocol` (JSON envelopes `{type, seq, ts, ack?, payload}` plus binary media
frames with a 20-byte header).

1. The first message must be `session.start` (or `session.resume`) within the handshake timeout.
   Major protocol version mismatch → `error{unsupported_version}`.
2. The gateway authenticates, checks the workspace's region and model residency, quota and policy,
   then sends `session.ready` (seq 1) with the resume token and the merged policy.
3. Client messages carry `seq` starting at 1; duplicates are dropped, a gap closes the socket with
   **4102** so the client resumes and resends. Every server message carries `ack` = the last
   client seq processed.
4. Binary `AUDIO_IN` frames go to streaming STT; `VIDEO_JPEG` frames are capped at 15 fps and
   handed to perception (never persisted). Agent speech is sent as `AUDIO_OUT` frames.
5. `user.stop` ends the session (`session.ended{reason:"user_stop"}`, close 1000). Recipes run over
   `recipe.list` / `recipe.save` / `recipe.run` / `recipe.delete`.

### Reconnect and resume (NFR-06)

On a dropped socket the session is **suspended**: in-flight actions are cancelled, metering pauses
(`disconnect`), and the session stays resumable for `FREEFALL_RESUME_WINDOW_MS`. The client opens a
new socket and sends `session.resume{resumeToken, lastSeq}`; the gateway replays every server
message after `lastSeq` byte-for-byte, issues a fresh (single-use) resume token in a new
`session.ready{resumed:true}`, and the agent re-plans from the current screen. Failures:
`resume_failed` (unknown/used token, ended session, or the replay buffer no longer covers
`lastSeq`). A resume while the old socket is still half-open supersedes it (close 4100).

Resume state lives in the gateway process: behind a load balancer, route `/v1/session` with
sticky sessions (e.g. by resume token / client id).

### Close codes

| Code | Meaning |
| --- | --- |
| 1000 | Normal end (after `session.ended`). |
| 4000 + index of `ErrorCode` | Fatal handshake error (`closeCodeFor(code)`), e.g. 4003 `unauthorized`. |
| 4100 | Socket superseded by a resume on a new socket. |
| 4101 | Slow consumer (send buffer above the hard limit); session is resumable. |
| 4102 | Client sequence gap; resume and resend. |

### Quotas

Active minutes are metered through `@freefall/billing` (`listening`/`thinking`/`acting` count,
takeover and disconnect do not). `usage.warning` is sent at 50/90/100 %. At 100 % with no grace
left, new actions are refused and the session ends with `quota_exhausted`; an in-flight action may
finish within the grace window. New sessions are refused at the handshake with `quota_exhausted`.

## HTTP API

| Method | Path | Who |
| --- | --- | --- |
| GET | `/healthz`, `/readyz` | anyone |
| GET | `/metrics` | anyone, or `FREEFALL_METRICS_TOKEN` (Prometheus text) |
| POST | `/v1/workspaces` | operator token |
| GET / PATCH | `/v1/workspaces/:workspaceId` | member / admin (model config is residency-checked) |
| GET / PUT | `/v1/workspaces/:workspaceId/policy` | member / admin (applies to live sessions) |
| GET / POST | `/v1/workspaces/:workspaceId/seats` | admin |
| PATCH / DELETE | `/v1/workspaces/:workspaceId/seats/:seatId` | admin (owner rules apply) |
| GET | `/v1/workspaces/:workspaceId/usage` | admin |
| GET | `/v1/workspaces/:workspaceId/audit` | admin |
| GET | `/v1/workspaces/:workspaceId/audit/export?format=jsonl\|csv` | admin |
| GET | `/v1/workspaces/:workspaceId/safety/flagged` | admin |
| GET | `/v1/providers` | member |
| GET | `/v1/me`, `/v1/me/export` | member |
| GET | `/v1/me/sessions`, `/v1/me/sessions/:sessionId/log` | member |
| DELETE | `/v1/me/sessions/:sessionId`, `/v1/me/history` | member |
| GET / POST | `/v1/me/recipes` | member (POST imports an exported recipe) |
| GET / DELETE | `/v1/me/recipes/:recipeId`, GET `/v1/me/recipes/:recipeId/export` | member |

Errors use `{"error": {"code", "message"}}` with `ErrorCode` values. Request bodies are JSON
(≤ 1 MiB) validated with zod.

## Privacy

- Audio and screen frames are processed in memory only and are never persisted or logged.
- Logs are structured JSON with ids, timings and codes; fields that could carry content
  (text, transcripts, payloads, tokens, secrets) are dropped by the logger.
- Session history is stored redacted by `@freefall/history`; retention follows the workspace
  policy and a purge job runs periodically.

## Tests

```bash
pnpm --filter @freefall/gateway typecheck
pnpm --filter @freefall/gateway test
```

Integration tests start the gateway on an ephemeral port with in-memory storage, a scripted
`MockProvider` planner, mock STT/TTS and no network access, and drive it with a real `ws` client:
typed and voice turns, barge-in, takeover, reconnect/replay, quota stop, residency refusal and the
admin API authorization matrix.
