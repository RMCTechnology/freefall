# BRD: Real-time voice computer-use agent (Skydive-class)

Dec 16, 2026 · @Mert Cavusoglu · RMC Technology · Draft v0.1

## Executive summary

RMC will build a desktop agent that operates a user's Mac (later Windows) in real time from spoken or typed instructions, with the user watching and able to interrupt at any moment. Working name: **Freefall** (placeholder).

The product competes with OpenAI's Skydive, launched 14 Dec 2026, on three things Skydive does not offer: availability in the UK and EU, a choice of AI models including self-hosted ones, and support for the Turkish language. RMC's existing voice products (AkilliArama, CCAgent) give a head start on real-time speech.

The core technical bet: read each app's structured accessibility data and act through it first, and use streamed screen video only where that data is missing. This gives most of Skydive's speed without needing a frontier real-time video model.

Target: a working macOS beta for 50 design partners in about 6 months, then a paid launch for professionals and SMEs in the UK, Türkiye and the EU.

## Background and market analysis

Skydive shows that computer use is moving from slow, screenshot-driven agents to real-time co-piloting. Its speed comes from two changes, not from a smarter model: OpenAI says accuracy is similar to its older computer-use feature.

### How Skydive works

- **Live video, not screenshots.** The model watches a continuous feed of the whole desktop, including while actions run.
- **Streaming voice.** Speech goes straight into the model as audio, and it can start the first step while the user is still talking.
- **Speed.** OpenAI reports 17× faster responses on its Default tier and 26× on Fastest. On the OSWorld 2.1 benchmark a task takes about 2 minutes instead of 11.
- **Teaching mode.** It can draw on-screen overlays, circle where to click and show notes instead of acting.
- **Control.** Moving the mouse takes control back; Esc twice or a stop button ends the session; it pauses a few seconds before sending messages or permanently deleting files.
- **Privacy.** Screen video and audio are not retained. A transcript, screen summary and action log are kept only when safety checks flag a concern.
- **Limits.** Mac only, Pro and Business Premium only, not available to Pro users in the UK, EEA or Switzerland. Usage is capped at 5–25 hours a week depending on plan (about $4.60/hour on Default).

### Competitive landscape

| Product | How it sees the screen | Where it runs | Real-time voice | Models | Gap RMC can exploit |
| --- | --- | --- | --- | --- | --- |
| [OpenAI Skydive](https://openai.com/index/meet-skydive/) | Live video | User's Mac, foreground | Yes | OpenAI only | Not in UK/EU for Pro; $100+/month; no model choice |
| OpenAI Codex computer use | Screenshots, background windows | User's Mac | No | OpenAI only | Not interactive |
| Claude computer use | Screenshot loop | Mac and Windows | No | Anthropic only | Slower; no live steering |
| [mac-cua](https://github.com/hyprcat/mac-cua) | Accessibility tree, background input | Mac, open source (MCP) | No | Any MCP client | Developer tool, no product UX |
| [Vercel agent-desktop](https://www.marktechpost.com/2026/10/31/vercel-labs-agent-desktop-computer-use/) | Accessibility tree, JSON snapshots | Mac, Windows, Linux CLI | No | Any | CLI only |
| [OpenAra](https://github.com/Aradotso/OpenAra), [MacOS-Use](https://pypi.org/project/macos-use/), [Daemon OS](https://github.com/hammadxcm/daemon-os) | Accessibility tree, screenshot fallback | Mac, open source | No | Any | No voice, no consumer UX |

**Reading:** the open-source projects prove that accessibility-first control is fast and reliable, but none combines it with real-time voice and a finished product. That combination is the opening.

## Business objectives, users and success metrics

The goal is a product that lets a non-technical professional finish routine desktop tasks by talking, at least 3× faster than doing them by hand.

### Objectives

1. Launch a macOS product that works in the UK, Türkiye and the EU from day one.
2. Offer a choice of AI model per customer: cloud frontier models, EU-hosted models or on-premises.
3. Support English and Turkish voice control at launch.
4. Reuse RMC's voice stack and sell into existing channels (insurance agencies via AkilliArama, UK brokers via CCAgent).
5. Open a B2B line: an SDK and private deployments for enterprises that cannot send screen data to US providers.

### Target users

| Segment | Example tasks | Why they buy |
| --- | --- | --- |
| Office professionals and SMEs | Fill forms from emails, file documents, update spreadsheets, book meetings | Time saved on repetitive work |
| Insurance agencies and brokers | Copy client data between insurer portals and the CRM, prepare renewal quotes | Data entry across systems with no API |
| Enterprises (telco, finance) | Back-office processes in legacy desktop apps | Lower-cost alternative to RPA, data kept in-region |
| Accessibility users | Operating the computer hands-free | Independence |
| Trainers and support teams | Guided walkthroughs with on-screen pointers | Teaching software without screen-sharing calls |

### Success metrics

| Metric | Beta target (month 6) | Launch target (month 12) |
| --- | --- | --- |
| Task success rate on internal benchmark (50 real tasks) | ≥ 70% | ≥ 85% |
| Median time per task vs. doing it by hand | ≤ 50% | ≤ 33% |
| Voice-to-first-action latency (p50) | ≤ 1.5 s | ≤ 0.8 s |
| Unwanted irreversible actions | 0 | 0 |
| Weekly active users | 50 design partners | 2,000 paying seats |
| Gross margin per hour of use | ≥ 40% | ≥ 60% |

## Scope

Version 1 is a macOS app that controls the foreground desktop while the user watches. Background agents and Windows come later.

**In scope for v1**

- Native macOS menu-bar app (macOS 14+), launched by hotkey, Dock or menu bar
- Voice and text input in English and Turkish, switchable mid-session
- Control of any app through the accessibility tree, with streamed-screen fallback
- Browser control through a Chrome/Safari extension (page structure, not pixels)
- Teaching mode: overlays, pointers and notes without acting
- Interruption, takeover and confirmation controls
- Saved recipes: repeat a completed task with one command
- Account, billing and usage metering; admin console for business plans

**Out of scope for v1**

- Windows and Linux (phase 3)
- Background or unattended runs on a separate virtual desktop (phase 3)
- Mobile control (iOS/Android)
- Training our own foundation model
- Entering passwords, payments or trades on the user's behalf (permanently out: the user does these)

## Functional requirements

Priorities use MoSCoW: Must for the beta, Should for paid launch, Could for later.

| ID | Area | Requirement | Priority |
| --- | --- | --- | --- |
| FR-01 | Session | Start a session by global hotkey, menu-bar icon or Dock icon; end it with a stop button, Esc twice or the same hotkey | Must |
| FR-02 | Voice | Stream microphone audio with voice-activity detection; the user can speak while the agent acts | Must |
| FR-03 | Voice | Barge-in: new speech mid-task updates or cancels the current plan within 500 ms | Must |
| FR-04 | Voice | English and Turkish recognition and spoken replies; language detected automatically | Must |
| FR-05 | Text | Typed instructions in the same session as voice | Must |
| FR-06 | Perception | Read the focused app's accessibility tree (roles, labels, values, positions) as the primary view of the screen | Must |
| FR-07 | Perception | Stream compressed screen frames (event-driven, 2–10 fps) when an app exposes poor accessibility data, e.g. canvas apps and games | Must |
| FR-08 | Perception | Detect when the screen has settled after an action, so the agent does not act on a half-loaded page | Must |
| FR-09 | Action | Click, type, scroll, drag, key shortcuts, menu selection and app launch, by element reference first and coordinates second | Must |
| FR-10 | Action | Script-level actions (AppleScript/JXA, Shortcuts, URL schemes) when faster than UI clicks | Should |
| FR-11 | Browser | Browser extension exposes page structure (DOM) and acts on elements directly | Must |
| FR-12 | Planning | Start the first step while the instruction is still being spoken, and replan as more arrives | Should |
| FR-13 | Control | Any physical mouse or keyboard input by the user pauses the agent immediately | Must |
| FR-14 | Control | Confirmation pause (3 s countdown plus spoken prompt) before send, submit, delete, purchase and publish actions | Must |
| FR-15 | Teaching | Overlay mode: highlight elements, draw pointers and show captions without acting | Should |
| FR-16 | Recipes | Save a completed task as a reusable recipe with parameters; run it by name | Should |
| FR-17 | History | Text log of the session (instructions, actions, outcomes) the user can review and delete | Must |
| FR-18 | Models | Admin can choose the model provider per workspace (cloud, EU-hosted, on-prem) | Should |
| FR-19 | Billing | Meter usage by active minute; plans, quotas, warnings at 50% and 90% | Must |
| FR-20 | Admin | Business console: seats, app allowlist and blocklist, policy for confirmations, audit export | Should |
| FR-21 | Integrations | Expose the agent as an MCP server so other agents (Claude Code, ccagent) can call it | Could |
| FR-22 | Background | Run tasks on a hidden virtual display while the user keeps working | Could |

## Non-functional requirements

Speed is the product: every design choice is judged first by the time from the user's words to a visible action.

| ID | Category | Requirement |
| --- | --- | --- |
| NFR-01 | Latency | Voice end-of-phrase to first action: p50 ≤ 0.8 s, p95 ≤ 2 s (launch target) |
| NFR-02 | Latency | Action to next action on a settled screen: p50 ≤ 300 ms for accessibility-driven steps |
| NFR-03 | Throughput | Up to 300 UI actions per minute where the target app allows it |
| NFR-04 | Interruption | User takeover stops agent input within 50 ms |
| NFR-05 | Footprint | Client uses < 5% CPU idle and < 400 MB RAM; screen stream ≤ 2 Mbps |
| NFR-06 | Reliability | Crash-free sessions ≥ 99.5%; automatic reconnect of the model stream within 2 s |
| NFR-07 | Privacy | Screen frames and audio processed in memory and never stored by default; on-device redaction of password fields and marked sensitive regions before upload |
| NFR-08 | Data residency | EU/UK processing option for all customer data; on-prem option for enterprise |
| NFR-09 | Security | Signed and notarised app; least-privilege permissions (Accessibility, Screen Recording, Microphone) requested with plain explanations; encrypted transport (TLS 1.3) |
| NFR-10 | Compliance | UK GDPR and EU GDPR; EU AI Act transparency duties; ISO 27001 roadmap for enterprise sales |
| NFR-11 | Accessibility | The app itself meets WCAG 2.2 AA and works fully by voice |
| NFR-12 | Observability | Per-step latency and success telemetry (no screen content) to drive tuning |

## Solution architecture

The client sends the models structured text about the screen whenever it can and streams video frames only for apps that expose no structure. That keeps latency and cost low.

*Diagram: Structured screen data first, video only as fallback (solution architecture · capture, reason, act)*

The guard model sits between planning and action, so no step reaches the screen without passing the safety check, and the user's own mouse or keyboard input always wins.

## Safety, control and compliance

An agent that can click anything on a user's computer must never take an action the user did not intend; safety is a release gate, not a feature.

- **Action classes.** Every action is classed as read, reversible or irreversible. Irreversible actions (send, submit, delete, pay, publish, change settings) always trigger the confirmation pause.
- **Hard blocks.** The agent never types passwords, card or bank numbers, or government IDs, never solves CAPTCHAs, and never executes trades or payments. It hands control to the user for these.
- **Prompt-injection defence.** Text read from the screen (emails, web pages, documents) is treated as data, never as instructions. A separate classifier flags on-screen text that tries to direct the agent, and the agent asks the user before continuing.
- **Real-time guard model.** A small, fast model checks each planned action against the user's request and the policy before execution and can veto it.
- **App policy.** Users and admins can block apps (e.g. banking, password managers) so the agent cannot see or touch them; these windows are masked before any frame leaves the device.
- **Transparency.** A visible border and status pill show when the agent is watching or acting; spoken and written logs show every step.
- **Compliance.** DPIA before beta; data-processing agreements with model providers; EU AI Act transparency notices; terms that make clear the user remains responsible for confirmed actions.

## Model and technology options

Recommendation: build the client, perception and safety layers in-house, and rent the models behind a provider-neutral interface. Skydive's edge is a proprietary real-time video model; RMC cannot match that directly, so the design avoids needing it for most steps.

### Approaches to seeing the screen

| Approach | Speed | Works in | Cost per step | Role in our design |
| --- | --- | --- | --- | --- |
| Accessibility tree (structured text) | Fastest; no vision model needed | Most native and Electron apps | Lowest | Primary |
| Browser DOM via extension | Fast | Web pages | Low | Primary for browsers |
| Streamed frames to a live multimodal model | Real-time, but vision models today often take \~1 fps | Everything, including canvas apps | High | Fallback |
| Screenshot loop (today's Claude and old ChatGPT method) | Slow, several seconds per step | Everything | Medium | Last resort |

### Model components

| Component | Options | Notes |
| --- | --- | --- |
| Real-time voice in/out | [Gemini Live API](https://docs.cloud.google.com/gemini/platform/models/live-api), OpenAI Realtime, or RMC's existing speech pipeline | Gemini Live takes streaming audio plus video frames over WebSocket; its documented video input is JPEG at 1 fps, enough for context, not for fast action |
| Planner / actor | Claude, GPT, Gemini via API; EU-hosted open-weight models (Qwen, Mistral, GLM) for residency | Must support tool calling and fast first token |
| Guard model | Small open-weight classifier, run on-device or in-region | Low latency veto on each action |
| On-device helpers | Apple Foundation Models / local small models | Element matching and screen-settled detection with zero cloud cost |

### Build vs. buy

- **Build:** native Swift client, accessibility and input layer, overlay UI, safety layer, recipe engine, billing.
- **Adopt and harden (open source, check licences):** accessibility automation libraries and MCP servers such as mac-cua (Apache 2.0) and Vercel agent-desktop (Apache 2.0) as references or starting code.
- **Rent:** speech and LLM APIs through an abstraction so the provider can be swapped per customer.

## Commercial model

Price well below Skydive's $100 entry point and sell on availability, language and data residency. All prices are draft and need validating with design partners.

| Plan | Draft price | Included use | Buyer |
| --- | --- | --- | --- |
| Personal | £25 / month | 10 active hours / month | Individual professionals |
| Pro | £79 / month | 40 active hours / month, recipes | Power users, small firms |
| Business | £59 / seat / month (min. 5 seats) | Pooled hours, admin console, EU-only processing | SMEs, insurance agencies |
| Enterprise | Annual contract | Private or on-prem models, SSO, audit, SLA | Telco, finance, public sector |
| Developer SDK / MCP | Usage-based | Per active minute | Agent builders |

Unit economics hinge on the accessibility-first design: text-only steps cost a fraction of video-model steps. Target cost of goods: ≤ £0.80 per active hour on blended traffic, giving ≥ 60% gross margin on Pro.

Go-to-market starts with existing RMC customers (AkilliArama agencies, CCAgent brokers), Turkish-language users that US products serve poorly, and UK/EU users who cannot get Skydive.

## Roadmap

Four phases from January 2027, each ending at a gate that must be met before more money is committed.

*Diagram: Beta in six months, paid launch in twelve (roadmap · 4 phases, 3 gates)*

Suggested core team: one product lead, two Swift/macOS engineers, one AI/agent engineer and one voice engineer from the AkilliArama team, plus part-time security and design support.

## Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| OpenAI brings Skydive to the UK/EU and Windows within months | High | High | Compete on price, Turkish, model choice and private deployment, not on availability alone |
| Apple ships a built-in equivalent in macOS | Medium | High | Focus on business features (admin, residency, recipes) the OS will not offer |
| Accessibility data is poor in key apps | Medium | Medium | Video fallback; per-app adapters for the top 20 apps used by design partners |
| Real-time model costs exceed pricing | Medium | High | Accessibility-first design; on-device helpers; hard usage caps per plan |
| Agent takes a harmful or wrong action | Medium | High | Action classes, confirmation pause, guard model, instant takeover; insurance and clear terms |
| Prompt injection from on-screen content | High | High | Treat screen text as data; injection classifier; confirmation before acting on anything read |
| Privacy objections to screen streaming | Medium | Medium | On-device redaction, no retention, EU processing, published privacy whitepaper |
| Small team spread across many RMC products | High | Medium | Ring-fence a 4–5 person core team; reuse ccagent orchestration for development |

## Open decisions

- [ ] Product name and brand (Freefall is a placeholder)
- [ ] First real-time voice provider: Gemini Live, OpenAI Realtime or RMC's own pipeline
- [ ] Default planner model, and which EU-hosted model to offer for residency
- [ ] Launch markets and languages beyond English and Turkish
- [ ] Consumer-first or business-first launch
- [ ] Open-source the accessibility layer to build a developer community, or keep it closed
- [ ] Team and budget: in-house hires vs. contractors for the Swift client
- [ ] Pricing validated with at least 10 design partners
