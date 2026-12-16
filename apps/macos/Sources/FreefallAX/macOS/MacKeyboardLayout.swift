#if os(macOS)
import Carbon.HIToolbox
import Foundation

/// Builds a character-to-key map for the keyboard layout that is active right
/// now, so shortcuts such as Cmd+I press the key that produces "i" on the
/// user's layout (on Turkish Q the ANSI "i" position produces "ı").
enum MacKeyboardLayout {
    /// The map for the current layout, or `.ansi` when the layout has no
    /// Unicode key data (some input methods). Must be called on the main thread.
    static func currentMap() -> KeyboardLayoutMap {
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let rawData = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
        else { return .ansi }
        // The property is a CFData owned by the input source (get rule: not retained).
        let layoutData = Unmanaged<CFData>.fromOpaque(rawData).takeUnretainedValue() as Data
        let keyboardType = UInt32(LMGetKbdType())

        var entries: [Character: KeyboardLayoutMap.Entry] = [:]
        layoutData.withUnsafeBytes { (buffer: UnsafeRawBufferPointer) in
            guard let layout = buffer.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return }
            // Unshifted first so a character reachable both ways prefers no Shift.
            for shift in [false, true] {
                // Carbon modifier state for UCKeyTranslate is the modifier mask shifted right by 8.
                let modifierState: UInt32 = shift ? UInt32(shiftKey >> 8) & 0xFF : 0
                for keyCode in UInt16(0)..<UInt16(128) where !Self.nonPrinting.contains(keyCode) {
                    var deadKeyState: UInt32 = 0
                    var length = 0
                    let capacity = 4
                    var characters = [UniChar](repeating: 0, count: capacity)
                    let status = UCKeyTranslate(
                        layout,
                        keyCode,
                        UInt16(kUCKeyActionDown),
                        modifierState,
                        keyboardType,
                        OptionBits(kUCKeyTranslateNoDeadKeysMask),
                        &deadKeyState,
                        capacity,
                        &length,
                        &characters
                    )
                    guard status == noErr, length > 0 else { continue }
                    let text = String(utf16CodeUnits: characters, count: length)
                    guard text.count == 1, let character = text.first, !character.isWhitespace,
                          character.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7F })
                    else { continue }
                    if entries[character] == nil {
                        entries[character] = KeyboardLayoutMap.Entry(keyCode: keyCode, shift: shift)
                    }
                }
            }
        }
        return entries.isEmpty ? .ansi : KeyboardLayoutMap(entries: entries)
    }

    /// Keys that never produce a printable character (Return, Tab, Space,
    /// Delete, Escape, modifiers, function and navigation keys, keypad).
    private static let nonPrinting: Set<UInt16> = {
        var codes: Set<UInt16> = [36, 48, 49, 51, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 71, 76, 79, 80, 90]
        codes.formUnion(65...92) // keypad block
        codes.formUnion(96...127) // function and navigation keys
        return codes
    }()
}
#endif
