import Foundation
import FreefallCore

/// One overlay group from `overlay.show` (FR-15).
public struct OverlayGroup: Sendable, Hashable, Identifiable {
    public var id: String
    public var items: [OverlayItem]
    /// Monotonic time (ms) when the group auto-clears; `nil` = until cleared.
    public var expiresAtMs: Double?
    /// Order of first appearance (later groups draw on top).
    public var order: Int
}

/// The overlay groups currently shown, with `ttlMs` expiry.
///
/// `overlay.show` with a known id replaces that group in place;
/// `overlay.clear` removes one group or all of them.
public struct OverlayStore: Sendable, Hashable {
    /// At most this many items per group are drawn (defensive bound).
    public static let maxItemsPerGroup = 24
    /// At most this many groups are kept; the oldest are dropped.
    public static let maxGroups = 8

    public private(set) var groups: [OverlayGroup] = []
    private var counter = 0

    public init() {}

    /// True when nothing is shown.
    public var isEmpty: Bool { groups.isEmpty }

    /// Show or replace a group at monotonic time `nowMs`.
    public mutating func show(_ payload: OverlayShowPayload, nowMs: Double) {
        let items = Array(payload.items.prefix(Self.maxItemsPerGroup))
        let expiry = payload.ttlMs.map { nowMs + Double(max(0, $0)) }
        if let index = groups.firstIndex(where: { $0.id == payload.overlayId }) {
            groups[index].items = items
            groups[index].expiresAtMs = expiry
            return
        }
        counter += 1
        groups.append(OverlayGroup(id: payload.overlayId, items: items, expiresAtMs: expiry, order: counter))
        if groups.count > Self.maxGroups {
            groups.removeFirst(groups.count - Self.maxGroups)
        }
    }

    /// Clear one group, or all when `overlayId` is `nil`. Returns `true` if something was removed.
    @discardableResult
    public mutating func clear(overlayId: String?) -> Bool {
        let before = groups.count
        if let overlayId {
            groups.removeAll { $0.id == overlayId }
        } else {
            groups.removeAll()
        }
        return groups.count != before
    }

    /// Drop expired groups. Returns `true` if something was removed.
    @discardableResult
    public mutating func expire(nowMs: Double) -> Bool {
        let before = groups.count
        groups.removeAll { group in
            guard let expiry = group.expiresAtMs else { return false }
            return expiry <= nowMs
        }
        return groups.count != before
    }

    /// The earliest pending expiry, if any.
    public var nextExpiryMs: Double? {
        groups.compactMap(\.expiresAtMs).min()
    }
}
