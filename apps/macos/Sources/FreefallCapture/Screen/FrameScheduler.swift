import FreefallCore

/// Paces an event-driven frame stream (FR-07): frames go out only when the
/// content changed, when one was explicitly requested, or (optionally) as a
/// heartbeat, and never faster than the configured frame rate.
public struct FrameScheduler: Sendable, Hashable {
    /// What to do with the current frame.
    public enum Decision: Sendable, Hashable {
        /// Encode and send now.
        case emit
        /// A frame is due but the rate limit forbids it until this uptime (ms).
        case wait(untilMs: Double)
        /// Nothing to send.
        case skip
    }

    /// Frame-rate cap, clamped to `Limits.minFps...Limits.maxFps`.
    public private(set) var fps: Int
    /// Send a frame at least this often even without changes (`nil` = never).
    public var heartbeatMs: Double?
    /// Uptime of the last emitted frame.
    public private(set) var lastEmitMs: Double?
    /// Whether a frame was explicitly requested and not yet sent.
    public private(set) var requestPending: Bool = false

    public init(fps: Int, heartbeatMs: Double? = nil) {
        self.fps = Self.clamp(fps)
        self.heartbeatMs = heartbeatMs.flatMap { $0 > 0 ? $0 : nil }
    }

    /// Clamp a requested rate to the supported 2...10 fps.
    public static func clamp(_ fps: Int) -> Int {
        min(max(fps, Limits.minFps), Limits.maxFps)
    }

    /// Minimum time between two frames.
    public var minIntervalMs: Double { 1000 / Double(fps) }

    /// Change the frame-rate cap.
    public mutating func setFps(_ fps: Int) {
        self.fps = Self.clamp(fps)
    }

    /// Ask for a frame regardless of change detection.
    public mutating func requestFrame() {
        requestPending = true
    }

    /// Forget the emit history (stream restarted); the next frame is due at once.
    public mutating func reset() {
        lastEmitMs = nil
        requestPending = false
    }

    /// When the next heartbeat is due, if heartbeats are enabled and a frame was sent.
    public var nextHeartbeatMs: Double? {
        guard let heartbeatMs, let lastEmitMs else { return nil }
        return lastEmitMs + heartbeatMs
    }

    /// Decide for a frame whose content `changed` relative to the last sent frame.
    /// The first frame after start or `reset()` is always due.
    public func evaluate(changed: Bool, nowMs: Double) -> Decision {
        let heartbeatDue = nextHeartbeatMs.map { nowMs >= $0 } ?? false
        let due = lastEmitMs == nil || changed || requestPending || heartbeatDue
        guard due else { return .skip }
        guard let lastEmitMs else { return .emit }
        let earliest = lastEmitMs + minIntervalMs
        return nowMs >= earliest ? .emit : .wait(untilMs: earliest)
    }

    /// Record that a frame was sent at `nowMs`.
    public mutating func didEmit(atMs nowMs: Double) {
        lastEmitMs = nowMs
        requestPending = false
    }
}

/// Output size of a capture.
public struct CaptureOutputSize: Sendable, Hashable {
    public var width: Int
    public var height: Int
    /// Pixels per point along x and y (Retina native capture = 2).
    public var scaleX: Double
    public var scaleY: Double

    public init(width: Int, height: Int, scaleX: Double, scaleY: Double) {
        self.width = width
        self.height = height
        self.scaleX = scaleX
        self.scaleY = scaleY
    }

    /// The single scale reported in `FrameMeta.scale` (mean of both axes).
    public var scale: Double { (scaleX + scaleY) / 2 }
}

/// Region and resolution math for a capture.
public enum CaptureSizing {
    /// The region to capture: `requested` clipped to `display` (both global
    /// points), or the whole display when nothing was requested. `nil` when
    /// the requested region does not overlap the display or is degenerate.
    public static func resolveRegion(requested: ScreenRect?, display: ScreenRect) -> ScreenRect? {
        guard display.w > 0, display.h > 0 else { return nil }
        guard let requested else { return display }
        guard requested.x.isFinite, requested.y.isFinite, requested.w.isFinite, requested.h.isFinite,
              requested.w > 0, requested.h > 0
        else { return nil }
        let x0 = max(requested.x, display.x)
        let y0 = max(requested.y, display.y)
        let x1 = min(requested.x + requested.w, display.x + display.w)
        let y1 = min(requested.y + requested.h, display.y + display.h)
        guard x1 - x0 >= 1, y1 - y0 >= 1 else { return nil }
        return ScreenRect(x: x0, y: y0, w: x1 - x0, h: y1 - y0)
    }

    /// `region` relative to the display origin (e.g. `SCStreamConfiguration.sourceRect`).
    public static func displayRelative(_ region: ScreenRect, display: ScreenRect) -> ScreenRect {
        ScreenRect(x: region.x - display.x, y: region.y - display.y, w: region.w, h: region.h)
    }

    /// Output pixel size for `region`.
    ///
    /// - Parameters:
    ///   - nativeScale: the display's pixels per point (2 on Retina).
    ///   - maxPixelsPerPoint: upper bound on the scale (1 = one pixel per point,
    ///     enough for UI understanding and much cheaper than native Retina).
    ///   - maxLongEdgePixels: the longer side never exceeds this.
    ///   - resolutionScale: bitrate-controller factor (0...1].
    /// Dimensions are even and at least 16 pixels.
    public static func outputSize(
        region: ScreenRect,
        nativeScale: Double,
        maxPixelsPerPoint: Double = 1,
        maxLongEdgePixels: Int = 1440,
        resolutionScale: Double = 1
    ) -> CaptureOutputSize {
        let native = nativeScale.isFinite && nativeScale > 0 ? nativeScale : 1
        let capScale = maxPixelsPerPoint.isFinite && maxPixelsPerPoint > 0 ? maxPixelsPerPoint : 1
        let factor = resolutionScale.isFinite ? min(max(resolutionScale, 0.05), 1) : 1
        var scale = min(native, capScale) * factor
        let longEdgePoints = max(region.w, region.h, 1)
        let longEdgeLimit = Double(max(16, maxLongEdgePixels))
        if longEdgePoints * scale > longEdgeLimit { scale = longEdgeLimit / longEdgePoints }
        func even(_ value: Double) -> Int { max(16, Int((value / 2).rounded(.down)) * 2) }
        let width = even(max(1, region.w) * scale)
        let height = even(max(1, region.h) * scale)
        return CaptureOutputSize(
            width: width,
            height: height,
            scaleX: Double(width) / max(1, region.w),
            scaleY: Double(height) / max(1, region.h)
        )
    }
}
