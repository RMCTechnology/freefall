import Foundation

/// Marker stamped on every input event Freefall injects.
///
/// The executor writes `userData` into the `eventSourceUserData` field of each
/// `CGEvent` it posts. The takeover monitor (FreefallControl) reads the same
/// field in its event tap: events carrying the marker are the agent's own and
/// must be ignored; anything else is physical user input (NFR-04).
///
/// Spoofing defence (security review R-06): another process that stamped its
/// events with a public, constant marker could inject input while the agent
/// acts without ever triggering a takeover. The marker is therefore a fixed
/// 32-bit tag ("FRFL") plus 32 random bits chosen once per launch, and the tap
/// also checks the event's source process id against this process.
public enum SyntheticEventMarker {
    /// Fixed high 32 bits: ASCII "FRFL".
    public static let tag: Int64 = 0x4652_464C

    /// The per-launch marker: `tag << 32 | random 32 bits` (never zero in the low half).
    public static let userData: Int64 = (tag << 32) | Int64(UInt32.random(in: 1...UInt32.max))

    /// Whether an event's `eventSourceUserData` value identifies a Freefall-injected event.
    public static func isSynthetic(userData value: Int64) -> Bool { value == userData }

    /// Whether an event is Freefall's own: it carries this launch's marker and,
    /// when the system reports a source process id (non-zero), that id is ours.
    public static func isSynthetic(
        userData value: Int64,
        sourceProcessID: Int64,
        ownProcessID: Int64 = Int64(ProcessInfo.processInfo.processIdentifier)
    ) -> Bool {
        guard value == userData else { return false }
        return sourceProcessID == 0 || sourceProcessID == ownProcessID
    }
}
