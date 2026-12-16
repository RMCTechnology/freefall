#if os(macOS)
import Carbon.HIToolbox
import Foundation

/// `GlobalHotkeyRegistrar` backed by Carbon's `RegisterEventHotKey`.
///
/// Carbon hotkeys need no Accessibility or Input Monitoring permission and
/// consume the key press, so the frontmost app never sees it. Handlers run on
/// the main thread (the application event target).
public final class CarbonHotkeyRegistrar: GlobalHotkeyRegistrar {
    /// Shared instance; Carbon's application target is process-wide.
    public static let shared = CarbonHotkeyRegistrar()

    public init() {}

    public func register(_ chord: HotkeyChord, handler: @escaping @Sendable () -> Void) async throws -> HotkeyRegistration {
        try await MainActor.run {
            try CarbonHotkeyTable.shared.register(chord, handler: handler)
        }
    }

    public func unregister(_ registration: HotkeyRegistration) async {
        await MainActor.run {
            CarbonHotkeyTable.shared.unregister(id: registration.id)
        }
    }
}

/// Main-thread bookkeeping of Carbon hotkeys and the single event handler.
@MainActor
final class CarbonHotkeyTable {
    static let shared = CarbonHotkeyTable()

    /// Four-char signature of Freefall's hotkeys ("FrFl").
    nonisolated static let signature: OSType = 0x4672_466C

    private struct Entry {
        let reference: EventHotKeyRef
        let chord: HotkeyChord
        let handler: @Sendable () -> Void
    }

    private var entries: [UInt32: Entry] = [:]
    private var nextId: UInt32 = 1
    private var handlerReference: EventHandlerRef?

    func register(_ chord: HotkeyChord, handler: @escaping @Sendable () -> Void) throws -> HotkeyRegistration {
        try installHandlerIfNeeded()
        let id = nextId
        nextId &+= 1
        var reference: EventHotKeyRef?
        let hotKeyID = EventHotKeyID(signature: Self.signature, id: id)
        let status = RegisterEventHotKey(
            UInt32(chord.keyCode),
            chord.carbonModifiers,
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &reference
        )
        if status == OSStatus(eventHotKeyExistsErr) { throw HotkeyRegistrationError.alreadyInUse(chord) }
        guard status == noErr, let reference else { throw HotkeyRegistrationError.systemError(status) }
        entries[id] = Entry(reference: reference, chord: chord, handler: handler)
        return HotkeyRegistration(id: id, chord: chord)
    }

    func unregister(id: UInt32) {
        guard let entry = entries.removeValue(forKey: id) else { return }
        UnregisterEventHotKey(entry.reference)
        if entries.isEmpty, let handlerReference {
            RemoveEventHandler(handlerReference)
            self.handlerReference = nil
        }
    }

    func dispatch(id: UInt32) {
        entries[id]?.handler()
    }

    private func installHandlerIfNeeded() throws {
        guard handlerReference == nil else { return }
        var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        var reference: EventHandlerRef?
        let status = InstallEventHandler(GetApplicationEventTarget(), carbonHotkeyHandler, 1, &eventType, nil, &reference)
        guard status == noErr, let reference else { throw HotkeyRegistrationError.systemError(status) }
        handlerReference = reference
    }
}

/// Carbon event handler for `kEventHotKeyPressed`.
private func carbonHotkeyHandler(
    _ nextHandler: EventHandlerCallRef?,
    _ event: EventRef?,
    _ userData: UnsafeMutableRawPointer?
) -> OSStatus {
    guard let event else { return OSStatus(eventNotHandledErr) }
    var hotKeyID = EventHotKeyID()
    let status = GetEventParameter(
        event,
        EventParamName(kEventParamDirectObject),
        EventParamType(typeEventHotKeyID),
        nil,
        MemoryLayout<EventHotKeyID>.size,
        nil,
        &hotKeyID
    )
    guard status == noErr, hotKeyID.signature == CarbonHotkeyTable.signature else {
        return OSStatus(eventNotHandledErr)
    }
    let id = hotKeyID.id
    if Thread.isMainThread {
        MainActor.assumeIsolated { CarbonHotkeyTable.shared.dispatch(id: id) }
    } else {
        Task { @MainActor in CarbonHotkeyTable.shared.dispatch(id: id) }
    }
    return noErr
}
#endif
