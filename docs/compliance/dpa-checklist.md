# Data Processing Agreement Checklist for Model Providers - DRAFT

> **DRAFT, requires legal review.** Provider-specific facts (regions, retention defaults, program names) change often and must be verified against each provider's current terms; nothing below asserts a provider's current terms. Mark each cell during review.

## 1. Provider-neutral checklist (apply to every provider)

| # | Requirement | Why | Anthropic | OpenAI | Google | EU-hosted / on-prem |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Signed DPA incorporating Art. 28 UK/EU GDPR terms, RMC as processor/sub-processor roles recorded | Art. 28 | [ ] | [ ] | [ ] | [ ] |
| 2 | Processing only on documented instructions | Art. 28(3)(a) | [ ] | [ ] | [ ] | [ ] |
| 3 | Zero (or minimal, e.g. <=30 day abuse-monitoring) data retention for API inputs/outputs; written confirmation and account-level setting recorded | NFR-07 | [ ] | [ ] | [ ] | [ ] |
| 4 | No training or improvement of models on customer data | Purpose limitation | [ ] | [ ] | [ ] | [ ] |
| 5 | Region/processing location commitment (UK/EEA processing endpoint available and selectable via `ModelRef.region`/`endpoint`) | NFR-08 | [ ] | [ ] | [ ] | [ ] |
| 6 | Transfer mechanism for any non-UK/EEA processing: adequacy, EU SCCs, UK IDTA or Addendum; transfer risk assessment | Ch. V | [ ] | [ ] | [ ] | [ ] |
| 7 | Sub-processor list, notice period and objection right | Art. 28(2),(4) | [ ] | [ ] | [ ] | [ ] |
| 8 | Security measures: encryption in transit/at rest, access control, SOC 2 / ISO 27001 evidence | Art. 32 | [ ] | [ ] | [ ] | [ ] |
| 9 | Personal-data breach notification within [24-48] hours | Art. 33 | [ ] | [ ] | [ ] | [ ] |
| 10 | Assistance with data-subject requests and DPIAs | Arts. 28(3)(e),(f) | [ ] | [ ] | [ ] | [ ] |
| 11 | Deletion/return at end of contract; audit rights or third-party reports | Art. 28(3)(g),(h) | [ ] | [ ] | [ ] | [ ] |
| 12 | Confidentiality commitments for provider personnel | Art. 28(3)(b) | [ ] | [ ] | [ ] | [ ] |
| 13 | Image/audio inputs covered by the same retention and no-training terms (vision and STT/TTS endpoints can be separate products with different terms) | Screen frames, audio | [ ] | [ ] | [ ] | [ ] |
| 14 | Provider-side human review of content: disabled or disclosed | Minimisation | [ ] | [ ] | [ ] | [ ] |
| 15 | AI Act: provider GPAI documentation and cooperation on transparency (Art. 50) | AI Act | [ ] | [ ] | [ ] | [ ] |
| 16 | Government access request handling and notification policy | Schrems II | [ ] | [ ] | [ ] | [ ] |
| 17 | Service-level, incident and model-deprecation notice | Reliability (NFR-06) | [ ] | [ ] | [ ] | [ ] |

## 2. Per-function mapping (from `Workspace.modelConfig`)
| Function | Data sent | Typical risk | Notes |
| --- | --- | --- | --- |
| planner | AX/DOM text, user requests | High (screen text) | Needs items 3-6 |
| guard | Action, target info, request | Medium | Small in-region model preferred |
| voice / stt | Audio | High (biometric-adjacent voice data) | Confirm no voiceprint retention |
| tts | Agent reply text | Low | |
| injection | New screen text | High | |
| vision | Masked frames | High | Item 13 |

## 3. Provider-specific notes to verify
- **Anthropic**: commercial API terms, DPA, retention options, regional processing options. **[verify]**
- **OpenAI**: API data-usage policy, DPA, data-residency options for EU, zero-data-retention eligibility. **[verify]**
- **Google**: Cloud/Vertex terms vs consumer Gemini terms (consumer terms are unsuitable), regional endpoints, CDPA. **[verify]**
- **EU-hosted providers / on-prem**: contract with hosting entity; confirm no non-EU support-access; for on-prem the customer is the controller of the infrastructure and RMC provides software only.

## 4. Operating requirements in RMC systems
- API keys only in server env vars named by `ModelRef.apiKeyEnv`; never logged.
- Provider list shown via `GET /v1/providers` should carry region/hosting so admins cannot pick a non-compliant endpoint **[OPEN: enforcement]**.
- Subprocessor register kept in sync with `privacy-whitepaper.md`.
- Annual re-review and re-review on any provider terms change.

Sign-off: Legal [placeholder] / DPO [placeholder] / Security [placeholder] / Date [ ].
