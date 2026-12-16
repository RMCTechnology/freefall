# Freefall threat model (STRIDE)

Status: v1 (macOS beta), written with the security review in [REVIEW.md](./REVIEW.md).
Sources: [BRD](../BRD.md) "Safety, control and compliance", [ARCHITECTURE.md](../ARCHITECTURE.md), [CONTRACTS.md](../CONTRACTS.md) and the code.

## 1. What we protect

| Asset | Why it matters |
| --- | --- |
| The user's computer (input, apps, logged-in sessions) | The agent can click and type anything. An unintended irreversible action (send, pay, delete, publish) is the worst outcome. |
| Screen content, audio, frames | Personal and business data. Processed in memory only, never stored (NFR-07). |
| Credentials on screen (passwords, cards, IBANs, IDs) | Hard-blocked: never read, never typed. |
| Gateway secrets | JWT signing key, operator and metrics tokens, the platform's model vendor keys, per-customer model keys. |
| Tenant data | Workspaces, seats, policies, session logs, audit chain, recipes, usage. |
| Data residency | UK/EU Business and Enterprise workspaces must only reach in-region model endpoints (NFR-08). |
| Audit integrity | Hash-chained audit log for admins and compliance. |

## 2. Trust boundaries

```
 [User] ── voice / mouse / keyboard ──► macOS client ──(TB1: WSS, bearer JWT)──► Gateway ──(TB4: HTTPS)──► Model providers
                                          │   ▲                                   │  ▲
                        (TB2: loopback WS / native messaging)                     │  └── (TB5: HTTPS, bearer JWT) Admin console / SDK
                                          ▼   │                                   │
                                   Browser extension ◄── (TB3: untrusted page DOM)│
                                                                                  └── (TB6: HTTP/stdio) MCP server ◄── MCP clients
 Screen text (AX tree, DOM, frames) is untrusted data crossing TB3/TB1 into the planner prompt (TB7).
```

| Boundary | Crossing | Authentication |
| --- | --- | --- |
| TB1 client -> gateway | `session.start` / `session.resume` over WSS (TLS 1.3) | JWT (HS256 or RS256, `exp` required, `iss`/`aud` when configured) then an active seat in the workspace; resume by a 256-bit single-use token, plus a seat re-check |
| TB2 extension <-> client | Native messaging (browser-launched host) or `ws://127.0.0.1:47613` | Pairing code on first use, then mutual HMAC proofs over a per-connection nonce (R-02) |
| TB3 web page -> extension | DOM snapshot | None: page content is untrusted; blocklisted origins are never read or touched; sensitive fields are redacted in the page |
| TB4 gateway -> model providers | HTTPS | Keys from server env vars only, under the model-credential policy (R-01) |
| TB5 admin console / SDK -> gateway REST | HTTPS | JWT + seat; admin routes require an owner/admin seat; operator routes a separate token |
| TB6 MCP clients -> MCP server | stdio or HTTP | stdio: the launching process; HTTP: bearer token (required off loopback), Origin and Host checks (R-03) |
| TB7 screen text -> planner | Prompt | None: wrapped as untrusted data, scanned by the injection detector |

## 3. STRIDE by component

Each row lists the threat, the control(s) in the code, and the residual risk. "R-nn" refers to a finding fixed in this review.

### 3.1 macOS client (apps/macos)

| STRIDE | Threat | Controls | Residual |
| --- | --- | --- | --- |
| S | Another process forges input that looks like Freefall's own to suppress takeover | Per-launch random event marker plus source-PID check in the event tap (R-06) | A process with Input Monitoring could still read the marker from our events; the PID check covers that case |
| S | A local process impersonates the extension on the loopback bridge | Pairing code, allow-listed extension `Origin`, token proof (R-02) | The Swift bridge server is not implemented yet; it must verify `tokenProof`, answer `serverProof` and check `Origin` |
| T | Agent acts on a half-loaded screen | Settle detection before `action.result` (FR-08) | — |
| R | User disputes an action | Session log and hash-chained audit with confirmations/denials | — |
| I | Secure fields or blocklisted apps leak | AX secure fields never read; blocklisted apps excluded from the ScreenCaptureKit filter and masked; on-device redaction | macOS-only code is not compiled in CI (Linux) |
| D | Agent floods input | Server rate limit (300 actions/min), local halt flag | — |
| E | The agent drives a blocklisted app by AppleScript | Server guard (bundle-id policy) plus the client's script-target check (`checkScriptTargets`) | Scripts naming apps only by name depend on the client check |

### 3.2 Browser extension (apps/browser-extension)

| STRIDE | Threat | Controls | Residual |
| --- | --- | --- | --- |
| S | Local impostor on port 47613 receives the pairing token and drives the browser | Token never sent; HMAC proof; `paired` welcome over WS accepted only with a valid `serverProof` or a fresh pairing code (R-02) | First-time pairing by code cannot authenticate the peer (a squatter present at that moment can pose as the app); the user sees no "paired" state in the Freefall app |
| T | Web page script tampers with the extension | Content script checks `sender.id`; the background only accepts top-frame events; MV3 CSP `script-src 'self'` | — |
| I | Password-manager and banking origins are read | Built-in vault blocklist plus workspace blocklist; fail-closed for unparsable URLs; sensitive-field redaction | Pattern matching on field names can miss unlabeled sensitive fields |
| E | A page injects instructions | DOM text treated as data, injection detector, `derivedFromScreenText` guard escalation | Heuristic + model detection can be evaded |

### 3.3 Gateway (services/gateway)

| STRIDE | Threat | Controls | Residual |
| --- | --- | --- | --- |
| S | Forged or confused JWT (`alg:none`, HS/RS confusion, expired, wrong audience) | Algorithm chosen by configured key type, `none` rejected, constant-time HMAC, `exp` required, `nbf`/`iss`/`aud` checked | Both HS256 and RS256 may be enabled at once by configuration |
| S | Unverified IdP email claims an invited (admin) seat | `email` dropped when `email_verified` is false (R-05) | IdPs that omit `email_verified` are trusted |
| S | Stolen resume token hijacks a session | 256-bit token, stored hashed, rotated on every resume, replay bounded by the resume window; seat re-check on resume (R-10) | A token stolen within the window still resumes (bearer semantics; TLS protects it in transit) |
| T | Client loosens policy | Merge rules: allowlist intersection, blocklist union, booleans AND; confirmations cannot be disabled for confirmation risks | — |
| R | Admin changes are deniable | Audit records for policy, seat and model-config changes | — |
| I | Cross-tenant reads | Path workspace must equal token workspace; seat is authoritative; history and recipe reads filtered by owner and workspace; deletion scoped to the token's workspace (R-07) | — |
| I | Server secrets exfiltrated through admin-controlled model config | Model-credential policy (R-01): `apiKeyEnv` limited to provider vars, `FREEFALL_MODEL_KEY_*` or an operator allowlist; platform keys only to trusted hosts; checked on save, at handshake and at key resolution | An admin can still point a model at an arbitrary URL with a workspace-dedicated key (by design) or with no key (SSRF to internal hosts: restrict egress at the network layer) |
| I | Content in logs or telemetry | Logger drops content-like keys and masks secrets, card numbers and emails in error messages (R-08); telemetry validated content-free | Free text in third-party error messages is truncated and masked, not removed |
| D | Message floods, slow consumers, huge frames | Max payload, inbound rate limit, video fps cap, backpressure drop, handshake timeout | Single-process in-memory state |
| E | Member reaches admin routes | Admin routes check the seat role; owner-only operations protected; last owner kept | — |

### 3.4 agent-core and safety (packages/agent-core, packages/safety)

| STRIDE | Threat | Controls | Residual |
| --- | --- | --- | --- |
| T | An action reaches the client without the gate | Single dispatch path: `#executeAction` -> `ActionGate.evaluate` (classify -> hard block -> guard -> confirmation) -> `#dispatch`; speculative steps re-gated when released; retries reuse the original decision and never apply to irreversible actions; teaching mode refuses actions; held confirmations are re-dispatched with the same or stricter decision | Fallback-point retries click coordinates the gate saw as the ref's centre |
| E | Prompt injection from screen text | Untrusted-data wrapping, system prompt rule, injection detector with user prompt, `derivedFromScreenText` / `injectionFlagged` escalate to explicit confirmation, intent check, guard model veto | An always-approving user can still consent to an injected action |
| E | Guard model failure | Irreversible actions blocked on guard timeout/error (fail closed) | Degraded mode blocks every irreversible action |

### 3.5 Recipes (packages/recipes + gateway)

| STRIDE | Threat | Controls | Residual |
| --- | --- | --- | --- |
| E | A member plants a shared recipe that runs as a colleague's instruction | Shared scope writes are admin-only (R-04) | Admins are trusted to curate shared recipes |
| E | Screen text captured in a recipe is replayed as a user instruction | Recipe text scanned with the injection detector before each run; element labels framed as screen data hints (R-04); every step still passes the gate | Heuristic scan can be evaded |

### 3.6 Providers and residency (packages/providers, packages/voice)

| STRIDE | Threat | Controls | Residual |
| --- | --- | --- | --- |
| I | Data leaves the region | Residency check on every configured and fallback model, on STT/TTS, at save and at handshake; global vendor hosts never qualify | Region and hosting of custom endpoints are declared by the admin, not verified |
| I | Keys sent to the wrong host | Credential policy (R-01) in the registry and in voice adapters | — |

### 3.7 MCP server (services/mcp-server)

| STRIDE | Threat | Controls | Residual |
| --- | --- | --- | --- |
| S | A web page (cross-site or DNS rebinding) drives the loopback MCP endpoint and so the user's Mac | Requests with any `Origin` refused unless allow-listed; loopback bindings accept loopback `Host` names only (R-03); bearer token required off loopback | Local processes can still call an unauthenticated loopback endpoint (set `FREEFALL_MCP_HTTP_TOKEN`) |
| E | MCP caller approves its own irreversible actions | No API to send confirmations or injection answers; only the human on the Mac approves | — |

### 3.8 Admin console (apps/admin)

| STRIDE | Threat | Controls | Residual |
| --- | --- | --- | --- |
| S/E | CSRF / clickjacking of admin actions | Bearer tokens (no cookies), CORS allowlist without credentials, `frame-ancestors 'none'` and `X-Frame-Options: DENY` on API responses (R-09) | Hosting of the console must set its own CSP |

## 4. Abuse cases checked end to end

1. Injected email text tells the agent to forward mail: alert raised, user asked, action escalated to explicit confirmation (e2e scenario).
2. Agent asked to type a password, card number or IBAN: hard block with hand-off (safety tests, e2e).
3. User grabs the mouse mid-task: local halt, `user.takeover`, in-flight actions cancelled (e2e, Swift tests).
4. Admin of workspace A tries to read workspace B or forge an owner role: 403 (gateway tests).
5. Admin tries to exfiltrate the JWT secret through `apiKeyEnv`: 400 on save, refused at handshake, no key resolved (R-01 tests).
6. Local process squats the bridge port: extension never reveals the token and refuses the peer (R-02 tests).
7. Web page uses DNS rebinding against the MCP endpoint: 403 (R-03 tests).
