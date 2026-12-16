import FreefallCore

/// Modifier keys of a chord, with the raw `CGEventFlags` bits they set.
public struct KeyModifiers: OptionSet, Sendable, Hashable {
    public let rawValue: UInt64

    public init(rawValue: UInt64) { self.rawValue = rawValue }

    /// `CGEventFlags.maskShift`
    public static let shift = KeyModifiers(rawValue: 0x0002_0000)
    /// `CGEventFlags.maskControl`
    public static let control = KeyModifiers(rawValue: 0x0004_0000)
    /// `CGEventFlags.maskAlternate`
    public static let option = KeyModifiers(rawValue: 0x0008_0000)
    /// `CGEventFlags.maskCommand`
    public static let command = KeyModifiers(rawValue: 0x0010_0000)
    /// `CGEventFlags.maskSecondaryFn`
    public static let function = KeyModifiers(rawValue: 0x0080_0000)

    /// Parse protocol modifier names (`cmd`, `ctrl`, `alt`, `shift`, `fn`).
    /// Returns `nil` if any name is not a modifier.
    public init?(names: [KeyName]) {
        var result: KeyModifiers = []
        for name in names {
            guard let modifier = Self.byName[name] else { return nil }
            result.insert(modifier)
        }
        self = result
    }

    static let byName: [KeyName: KeyModifiers] = [
        "cmd": .command, "ctrl": .control, "alt": .option, "shift": .shift, "fn": .function,
    ]

    /// Virtual key codes of the (left) modifier keys, in press order.
    public var keyCodes: [UInt16] {
        var codes: [UInt16] = []
        if contains(.function) { codes.append(KeyCodeTable.function) }
        if contains(.control) { codes.append(KeyCodeTable.control) }
        if contains(.option) { codes.append(KeyCodeTable.option) }
        if contains(.shift) { codes.append(KeyCodeTable.shift) }
        if contains(.command) { codes.append(KeyCodeTable.command) }
        return codes
    }
}

/// macOS virtual key codes (`kVK_*` from Carbon's `Events.h`).
///
/// Letter, digit and punctuation codes name physical key positions of the ANSI
/// US layout. On other layouts (e.g. Turkish Q) the character produced by a
/// position differs, so callers on macOS first consult the live layout
/// (`KeyboardLayoutMap`) and use this table only as a fallback.
public enum KeyCodeTable {
    public static let returnKey: UInt16 = 36
    public static let tab: UInt16 = 48
    public static let space: UInt16 = 49
    public static let delete: UInt16 = 51
    public static let escape: UInt16 = 53
    public static let command: UInt16 = 55
    public static let shift: UInt16 = 56
    public static let capsLock: UInt16 = 57
    public static let option: UInt16 = 58
    public static let control: UInt16 = 59
    public static let function: UInt16 = 63
    public static let keypadEnter: UInt16 = 76
    public static let forwardDelete: UInt16 = 117
    public static let ansiA: UInt16 = 0

    /// Protocol named keys (`KeyNames.named` and modifiers) to virtual key codes.
    public static let named: [KeyName: UInt16] = [
        "return": 36, "enter": 76, "tab": 48, "space": 49, "escape": 53, "delete": 51, "forwarddelete": 117,
        "up": 126, "down": 125, "left": 123, "right": 124, "home": 115, "end": 119, "pageup": 116,
        "pagedown": 121, "capslock": 57,
        "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101,
        "f10": 109, "f11": 103, "f12": 111, "f13": 105, "f14": 107, "f15": 113, "f16": 106, "f17": 64,
        "f18": 79, "f19": 80, "f20": 90,
        "cmd": 55, "shift": 56, "alt": 58, "ctrl": 59, "fn": 63,
    ]

    /// Unshifted ANSI US characters to key codes.
    static let ansiUnshifted: [Character: UInt16] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
        "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
        "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34,
        "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
        ".": 47, "`": 50, " ": 49,
    ]

    /// Shifted ANSI US characters to the unshifted character on the same key.
    static let ansiShifted: [Character: Character] = [
        "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
        "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/",
        "~": "`",
    ]

    /// Key code and whether Shift is needed to produce `character` on the ANSI
    /// US layout; `nil` for anything outside printable ASCII.
    public static func ansiKey(for character: Character) -> (keyCode: UInt16, shift: Bool)? {
        if let code = ansiUnshifted[character] { return (code, false) }
        if let base = ansiShifted[character], let code = ansiUnshifted[base] { return (code, true) }
        guard character.isASCII, character.isLetter, character.isUppercase else { return nil }
        guard let lower = character.lowercased().first, let code = ansiUnshifted[lower] else { return nil }
        return (code, true)
    }
}

/// Maps characters to key codes for the active keyboard layout. On macOS this
/// is built from the current input source; elsewhere only the ANSI fallback exists.
public struct KeyboardLayoutMap: Sendable, Hashable {
    /// A way to produce a character on the active layout.
    public struct Entry: Sendable, Hashable {
        public var keyCode: UInt16
        public var shift: Bool

        public init(keyCode: UInt16, shift: Bool) {
            self.keyCode = keyCode
            self.shift = shift
        }
    }

    public var entries: [Character: Entry]

    public init(entries: [Character: Entry] = [:]) {
        self.entries = entries
    }

    /// A map with no layout knowledge: every lookup falls back to ANSI US.
    public static let ansi = KeyboardLayoutMap()

    /// Key producing `character`: the active layout first, then ANSI US.
    ///
    /// The ANSI position is only trusted when the layout is unknown or does not
    /// assign that position to another character. With `forShortcut` the ANSI
    /// position is always accepted: on non-Latin layouts (e.g. Russian) apps
    /// match Command shortcuts by key position, not by the produced character.
    public func key(for character: Character, forShortcut: Bool = false) -> Entry? {
        if let entry = entries[character] { return entry }
        guard let ansi = KeyCodeTable.ansiKey(for: character) else { return nil }
        let entry = Entry(keyCode: ansi.keyCode, shift: ansi.shift)
        if forShortcut || entries.isEmpty || !entries.values.contains(entry) { return entry }
        return nil
    }
}

/// One key press ready to be posted.
public struct KeyStroke: Sendable, Hashable {
    /// Virtual key code. `0` together with `unicode` means "no physical key".
    public var keyCode: UInt16
    public var modifiers: KeyModifiers
    /// Text to attach with `CGEventKeyboardSetUnicodeString` when no key on
    /// the layout produces the character.
    public var unicode: String?
    /// True when the chord consists of modifier keys only.
    public var modifiersOnly: Bool

    public init(keyCode: UInt16, modifiers: KeyModifiers = [], unicode: String? = nil, modifiersOnly: Bool = false) {
        self.keyCode = keyCode
        self.modifiers = modifiers
        self.unicode = unicode
        self.modifiersOnly = modifiersOnly
    }
}

/// Parses a protocol key chord such as `["cmd", "shift", "s"]`.
public enum KeyChord {
    /// Resolve `keys` to a stroke. Fails with `invalid_action` when the chord
    /// has no keys, an unknown key name, or more than one non-modifier key.
    public static func resolve(_ keys: [KeyName], layout: KeyboardLayoutMap = .ansi) -> Result<KeyStroke, ActionError> {
        guard !keys.isEmpty else { return .failure(ActionError(code: .invalidAction, message: "Key chord is empty")) }
        var modifiers: KeyModifiers = []
        var main: [KeyName] = []
        for key in keys {
            if let modifier = KeyModifiers.byName[key] { modifiers.insert(modifier) } else { main.append(key) }
        }
        guard main.count <= 1 else {
            return .failure(ActionError(code: .invalidAction, message: "Key chord has more than one non-modifier key"))
        }
        guard let key = main.first else {
            // Modifiers only, e.g. ["shift"]: press and release the modifier keys.
            return .success(KeyStroke(keyCode: modifiers.keyCodes.last ?? 0, modifiers: modifiers, modifiersOnly: true))
        }
        if let code = KeyCodeTable.named[key] {
            return .success(KeyStroke(keyCode: code, modifiers: modifiers))
        }
        guard key.count == 1, let character = key.first, !character.isWhitespace else {
            return .failure(ActionError(code: .invalidAction, message: "Unknown key name"))
        }
        // Shortcuts are written with lowercase letters; an uppercase letter means Shift.
        let isShortcut = modifiers.contains(.command) || modifiers.contains(.control)
        if let entry = layout.key(for: character, forShortcut: isShortcut) {
            if entry.shift { modifiers.insert(.shift) }
            return .success(KeyStroke(keyCode: entry.keyCode, modifiers: modifiers))
        }
        return .success(KeyStroke(keyCode: 0, modifiers: modifiers, unicode: String(character)))
    }
}

/// One step of typing a string.
public enum TypingStep: Sendable, Hashable {
    /// Insert text with a Unicode keyboard event (layout independent, so
    /// Turkish and other non-ASCII characters arrive intact).
    case text(String)
    /// Press a key by virtual key code (Return, Tab).
    case key(UInt16)
}

/// Splits text into keyboard events.
public enum TypingPlanner {
    /// `CGEventKeyboardSetUnicodeString` reliably delivers up to 20 UTF-16
    /// units per event; stay below it.
    public static let defaultUnitsPerEvent = 16

    /// Plan the events for `text`. Line breaks become Return presses and tabs
    /// Tab presses (apps handle those as keys, not as inserted text); other
    /// characters are grouped into chunks of at most `unitsPerEvent` UTF-16
    /// units without splitting a grapheme cluster.
    public static func plan(_ text: String, unitsPerEvent: Int = defaultUnitsPerEvent) -> [TypingStep] {
        let limit = max(1, min(unitsPerEvent, 20))
        var steps: [TypingStep] = []
        var chunk = ""
        var chunkUnits = 0

        func flush() {
            guard !chunk.isEmpty else { return }
            steps.append(.text(chunk))
            chunk = ""
            chunkUnits = 0
        }

        for character in text {
            // "\r\n" is a single Character in Swift, so it yields one Return.
            if character == "\n" || character == "\r" || character == "\r\n" {
                flush()
                steps.append(.key(KeyCodeTable.returnKey))
                continue
            }
            if character == "\t" {
                flush()
                steps.append(.key(KeyCodeTable.tab))
                continue
            }
            let units = character.utf16.count
            if chunkUnits + units > limit { flush() }
            chunk.append(character)
            chunkUnits += units
        }
        flush()
        return steps
    }
}
