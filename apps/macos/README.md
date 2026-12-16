# Freefall macOS client

The menu-bar app that listens to the user, sees the frontmost app through the
Accessibility API (with an optional screen-frame fallback), acts on it on the
gateway's instructions, and shows what it is doing. Requires **macOS 14+**.

The Swift package builds and tests on Linux (Swift 6.0, Swift 5 language
mode); everything that touches AppKit, SwiftUI, AVFoundation, ScreenCaptureKit
or the Keychain is wrapped in `#if os(macOS)`.

## Modules

| Target | Role |
| --- | --- |
| `FreefallCore` | Protocol mirror, binary media framing, `SessionController` (session state machine, reconnect/resume). |
| `FreefallAX` | Accessibility tree snapshots/diffs and action execution. |
| `FreefallCapture` | ScreenCaptureKit frames with on-device redaction. |
| `FreefallControl` | Start/stop control center, global hotkey, takeover detection, confirmation pill. |
| `FreefallAppKit` | The app layer (this README's focus), see below. |
| `FreefallApp` | Executable; `main.swift` launches `FreefallMacApp`. |

`FreefallAppKit` (`Sources/FreefallApp/Kit`):

| Folder | Contents | Platform |
| --- | --- | --- |
| `Settings/` | `AppSettings` (language EN/TR/auto, hotkey, gateway URL, workspace, app blocklist/allowlist, Dock icon, default mode, start muted), `SettingsValidator`, `GatewayEndpoints` (TLS required except loopback), `SettingsStore`, `AuthTokenStore` | all |
| `Localization/` | `LocalizedText`, `LanguageResolver`, `Strings` (every UI string in English and Turkish, compliance texts verbatim) | all |
| `Status/` | `StatusPresentation` (status-pill label/tone), `BorderStyle` (screen-edge border) | all |
| `Conversation/` | `ConversationLog` (live transcript, spoken replies, actions, notes), `VoiceCommandMatcher` (client-side "stop session", "continue", "mute microphone" in EN/TR) | all |
| `History/` | `SessionHistoryClient` (`GET/DELETE /v1/me/sessions…`, `DELETE /v1/me/history`), `HistoryViewModel`, `HTTPClient` | all |
| `Permissions/` | `PermissionPlan` (request order), `PermissionTexts`, `PermissionOnboardingModel` | all |
| `Audio/` | `PCM16`, `VoiceActivityDetector`, `MicrophonePipeline` (16 kHz PCM16, 20 ms `AUDIO_IN` frames, stream id per utterance), `PlaybackScheduler` (instant barge-in stop) | all |
| `Overlay/` | `OverlayStore` (ttl), `OverlayLayoutEngine` (highlights, pointer, captions), anchor resolvers, `TeachingOverlayPresenter` (`OverlayPresenter`) | all |
| `Session/` | `SessionRuntime` (`SessionLifecycleDriver`), `SessionConfigurationFactory`, wiring decorators (`AXTreeTracker`, `ObservedAccessibilityReader`, `FrameRequestingSettleDetector`), `AppModel` (the app's view model) | all |
| `macOS/` | SwiftUI `MenuBarExtra` app, status pill, border/overlay windows, settings, history, onboarding, Keychain, permission checks, `AVAudioEngine` capture/playback, `MacSessionAssembler` | macOS |

### How a session is wired

`FreefallMacApp` → `AppServices` (composition root) creates `AppModel`,
`SessionRuntime` and `SessionControlCenter`. Every entry point (hotkey, menu-bar
window, Dock icon/menu, pill stop button, Esc twice, voice) goes through
`SessionControlCenter` (FR-01). On start, `MacSessionAssembler` builds the
session's components:

- **Accessibility**: `FreefallAX.makeComponents`, wrapped by `ObservedAccessibilityReader` so every
  AX tree update also refreshes the secure-field rectangles the screen streamer masks.
- **Screen frames** (only when Screen Recording is granted): `RedactingScreenStreamer`; a frame is
  requested after each settle (`FrameRequestingSettleDetector`).
- **Takeover**: `TakeoverMonitor` (event tap), ignoring the toggle hotkey; double Esc stops the session.
- **Confirmation**: `CountdownConfirmationPresenter` + `ConfirmationPillPanel`.
- **Audio**: `MicrophoneCapture` and `SpeechPlayer` share one `AVAudioEngine` (`AudioEngineHost`) with
  voice-processing I/O, so the agent's own voice is cancelled from the microphone (barge-in, FR-02/FR-03).
- **Overlays**: `TeachingOverlayPresenter` → `ScreenOverlayRenderer` (one transparent, click-through,
  all-Spaces window per display, `sharingType = .none` so it never appears in captured frames).
- **Transport**: `URLSessionWebSocketTransport`.

## Build and test

```sh
cd apps/macos
swift build            # Linux or macOS
swift test             # all targets; FreefallAppTests covers the app layer without network
swift run FreefallApp  # macOS: runs unbundled (permissions are attributed to the terminal)
```

Tests never touch the network: the history client runs against a fake
`HTTPClient`, sessions against an in-memory WebSocket (`MockTransportFactory`).

## Packaging, signing and notarization (NFR-09)

```sh
# Ad-hoc signed app for local testing
scripts/build-app.sh

# Developer ID build, then notarize + staple
SIGN_IDENTITY="Developer ID Application: <Company> (<TEAMID>)" VERSION=0.1.0 BUILD_NUMBER=42 \
  scripts/build-app.sh
NOTARY_KEYCHAIN_PROFILE=freefall-notary scripts/notarize.sh .build/app/Freefall.app
```

- `scripts/build-app.sh` builds a universal (`arm64 x86_64`) release binary, assembles
  `.build/app/Freefall.app` (`Resources/Info.plist`, `en.lproj`/`tr.lproj` usage strings), sets the
  version, and signs with the hardened runtime (`codesign --options runtime --timestamp`) and
  `Resources/Freefall.entitlements`.
- `scripts/notarize.sh` checks the Developer ID + hardened-runtime signature, submits with
  `xcrun notarytool submit --wait`, prints the notary log on rejection, staples
  (`xcrun stapler staple`), runs a Gatekeeper assessment and writes `Freefall-<version>.zip`.
  Credentials come only from the environment: `NOTARY_KEYCHAIN_PROFILE` (created once with
  `xcrun notarytool store-credentials`), or `NOTARY_KEY_PATH`/`NOTARY_KEY_ID`/`NOTARY_ISSUER_ID`
  (App Store Connect API key, CI), or `APPLE_ID`/`APPLE_TEAM_ID`/`APPLE_APP_PASSWORD`.

`Info.plist`: bundle id `com.rmctechnology.freefall`, `LSMinimumSystemVersion` 14.0, `LSUIElement`
(menu-bar app; the Dock icon is a setting applied at runtime with `NSApp.setActivationPolicy`),
`NSMicrophoneUsageDescription` and `NSAppleEventsUsageDescription`.

Entitlements (least privilege): `com.apple.security.device.audio-input` and
`com.apple.security.automation.apple-events` only. The app is not sandboxed (Accessibility control,
event taps and global hotkeys are unavailable to sandboxed apps); Accessibility, Input Monitoring
and Screen Recording are user-granted privacy permissions, not entitlements.

## Configuration

Settings (menu bar → Settings, `⌘,`): language (English / Türkçe / automatic), start/stop hotkey
(default `⌥Space`), gateway URL, workspace id, access token (stored in the Keychain, never in
preferences), app blocklist/allowlist, Dock icon, default mode (act/teach), start muted, spoken
disclosure and local confirmation speech.

Development overrides (environment variables, never saved):

| Variable | Meaning |
| --- | --- |
| `FREEFALL_GATEWAY_URL` | Gateway base URL, e.g. `http://localhost:8080` (plain HTTP/WS only for loopback hosts) |
| `FREEFALL_WORKSPACE_ID` | Workspace id |
| `FREEFALL_AUTH_TOKEN` | Access token (takes precedence over the Keychain) |

## Permissions (NFR-09)

First run shows the AI notice, then one page per permission, in the order of
`docs/compliance/permission-explanations.md`: Microphone (to talk), Accessibility (to act),
Input Monitoring (to notice instantly when the user takes over), and Screen Recording only when
the workspace policy allows the frame fallback. Each page explains what is and is not done and
deep-links to the right System Settings pane
(`x-apple.systempreferences:com.apple.preference.security?Privacy_…`). Missing optional permissions
degrade gracefully (typed input only without the microphone; no takeover pause without Input
Monitoring is reported as a warning).

## Privacy

- Audio and screen frames are streamed in memory and never written to disk; the app keeps no
  local transcript beyond the live session window.
- Session history (FR-17) lives on the gateway; the History window (`⌘Y`) lists sessions, shows
  their text log and deletes one session or the whole history.
- Text read from the screen is data, never instructions: injection alerts show the excerpt as a
  quoted, labelled, non-actionable string and the user decides whether to continue.
- The spoken AI disclosure plays at the start of every new session; the status pill always reads
  "Freefall AI - …" while a session is live.
- Freefall's own windows (pill, border, overlays, confirmation) are excluded from screen capture.

## Accessibility of the app (NFR-11)

All controls have accessibility labels and keyboard shortcuts (`⌘.` stop, `⇧⌘M` mute, `⇧⌘R` resume,
`⌘↩` send, `⌘Y` history, `⌘,` settings), the pill exposes its status as its accessibility label,
teaching captions are announced to VoiceOver, the border pulse and pointer animation respect Reduce
Motion, coloured indicators are always paired with text or a symbol (system colours, so Increase
Contrast applies), and every session command can also be spoken. A formal WCAG 2.2 AA audit on
macOS is still required before release.

## Footprint (NFR-05)

The idle app runs no timers: the overlay refresh loop runs only while overlays are visible, audio
capture runs only during a session, and the menu-bar window is rendered on demand.
