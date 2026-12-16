# EU AI Act Transparency Notices - DRAFT

> **DRAFT, requires legal review.** Classification (limited-risk, Art. 50 transparency obligations) is an assumption **[OPEN: counsel to confirm, including whether any customer use case becomes high-risk, e.g. employment management, and general-purpose AI provider obligations of upstream model vendors]**. Art. 50 obligations apply from August 2026; confirm current text and any delay/amendment.

## 1. Obligations addressed
| Duty | How Freefall addresses it | Status |
| --- | --- | --- |
| Users must be told they are interacting with an AI system (Art. 50(1)) | Spoken disclosure at session start, on-screen status pill labelled "AI", onboarding notice, and the first line of the session log | Texts below; **[OPEN: client implementation by the macOS app and TTS owners]** |
| Synthetic audio must be marked/detectable (Art. 50(2)) | Voice is a clearly AI voice; spoken disclosure; **[OPEN: machine-readable marking of TTS output, provider-dependent]** | Open |
| Users informed of agent actions | Visible border and status pill when watching/acting; spoken and written step logs; overlays | Per BRD |
| Human oversight | Takeover always wins (target <=50 ms), confirmation pause, hard blocks | Per architecture section 7 |

## 2. On-screen indicators
- **Border**: a coloured border around the display/window while the agent is watching or acting (`overlay.show` / `agent.state` messages drive state).
- **Status pill** (always visible during a session) with text, not colour only (WCAG 2.2 AA): "Freefall AI - Listening", "Freefall AI - Working", "Freefall AI - Waiting for you", "Freefall AI - Paused (you took over)".
- **Confirmation overlay**: states that an AI assistant is about to perform the action, with the countdown/explicit approve control.
- Indicators cannot be disabled by workspace policy **[OPEN: enforce in client and admin console]**.

## 3. Spoken disclosure text
Played once at the start of each new session (not on resume), before the first agent response. `Lang` is `en` or `tr` per the session locale.

**EN:** "Hi, I'm Freefall, an AI assistant, not a person. I can see the app you're using and act on it when you ask. You can take over at any time by touching your mouse or keyboard."

**TR:** "Merhaba, ben Freefall, bir yapay zeka asistanıyım, insan değilim. Kullandığınız uygulamayı görebilir ve siz istediğinizde onun üzerinde işlem yapabilirim. Fare veya klavyeye dokunarak istediğiniz an kontrolü geri alabilirsiniz."

Short reminder, used after a long idle period or when a new app is first controlled:

**EN:** "Reminder: I'm an AI assistant."
**TR:** "Hatırlatma: Ben bir yapay zeka asistanıyım."

## 4. Written notices
**First-run notice (EN):** "Freefall is an AI system. It listens to your voice and reads the app you are using, sends this to AI model providers to understand and carry out your request, and controls your mouse and keyboard on your behalf. It does not store your audio or screen. You stay in control and responsible for actions you confirm."

**İlk açılış bildirimi (TR):** "Freefall bir yapay zeka sistemidir. Sesinizi dinler ve kullandığınız uygulamayı okur, isteğinizi anlamak ve yerine getirmek için bunu yapay zeka model sağlayıcılarına gönderir ve sizin adınıza fare ve klavyeyi kontrol eder. Ses ve ekranınızı saklamaz. Kontrol sizdedir ve onayladığınız işlemlerden siz sorumlusunuz."

**Employer deployments:** admins must inform employees before enabling (template to be provided) **[OPEN]**.

## 5. Records
Keep: version of notices shown, session start timestamp (audit), locale. Do not store audio of the disclosure. Notice versions are listed here and reviewed with each release.

| Version | Date | Change | Reviewer |
| --- | --- | --- | --- |
| 0.1 | [date] | Initial draft | [placeholder] |
