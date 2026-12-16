/// Separates deliberate pointer movement from jitter.
///
/// Deltas are summed as a vector while samples keep arriving within
/// `windowMs` of each other. Trackpad noise and a resting hand produce small
/// back-and-forth deltas whose net displacement stays below the threshold;
/// a deliberate move quickly exceeds it. A pause longer than the window
/// starts a fresh measurement.
public struct MovementThresholdFilter: Sendable, Hashable {
    /// Net displacement in points that counts as deliberate movement.
    public let thresholdPoints: Double
    /// Maximum gap between samples of one gesture.
    public let windowMs: Double

    private var accumulatedX: Double = 0
    private var accumulatedY: Double = 0
    private var lastSampleMs: Double?

    public init(
        thresholdPoints: Double = ControlDefaults.movementThresholdPoints,
        windowMs: Double = ControlDefaults.movementWindowMs
    ) {
        self.thresholdPoints = max(0, thresholdPoints)
        self.windowMs = max(0, windowMs)
    }

    /// Net displacement accumulated so far, in points.
    public var accumulatedDistance: Double {
        (accumulatedX * accumulatedX + accumulatedY * accumulatedY).squareRoot()
    }

    /// Add one movement sample. Returns `true` (and resets) when the net
    /// displacement reaches the threshold.
    public mutating func register(dx: Double, dy: Double, at uptimeMs: Double) -> Bool {
        guard dx.isFinite, dy.isFinite else { return false }
        if let last = lastSampleMs, uptimeMs - last > windowMs || uptimeMs < last {
            accumulatedX = 0
            accumulatedY = 0
        }
        lastSampleMs = uptimeMs
        accumulatedX += dx
        accumulatedY += dy
        guard accumulatedDistance >= thresholdPoints, accumulatedDistance > 0 else { return false }
        reset()
        return true
    }

    /// Forget the current measurement.
    public mutating func reset() {
        accumulatedX = 0
        accumulatedY = 0
        lastSampleMs = nil
    }
}
