import FreefallCore

/// How a confirmation pause ended (FR-14).
public enum ConfirmationResolution: Sendable, Hashable {
    /// The user approved (button, key, voice) or a countdown elapsed
    /// (`via: .countdownElapsed`).
    case approved(via: ConfirmationVia)
    /// The user declined.
    case denied(via: ConfirmationVia)
    /// An explicit confirmation got no answer in time; treated as "no".
    case timedOut

    /// Whether the action may proceed.
    public var isApproved: Bool {
        if case .approved = self { return true }
        return false
    }

    /// The presenter's decision for this resolution; `nil` for a timeout
    /// and for an elapsed countdown, both of which the controller's own timer
    /// produces.
    public var userDecision: ConfirmationDecision? {
        switch self {
        case .approved(.countdownElapsed), .timedOut: return nil
        case .approved(let via): return .approve(via: via)
        case .denied(let via): return .deny(via: via)
        }
    }
}

/// Timing model of one confirmation pause.
///
/// Countdown mode proceeds unless the user objects: when the deadline passes
/// the pause resolves as `.approved(via: .countdownElapsed)`. Explicit mode
/// needs a yes: when the deadline passes it resolves as `.timedOut`. The first
/// resolution wins; later ones are ignored. Times are wall-clock epoch
/// milliseconds, the base of `ConfirmationPrompt.deadline`.
public struct ConfirmationCountdown: Sendable, Hashable {
    public let prompt: ConfirmationPrompt
    /// When the pause started.
    public let startedAt: Timestamp
    /// The final outcome, once resolved.
    public private(set) var resolution: ConfirmationResolution?

    public init(prompt: ConfirmationPrompt, startedAt: Timestamp) {
        self.prompt = prompt
        self.startedAt = min(startedAt, prompt.deadline)
    }

    /// Convenience for a countdown of `seconds` starting at `startedAt`.
    public init(
        actionId: String,
        description: String,
        actionClass: ActionClass = .irreversible,
        riskCategory: RiskCategory,
        mode: ConfirmationMode = .countdown,
        seconds: Int = ControlDefaults.confirmationSeconds,
        startedAt: Timestamp
    ) {
        let prompt = ConfirmationPrompt(
            actionId: actionId,
            description: description,
            actionClass: actionClass,
            riskCategory: riskCategory,
            mode: mode,
            seconds: seconds,
            deadline: startedAt + Timestamp(max(0, seconds) * 1000)
        )
        self.init(prompt: prompt, startedAt: startedAt)
    }

    /// Total length of the pause in milliseconds.
    public var totalMs: Double { Double(prompt.deadline - startedAt) }

    /// Milliseconds left at `now` (0 once expired).
    public func remainingMs(at now: Timestamp) -> Double {
        max(0, Double(prompt.deadline - now))
    }

    /// Whole seconds left at `now`, rounded up (3, 2, 1, then 0 at the deadline).
    public func remainingSeconds(at now: Timestamp) -> Int {
        Int((remainingMs(at: now) / 1000).rounded(.up))
    }

    /// Fraction of the pause still remaining at `now`, from 1 down to 0.
    public func fractionRemaining(at now: Timestamp) -> Double {
        guard totalMs > 0 else { return 0 }
        return min(1, max(0, remainingMs(at: now) / totalMs))
    }

    /// Whether the deadline has passed at `now`.
    public func isExpired(at now: Timestamp) -> Bool {
        now >= prompt.deadline
    }

    /// The resolution applied when the deadline passes.
    public var expiryResolution: ConfirmationResolution {
        prompt.mode == .countdown ? .approved(via: .countdownElapsed) : .timedOut
    }

    /// Whether the pause is resolved.
    public var isResolved: Bool { resolution != nil }

    /// Record the user's decision. Returns `false` if already resolved.
    @discardableResult
    public mutating func resolve(_ decision: ConfirmationDecision) -> Bool {
        switch decision {
        case .approve(let via): return resolve(.approved(via: via))
        case .deny(let via): return resolve(.denied(via: via))
        }
    }

    /// Record a resolution. Returns `false` if already resolved.
    @discardableResult
    public mutating func resolve(_ resolution: ConfirmationResolution) -> Bool {
        guard self.resolution == nil else { return false }
        self.resolution = resolution
        return true
    }

    /// Advance to `now`: resolves with `expiryResolution` once the deadline has
    /// passed. Returns the resolution, if any.
    @discardableResult
    public mutating func update(at now: Timestamp) -> ConfirmationResolution? {
        if resolution == nil, isExpired(at: now) { resolution = expiryResolution }
        return resolution
    }
}
