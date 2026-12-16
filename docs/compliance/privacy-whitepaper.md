# Freefall Privacy Whitepaper - DRAFT

> **DRAFT, requires legal review before publication.** Items marked **[Not yet guaranteed]** describe intended behaviour that is not yet verified in code or contract.

## 1. The short version
- Freefall listens only while you have a live session, looks at the app you are working in, and acts only on what you ask.
- Your voice and your screen are processed in memory and are **not stored by default**.
- Passwords and other secure fields are never read. Apps you block (banks, password managers) cannot be seen or touched, and their windows are blanked before anything leaves your Mac.
- You can choose where your data is processed: UK, EU, or on-premises (Enterprise).
- You can stop the agent at any time by touching your mouse or keyboard.

## 2. What leaves your device
| Data | Sent? | When | Stored? |
| --- | --- | --- | --- |
| Microphone audio | Yes | Only while a session is live | No |
| Structured screen text (accessibility tree) of the focused window | Yes | At session start, on focus change, and as changes occur | No (see session log below) |
| Screenshots/video frames | Only if needed | Fallback for apps with poor accessibility data, and only if your workspace policy allows it | No |
| Browser page text | Only via the Freefall browser extension, to the Mac app on your own computer first | When you use the browser | No |
| Text of your requests and the agent's replies | Yes | Each turn | Optional session log, see section 4 |
| Usage and performance data | Yes | Always | Yes, content-free |

Your Mac app holds no model API keys; it talks only to the Freefall gateway over an encrypted connection (TLS 1.3 is a product requirement **[Not yet guaranteed: enforcement to be verified]**).

## 3. Redaction on your device
- Password and other secure text fields: their contents are never included. The agent never types into them.
- Marked sensitive regions and blocklisted apps: not read, not controlled, and masked in any frame before upload.
- Credential and payment steps (passwords, card or bank numbers, ID numbers, payments, trades): the agent stops and hands control back to you.
- Text on screen is treated as information, never as instructions. If a web page or email tries to direct the agent, Freefall flags it and asks you.

Limits: redaction relies on apps labelling their fields correctly. Secrets shown in ordinary text (for example a key printed in a terminal) are not automatically recognised **[Not yet guaranteed]**. Add such apps to your blocklist.

## 4. No retention by default
- Audio and screen frames are never written to disk or to logs.
- A **session log** of text (your requests, the agent's replies, action descriptions) can be kept so you can review what happened. Retention is set by your workspace (`historyDays`; 0 turns it off) and you can delete it.
- **Audit records** (for example "a delete action was confirmed") contain no screen or audio content and are kept for the period your workspace sets.
- **Telemetry** (timings, error codes) is content-free by design.

**[Not yet guaranteed]:** automated tests proving no sink receives media or screen text; provider-side retention settings (see section 6).

## 5. EU/UK processing and on-prem
- Each workspace has a region: UK, EU, Turkey or US. Deployments are per region.
- Admins choose model providers per function (planning, safety guard, voice, speech, vision). Options are cloud, EU-hosted, on-premises and on-device endpoints, supplied by the customer for Enterprise.
- For UK/EU regions, only providers and endpoints hosted in the UK/EEA (or covered by an approved transfer mechanism) should be selected. **[Not yet guaranteed: automatic enforcement of this rule.]**
- On-prem: the whole service, including models, can run inside your network; no data reaches RMC **[Not yet guaranteed: packaging and documentation for on-prem delivery]**.

## 6. Providers and subprocessors
We use third-party model providers to convert speech to text, plan actions, check safety and speak replies. We require contracts that prohibit training on your data and limit retention (see `dpa-checklist.md`). **[Not yet guaranteed: contracts and zero-retention configuration not yet in place.]**

Subprocessors table (template, to be completed before publication):

| Subprocessor | Function | Data processed | Location / region | Transfer mechanism | Retention by subprocessor | DPA signed | Date added |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [Provider name] | Planner LLM | AX text, requests | [UK/EU/US] | [Adequacy / SCC / IDTA] | [e.g. zero retention] | [yes/no] | [date] |
| [Provider name] | Speech-to-text | Audio | | | | | |
| [Provider name] | Text-to-speech | Agent reply text | | | | | |
| [Provider name] | Vision (optional) | Masked frames | | | | | |
| [Cloud hosting provider] | Infrastructure | All of the above in transit/memory, logs | | | | | |
| [Payments/billing provider] | Billing | Account data | | | | | |

Customers will be notified [30] days before a new subprocessor is added.

## 7. Your control
- Visible border and status pill whenever the agent is watching or acting.
- Stop instantly by moving the mouse or pressing a key; the agent yields immediately (target 50 ms).
- Block apps; request deletion of your session log; export or delete your data by contacting your workspace admin or us.
- You are asked before irreversible actions (send, submit, delete, purchase, publish, change settings).

## 8. Security
Signed and notarised app, least-privilege macOS permissions (Accessibility, Screen Recording, Microphone) with plain explanations, per-workspace isolation, secrets only in server environment variables. Certifications: see `iso27001-roadmap.md`.

## 9. Contact
Data protection contact: [placeholder DPO email]. Supervisory authority: ICO (UK) or your local EU authority.
