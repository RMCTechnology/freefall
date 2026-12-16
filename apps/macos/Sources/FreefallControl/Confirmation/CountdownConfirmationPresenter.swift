import FreefallCore

/// Everything a confirmation UI needs to render one pause.
public struct ConfirmationPresentation: Sendable {
    /// Timing model (deadline, remaining time, mode).
    public var countdown: ConfirmationCountdown
    /// UI language.
    public var locale: SessionLocale
    /// Approve button label.
    public var approveLabel: String
    /// Deny button label.
    public var denyLabel: String
    /// The text spoken when the pause began (also usable as accessibility label).
    public var spokenPrompt: String
    /// Call when the user clicks approve.
    public var onApprove: @Sendable () -> Void
    /// Call when the user clicks deny.
    public var onDeny: @Sendable () -> Void

    public init(
        countdown: ConfirmationCountdown,
        locale: SessionLocale,
        approveLabel: String,
        denyLabel: String,
        spokenPrompt: String,
        onApprove: @escaping @Sendable () -> Void,
        onDeny: @escaping @Sendable () -> Void
    ) {
        self.countdown = countdown
        self.locale = locale
        self.approveLabel = approveLabel
        self.denyLabel = denyLabel
        self.spokenPrompt = spokenPrompt
        self.onApprove = onApprove
        self.onDeny = onDeny
    }

    /// The action the pause guards.
    public var actionId: String { countdown.prompt.actionId }

    /// The action's user-facing description, e.g. "Click Send".
    public var detail: String { countdown.prompt.description }

    /// The title at `now`, e.g. "Sending in 2".
    public func title(at now: Timestamp) -> String {
        ConfirmationPhrasebook.title(for: countdown.prompt, remainingSeconds: countdown.remainingSeconds(at: now), locale: locale)
    }
}

/// Renders confirmation pauses (the SwiftUI pill on macOS, a fake in tests).
public protocol ConfirmationDisplay: Sendable {
    /// Show (or replace) the pause for `presentation.actionId`.
    func show(_ presentation: ConfirmationPresentation) async
    /// Remove the pause for `actionId`. Idempotent.
    func hide(actionId: String) async
}

/// The spoken-prompt hook (FR-14: "3 s countdown plus spoken prompt").
///
/// The gateway normally speaks the prompt through `agent.say`; install a local
/// speaker only when that is unavailable (e.g. muted agent audio), so the
/// prompt is not spoken twice.
public protocol ConfirmationSpeaker: Sendable {
    /// Speak `text`. May return as soon as speech has started; speech of a
    /// previous utterance is replaced.
    func speak(_ text: String, language: Lang, utteranceId: String) async
    /// Stop `utteranceId` immediately. Idempotent.
    func stopSpeaking(utteranceId: String) async
}

/// `ConfirmationPresenter` that shows a countdown pill, optionally speaks the
/// prompt, and returns the user's click (FR-14).
///
/// The `SessionController` owns the timer: it approves when a countdown
/// elapses and denies when an explicit confirmation times out, then cancels
/// `present` and calls `dismiss`. This presenter therefore only ever returns
/// decisions the user made (or `nil` when cancelled/dismissed).
public actor CountdownConfirmationPresenter: ConfirmationPresenter {
    private struct Pending {
        var countdown: ConfirmationCountdown
        let slot: OneShot<ConfirmationDecision>
        var speech: Task<Void, Never>?
    }

    private let display: any ConfirmationDisplay
    private let speaker: (any ConfirmationSpeaker)?
    private let clock: any FreefallClock
    private var locale: SessionLocale
    private var pending: [String: Pending] = [:]

    /// - Parameters:
    ///   - display: the UI.
    ///   - speaker: optional local spoken-prompt hook.
    ///   - clock: wall clock for the countdown start.
    ///   - locale: UI and speech language.
    public init(
        display: any ConfirmationDisplay,
        speaker: (any ConfirmationSpeaker)? = nil,
        clock: any FreefallClock = SystemClock(),
        locale: SessionLocale = .en
    ) {
        self.display = display
        self.speaker = speaker
        self.clock = clock
        self.locale = locale
    }

    /// Change the UI and speech language for future prompts.
    public func setLocale(_ locale: SessionLocale) {
        self.locale = locale
    }

    /// Action ids of the pauses currently shown.
    public var activeActionIds: [String] { pending.keys.sorted() }

    /// The countdown model of a shown pause.
    public func countdown(for actionId: String) -> ConfirmationCountdown? {
        pending[actionId]?.countdown
    }

    // MARK: - ConfirmationPresenter

    public func present(_ prompt: ConfirmationPrompt) async -> ConfirmationDecision? {
        let id = prompt.actionId
        // A new prompt for the same action replaces the old one.
        if let previous = pending.removeValue(forKey: id) {
            previous.slot.fail(CancellationError())
            previous.speech?.cancel()
        }

        let slot = OneShot<ConfirmationDecision>()
        let countdown = ConfirmationCountdown(prompt: prompt, startedAt: clock.now())
        pending[id] = Pending(countdown: countdown, slot: slot, speech: nil)

        let spoken = ConfirmationPhrasebook.spokenPrompt(for: prompt, locale: locale)
        let presentation = ConfirmationPresentation(
            countdown: countdown,
            locale: locale,
            approveLabel: ConfirmationPhrasebook.approveLabel(locale: locale, mode: prompt.mode),
            denyLabel: ConfirmationPhrasebook.denyLabel(locale: locale),
            spokenPrompt: spoken,
            onApprove: { [weak self] in
                guard let self else { return }
                Task { await self.approve(actionId: id) }
            },
            onDeny: { [weak self] in
                guard let self else { return }
                Task { await self.deny(actionId: id) }
            }
        )
        await display.show(presentation)

        if let speaker, pending[id]?.slot === slot, !slot.isResolved {
            let language = ConfirmationPhrasebook.language(for: locale)
            pending[id]?.speech = Task {
                await withTaskCancellationHandler {
                    await speaker.speak(spoken, language: language, utteranceId: id)
                } onCancel: {
                    Task { await speaker.stopSpeaking(utteranceId: id) }
                }
            }
        }

        // `nil` when the calling task is cancelled or the pause is dismissed.
        let decision = try? await slot.value
        await finish(actionId: id, slot: slot)
        return decision
    }

    public func dismiss(actionId: String) async {
        guard let entry = pending.removeValue(forKey: actionId) else {
            await display.hide(actionId: actionId)
            return
        }
        entry.slot.fail(CancellationError())
        await teardown(entry, actionId: actionId)
    }

    // MARK: - User input

    /// The user approved the pause for `actionId`. Returns `false` if none is shown.
    @discardableResult
    public func approve(actionId: String, via: ConfirmationVia = .click) -> Bool {
        decide(actionId: actionId, .approve(via: via))
    }

    /// The user declined the pause for `actionId`. Returns `false` if none is shown.
    @discardableResult
    public func deny(actionId: String, via: ConfirmationVia = .click) -> Bool {
        decide(actionId: actionId, .deny(via: via))
    }

    // MARK: - Private

    private func decide(actionId: String, _ decision: ConfirmationDecision) -> Bool {
        guard var entry = pending[actionId], !entry.slot.isResolved else { return false }
        guard entry.countdown.resolve(decision) else { return false }
        pending[actionId] = entry
        return entry.slot.succeed(decision)
    }

    private func finish(actionId: String, slot: OneShot<ConfirmationDecision>) async {
        guard let entry = pending[actionId], entry.slot === slot else { return }
        pending.removeValue(forKey: actionId)
        await teardown(entry, actionId: actionId)
    }

    private func teardown(_ entry: Pending, actionId: String) async {
        entry.speech?.cancel()
        if let speaker, entry.speech != nil { await speaker.stopSpeaking(utteranceId: actionId) }
        await display.hide(actionId: actionId)
    }
}
