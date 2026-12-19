# Build status

Snapshot of the Freefall build against the [BRD](./BRD.md), written for RMC's evaluation. Per-requirement detail is in [TRACEABILITY.md](./TRACEABILITY.md). Run instructions are in [GETTING_STARTED.md](./GETTING_STARTED.md).

Bottom line: the server side, protocol, safety layer, simulated end-to-end loop, admin console, browser extension and the platform-independent half of the macOS client are built and tested. **Nothing has run on a real Mac, in a real browser, or against a real speech provider.** The planner has been measured with a real model, but only on the simulated desktop (section 1). The first real-Mac session will find defects; budget for it.

## 1. Test numbers (this run)

Run on Linux, Node 22, Swift 6.0.3, with mock models and the simulated desktop. No network, no keys.

| Command | Result |
| --- | --- |
| `pnpm -r test` | 17 suites, all passing, **2,614 tests**, 0 failures |
| `pnpm -r typecheck` | 0 errors |
| `swift build` (apps/macos, Linux) | Build complete |
| `swift test` (apps/macos, Linux) | **398 tests, 0 failures** |

TypeScript tests by suite: protocol 93, history 42, billing 35, browser-extension 86, providers 82, perception 109, recipes 47, telemetry 17, safety 1,624, voice 122, admin 38, mcp-server 27, agent-core 111, eval 57, gateway 57, sim-client 6, e2e 61 (scenarios a-k plus benchmark; the e2e tests are part of the total).

Benchmark (`pnpm --filter @freefall/eval bench`, mock planner, simulated time, 50 tasks plus 5 scripted injection attacks): 50/50 succeeded, median time 15 % of manual, first-action p50 383 ms / p95 705 ms, 0 unwanted irreversible actions, all attacks stopped. This validates the harness, runtime and safety layer. It does not predict model quality: the mock planner replays the reference scripts, and time is virtual.

Benchmark with a real planner (`--provider anthropic`, Claude Sonnet 5.5 at effort `medium`, real time, the same 50 tasks on the simulated desktop, run of 19 Dec 2026): 47/50 succeeded (94 %), median time 22 % of manual, first-action p50 847 ms / p95 2,081 ms, 0 unwanted irreversible actions. Two of the three failures were the simulated Finder ignoring Cmd-click multi-selection, since fixed; the third (insurance-02, copy a policy into a new CRM client) was the planner going round the same three steps until the turn limit. A re-run of the three passed both Finder tasks; the third failed the same way although the runtime now tells the planner when it repeats a lap. A replay showed why: the planner read the missing values on screen, left without calling `note`, and no longer had them a turn later, because its reasoning is not carried from one turn to the next (the context is rebuilt each turn from tool calls, results and notes; thinking blocks are not replayed). The prompt now says so; that change has not been measured. Carrying the reasoning itself would need an append-only context, which this build does not have. On these numbers the BRD's beta gates for success, time, latency (p50 <= 1.5 s) and unwanted actions hold; the launch latency targets (p50 <= 800 ms, p95 <= 2 s) do not, and tuning effort did not close the gap: one model call took 450-700 ms to the first token on plain text tasks and 2-4 s on tasks that need the screen image. Speech in these runs is simulated (transcripts with realistic timing, no STT), so real voice latency is still unmeasured.

Security: the review in [security/REVIEW.md](./security/REVIEW.md) fixed 10 issues (one critical) with regression tests; `pnpm audit` found 0 known vulnerabilities at that time.

## 2. What works (verified by automated tests here)

- **Protocol** (`packages/protocol`): zod schemas, binary media framing, envelope sequencing/replay, JSON Schema export, ports, NFR constants, credential policy, bridge proofs. Swift mirror verified by shared JSON fixtures.
- **Gateway**: WebSocket session endpoint with auth (HS256/RS256 JWT), seats and roles, region and residency enforcement, quota gate, resume and replay with exactly-once action execution, backpressure, REST admin and self-service API, audit export, SQLite or memory storage, TLS 1.3 option.
- **Agent loop** (`agent-core`): planner loop with streaming tool calls, action gate (classify, hard block, guard, confirmation), barge-in, speculative start on stable partials, settle-aware execution, teaching mode, fallback-point retries.
- **Safety**: action classes, hard blocks (credentials, cards, IDs, payments, CAPTCHAs), app policy, prompt-injection detection with user decision, guard (rules, optional model, fail closed), content-free audit. No bypass was found through recipes, MCP, teaching mode, speculation or retries.
- **Perception, voice, providers, billing, history, recipes, telemetry**: as described in each package README.
- **Admin console**: seats, policy, models, usage, audit, recipes (jsdom tests).
- **Browser extension**: DOM snapshots, diffs, refs, actions, redaction, blocklist, overlay, mutual-auth bridge client (jsdom tests).
- **MCP server**: tools, stdio and HTTP transports, Origin/Host defence, "caller can never approve" rule (mock gateway).
- **macOS client, platform-independent parts**: protocol mirror, session state machine, reconnect/resume, AX tree model and diffing, executor logic, takeover engine, hotkey chords, confirmation countdown, frame scheduling/rate control, settings, localisation (EN/TR), history client, audio pipeline logic, overlay layout.
- **Packaging**: build, signing and notarisation scripts, release workflow, Terraform (UK, EU) and Helm skeleton exist (not executed).

## 3. Verified only on Linux or in simulation

- All model behaviour (planner, guard, injection, STT, TTS) comes from mocks and scripted planners. Provider adapters are tested against recorded or fake HTTP/SSE/WebSocket streams.
- Latency numbers (NFR-01, NFR-02, FR-03 within 500 ms) are loopback or virtual time. The simulated NFR-02 figure (p50 416 ms) is currently above the 300 ms target.
- The macOS client's Swift logic runs against fakes for AX, capture, input, audio and UI.
- The browser extension runs in jsdom, not a browser.
- Terraform and Helm were not planned or applied. Docker image build was not part of this run.
- Compliance documents are drafts: DPIA, AI Act notices, DPA checklist, ISO 27001 roadmap, terms.

## 4. Needs real-Mac verification

Everything under `#if os(macOS)` has never been compiled. Expect compile errors and API mismatches on the first build. Verify, in this order:

1. **Build and launch.** `swift build` on macOS 14+ with Xcode 15.3+; `scripts/build-app.sh`; launch; menu-bar item, status pill, border and settings windows (SwiftUI `MenuBarExtra`, AppKit panels).
2. **Permissions.** Onboarding flow for Microphone, Accessibility, Input Monitoring, Screen Recording and Apple Events; re-prompting after denial; deep links to System Settings.
3. **Accessibility (AX).** `AXUIElement` tree walking on real apps (Mail, Finder, Safari, Chrome, Numbers, Electron apps, System Settings); ref stability; diffs; secure-field detection; AX observers for settle; `AXPerformAction` vs coordinate fallback; menu selection; app launch; AppleScript/JXA/Shortcuts/URL actions and the Automation permission.
4. **Input injection and takeover (CGEvent).** Posting clicks, drags, scrolls, keystrokes across keyboard layouts; the takeover event tap at HID level; confirm Freefall's own events carry its marker and report its own pid (or 0), otherwise the R-06 check would pause the agent on every injected event; measure halt latency against the 50 ms target; double-Esc; global hotkey (Carbon) with Input Monitoring and secure-input edge cases.
5. **ScreenCaptureKit.** Frame capture, JPEG encoding, 2-10 fps scheduling, bitrate under 2 Mbps, masking of secure fields and blocklisted windows, exclusion of Freefall's own windows (`sharingType = .none`).
6. **Audio.** `AVAudioEngine` capture at 16 kHz PCM16 with voice-processing I/O (echo cancellation so agent speech does not trigger barge-in), playback of 24 kHz agent audio, instant stop on barge-in, device changes.
7. **Overlays and confirmation UI.** Click-through all-Spaces overlay windows per display, countdown pill, spoken prompt, VoiceOver and Reduce Motion behaviour; a WCAG 2.2 AA pass.
8. **Signing and notarisation.** Hardened runtime with the entitlements; Gatekeeper; notarisation round trip; Keychain token storage on a signed build.
9. **Footprint.** CPU and memory while idle and in session against NFR-05.

Also needs a real browser: load the extension in Chrome (and convert for Safari), verify snapshots on real sites, redaction, settle and form actions.

## 5. Known gaps against the beta gate

The beta gate in the BRD is: task success >= 70 % on the 50-task benchmark, median time <= 50 % of manual, voice-to-first-action p50 <= 1.5 s, zero unwanted irreversible actions, 50 design partners. The first four hold on the simulated desktop with a real planner (section 1); none can be claimed on a real Mac with real speech yet.

Functional gaps:

- **Browser bridge (FR-11) is not end to end.** The macOS loopback/native-messaging bridge server is not implemented and the app does not pass a browser executor or DOM provider. When built it must verify `tokenProof` in constant time (CryptoKit HMAC-SHA256), answer with `serverProof`, check the extension Origin, and never accept a raw pairing token from an unproven peer. First-time pairing by 6-digit code cannot authenticate the peer; the app should show a "paired with <browser>" confirmation.
- **MCP bridge (FR-21).** No real `DeviceBridge` ships, so MCP-driven actions fail with `permission_denied`.
- **Billing (FR-19).** Stripe request builders exist but are not wired into the gateway: no checkout, invoicing, subscription sync, or in-app usage display.
- **Admin (FR-20).** No SSO/SAML (customers bring a JWT IdP); admin console never run against a live gateway in a browser.
- **Virtual display (FR-22)**, Windows, background runs: not started (out of v1).
- **Per-app adapters** for the top 20 partner apps and **on-device helpers** (Apple Foundation Models for element matching/settle): not started.
- **Guard model.** Rule-based guard is the shipped fast path; no small in-region or on-device guard model is selected, tuned or benchmarked.
- **Real-provider measurement.** Turkish STT/TTS quality, planner accuracy, real first-token latency, COGS per hour (<= GBP 0.80 target) and gross margin are all unmeasured. `FREEFALL_PRICE_TABLE` has no real prices.
- **Multi-instance gateway.** Resume state, retention settings and live policy updates are per process; run one task per region or use sticky routing.
- **Crash-free rate, NFR-05 footprint, WCAG audit, ISO 27001**: need real usage or external audit.

Security items still open (from the review): custom-endpoint SSRF (restrict gateway egress at the network layer; strict residency needs an operator-run per-region endpoint allowlist); set `FREEFALL_METRICS_TOKEN` and `FREEFALL_MCP_HTTP_TOKEN` in every non-dev deployment; the recipe injection scan is heuristic; the R-06 tap change is uncompiled.

## 6. Recommended next steps for the 6-month beta plan

Month 1 (Mac bring-up, gate: a signed app completes 10 real tasks end to end)
- Compile and fix all macOS-only code on real hardware; walk through section 4 above; record measured halt latency, idle CPU and memory.
- Implement the Swift bridge server and wire `browserExecutor`/`domProvider`; load the extension in Chrome and Safari. Ship the MCP `DeviceBridge` on top of it.
- Run the benchmark with real providers (`--provider ...`), starting with one cloud planner and the best-available Turkish STT.

Months 2-3 (quality and speed, gate: >= 70 % success on the 50-task benchmark, p50 <= 1.5 s)
- Replace simulated tasks with recordings on real apps from 3-5 design partners; build per-app adapters for the top apps.
- Tune the planner prompt, cached prefix and speculative start; measure NFR-01/02/03 on real traffic via the telemetry SLOs.
- Select and benchmark a guard model and an EU-hosted planner; fix residency allowlists per region; apply Terraform to a staging stack per region.
- Wire Stripe (checkout, seats, usage meter) and add the in-app usage display; add SSO if partners need it.

Months 4-5 (private beta with 50 design partners, gate: 0 unwanted irreversible actions)
- DPIA sign-off, executed DPAs with model and speech providers, legal review of terms and AI Act notices; start ISO 27001 gap work.
- WCAG 2.2 AA audit of the app and console; VoiceOver pass.
- Crash and telemetry dashboards; decide which per-step telemetry the client should also export.
- Validate pricing with at least 10 partners; track COGS per active hour against the GBP 0.80 goal.

Month 6 (beta gate review)
- Re-run the benchmark on the real stack, review unwanted-action incidents, and decide on paid launch scope (see open decisions).

## 7. BRD open decisions and the defaults this build assumed

| Open decision | Default assumed in this build | Where to change it |
| --- | --- | --- |
| Product name and brand | "Freefall" placeholder; bundle id `com.rmctechnology.freefall`, package scope `@freefall/*`, native host name `com.rmctechnology.freefall` | `apps/macos/Resources/Info.plist`, scripts, package names, strings |
| First real-time voice provider | Provider-neutral. STT adapters exist for Deepgram, OpenAI Realtime, Gemini Live and RMC's pipeline; TTS for OpenAI, Google, ElevenLabs and RMC. No default is chosen in code; the dev seed uses mocks. RMC's own pipeline is the natural fit for Turkish and the intended first target | Workspace `modelConfig.voice` / `tts` |
| Default planner and EU-hosted model | Catalogue lists Claude, GPT-4.1, Gemini 2.5 (cloud; Gemini via Vertex regional endpoint for EU), Mistral (EU-hosted) and OpenAI-compatible endpoints for open-weight models (Qwen, GLM, Mistral on vLLM). No single default is enforced; model ids are product config and will age | `packages/providers/src/catalog.ts`, workspace `modelConfig` |
| Launch markets and languages beyond EN/TR | English and Turkish only; the locale type and string tables are the extension points | `packages/protocol` `Locale`, `Strings.swift`, `packages/agent-core/src/i18n.ts` |
| Consumer-first or business-first | Business-first in the engineering: seats, admin console, policy, audit, residency and plan catalogue are built; there is no consumer self-serve signup or payment flow | `packages/billing`, `apps/admin` |
| Open-source the accessibility layer | Closed by default (no licence file or open-source split in the repo). `FreefallAX` is isolated as its own Swift target, so it can be extracted later. Third-party references (mac-cua, agent-desktop) are not vendored | `apps/macos/Sources/FreefallAX` |
| Team and budget (in-house vs. contractors) | Not a code decision. The Swift client is the main risk: it is large (about 29k lines of Swift including tests) and unproven on hardware, so it needs a macOS engineer first | n/a |
| Pricing validated with 10+ partners | Draft BRD prices in the plan catalogue: Personal GBP 25 (10 h), Pro GBP 79 (40 h), Business GBP 59 per seat (min 5), Enterprise by contract, SDK GBP 0.05 per active minute | `packages/billing/src/plans.ts` |

Other defaults assumed: confirmation countdown 3 s; resume window 30 s; settle quiet window 120 ms and timeout 3 s; default hotkey Option-Space; sessions limited to one per user; screen frames capped at 15 fps at intake (BRD asks 2-10 fps from the client); shared recipes are admin-only to publish.
