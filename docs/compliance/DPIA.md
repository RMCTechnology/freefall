# Data Protection Impact Assessment (DPIA) - DRAFT

> **Status: DRAFT. Requires legal and DPO review before beta (BRD: "DPIA before beta").**
> Placeholder product name: "Freefall". Controller/processor roles are proposed, not agreed.
> Statements marked **[OPEN]** are not yet guaranteed by the code or by an executed contract.

Scope: UK GDPR, EU GDPR (NFR-10), data residency (NFR-08), privacy by default (NFR-07).
Sources: `docs/ARCHITECTURE.md` (sections 1, 7, 8, 9), `docs/CONTRACTS.md`, BRD "Safety, control and compliance".

## 1. Processing description

### 1.1 Purpose
Freefall is a real-time voice computer-use agent. The user speaks; the agent reads the focused app's accessibility (AX) tree (and, as a fallback, masked screen frames), plans, and performs mouse/keyboard actions on the user's Mac. Irreversible actions pause for confirmation; credential and payment actions are hard-blocked and handed back to the user.

### 1.2 Components and data flow
1. **macOS client** captures microphone audio, AX snapshots/diffs, optional browser DOM (via a loopback bridge to a browser extension; the extension never talks to the gateway), and optional JPEG frames. It redacts locally (secure fields carry no value; blocklisted apps are not read and are masked in frames) and holds no model credentials.
2. **Gateway** (WebSocket `/v1/session`, plus HTTP admin API) authenticates, enforces policy and quota, and relays to agent-core.
3. **agent-core** keeps perception state in memory and calls provider-neutral ports: STT, planner LLM, guard model, injection detector, optional vision model, TTS.
4. **Model providers** are selected per workspace (`ModelConfig`; `ModelRef.hosting` = cloud, eu_hosted, on_prem, on_device).
5. **history** stores the session text log (FR-17) and content-free audit records (FR-20); **telemetry** stores content-free spans.

### 1.3 Roles (proposed)
| Party | Proposed role |
| --- | --- |
| Customer organisation (Business/Enterprise) | Controller |
| RMC Technology | Processor for workspace data; controller for account, billing and service-security data |
| Model providers | Sub-processors of RMC (see `dpa-checklist.md`, `privacy-whitepaper.md` subprocessor table) |
| Personal-tier individual | Controller of their own content; RMC controller for account data **[OPEN: confirm with counsel]** |

### 1.4 Data subjects
Users (employees or individuals); third parties whose data appears on the user's screen or in speech (email correspondents, customers, colleagues); workspace admins.

## 2. Data inventory

| Data | Source | Leaves device? | Processed where | Stored? | Notes |
| --- | --- | --- | --- | --- | --- |
| Audio (mic, 16 kHz PCM16, 20 ms frames) | Client | Yes, while session live (`AUDIO_IN`) | Client memory, gateway memory, STT provider | Never (architecture) | Local VAD only gates events; agent speech returns as 24 kHz PCM16 |
| Screen frames (JPEG, 2-10 fps, event-driven) | Client, only when `allowFrameStreaming` and AX is insufficient | Yes, masked | Client, gateway memory, vision model | Never (architecture) | Blocklisted-app windows and marked regions masked on device (`maskedRegions`) |
| AX text (roles, labels, values, positions) | Client | Yes | Gateway memory, planner/guard | Not as such | Secure fields have no value; values capped at 2000 chars, 1500 nodes. May contain personal data of third parties |
| Browser DOM text | Extension via client | Yes | As AX | Not as such | Password inputs carry no value (redacted); 2500 node cap |
| Transcripts and agent replies, action descriptions (session log) | STT, planner | n/a | history | Yes, per `Policy.retention.historyDays` (0 = off); user can delete | Free text; may incidentally contain personal data |
| Audit records | Guard/safety/client | n/a | history | Yes, `retention.auditDays` | Content-free summaries by design |
| Telemetry spans | All services | n/a | telemetry | Yes | Content-free by schema (NFR-12); includes ids and latencies |
| Account and workspace data (seat email/role, plan, region, policy, usage minutes) | Admin console | n/a | gateway | Yes | |
| Recipes (teaching mode) | User | n/a | RecipeStore | Yes, until deleted | Steps hold action descriptions, element locators and parameters; parameters may contain text the user typed **[OPEN: confirm parameters never capture secure-field content]** |
| Auth tokens, pairing tokens | Gateway/bridge | n/a | gateway | Not logged | Redacted in logs |

No special-category data is intentionally collected, but screen content and speech can incidentally contain it (health, union membership, etc.). Treat as reasonably foreseeable (Art. 9 risk) **[OPEN: counsel to decide whether an Art. 9(2) condition must be documented for enterprise customers]**.

## 3. Lawful bases (proposed)

| Activity | Controller | Basis |
| --- | --- | --- |
| Operating the agent for the user (audio, AX, frames, transcripts) | Customer (Business/Enterprise) | Art. 6(1)(b) contract with the user, or 6(1)(f) legitimate interests of the employer; consent is generally not appropriate in an employment context |
| Personal tier | User / RMC | Art. 6(1)(b); explicit permission prompts and in-product notices support transparency |
| Account, billing, quota | RMC | Art. 6(1)(b) |
| Audit log, security | RMC / customer | Art. 6(1)(f); Art. 6(1)(c) where required |
| Content-free telemetry | RMC | Art. 6(1)(f) |
| Third parties on screen | Customer/user | Art. 6(1)(f); minimised by in-memory processing and no retention |

A legitimate-interests assessment per row and an employee-monitoring position paper are **[OPEN]**.

## 4. Necessity and proportionality

- **Minimisation:** AX text first, frames only as fallback; frames are masked and 2-10 fps; no media retention; text log retention is configurable down to 0.
- **Purpose limitation:** data is used to execute the user's request; **[OPEN: contractual prohibition on provider training on customer data must be in every DPA]**.
- **Accuracy/transparency:** visible border and status pill, spoken and written step logs (BRD); see `ai-act-transparency.md`.
- **Storage limitation:** `historyDays`, `auditDays`; deletion by user.
- **Control:** takeover (<=50 ms), blocklist, confirmations, hard blocks.
- **Alternatives considered:** vision-only agent (rejected: more data leaves the device, higher cost); on-device-only (not yet feasible for planning; on_device hosting is supported in `ModelRef` where a customer provides it).
- **Rights:** access/erasure of the session log via history API; **[OPEN: end-to-end subject-access and erasure procedure including provider-side logs]**.

## 5. Risks and mitigations

| # | Risk | Likelihood | Severity | Mitigations (design) | Status |
| --- | --- | --- | --- | --- | --- |
| R1 | Screen/audio persisted accidentally (logs, crash dumps) | Medium | High | Architecture forbids writing frames/audio; telemetry content-free by schema | **[OPEN: automated test that no log sink receives media or AX text; crash-report scrubbing]** |
| R2 | Passwords, card numbers or secrets captured | Medium | High | Secure fields have no value (AX), DOM password redacted; blocklist of password managers/banks; hard block on credential/payment | Schema-enforced; **[OPEN: client-side redaction of non-secure fields that display secrets, e.g. API keys in a terminal]** |
| R3 | Provider retains or trains on data | Medium | High | DPAs, zero-retention terms, EU-hosted/on-prem options | **[OPEN: DPAs unsigned; provider retention settings unverified]** |
| R4 | Cross-border transfer outside UK/EU | Medium | High | Per-region deployments; `ModelRef.region`/`hosting` | **[OPEN: gateway-side enforcement that a uk/eu workspace cannot be configured with a non-compliant provider endpoint]**; SCCs/IDTA for US providers |
| R5 | Prompt injection causes unintended action | Medium | High | Untrusted-data block, injection detector, stricter guard for screen-derived actions, confirmations | Measured by the safety eval harness **[OPEN: release-gate thresholds]** |
| R6 | Agent takes irreversible action wrongly | Low | High | Action classes, guard model, confirmation pause (default 3 s countdown or explicit), takeover | Overrides cannot disable confirmations |
| R7 | Covert monitoring of employees | Medium | High | Visible border/pill, session logs, policy transparency; user can stop at any time | **[OPEN: admin cannot view live screen; confirm no such feature in admin console]** |
| R8 | Unauthorised access to session logs/audit | Low | High | Auth claims, per-workspace isolation, retention | **[OPEN: encryption at rest, access reviews]** |
| R9 | Transport interception | Low | High | TLS 1.3 required by NFR-09; loopback-only bridge | **[OPEN: verify enforcement, certificate pinning decision]** |
| R10 | Loss of availability or loss of control | Low | Medium | Reconnect/resume (30 s window), local takeover | |
| R11 | Incidental special-category data | Medium | Medium | Minimisation, no retention, region options | See section 2 |
| R12 | Bystander/third-party data (calls, meetings) | Medium | Medium | Audio captured only in live sessions; user notices | **[OPEN: guidance for recording-consent laws]** |

## 6. Residual risk (draft)
After mitigations and subject to closing the [OPEN] items, residual risk is assessed as **medium** for provider retention/transfer (R3, R4) and injection (R5), and **low** for the rest. Prior consultation with the ICO / lead EU authority (Art. 36) is **not** expected to be required if R3 and R4 are closed; DPO to confirm.

## 7. Review and sign-off

| Role | Name | Decision | Date | Signature |
| --- | --- | --- | --- | --- |
| Data Protection Officer | [placeholder] | [approve / approve with conditions / reject] | [date] | [signature] |
| Legal counsel | [placeholder] | | | |
| Security lead | [placeholder] | | | |
| Product owner | [placeholder] | | | |

Review triggers: new provider, new data type, new region, any change to retention, or new capability (e.g. frame streaming defaults). Next scheduled review: [date, at most 12 months].
