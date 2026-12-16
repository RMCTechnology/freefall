/// Detects "Esc pressed twice" (FR-01).
///
/// Two physical presses whose key-downs are at most `windowMs` apart form a
/// double press. Keyboard auto-repeat of a held Esc never counts, and a third
/// press after a detected double starts a new sequence.
public struct DoubleEscapeDetector: Sendable, Hashable {
    /// Maximum time between the two presses.
    public let windowMs: Double

    private var lastPressMs: Double?

    public init(windowMs: Double = ControlDefaults.doubleEscapeWindowMs) {
        self.windowMs = max(0, windowMs)
    }

    /// Register one Esc key-down at `uptimeMs`. Returns `true` when it
    /// completes a double press.
    public mutating func registerPress(at uptimeMs: Double, isRepeat: Bool = false) -> Bool {
        guard !isRepeat else { return false }
        if let last = lastPressMs, uptimeMs >= last, uptimeMs - last <= windowMs {
            lastPressMs = nil
            return true
        }
        lastPressMs = uptimeMs
        return false
    }

    /// Forget a pending first press.
    public mutating func reset() {
        lastPressMs = nil
    }

    /// Whether a first press is waiting for its second at `uptimeMs`.
    public func isArmed(at uptimeMs: Double) -> Bool {
        guard let last = lastPressMs else { return false }
        return uptimeMs >= last && uptimeMs - last <= windowMs
    }
}
