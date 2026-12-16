# ISO/IEC 27001 Control Roadmap - DRAFT

> **DRAFT, requires legal/security review.** Statuses reflect only what is described in `docs/ARCHITECTURE.md`; nothing is certified. Control references use ISO/IEC 27001:2022 Annex A themes; confirm numbering against the standard. Target: certification readiness for enterprise sales (NFR-10).

## 1. Phases
| Phase | Timing (proposed) | Outcome |
| --- | --- | --- |
| 0. Foundations | Before beta | ISMS scope, risk method, policies, asset register, DPIA, DPAs |
| 1. Implement | Beta to GA | Technical and organisational controls in the table below |
| 2. Evidence | GA + 3 months | Internal audit, management review, 3 months of operating evidence |
| 3. Stage 1 / Stage 2 audit | GA + 6-9 months | Certificate; consider SOC 2 Type I/II in parallel |

## 2. Scope (proposed)
Gateway, agent-core, providers adapters, history/telemetry, admin console, macOS client build and release pipeline, on-prem packaging.

## 3. Control roadmap
| Theme | Control focus | Current state in design | Gap / action | Priority |
| --- | --- | --- | --- | --- |
| Organisational | Policies, roles, risk register, supplier management | Provider-neutral ports; DPA checklist drafted | ISMS policy set; supplier assessments for each model provider | High |
| Organisational | Data classification and handling | Data inventory in DPIA; architecture section 8 | Formal classification scheme; retention schedule | High |
| People | Screening, training, confidentiality | None documented | HR process, security awareness training | Medium |
| Physical | Office/data-centre security | Inherited from cloud/hosting provider | Obtain hosting attestations | Low |
| Access control | Least privilege, MFA, workspace isolation | `AuthClaims`, seat roles in protocol | Enforce tenant isolation tests; MFA for admin console and staff; quarterly access reviews | High |
| Cryptography | TLS in transit, encryption at rest, key management | TLS 1.3 required (NFR-09); secrets in env vars | Verify enforcement; at-rest encryption for history DB; secret manager and rotation | High |
| Operations | Logging and monitoring, no secrets/content in logs | Content-free telemetry; tokens redacted in logs | Log-content tests; alerting; log retention policy | High |
| Operations | Change management, secure SDLC | pnpm lockfile, typed contracts, tests, eval harness | Code review policy, SAST, dependency/SCA scanning, SBOM | High |
| Operations | Vulnerability and patch management | None documented | Scanning cadence, SLAs, pentest before GA | High |
| Operations | Backup and recovery | Not defined | Backup policy, restore tests, RPO/RTO | Medium |
| Communications | Network security, segmentation | Loopback-only extension bridge; per-region deployments | Network diagrams, WAF, egress allow-lists to providers | Medium |
| Application | Signed/notarised client, least-privilege macOS permissions | Required by NFR-09 | Release pipeline with signing and notarisation; hardened runtime; update integrity | High |
| Application | Input validation | All external input zod-validated | Fuzz tests on binary codec and WebSocket | Medium |
| Supplier | Provider DPAs and security evidence | See `dpa-checklist.md` | Collect SOC 2/ISO reports; annual review | High |
| Incident management | Detection, response, breach notification | Audit records for safety events | Incident response plan, 72 h GDPR breach process, on-call | High |
| Continuity | Reconnect/resume, region redundancy | Resume window 30 s | BCP/DR plan and test | Medium |
| Compliance | GDPR, AI Act, legal register, audit | Compliance pack drafts | DPO appointment decision, records of processing, internal audit programme | High |
| Privacy (27701 optional) | PIMS extension | DPIA/privacy drafts | Evaluate after 27001 | Low |

## 4. Enterprise sales artefacts to prepare
Security questionnaire answers (SIG/CAIQ), architecture and data-flow diagrams, subprocessor list, pentest summary, DPA template, on-prem deployment guide, uptime/SLA statement, bug-bounty or vulnerability disclosure policy.

## 5. Ownership
ISMS owner [placeholder]; DPO [placeholder]; Engineering security lead [placeholder].
