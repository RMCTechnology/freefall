/// Errors registering a global hotkey.
public enum HotkeyRegistrationError: Error, Sendable, Hashable, CustomStringConvertible {
    /// Another application already owns this chord.
    case alreadyInUse(HotkeyChord)
    /// The system refused the registration (OSStatus).
    case systemError(Int32)
    /// Global hotkeys are not available on this platform.
    case unsupportedPlatform

    public var description: String {
        switch self {
        case .alreadyInUse(let chord): return "\(chord.displayString) is already used by another application"
        case .systemError(let status): return "The hotkey could not be registered (\(status))"
        case .unsupportedPlatform: return "Global hotkeys are only available on macOS"
        }
    }
}

/// Identifies one registered hotkey.
public struct HotkeyRegistration: Sendable, Hashable {
    public let id: UInt32
    public let chord: HotkeyChord

    public init(id: UInt32, chord: HotkeyChord) {
        self.id = id
        self.chord = chord
    }
}

/// Registers system-wide hotkeys (Carbon `RegisterEventHotKey` on macOS).
public protocol GlobalHotkeyRegistrar: Sendable {
    /// Register `chord`; `handler` runs on the main thread on every press.
    func register(_ chord: HotkeyChord, handler: @escaping @Sendable () -> Void) async throws -> HotkeyRegistration
    /// Unregister. Idempotent.
    func unregister(_ registration: HotkeyRegistration) async
}
