import FreefallCore

/// Conversions between the coordinate spaces used on macOS.
///
/// - **Global top-left** (protocol, Accessibility, Quartz/CGEvent): origin at
///   the top-left of the primary display, y grows downwards.
/// - **AppKit** (`NSScreen.frame`, `NSWindow`, `NSEvent.mouseLocation`): origin
///   at the bottom-left of the primary display, y grows upwards.
///
/// Both spaces share the x axis and use points, so a conversion only needs the
/// primary display height.
public enum CoordinateSpace {
    /// Convert a global top-left point to AppKit coordinates (and back: the
    /// mapping is its own inverse).
    public static func flip(_ point: ScreenPoint, primaryDisplayHeight: Double) -> ScreenPoint {
        ScreenPoint(x: point.x, y: primaryDisplayHeight - point.y)
    }

    /// Convert a rect between global top-left and AppKit coordinates. `x`/`y`
    /// name the top-left corner in the top-left space and the bottom-left
    /// corner in AppKit space; the mapping is its own inverse.
    public static func flip(_ rect: ScreenRect, primaryDisplayHeight: Double) -> ScreenRect {
        ScreenRect(x: rect.x, y: primaryDisplayHeight - rect.y - rect.h, w: rect.w, h: rect.h)
    }

    /// Intersection of two rects, or `nil` when they do not overlap.
    public static func intersection(_ a: ScreenRect, _ b: ScreenRect) -> ScreenRect? {
        let x1 = max(a.x, b.x)
        let y1 = max(a.y, b.y)
        let x2 = min(a.x + a.w, b.x + b.w)
        let y2 = min(a.y + a.h, b.y + b.h)
        guard x2 > x1, y2 > y1 else { return nil }
        return ScreenRect(x: x1, y: y1, w: x2 - x1, h: y2 - y1)
    }
}

/// The arrangement of displays, in global top-left points.
public struct DisplayLayout: Sendable, Hashable {
    /// Display bounds; the primary display is first and has origin (0, 0).
    public var displays: [ScreenRect]

    public init(displays: [ScreenRect]) {
        self.displays = displays
    }

    /// Height of the primary display (the flip constant for AppKit conversions).
    public var primaryHeight: Double { displays.first?.h ?? 0 }

    /// Whether `point` lies on any display. With no known displays every
    /// finite point is accepted.
    public func contains(_ point: ScreenPoint) -> Bool {
        guard point.x.isFinite, point.y.isFinite else { return false }
        if displays.isEmpty { return true }
        return displays.contains { Self.strictlyContains($0, point) }
    }

    /// The point where an element with `frame` should be clicked: the centre of
    /// its largest visible part. `nil` when the frame is empty or off every display.
    public func clickPoint(for frame: ScreenRect) -> ScreenPoint? {
        guard frame.w > 0, frame.h > 0, frame.x.isFinite, frame.y.isFinite else { return nil }
        if displays.isEmpty { return frame.center }
        let centre = frame.center
        if contains(centre) { return centre }
        let visible = displays
            .compactMap { CoordinateSpace.intersection(frame, $0) }
            .max { $0.w * $0.h < $1.w * $1.h }
        return visible?.center
    }

    /// Points on a display's far edge belong to the neighbouring display (or to
    /// nothing), matching Quartz hit testing.
    private static func strictlyContains(_ rect: ScreenRect, _ point: ScreenPoint) -> Bool {
        point.x >= rect.x && point.x < rect.x + rect.w && point.y >= rect.y && point.y < rect.y + rect.h
    }
}

/// Plans the intermediate pointer positions of a drag.
public enum DragPlanner {
    /// Default drag duration when the action does not specify one.
    public static let defaultDurationMs = 300
    /// Interval between intermediate mouse-dragged events.
    public static let stepIntervalMs = 10

    /// Points from just after `from` up to and including `to`, eased so the
    /// drag starts and ends slowly (drop targets need to see movement).
    public static func path(from: ScreenPoint, to: ScreenPoint, durationMs: Int?) -> [ScreenPoint] {
        let duration = max(0, min(durationMs ?? defaultDurationMs, 5000))
        let steps = max(4, min(duration / stepIntervalMs, 240))
        return (1...steps).map { step in
            let t = Double(step) / Double(steps)
            let eased = t * t * (3 - 2 * t) // smoothstep
            return ScreenPoint(x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased)
        }
    }

    /// Delay between consecutive points of a path with `count` points.
    public static func stepDelayMs(durationMs: Int?, count: Int) -> Int {
        guard count > 0 else { return 0 }
        let duration = max(0, min(durationMs ?? defaultDurationMs, 5000))
        return duration / count
    }
}

/// One scroll-wheel event in Quartz units.
public struct ScrollStep: Sendable, Hashable {
    /// Vertical wheel delta in pixels (Quartz: positive scrolls up).
    public var wheelVertical: Int32
    /// Horizontal wheel delta in pixels (Quartz: positive scrolls left).
    public var wheelHorizontal: Int32
}

/// Converts protocol scroll deltas to Quartz scroll-wheel events.
public enum ScrollPlanner {
    /// Largest delta per event; larger scrolls are split so apps animate and
    /// lazy-load content as they would for a real wheel.
    public static let maxPixelsPerEvent = 240.0
    /// Upper bound on events for one scroll action.
    public static let maxEvents = 60

    /// Protocol convention: positive `dy` moves the content towards its end
    /// (down), positive `dx` right. Quartz uses the opposite signs.
    public static func steps(dx: Double, dy: Double) -> [ScrollStep] {
        let dx = dx.isFinite ? dx : 0
        let dy = dy.isFinite ? dy : 0
        let largest = max(abs(dx), abs(dy))
        guard largest >= 0.5 else { return [] }
        let count = min(maxEvents, max(1, Int((largest / maxPixelsPerEvent).rounded(.up))))
        var steps: [ScrollStep] = []
        var sentX = 0.0
        var sentY = 0.0
        for index in 1...count {
            // Cumulative rounding so the per-event integers sum to the total.
            let targetX = (dx * Double(index) / Double(count)).rounded()
            let targetY = (dy * Double(index) / Double(count)).rounded()
            let stepX = clamp(targetX - sentX)
            let stepY = clamp(targetY - sentY)
            sentX += Double(stepX)
            sentY += Double(stepY)
            if stepX != 0 || stepY != 0 { steps.append(ScrollStep(wheelVertical: -stepY, wheelHorizontal: -stepX)) }
        }
        return steps
    }

    private static func clamp(_ value: Double) -> Int32 {
        Int32(max(-100_000, min(100_000, value)))
    }
}
