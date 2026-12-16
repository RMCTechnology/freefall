import FreefallAX
import FreefallCore

/// A mouse button.
public enum MouseButton: Sendable, Hashable {
    case left
    case right
    case other(Int)
}

/// What a low-level input event was, reduced to what takeover detection needs.
///
/// Built from `CGEvent`s by the event tap on macOS; built directly in tests.
public enum PhysicalInputKind: Sendable, Hashable {
    /// Pointer movement (including drags) by `dx`/`dy` points.
    case mouseMove(dx: Double, dy: Double)
    /// A mouse button went down.
    case mouseDown(MouseButton)
    /// A mouse button went up.
    case mouseUp(MouseButton)
    /// Scrolling by `dx`/`dy` points. `isMomentum` marks the inertial tail of
    /// an earlier trackpad gesture, which is not new user intent.
    case scroll(dx: Double, dy: Double, isMomentum: Bool)
    /// A key went down. `isRepeat` marks keyboard auto-repeat.
    case keyDown(keyCode: UInt16, modifiers: KeyModifiers, isRepeat: Bool)
    /// A key went up.
    case keyUp(keyCode: UInt16)
    /// Only the modifier keys changed (e.g. Shift pressed on its own).
    case modifiersChanged(KeyModifiers)
}

/// One low-level input event as seen by the takeover monitor.
public struct InputSample: Sendable, Hashable {
    public var kind: PhysicalInputKind
    /// Pointer location in global top-left coordinates, if known.
    public var location: ScreenPoint?
    /// When the event happened, on the monitor clock's `uptimeMs()` base.
    public var uptimeMs: Double
    /// The event carries Freefall's `SyntheticEventMarker` (agent-injected).
    public var isSynthetic: Bool

    public init(kind: PhysicalInputKind, location: ScreenPoint? = nil, uptimeMs: Double, isSynthetic: Bool = false) {
        self.kind = kind
        self.location = location
        self.uptimeMs = uptimeMs
        self.isSynthetic = isSynthetic
    }
}

extension KeyModifiers {
    /// The four modifiers that distinguish shortcuts (Command, Option,
    /// Control, Shift); Fn and Caps Lock are not part of a chord's identity.
    public static let chordRelevant: KeyModifiers = [.command, .option, .control, .shift]
}
