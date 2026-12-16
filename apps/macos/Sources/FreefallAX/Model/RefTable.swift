import FreefallCore

/// Allocates stable `e<n>` refs for UI elements by identity.
///
/// The same element (per `Hashable`/`Equatable`, which on macOS wraps
/// `CFEqual`/`CFHash` of the `AXUIElement`) always receives the same ref for the
/// lifetime of the table, so refs stay valid across snapshots and diffs. Refs
/// are never reused. `e0` is reserved for the "content hidden" placeholder root.
///
/// Not thread-safe; owners confine it to one queue or actor.
public struct RefTable<Element: Hashable> {
    private struct Entry {
        var element: Element
        var lastSeen: UInt64
    }

    private var refsByElement: [Element: AxRef] = [:]
    private var entriesByRef: [AxRef: Entry] = [:]
    private var next: UInt64 = 1
    /// Current generation (one per snapshot).
    public private(set) var generation: UInt64 = 0

    public init() {}

    /// Number of live refs.
    public var count: Int { entriesByRef.count }

    /// Start a new generation; call once per tree capture.
    @discardableResult
    public mutating func beginGeneration() -> UInt64 {
        generation += 1
        return generation
    }

    /// The ref for `element`, allocating one on first sight. Marks it as seen
    /// in the current generation.
    public mutating func ref(for element: Element) -> AxRef {
        if let ref = refsByElement[element] {
            entriesByRef[ref]?.lastSeen = generation
            return ref
        }
        let ref = "e\(next)"
        next += 1
        refsByElement[element] = ref
        entriesByRef[ref] = Entry(element: element, lastSeen: generation)
        return ref
    }

    /// The ref previously allocated for `element`, without allocating.
    public func existingRef(for element: Element) -> AxRef? { refsByElement[element] }

    /// The element behind `ref`, if it is still tracked.
    public func element(for ref: AxRef) -> Element? { entriesByRef[ref]?.element }

    /// Forget one ref (e.g. the element was destroyed).
    public mutating func remove(ref: AxRef) {
        guard let entry = entriesByRef.removeValue(forKey: ref) else { return }
        refsByElement.removeValue(forKey: entry.element)
    }

    /// Forget every element matching `predicate` (e.g. all elements of a quit app).
    public mutating func removeAll(where predicate: (Element) -> Bool) {
        for (ref, entry) in entriesByRef where predicate(entry.element) {
            entriesByRef.removeValue(forKey: ref)
            refsByElement.removeValue(forKey: entry.element)
        }
    }

    /// Drop refs not seen within the last `keepGenerations` generations, but
    /// only once the table holds more than `maxEntries`. Recently seen refs are
    /// always kept so in-flight actions still resolve.
    public mutating func prune(keepGenerations: UInt64 = 4, maxEntries: Int = 20_000) {
        guard entriesByRef.count > maxEntries else { return }
        let cutoff = generation > keepGenerations ? generation - keepGenerations : 0
        for (ref, entry) in entriesByRef where entry.lastSeen < cutoff {
            entriesByRef.removeValue(forKey: ref)
            refsByElement.removeValue(forKey: entry.element)
        }
    }
}
