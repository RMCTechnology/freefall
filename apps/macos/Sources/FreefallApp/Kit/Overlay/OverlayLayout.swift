import Foundation
import FreefallCore

/// A highlighted element (box or circle) with an optional label.
public struct HighlightLayout: Sendable, Hashable, Identifiable {
    public var id: String
    /// Padded element frame, global top-left points.
    public var rect: ScreenRect
    public var shape: HighlightShape
    public var label: String?
    /// Frame of the label chip, if any.
    public var labelFrame: ScreenRect?
}

/// The animated teaching pointer: glides from `start` to `tip`.
public struct PointerLayout: Sendable, Hashable, Identifiable {
    public var id: String
    public var tip: ScreenPoint
    public var start: ScreenPoint
    public var label: String?
    public var labelFrame: ScreenRect?
}

/// A caption bubble.
public struct CaptionLayout: Sendable, Hashable, Identifiable {
    public var id: String
    public var text: String
    public var frame: ScreenRect
}

/// Resolved overlay geometry for drawing, in global top-left points (or, after
/// `localized(to:)`, relative to one display's top-left corner).
public struct OverlayScene: Sendable, Hashable {
    public var highlights: [HighlightLayout] = []
    public var pointers: [PointerLayout] = []
    public var captions: [CaptionLayout] = []

    public init(highlights: [HighlightLayout] = [], pointers: [PointerLayout] = [], captions: [CaptionLayout] = []) {
        self.highlights = highlights
        self.pointers = pointers
        self.captions = captions
    }

    public var isEmpty: Bool { highlights.isEmpty && pointers.isEmpty && captions.isEmpty }

    /// The parts that touch `display`, translated so `display`'s top-left is the origin.
    public func localized(to display: ScreenRect) -> OverlayScene {
        func shift(_ r: ScreenRect) -> ScreenRect { ScreenRect(x: r.x - display.x, y: r.y - display.y, w: r.w, h: r.h) }
        func shift(_ p: ScreenPoint) -> ScreenPoint { ScreenPoint(x: p.x - display.x, y: p.y - display.y) }
        func touches(_ r: ScreenRect) -> Bool { CoordinateGeometry.intersects(r, display) }
        var scene = OverlayScene()
        scene.highlights = highlights.filter { touches($0.rect) }.map {
            HighlightLayout(id: $0.id, rect: shift($0.rect), shape: $0.shape, label: $0.label, labelFrame: $0.labelFrame.map(shift))
        }
        scene.pointers = pointers.filter { display.contains($0.tip) }.map {
            PointerLayout(id: $0.id, tip: shift($0.tip), start: shift($0.start), label: $0.label, labelFrame: $0.labelFrame.map(shift))
        }
        scene.captions = captions.filter { touches($0.frame) }.map {
            CaptionLayout(id: $0.id, text: $0.text, frame: shift($0.frame))
        }
        return scene
    }
}

/// Small geometry helpers on `ScreenRect` (global top-left points).
public enum CoordinateGeometry {
    /// True if the rects overlap with positive area.
    public static func intersects(_ a: ScreenRect, _ b: ScreenRect) -> Bool {
        a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    }

    /// Area of the overlap.
    public static func overlapArea(_ a: ScreenRect, _ b: ScreenRect) -> Double {
        let w = min(a.x + a.w, b.x + b.w) - max(a.x, b.x)
        let h = min(a.y + a.h, b.y + b.h) - max(a.y, b.y)
        return w > 0 && h > 0 ? w * h : 0
    }

    /// Convert a rect between global top-left coordinates and AppKit's
    /// bottom-left coordinates (the mapping is its own inverse).
    public static func flip(_ rect: ScreenRect, primaryHeight: Double) -> ScreenRect {
        ScreenRect(x: rect.x, y: primaryHeight - rect.y - rect.h, w: rect.w, h: rect.h)
    }

    /// `rect` grown by `inset` on every side.
    public static func inset(_ rect: ScreenRect, by amount: Double) -> ScreenRect {
        ScreenRect(x: rect.x - amount, y: rect.y - amount, w: max(0, rect.w + 2 * amount), h: max(0, rect.h + 2 * amount))
    }

    /// `rect` moved (not resized) to lie inside `bounds` (inset by `margin`) where possible.
    public static func clamp(_ rect: ScreenRect, into bounds: ScreenRect, margin: Double = 0) -> ScreenRect {
        let minX = bounds.x + margin
        let minY = bounds.y + margin
        let maxX = bounds.x + bounds.w - margin - rect.w
        let maxY = bounds.y + bounds.h - margin - rect.h
        return ScreenRect(x: max(minX, min(maxX, rect.x)), y: max(minY, min(maxY, rect.y)), w: rect.w, h: rect.h)
    }

    /// The display that contains most of `rect` (or its centre), else the first display.
    public static func display(for rect: ScreenRect, in displays: [ScreenRect]) -> ScreenRect? {
        let best = displays.max { overlapArea($0, rect) < overlapArea($1, rect) }
        if let best, overlapArea(best, rect) > 0 { return best }
        return displays.first { $0.contains(rect.center) } ?? displays.first
    }
}

/// Lays out teaching overlays (FR-15): highlight rectangles, an animated
/// pointer and captions, from overlay groups and resolved anchor frames.
public enum OverlayLayoutEngine {
    /// Size and spacing constants (points).
    public struct Metrics: Sendable, Hashable {
        public var highlightPadding: Double = 6
        public var pointRadius: Double = 18
        public var captionMaxWidth: Double = 420
        public var captionMinWidth: Double = 120
        public var captionCharWidth: Double = 8.4
        public var captionLineHeight: Double = 21
        public var captionPadding: Double = 12
        public var gap: Double = 12
        public var edgeInset: Double = 16
        public var menuBarHeight: Double = 28
        public var dockAllowance: Double = 72
        public var labelHeight: Double = 24
        public var labelCharWidth: Double = 7.6
        public var pointerApproach: Double = 90
        public var maxCaptionChars = 300
        public var maxLabelChars = 80

        public init() {}
    }

    /// Fallback display when none is known.
    public static let defaultDisplay = ScreenRect(x: 0, y: 0, w: 1440, h: 900)

    /// Lay out `groups` (drawn in `order`).
    ///
    /// - Parameters:
    ///   - groups: overlay groups.
    ///   - anchors: resolved frames per anchor (missing = unresolved; such
    ///     highlights/pointers are skipped and `near` captions fall back to the bottom).
    ///   - displays: display frames in global top-left points (primary first).
    ///   - previousPointer: where the pointer was last drawn, so it glides from there.
    ///   - metrics: sizes.
    public static func layout(
        groups: [OverlayGroup],
        anchors: [OverlayAnchor: ScreenRect],
        displays: [ScreenRect],
        previousPointer: ScreenPoint? = nil,
        metrics: Metrics = Metrics()
    ) -> OverlayScene {
        let screens = displays.isEmpty ? [defaultDisplay] : displays
        var scene = OverlayScene()
        var occupied: [ScreenRect] = []
        var lastPointer = previousPointer
        for group in groups.sorted(by: { $0.order < $1.order }) {
            for (index, item) in group.items.enumerated() {
                let id = "\(group.id)#\(index)"
                switch item {
                case let .highlight(anchor, shape, label):
                    guard let target = anchors[anchor] else { continue }
                    let display = CoordinateGeometry.display(for: target, in: screens) ?? defaultDisplay
                    let base = isPoint(target) ? pointRect(target.center, radius: metrics.pointRadius) : target
                    let rect = CoordinateGeometry.inset(base, by: metrics.highlightPadding)
                    let text = label.map { String($0.prefix(metrics.maxLabelChars)) }
                    let labelFrame = text.map { labelRect(for: $0, near: rect, display: display, metrics: metrics) }
                    scene.highlights.append(HighlightLayout(id: id, rect: rect, shape: isPoint(target) ? .circle : shape, label: text, labelFrame: labelFrame))
                    if let labelFrame { occupied.append(labelFrame) }
                case let .pointer(anchor, label):
                    guard let target = anchors[anchor] else { continue }
                    let display = CoordinateGeometry.display(for: target, in: screens) ?? defaultDisplay
                    let tip = target.center
                    let start = lastPointer.flatMap { display.contains($0) ? $0 : nil }
                        ?? clampPoint(ScreenPoint(x: tip.x - metrics.pointerApproach, y: tip.y + metrics.pointerApproach), into: display, margin: metrics.edgeInset)
                    let text = label.map { String($0.prefix(metrics.maxLabelChars)) }
                    let labelFrame = text.map {
                        labelRect(for: $0, near: ScreenRect(x: tip.x, y: tip.y, w: 22, h: 26), display: display, metrics: metrics, preferBelow: true)
                    }
                    scene.pointers.append(PointerLayout(id: id, tip: tip, start: start, label: text, labelFrame: labelFrame))
                    if let labelFrame { occupied.append(labelFrame) }
                    lastPointer = tip
                case let .caption(text, anchor, position):
                    let clipped = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(metrics.maxCaptionChars))
                    guard !clipped.isEmpty else { continue }
                    let anchorRect = anchor.flatMap { anchors[$0] }
                    let frame = captionFrame(
                        text: clipped,
                        anchor: anchorRect,
                        position: position,
                        displays: screens,
                        occupied: occupied + scene.highlights.map(\.rect),
                        metrics: metrics
                    )
                    occupied.append(frame)
                    scene.captions.append(CaptionLayout(id: id, text: clipped, frame: frame))
                }
            }
        }
        return scene
    }

    /// Estimated caption size for `text` (wrapping at `captionMaxWidth`).
    public static func captionSize(for text: String, metrics: Metrics = Metrics()) -> (w: Double, h: Double) {
        let usable = metrics.captionMaxWidth - 2 * metrics.captionPadding
        let charsPerLine = max(8, Int(usable / metrics.captionCharWidth))
        var lines = 0
        var longest = 0
        for paragraph in text.split(separator: "\n", omittingEmptySubsequences: false) {
            var current = 0
            var paragraphLines = 1
            for word in paragraph.split(separator: " ") {
                let length = word.count
                if current == 0 {
                    current = min(length, charsPerLine)
                    paragraphLines += max(0, (length - 1) / charsPerLine)
                } else if current + 1 + length <= charsPerLine {
                    current += 1 + length
                } else {
                    longest = max(longest, current)
                    paragraphLines += 1 + max(0, (length - 1) / charsPerLine)
                    current = min(length, charsPerLine)
                }
            }
            longest = max(longest, current)
            lines += paragraphLines
        }
        let width = min(metrics.captionMaxWidth, max(metrics.captionMinWidth, Double(longest) * metrics.captionCharWidth + 2 * metrics.captionPadding))
        let height = Double(max(1, lines)) * metrics.captionLineHeight + 2 * metrics.captionPadding
        return (width, height)
    }

    // MARK: - Private

    private static func isPoint(_ rect: ScreenRect) -> Bool { rect.w < 1 && rect.h < 1 }

    private static func pointRect(_ point: ScreenPoint, radius: Double) -> ScreenRect {
        ScreenRect(x: point.x - radius, y: point.y - radius, w: 2 * radius, h: 2 * radius)
    }

    private static func clampPoint(_ point: ScreenPoint, into display: ScreenRect, margin: Double) -> ScreenPoint {
        ScreenPoint(
            x: max(display.x + margin, min(display.x + display.w - margin, point.x)),
            y: max(display.y + margin, min(display.y + display.h - margin, point.y))
        )
    }

    private static func labelRect(for text: String, near rect: ScreenRect, display: ScreenRect, metrics: Metrics, preferBelow: Bool = false) -> ScreenRect {
        let width = min(metrics.captionMaxWidth, Double(text.count) * metrics.labelCharWidth + 20)
        let above = ScreenRect(x: rect.x, y: rect.y - metrics.labelHeight - 4, w: width, h: metrics.labelHeight)
        let below = ScreenRect(x: rect.x, y: rect.y + rect.h + 4, w: width, h: metrics.labelHeight)
        let topLimit = display.y + metrics.menuBarHeight
        var chosen = preferBelow ? below : above
        if !preferBelow, above.y < topLimit { chosen = below }
        if preferBelow, below.y + below.h > display.y + display.h - metrics.edgeInset { chosen = above }
        return CoordinateGeometry.clamp(chosen, into: display, margin: 4)
    }

    private static func captionFrame(
        text: String,
        anchor: ScreenRect?,
        position: CaptionPosition,
        displays: [ScreenRect],
        occupied: [ScreenRect],
        metrics: Metrics
    ) -> ScreenRect {
        let size = captionSize(for: text, metrics: metrics)
        let display = anchor.flatMap { CoordinateGeometry.display(for: $0, in: displays) } ?? displays.first ?? defaultDisplay
        let centeredX = display.x + (display.w - size.w) / 2
        let topY = display.y + metrics.menuBarHeight + metrics.edgeInset
        let bottomY = display.y + display.h - metrics.dockAllowance - size.h
        var frame: ScreenRect
        var stepDown = true
        switch (position, anchor) {
        case (.near, let target?):
            let x = target.center.x - size.w / 2
            let below = ScreenRect(x: x, y: target.y + target.h + metrics.gap, w: size.w, h: size.h)
            let above = ScreenRect(x: x, y: target.y - metrics.gap - size.h, w: size.w, h: size.h)
            if below.y + below.h <= display.y + display.h - metrics.edgeInset {
                frame = below
            } else {
                frame = above
                stepDown = false
            }
        case (.top, _):
            frame = ScreenRect(x: centeredX, y: topY, w: size.w, h: size.h)
        case (.bottom, _), (.near, nil):
            frame = ScreenRect(x: centeredX, y: bottomY, w: size.w, h: size.h)
            stepDown = false
        }
        frame = CoordinateGeometry.clamp(frame, into: display, margin: metrics.edgeInset)
        // Avoid stacking captions/labels on top of each other.
        var attempts = 0
        while attempts < 6, occupied.contains(where: { CoordinateGeometry.intersects($0, frame) }) {
            frame.y += stepDown ? (size.h + 8) : -(size.h + 8)
            frame = CoordinateGeometry.clamp(frame, into: display, margin: metrics.edgeInset)
            attempts += 1
        }
        return frame
    }
}
