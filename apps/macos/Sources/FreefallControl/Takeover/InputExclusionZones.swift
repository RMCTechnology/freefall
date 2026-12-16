import Foundation
import FreefallCore

/// Screen regions covered by Freefall's own UI (status pill, confirmation
/// buttons, menu-bar popover). Pointer input inside them is talking to
/// Freefall, not taking over from it.
///
/// Rects are in global top-left coordinates (the `CGEvent.location` space).
/// Thread-safe: the UI updates zones on the main thread while the event tap
/// reads them on its own thread.
public final class InputExclusionZones: @unchecked Sendable {
    private let lock = NSLock()
    private var zones: [String: ScreenRect] = [:]

    public init() {}

    /// Add or replace the zone `id`.
    public func set(_ rect: ScreenRect, id: String) {
        lock.lock()
        zones[id] = rect
        lock.unlock()
    }

    /// Remove the zone `id`. Idempotent.
    public func remove(id: String) {
        lock.lock()
        zones.removeValue(forKey: id)
        lock.unlock()
    }

    /// Remove every zone.
    public func removeAll() {
        lock.lock()
        zones.removeAll()
        lock.unlock()
    }

    /// A copy of the current zones.
    public var snapshot: [String: ScreenRect] {
        lock.lock()
        defer { lock.unlock() }
        return zones
    }

    /// Whether `point` lies in any zone. `nil` (unknown location) is outside.
    public func contains(_ point: ScreenPoint?) -> Bool {
        guard let point else { return false }
        lock.lock()
        defer { lock.unlock() }
        return zones.values.contains { $0.contains(point) }
    }
}
