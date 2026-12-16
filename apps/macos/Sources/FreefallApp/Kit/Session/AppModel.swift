import Foundation
import FreefallControl
import FreefallCore
import Observation

/// Speaks the AI disclosure locally at the start of a new session (EU AI Act
/// Art. 50; macOS: `SystemDisclosureSpeaker`).
public protocol DisclosureSpeaking: Sendable {
    func speak(_ text: String, lang: Lang) async
    func stopSpeaking() async
}

/// The app's central view model: session status, live conversation, typed
/// input, settings and every user command, for all UI surfaces (menu-bar
/// window, status pill, Dock menu, voice).
///
/// Platform-independent and unit-tested on Linux; the macOS layer only renders it.
@MainActor
@Observable
public final class AppModel {
    // MARK: Observable state

    /// Saved settings (environment overrides are applied at use time, not saved).
    public private(set) var settings: AppSettings
    /// Control-layer phase (idle/starting/active/stopping).
    public private(set) var controlPhase: SessionControlPhase = .idle
    /// Session controller state.
    public private(set) var sessionState: SessionState = .idle
    /// Current (or next) session mode.
    public private(set) var mode: SessionMode
    /// Microphone muted.
    public private(set) var muted: Bool
    /// Live transcript, spoken replies and notes of the current session.
    public private(set) var conversation = ConversationLog()
    /// A message for the user (errors, permission warnings).
    public private(set) var banner: String?
    /// Id of the live session, if any.
    public private(set) var sessionId: String?
    /// Whether an access token is stored.
    public private(set) var hasToken = false
    /// The registered start/stop hotkey (display form), if any.
    public private(set) var hotkeyDisplay: String?
    /// Text field contents (FR-05).
    public var draft = ""

    // MARK: Dependencies

    @ObservationIgnored private let settingsStore: any SettingsStore
    @ObservationIgnored private let tokenStore: any AuthTokenStore
    @ObservationIgnored private let environment: [String: String]
    @ObservationIgnored private let preferredLanguages: [String]
    @ObservationIgnored private let clock: any FreefallClock
    @ObservationIgnored private var control: SessionControlCenter?
    @ObservationIgnored private var runtime: SessionRuntime?
    @ObservationIgnored private var disclosure: (any DisclosureSpeaking)?
    @ObservationIgnored private var controlEventsTask: Task<Void, Never>?

    /// Called after settings were saved (macOS applies the Dock policy).
    @ObservationIgnored public var onSettingsApplied: (@MainActor (AppSettings) -> Void)?

    /// - Parameters:
    ///   - settingsStore: persisted preferences.
    ///   - tokenStore: access-token storage (Keychain on macOS).
    ///   - environment: process environment (development overrides).
    ///   - preferredLanguages: system language preference, for `auto`.
    ///   - clock: time source for note timestamps.
    public init(
        settingsStore: any SettingsStore,
        tokenStore: any AuthTokenStore,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        preferredLanguages: [String] = Locale.preferredLanguages,
        clock: any FreefallClock = SystemClock()
    ) {
        self.settingsStore = settingsStore
        self.tokenStore = tokenStore
        self.environment = environment
        self.preferredLanguages = preferredLanguages
        self.clock = clock
        let loaded = settingsStore.load()
        self.settings = loaded
        self.mode = loaded.defaultMode
        self.muted = loaded.startMuted
        self.hasToken = (try? tokenStore.token())?.isEmpty == false
    }

    /// Connect the control center and runtime (two-phase because the runtime
    /// reports to this model).
    public func attach(control: SessionControlCenter, runtime: SessionRuntime, disclosure: (any DisclosureSpeaking)? = nil) {
        self.control = control
        self.runtime = runtime
        self.disclosure = disclosure
        controlEventsTask?.cancel()
        let events = control.events
        controlEventsTask = Task { [weak self] in
            for await event in events {
                self?.handle(event)
            }
        }
    }

    /// Register the configured hotkey with the control center.
    public func registerHotkey() async {
        guard let control else { return }
        do {
            try await control.setToggleHotkey(settings.hotkeyChord)
            hotkeyDisplay = settings.hotkeyChord?.displayString
        } catch {
            hotkeyDisplay = nil
            showBanner(Strings.issueHotkeyInUse(lang))
        }
    }

    // MARK: Derived state

    /// The effective settings (saved settings plus development environment overrides).
    public var effectiveSettings: AppSettings { settings.applyingEnvironment(environment) }

    /// UI language.
    public var lang: Lang { LanguageResolver.resolve(settings.language, preferredLanguages: preferredLanguages) }

    /// Status pill / menu-bar presentation.
    public var status: StatusPresentation {
        StatusPresentation.make(state: sessionState, mode: mode, muted: muted, lang: lang)
    }

    /// True while a session is starting or live.
    public var isSessionActive: Bool { controlPhase != .idle || (sessionState != .idle && sessionState != .ended) }

    /// True when typed text can be sent.
    public var canSendText: Bool {
        isLive && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Session is connected (or resuming).
    public var isLive: Bool {
        switch sessionState {
        case .listening, .planning, .acting, .awaitingConfirmation, .pausedByUser, .reconnecting: return true
        case .idle, .connecting, .ended: return false
        }
    }

    /// Paused after a takeover.
    public var isPausedByUser: Bool { sessionState == .pausedByUser }

    /// How to stop, for the pill and menu (FR-01).
    public var stopHint: String {
        if let hotkeyDisplay { return Strings.stopHint.format(lang, ["hotkey": hotkeyDisplay]) }
        return Strings.stopHintNoHotkey(lang)
    }

    /// Start/stop menu title.
    public var toggleTitle: String {
        isSessionActive ? Strings.stopSession(lang) : Strings.startSession(lang)
    }

    /// Whether onboarding should be shown at launch.
    public var needsOnboarding: Bool {
        !settings.onboardingCompleted || settings.acknowledgedNoticeVersion != Strings.noticeVersion
    }

    // MARK: Commands

    /// Start when idle, stop when running (menu bar, hotkey, Dock).
    public func toggleSession(from entryPoint: ControlEntryPoint = .menuBar) async {
        guard let control else { return }
        if !isSessionActive, let problem = startBlocker() {
            showBanner(problem)
            return
        }
        let outcome = await control.toggle(from: entryPoint)
        if case .failed = outcome, banner == nil {
            showBanner(Strings.startFailed.format(lang, ["detail": "connect"]))
        }
    }

    /// Start a session if none is running.
    public func startSession(from entryPoint: ControlEntryPoint = .menuBar) async {
        guard let control, !isSessionActive else { return }
        if let problem = startBlocker() {
            showBanner(problem)
            return
        }
        _ = await control.start(from: entryPoint)
    }

    /// Stop the session (stop button, menu, Dock, voice).
    public func stopSession(from entryPoint: ControlEntryPoint = .stopButton) async {
        await disclosure?.stopSpeaking()
        _ = await control?.stop(from: entryPoint)
    }

    /// Send the text field contents (FR-05).
    public func submitDraft() async {
        let text = draft
        guard canSendText else { return }
        draft = ""
        await send(text: text)
    }

    /// Send a typed instruction in the current session.
    public func send(text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let runtime else { return }
        if let command = VoiceCommandMatcher.match(trimmed, state: sessionState), command != .muteMicrophone {
            await perform(command, from: .menuBar)
            return
        }
        if let utteranceId = await runtime.sendText(trimmed) {
            conversation.addTyped(trimmed, utteranceId: utteranceId, at: clock.now())
        }
    }

    /// Mute or unmute the microphone.
    public func setMuted(_ newValue: Bool) async {
        guard newValue != muted else { return }
        muted = newValue
        await runtime?.setMuted(newValue)
    }

    /// Toggle the microphone.
    public func toggleMute() async { await setMuted(!muted) }

    /// Hand control back after a takeover.
    public func resume() async {
        await runtime?.resumeAfterTakeover()
    }

    /// Switch teaching mode on or off (FR-15); also the mode of the next session.
    public func setTeachingMode(_ teaching: Bool) async {
        let newMode: SessionMode = teaching ? .teach : .act
        guard newMode != mode else { return }
        mode = newMode
        await runtime?.setMode(newMode)
    }

    /// Answer the pending prompt-injection alert.
    public func respondToInjection(proceed: Bool, via: InjectionResponseVia = .click) async {
        guard let alert = conversation.pendingAlert else { return }
        conversation.resolveAlert(alertId: alert.alertId)
        await runtime?.respondToInjection(alertId: alert.alertId, proceed: proceed, via: via)
    }

    /// Hide the banner.
    public func dismissBanner() { banner = nil }

    // MARK: Settings

    /// Validate, save and apply `newSettings`. Returns the problems found;
    /// nothing is saved when an entry is invalid (missing gateway/workspace
    /// alone do not block saving).
    @discardableResult
    public func saveSettings(_ newSettings: AppSettings) async -> [SettingsIssue] {
        let normalized = newSettings.normalized()
        let issues = SettingsValidator.validate(normalized)
        let blocking = issues.filter { issue in
            switch issue {
            case .gatewayMissing, .workspaceMissing: return false
            default: return true
            }
        }
        guard blocking.isEmpty else { return issues }
        let previous = settings
        settings = normalized
        if previous.hotkey != normalized.hotkey, let control {
            do {
                try await control.setToggleHotkey(normalized.hotkeyChord)
                hotkeyDisplay = normalized.hotkeyChord?.displayString
            } catch {
                settings.hotkey = previous.hotkey
                settingsStore.save(settings)
                onSettingsApplied?(settings)
                return issues + [.hotkeyUnavailable]
            }
        }
        settingsStore.save(settings)
        if previous.language != normalized.language { await runtime?.setLocale(normalized.language) }
        if previous.defaultMode != normalized.defaultMode, !isSessionActive {
            mode = normalized.defaultMode
            await runtime?.setMode(normalized.defaultMode)
        }
        onSettingsApplied?(settings)
        return issues
    }

    /// Record that onboarding finished and the AI notice `version` was acknowledged.
    public func completeOnboarding(acknowledgedNoticeVersion version: String) {
        settings.onboardingCompleted = true
        settings.acknowledgedNoticeVersion = version
        settingsStore.save(settings)
    }

    /// Store the access token (Keychain). Returns `false` if it could not be stored.
    @discardableResult
    public func saveToken(_ token: String) -> Bool {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            try tokenStore.setToken(trimmed)
            hasToken = true
            return true
        } catch {
            return false
        }
    }

    /// Remove the stored access token.
    public func deleteToken() {
        try? tokenStore.deleteToken()
        hasToken = (try? tokenStore.token())?.isEmpty == false
    }

    /// A history client for the current settings, or `nil` when not configured.
    public func makeHistoryClient(http: any HTTPClient = URLSessionHTTPClient()) -> SessionHistoryClient? {
        guard case .success(let endpoints) = GatewayEndpoints.parse(effectiveSettings.gatewayURL) else { return nil }
        return SessionHistoryClient(endpoints: endpoints, tokenProvider: tokenStore.tokenProvider(), http: http)
    }

    /// Localised text for a settings issue.
    public func text(for issue: SettingsIssue) -> String {
        switch issue {
        case .gatewayMissing: return Strings.issueGatewayMissing(lang)
        case .gatewayInvalid: return Strings.issueGatewayInvalid(lang)
        case .gatewayInsecure: return Strings.issueGatewayInsecure(lang)
        case .workspaceMissing: return Strings.issueWorkspaceMissing(lang)
        case .hotkeyInvalid: return Strings.issueHotkeyInvalid(lang)
        case .hotkeyUnavailable: return Strings.issueHotkeyInUse(lang)
        case .invalidBundleId(let id): return Strings.issueBundleId.format(lang, ["id": id])
        case .conflictingBundleId(let id): return Strings.issueConflict.format(lang, ["id": id])
        }
    }

    // MARK: Event handling

    /// Apply a runtime event (called by `SessionRuntime` via the app wiring).
    public func handle(_ event: RuntimeEvent) {
        switch event {
        case .starting(let startMode):
            conversation.reset()
            banner = nil
            mode = startMode
            sessionId = nil
        case .startFailed(let failure):
            switch failure {
            case .notConfigured: showBanner(Strings.startNeedsSettings(lang))
            case .missingToken: showBanner(Strings.startNeedsToken(lang))
            case .connectFailed(let detail): showBanner(Strings.startFailed.format(lang, ["detail": detail]))
            }
        case .session(let sessionEvent):
            handle(sessionEvent)
        }
    }

    /// Apply a control-layer event.
    public func handle(_ event: SessionControlEvent) {
        switch event {
        case .phaseChanged(let phase):
            controlPhase = phase
        case .hotkeyChanged(let chord):
            hotkeyDisplay = chord?.displayString
        case .hotkeyUnavailable:
            hotkeyDisplay = nil
            showBanner(Strings.issueHotkeyInUse(lang))
        }
    }

    private func handle(_ event: SessionEvent) {
        let now = clock.now()
        conversation.apply(event, lang: lang, now: now)
        switch event {
        case .stateChanged(let state):
            sessionState = state
        case .ready(let ready):
            sessionId = ready.sessionId
            mode = ready.mode
            if settings.frameStreamingAllowedByPolicy != ready.policy.allowFrameStreaming {
                settings.frameStreamingAllowedByPolicy = ready.policy.allowFrameStreaming
                settingsStore.save(settings)
            }
            if !ready.resumed {
                let text = Strings.spokenDisclosure(lang)
                conversation.addDisclosure(text, lang: lang, at: now)
                if effectiveSettings.speakDisclosure, let disclosure {
                    let lang = self.lang
                    Task { await disclosure.speak(text, lang: lang) }
                }
                if muted, let runtime {
                    Task { await runtime.setMuted(true) }
                }
            }
        case .modeChanged(let newMode):
            mode = newMode
        case let .transcript(_, text, _, isFinal):
            guard isFinal, let command = VoiceCommandMatcher.match(text, state: sessionState) else { break }
            Task { await self.perform(command, from: .voice) }
        case .warning(let detail):
            if detail.contains("input monitor") {
                showBanner(Strings.inputMonitorWarning(lang))
            } else if detail.contains("microphone") {
                showBanner(Strings.microphoneWarning(lang))
            }
        case .ended(let info):
            sessionState = .ended
            sessionId = nil
            if !Self.isUserInitiated(info) { showBanner(ConversationLog.endText(info, lang: lang)) }
            if let disclosure { Task { await disclosure.stopSpeaking() } }
            if let control { Task { await control.sessionDidEnd() } }
        default:
            break
        }
    }

    private func perform(_ command: VoiceCommand, from entryPoint: ControlEntryPoint) async {
        switch command {
        case .stopSession: await stopSession(from: entryPoint)
        case .resume: await resume()
        case .muteMicrophone: await setMuted(true)
        }
    }

    /// The user ended the session themselves (no banner needed).
    static func isUserInitiated(_ info: SessionEndInfo) -> Bool {
        switch info {
        case .userStopped: return true
        case .server(let payload): return payload.reason == .userStop
        case .fatal, .connectionLost, .startFailed: return false
        }
    }

    private func startBlocker() -> String? {
        let effective = effectiveSettings
        if !SettingsValidator.canStartSession(effective) { return Strings.startNeedsSettings(lang) }
        if (try? tokenStore.token())?.isEmpty != false { return Strings.startNeedsToken(lang) }
        return nil
    }

    private func showBanner(_ text: String) {
        banner = text
    }
}
