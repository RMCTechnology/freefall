import FreefallAX
import FreefallCore

/// How the takeover monitor treats physical input, derived from the session state.
public enum TakeoverSensitivity: String, Sendable, Hashable, CaseIterable {
    /// No session is running: only Esc presses are tracked.
    case off
    /// The agent is not working (listening, paused, reconnecting): physical
    /// input is reported, throttled, without halting; the controller decides.
    case observing
    /// The agent is planning or acting: deliberate input halts agent input
    /// synchronously in the event-tap callback (NFR-04), then is reported.
    case acting
    /// A confirmation pause is showing (FR-14): clicks outside Freefall's own UI
    /// and key presses are reported, pointer movement and scrolling are not, so
    /// the user can move to the Approve/Cancel buttons without "taking over".
    case confirming

    /// The sensitivity matching a controller state.
    public init(sessionState: SessionState) {
        switch sessionState {
        case .idle, .ended:
            self = .off
        case .connecting, .listening, .pausedByUser, .reconnecting:
            self = .observing
        case .planning, .acting:
            self = .acting
        case .awaitingConfirmation:
            self = .confirming
        }
    }
}

/// What to do with one input sample.
public enum TakeoverDecision: Sendable, Hashable {
    /// Not relevant (synthetic, jitter, key-up, throttled, ...).
    case ignore
    /// Physical input: report `user.takeover`; when `haltNow`, halt agent input
    /// synchronously before reporting.
    case takeover(TakeoverSource, haltNow: Bool)
    /// A physical Esc press; `completesDoubleEscape` when it is the second
    /// press within the double-Esc window (FR-01).
    case escape(haltNow: Bool, completesDoubleEscape: Bool)
}

/// Tunables of takeover detection.
public struct TakeoverConfiguration: Sendable, Hashable {
    /// Net pointer displacement that counts as movement.
    public var movementThresholdPoints: Double
    /// Gap after which pointer displacement starts accumulating afresh.
    public var movementWindowMs: Double
    /// Scroll distance that counts as scrolling.
    public var scrollThresholdPoints: Double
    /// Minimum time between two reported takeovers.
    public var reportCooldownMs: Double
    /// Window for "Esc twice".
    public var doubleEscapeWindowMs: Double
    /// Whether pressing only modifier keys counts as input. Off by default so
    /// reaching for a shortcut (e.g. the start/stop hotkey) is not a takeover.
    public var countsModifierOnlyChanges: Bool
    /// Key chords that never count as takeover (Freefall's own hotkeys).
    public var ignoredChords: Set<HotkeyChord>
    /// NFR-04 budget used for latency statistics.
    public var haltBudgetMs: Double

    public init(
        movementThresholdPoints: Double = ControlDefaults.movementThresholdPoints,
        movementWindowMs: Double = ControlDefaults.movementWindowMs,
        scrollThresholdPoints: Double = ControlDefaults.scrollThresholdPoints,
        reportCooldownMs: Double = ControlDefaults.reportCooldownMs,
        doubleEscapeWindowMs: Double = ControlDefaults.doubleEscapeWindowMs,
        countsModifierOnlyChanges: Bool = false,
        ignoredChords: Set<HotkeyChord> = [],
        haltBudgetMs: Double = ControlDefaults.haltBudgetMs
    ) {
        self.movementThresholdPoints = movementThresholdPoints
        self.movementWindowMs = movementWindowMs
        self.scrollThresholdPoints = scrollThresholdPoints
        self.reportCooldownMs = reportCooldownMs
        self.doubleEscapeWindowMs = doubleEscapeWindowMs
        self.countsModifierOnlyChanges = countsModifierOnlyChanges
        self.ignoredChords = ignoredChords
        self.haltBudgetMs = haltBudgetMs
    }
}

/// Pure takeover classification (FR-13, FR-01): turns input samples into
/// decisions. Not thread-safe; `TakeoverEngine` serializes access.
public struct TakeoverDetector: Sendable {
    /// The macOS virtual key code of Escape (`kVK_Escape`).
    public static let escapeKeyCode: UInt16 = KeyCodeTable.escape

    public private(set) var configuration: TakeoverConfiguration
    public private(set) var sensitivity: TakeoverSensitivity

    private var movement: MovementThresholdFilter
    private var scrolling: MovementThresholdFilter
    private var escape: DoubleEscapeDetector
    private var lastReportMs: Double?

    public init(configuration: TakeoverConfiguration = TakeoverConfiguration(), sensitivity: TakeoverSensitivity = .observing) {
        self.configuration = configuration
        self.sensitivity = sensitivity
        movement = MovementThresholdFilter(thresholdPoints: configuration.movementThresholdPoints, windowMs: configuration.movementWindowMs)
        scrolling = MovementThresholdFilter(thresholdPoints: configuration.scrollThresholdPoints, windowMs: configuration.movementWindowMs)
        escape = DoubleEscapeDetector(windowMs: configuration.doubleEscapeWindowMs)
    }

    /// Change the sensitivity. A change clears the report cooldown and the
    /// movement filters, so the first input in the new state is judged afresh.
    public mutating func setSensitivity(_ newValue: TakeoverSensitivity) {
        guard newValue != sensitivity else { return }
        sensitivity = newValue
        resetGestureState()
    }

    /// Replace the chords that never count as takeover.
    public mutating func setIgnoredChords(_ chords: Set<HotkeyChord>) {
        configuration.ignoredChords = chords
    }

    /// Allow the next input to be reported immediately (e.g. after a
    /// provisional halt was released because the controller did not pause).
    public mutating func resetCooldown() {
        lastReportMs = nil
    }

    /// Classify one sample. `insideExcludedZone` is true when the pointer is
    /// over Freefall's own UI (status pill, confirmation buttons).
    public mutating func evaluate(_ sample: InputSample, insideExcludedZone: Bool = false) -> TakeoverDecision {
        guard !sample.isSynthetic else { return .ignore }
        let halts = sensitivity == .acting
        switch sample.kind {
        case let .keyDown(keyCode, modifiers, isRepeat):
            if keyCode == Self.escapeKeyCode {
                guard !isRepeat else { return .ignore }
                let double = escape.registerPress(at: sample.uptimeMs)
                return .escape(haltNow: halts, completesDoubleEscape: double)
            }
            guard sensitivity != .off, !isIgnoredChord(keyCode: keyCode, modifiers: modifiers) else { return .ignore }
            return report(.keyboard, at: sample.uptimeMs, halts: halts)

        case .modifiersChanged:
            guard configuration.countsModifierOnlyChanges, sensitivity != .off else { return .ignore }
            return report(.keyboard, at: sample.uptimeMs, halts: halts)

        case .mouseDown:
            guard sensitivity != .off, !insideExcludedZone else { return .ignore }
            return report(.mouse, at: sample.uptimeMs, halts: halts)

        case let .mouseMove(dx, dy):
            guard sensitivity == .acting || sensitivity == .observing, !insideExcludedZone else { return .ignore }
            guard movement.register(dx: dx, dy: dy, at: sample.uptimeMs) else { return .ignore }
            return report(.mouse, at: sample.uptimeMs, halts: halts)

        case let .scroll(dx, dy, isMomentum):
            guard !isMomentum, sensitivity == .acting || sensitivity == .observing, !insideExcludedZone else { return .ignore }
            guard scrolling.register(dx: dx, dy: dy, at: sample.uptimeMs) else { return .ignore }
            return report(.mouse, at: sample.uptimeMs, halts: halts)

        case .mouseUp, .keyUp:
            return .ignore
        }
    }

    private mutating func report(_ source: TakeoverSource, at uptimeMs: Double, halts: Bool) -> TakeoverDecision {
        if let last = lastReportMs, uptimeMs >= last, uptimeMs - last < configuration.reportCooldownMs {
            return .ignore
        }
        lastReportMs = uptimeMs
        return .takeover(source, haltNow: halts)
    }

    private func isIgnoredChord(keyCode: UInt16, modifiers: KeyModifiers) -> Bool {
        configuration.ignoredChords.contains { $0.matches(keyCode: keyCode, modifiers: modifiers) }
    }

    private mutating func resetGestureState() {
        lastReportMs = nil
        movement.reset()
        scrolling.reset()
    }
}
