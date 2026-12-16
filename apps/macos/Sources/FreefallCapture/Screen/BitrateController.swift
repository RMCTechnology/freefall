import FreefallCore

/// Keeps the screen stream within its bitrate cap (NFR-05: <= 2 Mbps).
///
/// Two mechanisms work together:
/// - **Hard cap.** A sliding window (1 s by default) tracks the bytes sent;
///   a frame may only be sent when the window plus the frame stays within
///   `maxKbps`. Callers defer frames until `earliestSendTime`.
/// - **Adaptive quality.** After each frame the JPEG quality moves towards
///   a per-frame byte target derived from the cap and the recent frame rate;
///   when quality bottoms out the controller recommends a lower resolution,
///   and raises it again once frames are comfortably small.
public struct BitrateController: Sendable {
    /// Tuning knobs.
    public struct Configuration: Sendable, Hashable {
        /// Bitrate cap in kilobits per second (1 kbit = 1000 bits).
        public var maxKbps: Int
        /// Length of the sliding window the cap applies to.
        public var windowMs: Double
        public var initialQuality: Double
        public var minQuality: Double
        public var maxQuality: Double
        /// Additive quality step when frames are small.
        public var qualityStep: Double
        /// Lowest recommended resolution scale (1 = configured output size).
        public var minResolutionScale: Double
        /// Multiplicative resolution step.
        public var resolutionStep: Double

        public init(
            maxKbps: Int = Limits.maxVideoKbps,
            windowMs: Double = 1000,
            initialQuality: Double = 0.6,
            minQuality: Double = 0.3,
            maxQuality: Double = 0.8,
            qualityStep: Double = 0.05,
            minResolutionScale: Double = 0.5,
            resolutionStep: Double = 0.85
        ) {
            self.maxKbps = max(1, maxKbps)
            self.windowMs = max(1, windowMs)
            self.minQuality = min(max(0.05, minQuality), 1)
            self.maxQuality = min(max(self.minQuality, maxQuality), 1)
            self.initialQuality = min(max(self.minQuality, initialQuality), self.maxQuality)
            self.qualityStep = max(0.01, qualityStep)
            self.minResolutionScale = min(max(0.1, minResolutionScale), 1)
            self.resolutionStep = min(max(0.5, resolutionStep), 0.95)
        }
    }

    public let configuration: Configuration
    /// JPEG quality (0...1) to use for the next frame.
    public private(set) var quality: Double
    /// Recommended output resolution relative to the configured size (min...1).
    public private(set) var resolutionScale: Double

    private var history: [(atMs: Double, bytes: Int)] = []
    private var lastThrottleAdjustMs: Double?

    public init(configuration: Configuration = Configuration()) {
        self.configuration = configuration
        self.quality = configuration.initialQuality
        self.resolutionScale = 1
    }

    /// Bytes allowed within one window.
    public var windowBudgetBytes: Int {
        Int(Double(configuration.maxKbps) * 1000 / 8 * configuration.windowMs / 1000)
    }

    /// Bytes sent within the window ending at `nowMs`.
    public func bytesInWindow(atMs nowMs: Double) -> Int {
        history.reduce(0) { $0 + ($1.atMs > nowMs - configuration.windowMs ? $1.bytes : 0) }
    }

    /// Frames sent within the window ending at `nowMs`.
    public func framesInWindow(atMs nowMs: Double) -> Int {
        history.reduce(0) { $0 + ($1.atMs > nowMs - configuration.windowMs ? 1 : 0) }
    }

    /// Observed bitrate over the window, in kbit/s.
    public func observedKbps(atMs nowMs: Double) -> Double {
        Double(bytesInWindow(atMs: nowMs)) * 8 / configuration.windowMs
    }

    /// Whether a frame of `bytes` can be sent at `nowMs` without exceeding the cap.
    public func canSend(bytes: Int, atMs nowMs: Double) -> Bool {
        bytes <= windowBudgetBytes && bytesInWindow(atMs: nowMs) + bytes <= windowBudgetBytes
    }

    /// The earliest time (>= `nowMs`) at which a frame of `bytes` fits, or
    /// `nil` if it can never fit (larger than the whole window budget).
    public func earliestSendTime(bytes: Int, atMs nowMs: Double) -> Double? {
        guard bytes <= windowBudgetBytes else { return nil }
        var inWindow = history.filter { $0.atMs > nowMs - configuration.windowMs }
        var total = inWindow.reduce(0) { $0 + $1.bytes }
        var time = nowMs
        while total + bytes > windowBudgetBytes, !inWindow.isEmpty {
            let oldest = inWindow.removeFirst()
            total -= oldest.bytes
            // The entry leaves the window just after `atMs + windowMs`.
            time = max(time, oldest.atMs + configuration.windowMs + 1)
        }
        return time
    }

    /// Per-frame byte target given the configured fps cap and the recent rate.
    public func targetFrameBytes(fpsCap: Int, atMs nowMs: Double) -> Int {
        let cap = Double(max(1, fpsCap))
        let recent = Double(framesInWindow(atMs: nowMs)) * 1000 / configuration.windowMs
        let expectedFps = min(cap, max(Double(Limits.minFps), recent))
        return max(1, Int(Double(windowBudgetBytes) * 1000 / configuration.windowMs / expectedFps))
    }

    /// Record a sent frame and adapt quality/resolution.
    public mutating func record(frameBytes: Int, atMs nowMs: Double, fpsCap: Int) {
        let target = targetFrameBytes(fpsCap: fpsCap, atMs: nowMs)
        history.append((nowMs, max(0, frameBytes)))
        prune(atMs: nowMs)
        let ratio = Double(frameBytes) / Double(target)
        if ratio > 1.15 {
            if quality > configuration.minQuality + 1e-9 {
                // Larger overshoots take larger steps, at least one step.
                let proportional = quality * (1 - 1 / ratio.squareRoot())
                quality = max(configuration.minQuality, quality - max(configuration.qualityStep, proportional))
            } else {
                stepResolutionDown()
            }
        } else if ratio < 0.6 {
            if resolutionScale < 1 - 1e-9 {
                resolutionScale = min(1, resolutionScale / configuration.resolutionStep)
            } else {
                quality = min(configuration.maxQuality, quality + configuration.qualityStep)
            }
        }
    }

    /// A frame could not be encoded within the byte limit even at the lowest
    /// quality: drop quality to the floor and recommend a lower resolution.
    public mutating func noteOversizedFrame() {
        quality = configuration.minQuality
        stepResolutionDown()
    }

    /// A due frame had to wait for the bitrate window: demand exceeds the cap,
    /// so shrink frames (quality first, then resolution). Adjusts at most once
    /// per quarter window so repeated deferrals of one frame do not collapse quality.
    public mutating func noteThrottled(atMs nowMs: Double) {
        if let last = lastThrottleAdjustMs, nowMs - last < configuration.windowMs / 4 { return }
        lastThrottleAdjustMs = nowMs
        if quality > configuration.minQuality + 1e-9 {
            quality = max(configuration.minQuality, quality - configuration.qualityStep)
        } else {
            stepResolutionDown()
        }
    }

    /// Forget the send history (e.g. after the stream restarts); keeps quality.
    public mutating func resetWindow() {
        history.removeAll()
    }

    private mutating func stepResolutionDown() {
        resolutionScale = max(configuration.minResolutionScale, resolutionScale * configuration.resolutionStep)
    }

    private mutating func prune(atMs nowMs: Double) {
        history.removeAll { $0.atMs <= nowMs - configuration.windowMs }
    }
}
