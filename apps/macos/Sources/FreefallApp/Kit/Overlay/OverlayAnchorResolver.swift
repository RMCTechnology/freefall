import Foundation
import FreefallCore

/// Resolves overlay anchors to screen frames (global top-left points).
public protocol OverlayAnchorResolving: Sendable {
    /// The frame of `anchor`, or `nil` when it cannot be resolved (element gone,
    /// app blocked, DOM ref without a browser bridge). Points resolve to a
    /// zero-size rect at the point.
    func frame(for anchor: OverlayAnchor) async -> ScreenRect?
}

/// Resolves `ref` anchors against the live accessibility tree, `rect`/`point`
/// directly, and `domRef` anchors through an optional DOM resolver (browser
/// extension bridge), whose rects must already be converted to screen points.
public struct AccessibilityAnchorResolver: OverlayAnchorResolving {
    private let reader: any AccessibilityReader
    private let domResolver: (@Sendable (DomRef, Int?) async -> ScreenRect?)?

    public init(reader: any AccessibilityReader, domResolver: (@Sendable (DomRef, Int?) async -> ScreenRect?)? = nil) {
        self.reader = reader
        self.domResolver = domResolver
    }

    public func frame(for anchor: OverlayAnchor) async -> ScreenRect? {
        switch anchor {
        case .ref(let ref):
            guard let node = await reader.node(ref: ref), Self.isUsable(node.frame) else { return nil }
            return node.frame
        case let .domRef(ref, tabId):
            guard let domResolver, let rect = await domResolver(ref, tabId), Self.isUsable(rect) else { return nil }
            return rect
        case .rect(let rect):
            return Self.isUsable(rect) ? rect : nil
        case .point(let point):
            guard point.x.isFinite, point.y.isFinite else { return nil }
            return ScreenRect(x: point.x, y: point.y, w: 0, h: 0)
        }
    }

    /// Finite, non-negative size.
    static func isUsable(_ rect: ScreenRect) -> Bool {
        rect.x.isFinite && rect.y.isFinite && rect.w.isFinite && rect.h.isFinite && rect.w >= 0 && rect.h >= 0
    }
}

/// Resolves only geometric anchors (`rect`, `point`); used when no session is running.
public struct StaticAnchorResolver: OverlayAnchorResolving {
    public init() {}

    public func frame(for anchor: OverlayAnchor) async -> ScreenRect? {
        switch anchor {
        case .rect(let rect): return AccessibilityAnchorResolver.isUsable(rect) ? rect : nil
        case .point(let p): return p.x.isFinite && p.y.isFinite ? ScreenRect(x: p.x, y: p.y, w: 0, h: 0) : nil
        case .ref, .domRef: return nil
        }
    }
}

extension OverlayAnchorResolving {
    /// Resolve every distinct anchor used by `groups`.
    public func resolveAll(in groups: [OverlayGroup]) async -> [OverlayAnchor: ScreenRect] {
        var anchors = Set<OverlayAnchor>()
        for group in groups {
            for item in group.items {
                switch item {
                case .highlight(let anchor, _, _), .pointer(let anchor, _): anchors.insert(anchor)
                case .caption(_, let anchor?, _): anchors.insert(anchor)
                case .caption(_, nil, _): break
                }
            }
        }
        var result: [OverlayAnchor: ScreenRect] = [:]
        for anchor in anchors {
            if let frame = await frame(for: anchor) { result[anchor] = frame }
        }
        return result
    }
}
