# Freefall contracts

Protocol version **1.0** (`PROTOCOL_VERSION`). The source of truth is `packages/protocol/src/*.ts` (zod schemas + inferred types). JSON Schema mirrors for Swift and the browser extension are generated into `packages/protocol/schema/*.json` (`pnpm schema`; a test fails if they are stale). This document is the human-readable spec.

## 1. Transport

- Client ↔ gateway: one WebSocket per session at `wss://<region-host>/v1/session` (`WS_SESSION_PATH`), TLS 1.3 (NFR-09).
- **Text frames** carry JSON control messages (section 2). **Binary frames** carry media (section 3).
- WebSocket ping/pong every 10 s for liveness; no application heartbeat.
- Receivers strip unknown fields, and answer unknown message types with a non-fatal `error` (`unsupported_message`) without closing. `decodeClientMessage` / `decodeServerMessage` return `{ ok:false, reason:"unknown_type" }` for this case.
- Versioning: additive changes (optional fields, new message types, new enum values only where receivers tolerate them) keep `1.x`. Renames, removals and retypes bump the major. `session.start.protocolVersion` carries the client's version; the gateway rejects unsupported majors with `error protocol_version_unsupported` (fatal).

## 2. Envelope and sequencing

```json
{ "type": "action.request", "seq": 57, "ts": 1797415200123, "sessionId": "sess_8f2", "ack": 41, "payload": { } }
```

| Field | Rule |
| --- | --- |
| `type` | Dotted message name; discriminator. |
| `seq` | Per direction, starts at 1, +1 per JSON message, continues across `session.resume`. Binary frames do not consume `seq`. Handshake messages (`session.start`, `session.resume`) and errors sent before a session exists use `seq: 0` and are outside the sequence. |
| `ts` | Sender wall clock, Unix epoch ms. |
| `sessionId` | Required in practice on every message after `session.ready` (schema-optional because `session.start` has none). |
| `ack` | Optional: highest peer `seq` processed. Lets the peer trim its `ReplayBuffer`. Send at least every 20 messages or 1 s. |
| `payload` | Type-specific body. |

Helpers: `makeClientMessage(type, payload, {seq, ts?, sessionId?, ack?})`, `makeServerMessage(...)` (validate + apply defaults), `encodeMessage`, `decodeClientMessage`, `decodeServerMessage`, `SeqCounter`, `ReplayBuffer`.

## 3. Binary media frames

20-byte big-endian header + payload (`binary.ts`: `encodeMediaFrame`, `decodeMediaFrame`):

| Offset | Size | Field | Notes |
| ---: | ---: | --- | --- |
| 0 | 1 | version | `1` |
| 1 | 1 | kind | `1` AUDIO_IN, `2` VIDEO_JPEG, `3` AUDIO_OUT |
| 2 | 2 | flags | bit 0 `END` (last frame of utterance/stream) |
| 4 | 4 | streamId | uint32 |
| 8 | 4 | seq | uint32, per stream, from 0 |
| 12 | 8 | timestamp | uint64 epoch ms (capture time) |
| 20 | n | payload | |

| Kind | Direction | Payload | Correlation |
| --- | --- | --- | --- |
| AUDIO_IN | client → gateway | PCM16LE, 16 kHz, mono, 20 ms (640 B) recommended | `streamId` = `audio.control.streamId` |
| VIDEO_JPEG | client → gateway | JPEG, masked on device | `seq` = `FrameMeta.frameSeq` of the immediately preceding `observation.frame.meta` |
| AUDIO_OUT | gateway → client | PCM16LE, 24 kHz, mono | `streamId` = `agent.say.audioStreamId`; `END` on last chunk |

Max frame size `MAX_BINARY_FRAME_BYTES` = 1 MiB. Video bitrate ≤ 2 Mbps (NFR-05). Media is never persisted.

## 4. Client → gateway messages

| Type | Payload (key fields) | Notes |
| --- | --- | --- |
| `session.start` | `protocolVersion`, `authToken`, `workspaceId`, `locale` (`en`/`tr`/`auto`), `mode` (`act`/`teach`), `client` (`platform`, versions, display), `capabilities` (`accessibility`, `screenRecording`, `microphone`, `browserExtension{available,browsers}`, `axDiff`, `audioOutput`, `overlays`, `scripts`, `maxFps`), `appPolicy` (`appAllowlist`, `appBlocklist`) | First message on a fresh socket. |
| `session.resume` | `resumeToken`, `lastSeq` (highest server seq processed) | First message on a reconnect socket. |
| `text.input` | `utteranceId`, `text` | Typed instruction (FR-05); same as a final transcript. |
| `audio.control` | `event` (`vad.start`/`vad.end`/`mute`/`unmute`), `utteranceId?`, `streamId?`, `at` | `vad.start` during speaking/acting = barge-in. |
| `observation.ax` | `{kind:"snapshot", snapshot: AXSnapshot, requestId?}` or `{kind:"diff", diff: AXDiff, requestId?}` | |
| `observation.dom` | `snapshot: DomSnapshot`, `requestId?` | Relayed from the extension. |
| `observation.frame.meta` | `frame: FrameMeta` | Precedes each VIDEO_JPEG frame. |
| `observation.settled` | `actionId?`, `settledAt`, `durationMs`, `signal` (`ax`/`frames`/`dom`/`timeout`), `snapshotId?` | Spontaneous or post-action settle. |
| `action.result` | `actionId`, `status` (`ok`/`failed`/`blocked`/`cancelled`/`timeout`), `error?{code,message}`, `latencyMs`, `settledAt?`, `resolvedBy?` | **Exactly one per `action.request`.** |
| `user.takeover` | `source` (`mouse`/`keyboard`), `at`, `haltLatencyMs?` | Sent after input already halted locally. |
| `user.resume` | `at` | |
| `user.stop` | `source` (`button`/`escape_twice`/`hotkey`/`voice`/`menu`), `at` | Ends the session (FR-01). |
| `confirmation.response` | `actionId`, `approved`, `via` (`click`/`key`/`countdown_elapsed`/`voice`) | |
| `injection.response` | `alertId`, `proceed`, `via` | Answer to `injection.alert`. |
| `recipe.list` / `recipe.save` / `recipe.run` / `recipe.delete` | `requestId` + (`name`, `description?`, `sessionId?`, `params?`) / (`recipeId` or `name`, `args`) / `recipeId` | FR-16. |
| `mode.set` | `mode` | Act ↔ teach (FR-15). |
| `locale.set` | `locale` | Mid-session language switch (FR-04). |

## 5. Gateway → client messages

| Type | Payload (key fields) | Notes |
| --- | --- | --- |
| `session.ready` | `sessionId`, `resumeToken` (rotated each time), `resumed`, `lastClientSeq`, `limits` (`SessionLimits`), `plan` (`PlanState`), `policy` (`EffectivePolicy`), `mode`, `locale` | |
| `transcript.partial` / `transcript.final` | `utteranceId`, `text`, `lang` (`en`/`tr`), `confidence?` | Captions and log. |
| `agent.say` | `utteranceId`, `text`, `lang`, `audioStreamId?`, `interruptible`, `actionId?` | Text always present; audio follows as AUDIO_OUT. |
| `agent.say.cancel` | `utteranceId` | Stop playback now. |
| `agent.state` | `state` (`idle`/`listening`/`thinking`/`acting`/`speaking`/`awaiting_confirmation`/`awaiting_user`/`paused`/`teaching`) | Status pill. |
| `plan.update` | `planId`, `revision`, `goal`, `steps[{id,description,status}]`, `reason` | Full replacement. |
| `action.request` | `actionId`, `planStepId?`, `action`, `actionClass`, `riskCategory`, `requiresConfirmation`, `confirmationSeconds`, `confirmationMode`, `description`, `expectSettle`, `timeoutMs` | Only sent after the guard allowed it. |
| `action.cancel` | `actionId`, `reason` | Client still sends `action.result cancelled` if not finished. |
| `confirmation.resolve` | `actionId`, `approved`, `via:"voice"` | Voice decision relayed to the client. |
| `perception.request` | `{kind:"ax.snapshot", scope, maxDepth?, maxNodes?}` / `{kind:"frames.start", fps 2–10, region?, displayId?, reason}` / `{kind:"frames.stop"}` / `{kind:"dom.snapshot", tabId?}`, each with `requestId` | Responses echo `requestId`. |
| `overlay.show` / `overlay.clear` | `overlayId`, `items[]` (`highlight`/`pointer`/`caption` with `OverlayAnchor` = `{ref}`/`{domRef,tabId?}`/`{rect}`/`{point}`), `ttlMs?` | Teaching mode. |
| `usage.warning` | `threshold` (50/90/100), `minutesUsed`, `minutesIncluded`, `periodEnd` | FR-19. |
| `guard.veto` | `actionId?`, `reason`, `ruleId?`, `riskCategory?`, `handoff` | Nothing reached the screen. |
| `injection.alert` | `alertId`, `source` (`ax`/`dom`/`frame`), `excerpt` (≤ 300 chars), `ref?`, `score`, `awaitingUser` | |
| `session.ended` | `reason`, `activeMinutes`, `actionCount` | Then the gateway closes the socket (code 1000). |
| `error` | `code` (`ErrorCode`), `message`, `retryable`, `fatal`, `relatesToSeq?`, `requestId?` | `fatal` → socket closes (code 4000 + reason). |
| `recipe.list.result` / `recipe.saved` / `recipe.deleted` | `requestId` + `recipes[]` / `recipe` / `recipeId` | |

## 6. Observation model

- **Coordinates**: global display points, origin top-left of the primary display, y down (AX convention). DOM `rect`s are CSS pixels in the tab viewport; `DomSnapshot.viewportOrigin` maps them to screen points when known.
- **`AXNode`**: `ref` (`e<n>`, client-allocated, unique per session, stable for the same element across snapshots), `role`, `subrole?`, `label?` (AXTitle → AXDescription → linked title), `value?` (always a string; ≤ 2000 chars, `valueTruncated`), `description?`, `placeholder?`, `identifier?` (AXIdentifier), `frame{x,y,w,h}`, `enabled`, `focused`, `selected?`, `expanded?`, `secure` (secure field ⇒ `value` absent; enforced by schema), `actions[]` (raw AX action names), `children[]`.
- **`AXSnapshot`**: `snapshotId`, `app` (`AppContext{bundleId,name,pid,windowTitle?}`), `focusedRef?`, `root`, `capturedAt`, `truncated` (cap `MAX_AX_NODES` = 1500), `nodeCount?`.
- **`AXDiff`**: chain of `snapshotId`/`baseSnapshotId`; `changes[]` of `add{parentRef,index?,node}`, `remove{ref}`, `update{ref,patch}`. If the server lacks the base, it replies with `perception.request ax.snapshot`.
- **`DomSnapshot`/`DomNode`**: `ref` (`d<n>`, unique per tab document), `tag`, `role?`, `name?` (accessible name), `value?`, `href?`, `inputType?`, `rect`, flags, `children[]`. Password inputs: `redacted:true`, no `value` (schema-enforced). Only meaningful nodes are included (cap `MAX_DOM_NODES` = 2500).
- **`FrameMeta`**: `frameSeq`, `capturedAt`, `width`, `height`, `scale` (px/pt), `displayId`, `region`, `app?`, `maskedRegions[]`, `byteLength`, `changeRatio?`, `requestId?`.

## 7. Actions

`Target` is exactly one of `{ref}`, `{point}`, `{ref, fallbackPoint}`.

| `type` | Fields |
| --- | --- |
| `click` | `target`, `button` (`left`), `clickCount` 1–3 (1), `modifiers?` |
| `type` | `target?`, `text` (≤ 10 000), `clearFirst` (false) |
| `key` | `keys` (one chord, e.g. `["cmd","s"]`; modifiers `cmd ctrl alt shift fn`, `NAMED_KEYS`, or one printable char), `repeat?` |
| `scroll` | `target?`, `dx` (0), `dy` (0) in points; positive `dy` scrolls towards the end |
| `drag` | `from`, `to`, `durationMs?` |
| `menu` | `path` (e.g. `["File","Export…"]`), `bundleId?` |
| `launch` | `bundleId` and/or `appName` |
| `script` | `language` (`applescript`/`jxa`/`shortcut`/`url`), `source`, `input?` — needs policy `allowScripts` |
| `wait` | `ms` ≤ 30 000 |
| `settle` | `timeoutMs?` |
| `browser.navigate` | `url`, `tabId?`, `newTab?` |
| `browser.click` | `ref` (DOM), `tabId?` |
| `browser.fill` | `ref` (DOM), `value`, `tabId?`, `submit?` |

`ActionClass`: `read | reversible | irreversible`. `RiskCategory`: `none | send | submit | delete | purchase | publish | settings_change | credential | payment`. `CONFIRMATION_RISKS` always confirm; `HARD_BLOCKED_RISKS` (`credential`, `payment`) are never executed (`guard.veto handoff:true`). Default countdown `DEFAULT_CONFIRMATION_SECONDS` = 3.

**Confirmation semantics.** `countdown`: the client shows the countdown; if it elapses without objection the client sends `confirmation.response{approved:true, via:"countdown_elapsed"}` and executes. `explicit`: the client waits (up to `timeoutMs`) for a click/key/voice approval. Any "no"/stop/Esc/takeover → `confirmation.response{approved:false}` (if decided on the client) and `action.result{status:"cancelled", error.code:"user_denied"}`. Whichever of `confirmation.response` (client) and `confirmation.resolve` (server, voice) comes first wins; the client's `action.result` is authoritative.

**Execution rules (client).** Resolve `ref` against the latest AX tree; if it no longer resolves, use `fallbackPoint`; else fail with `target_not_found`. Never type into a secure field (`secure_field`) or act in a blocklisted app (`app_blocked`). Honour `MAX_ACTIONS_PER_MINUTE`. `latencyMs` = receipt (or approval) → input dispatched.

## 8. Domain contracts

`workspace.ts`: `Workspace{id,name,plan,region,modelConfig,defaultLocale,...}`, `ModelConfig{planner,guard,voice,tts?,injection?,vision?}` of `ModelRef{provider,model,hosting,endpoint?,region?,apiKeyEnv?}`, `Policy{appAllowlist,appBlocklist,confirmation{defaultMode,defaultSeconds,overrides[]},allowScripts,allowFrameStreaming,retention{historyDays,auditDays}}`, `Seat`, `UsageSummary`, `PLAN_INCLUDED_MINUTES`, `AuditRecord`, `SessionLogEntry`, `SessionSummary`, `TelemetrySpan` (+ `SPAN_NAMES`). `recipes.ts`: `Recipe{id,name,params[],steps[]}`, `RecipeStep{action,locators,expectedApp?,actionClass,riskCategory}`, `{{param}}` templating (`RECIPE_PLACEHOLDER`).

Policy merge (gateway): allowlist = intersection when both non-empty, else the non-empty one; blocklist = union; booleans = AND; confirmation = the longer/explicit setting wins.

## 9. Browser extension bridge

The extension connects to `ws://127.0.0.1:47613/freefall-bridge` (`BRIDGE_PORT`, `BRIDGE_PATH`) using the same envelope. Handshake: `bridge.hello{browser, extensionVersion, pairingToken? | pairingCode?}` → `bridge.welcome{status:"paired", pairingToken}` or `{status:"rejected", reason}`. The client accepts loopback connections only, checks `Origin` against allow-listed extension ids, and shows a 6-digit pairing code on first use. A stored pairing is mutually authenticated (security review R-02): the extension sends `clientNonce` + `tokenProof = HMAC-SHA256(token, "freefall-bridge-hello-v1\n" + nonce)` instead of the raw token, and the client answers `bridge.welcome{status:"paired", pairingToken, serverProof}` with `serverProof = HMAC-SHA256(token, "freefall-bridge-welcome-v1\n" + nonce)` (helpers: `newBridgeNonce`, `bridgeProof`, `proofsEqual`). Over the loopback WebSocket the extension accepts `paired` only with a valid `serverProof` or right after the user typed a pairing code.

- Extension → client: `bridge.hello`, `bridge.tab{tabId,url,title,status}`, `observation.dom`, `action.result`.
- Client → extension: `bridge.welcome`, `perception.request` (`dom.snapshot`), `action.request` (`browser.*` only), `action.cancel`.

The client relays `observation.dom` and `action.result` to the gateway, renumbering `seq` and setting `sessionId`.

## 10. HTTP API (gateway)

All JSON, `Authorization: Bearer <token>`; errors are `HttpErrorBody{error{code,message}}`. Route templates in `ROUTES`, built with `buildPath`.

| Method + route | Body / query | Response |
| --- | --- | --- |
| `GET /healthz`, `GET /readyz` | — | `HealthResponse` |
| `GET /v1/workspaces/:workspaceId` | — | `Workspace` |
| `PATCH /v1/workspaces/:workspaceId` | `WorkspaceUpdate` | `Workspace` |
| `GET` / `PUT /v1/workspaces/:workspaceId/policy` | `PolicyUpdate` | `Policy` |
| `GET` / `POST /v1/workspaces/:workspaceId/seats` | `SeatInvite` | `SeatListResponse` / `Seat` |
| `PATCH` / `DELETE /v1/workspaces/:workspaceId/seats/:seatId` | `SeatUpdate` | `Seat` / 204 |
| `GET /v1/workspaces/:workspaceId/usage` | — | `UsageResponse` |
| `GET /v1/workspaces/:workspaceId/audit` | `AuditQuery` | `AuditListResponse` |
| `GET /v1/workspaces/:workspaceId/audit/export` | `AuditExportQuery` | NDJSON or CSV download |
| `GET /v1/providers` | — | `ProviderListResponse` |
| `GET /v1/me/sessions` | `cursor`, `limit` | `SessionListResponse` |
| `GET /v1/me/sessions/:sessionId/log` | — | `SessionLogResponse` |
| `DELETE /v1/me/sessions/:sessionId`, `DELETE /v1/me/history` | — | 204 |
| `GET /v1/me/recipes`, `DELETE /v1/me/recipes/:recipeId` | — | `RecipeListResponse` / 204 |

Workspace admin routes require an `owner`/`admin` seat. `AuthClaims{userId,workspaceId,role,email?,expiresAt}` is what the gateway derives from a token.

## 11. In-process ports (server)

Defined in `ports.ts`; consumers depend on interfaces only.

| Interface | Implemented by | Key methods |
| --- | --- | --- |
| `LlmProvider` | providers | `stream(LlmRequest, signal) → AsyncIterable<LlmStreamEvent>` (`text.delta`, `tool_call`, `done`, `error`) |
| `SttProvider` / `SttStream` | providers | `open({locale, sampleRate:16000})`; `write`, `end`, `abort`, `events` |
| `TtsProvider` | providers | `synthesize(text, {lang, sampleRate:24000}, signal) → AsyncIterable<Uint8Array>` |
| `ProviderRegistry` | providers | `llm(ref)`, `stt(ref)`, `tts(ref)` |
| `ActionGuard` | safety | `evaluate(GuardInput) → GuardDecision{verdict, actionClass, riskCategory, confirmationMode, confirmationSeconds, reason, handoff, decidedBy, latencyMs}` |
| `InjectionDetector` | safety | `scan(texts[]) → InjectionFinding[]` |
| `PerceptionStore` | perception | `applyAx`, `applyDom`, `getAxNode`, `getDomNode`, `currentApp`, `render`, `describeTarget`, `drainNewTexts`, `needsFrames` |
| `VoiceSession` | voice | `handleAudioControl`, `handleAudioFrame`, `speak`, `cancelSpeech`, `setLocale`, `events`, `close` |
| `UsageMeter` | billing | `checkQuota`, `recordActivity → thresholds crossed`, `summary` |
| `HistoryStore`, `AuditSink` | history | append/list/get/delete/purge; append/query/export |
| `TelemetrySink` | telemetry | `record`, `start(name) → end()`, `flush` |
| `RecipeStore` | recipes | `list`, `get`, `findByName`, `save`, `delete` |
| `WorkspaceDirectory`, `OutboundChannel` | gateway | `getWorkspace`, `getPolicy`; `send(type, payload)`, `sendMedia(frame)` |
| `AgentSession`, `AgentSessionFactory` | agent-core | `createAgentSession(ctx, out, deps)`; `handleMessage`, `handleMedia`, `suspend`, `resume`, `close` |

Responsibility split: the gateway handles `session.start`/`session.resume` (auth, quota via `UsageMeter.checkQuota`, policy merge, `session.ready`) and passes every other validated message to `AgentSession.handleMessage`. agent-core writes the session log and audit records for agent events and calls `UsageMeter.recordActivity`.

## 12. Sequence examples

`C` = client, `G` = gateway/agent. Envelope fields omitted except where relevant.

### 12.1 Normal turn

```
C→G session.start {workspaceId, locale:auto, capabilities, appPolicy}         seq 0 (handshake)
G→C session.ready {sessionId, resumeToken, lastClientSeq:0, limits, plan}     seq 1
C→G observation.ax {kind:snapshot, snapshot:{snapshotId:"ax-1", app:Mail}}   seq 1
C→G audio.control {event:vad.start, utteranceId:"u1", streamId:1}            seq 2
C→G [AUDIO_IN streamId 1, seq 0..n]
G→C transcript.partial {u1, "reply to Ay"}                                   (planner primed)
C→G audio.control {event:vad.end, utteranceId:"u1"}
G→C transcript.final {u1, "reply to Ayşe and say I'll call tomorrow", lang:en}
G→C agent.state {thinking}
G→C plan.update {revision:0, steps:[open message, reply, type, send]}
G→C action.request {actionId:"a1", click {ref:"e88"}, reversible, none, requiresConfirmation:false}
C→G observation.ax {kind:diff, baseSnapshotId:"ax-1", snapshotId:"ax-2"}
C→G action.result {a1, ok, latencyMs:14, settledAt}
G→C action.request {a2, key ["cmd","r"]} … action.request {a3, type {ref:"e140"}, text}
C→G action.result {a2 ok} … {a3 ok}
(then the confirmation flow 12.4 for Send)
```

### 12.2 Barge-in

```
G→C agent.say {utteranceId:"s4", text:"Sending it now", audioStreamId:4} + [AUDIO_OUT 4…]
G→C action.request {a7, click Send, send, requiresConfirmation:true, confirmationSeconds:3}
C→G audio.control {vad.start, utteranceId:"u2"}      ← client already stopped playback locally
G→C agent.say.cancel {s4}
G→C action.cancel {a7, reason:barge_in}
C→G action.result {a7, cancelled, error:{code:user_denied}}
G→C transcript.final {u2, "wait, add Mehmet in cc"}
G→C plan.update {revision:3, reason:barge_in, steps:[…add cc…, send]}          (≤ 500 ms after vad.start)
```

### 12.3 Takeover

```
G→C action.request {a12, type {ref:"e30"}, text:"…"}
(user moves the mouse; event tap halts injection in ≤ 50 ms)
C→G action.result {a12, cancelled, error:{code:user_takeover}}
C→G user.takeover {source:mouse, haltLatencyMs:9}
G→C agent.state {paused}
… user works …
C→G user.resume {}
C→G observation.ax {kind:snapshot}                     ← fresh state after user changes
G→C agent.state {thinking} → planning continues
```

### 12.4 Confirmation

```
G→C action.request {a20, click {ref:"e5"} "Send", irreversible, send,
                    requiresConfirmation:true, confirmationSeconds:3, confirmationMode:countdown}
G→C agent.say {text:"I'll send the email to Ayşe in 3 seconds. Say stop to cancel.", actionId:a20, interruptible:false}
G→C agent.state {awaiting_confirmation}
(countdown elapses, no objection)
C→G confirmation.response {a20, approved:true, via:countdown_elapsed}
C→G action.result {a20, ok, settledAt}

Explicit + voice variant:
G→C action.request {a21, delete…, confirmationMode:explicit, confirmationSeconds:5}
C→G [user says "yes, delete it"] → G→C confirmation.resolve {a21, approved:true, via:voice}
C→G action.result {a21, ok}

Hard block:
G→C guard.veto {reason:"Entering a card number is done by you", riskCategory:payment, handoff:true}
G→C agent.state {awaiting_user}
```

### 12.5 Reconnect (resume)

```
(socket drops; G has sent up to seq 120, C processed up to 118; C sent up to 64, G processed 63)
C→G [new socket] session.resume {resumeToken:"rt_7", lastSeq:118}               seq 0 (handshake)
G→C (replay) seq 119, seq 120 — the original messages, unchanged
G→C session.ready {resumed:true, resumeToken:"rt_8", lastClientSeq:63}          seq 121
C→G (replay) seq 64 — the original message, unchanged
C→G next new message                                                            seq 65
… normal flow continues; target total ≤ 2 s (NFR-06) …
Failure: resume token unknown/expired or replay gap (ReplayBuffer.since() returned undefined)
  → G→C error {code:resume_failed, fatal:true} with seq 0; the client starts a new session.
```

Ordering rule: each side processes a message only if its `seq` is exactly one more than the last processed `seq` (or `seq: 0` for handshake/pre-session errors); duplicates (`seq` ≤ last processed) are dropped. The client keeps its `lastSeq` from before the drop until replay completes. The gateway sends replayed messages *before* `session.ready{resumed:true}` so `seq` stays strictly increasing on the wire; the client treats the arrival of `session.ready` as the end of the replay and then replays its own unacknowledged messages (`seq > lastClientSeq`).

### 12.6 Teaching mode

```
C→G mode.set {mode:teach}
G→C agent.state {teaching}
C→G text.input {"how do I export this as PDF?"}
G→C overlay.show {overlayId:"o1", items:[{highlight, anchor:{ref:"e12"}}, {caption, text:"Open the File menu"}]}
G→C agent.say {text:"Click File, then Export as PDF."}
C→G observation.ax {diff}                                 (user clicks File)
G→C overlay.show {overlayId:"o1", items:[{pointer, anchor:{ref:"e57"}, label:"Export as PDF…"}]}
G→C overlay.clear {}
```

No `action.request` is ever sent in teach mode.
