import Foundation
import FreefallAX

/// Why a hotkey string could not be parsed.
public enum HotkeyParseError: Error, Sendable, Hashable, CustomStringConvertible {
    /// The string was empty.
    case empty
    /// A token is neither a modifier nor a known key.
    case unknownKey(String)
    /// Only modifiers were given.
    case missingKey
    /// More than one non-modifier key was given.
    case multipleKeys
    /// A global hotkey needs at least one of ⌘⌥⌃ (function keys excepted).
    case missingModifier
    /// The chord is reserved (Esc is the stop key; ⌘Q, ⌘Tab, ...).
    case reserved

    public var description: String {
        switch self {
        case .empty: return "The hotkey is empty"
        case .unknownKey(let token): return "Unknown key \"\(token)\""
        case .missingKey: return "The hotkey needs a key besides the modifiers"
        case .multipleKeys: return "The hotkey can only have one key besides the modifiers"
        case .missingModifier: return "The hotkey needs Command, Option or Control"
        case .reserved: return "This key combination is reserved"
        }
    }
}

/// A global keyboard shortcut: one virtual key code plus modifiers (FR-01).
///
/// Strings such as `"⌥Space"`, `"option+space"`, `"cmd-shift-F"` or
/// `"ctrl alt f5"` parse to chords; `displayString` renders the macOS symbol
/// form (`⌃⌥⇧⌘` order) and `configString` a stable, parseable form.
public struct HotkeyChord: Sendable, Hashable, CustomStringConvertible {
    /// macOS virtual key code (`kVK_*`).
    public var keyCode: UInt16
    /// Modifiers; only `chordRelevant` bits are kept.
    public var modifiers: KeyModifiers

    public init(keyCode: UInt16, modifiers: KeyModifiers) {
        self.keyCode = keyCode
        self.modifiers = modifiers.intersection(.chordRelevant)
    }

    /// Option-Space, the default start/stop hotkey.
    public static let defaultToggle = HotkeyChord(keyCode: KeyCodeTable.space, modifiers: .option)

    /// Parse a hotkey string; `nil` when invalid (see `parse(_:)` for the reason).
    public init?(_ string: String) {
        guard case .success(let chord) = Self.parse(string) else { return nil }
        self = chord
    }

    /// Parse a hotkey string.
    public static func parse(_ string: String) -> Result<HotkeyChord, HotkeyParseError> {
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .failure(.empty) }

        var modifiers: KeyModifiers = []
        var rest = ""
        // Symbol modifiers may be glued to the key ("⌥Space", "⌘⇧F").
        for character in trimmed {
            if let modifier = symbolModifiers[character] {
                modifiers.insert(modifier)
            } else {
                rest.append(character)
            }
        }

        var keyCode: UInt16?
        for token in tokenize(rest) {
            if let modifier = modifierNames[token] {
                modifiers.insert(modifier)
                continue
            }
            guard let code = Self.keyCode(forToken: token) else { return .failure(.unknownKey(token)) }
            guard keyCode == nil else { return .failure(.multipleKeys) }
            keyCode = code
        }
        guard let keyCode else { return .failure(.missingKey) }
        let chord = HotkeyChord(keyCode: keyCode, modifiers: modifiers)
        if let problem = chord.validationError { return .failure(problem) }
        return .success(chord)
    }

    /// Why this chord is unsuitable as a global hotkey, or `nil` if it is fine.
    public var validationError: HotkeyParseError? {
        if Self.modifierKeyCodes.contains(keyCode) { return .missingKey }
        if keyCode == KeyCodeTable.escape { return .reserved }
        if Self.reservedChords.contains(self) { return .reserved }
        let strong: KeyModifiers = [.command, .option, .control]
        if modifiers.intersection(strong).isEmpty, !Self.functionKeyCodes.contains(keyCode) {
            return .missingModifier
        }
        return nil
    }

    /// Whether a key-down with `keyCode` and `modifiers` is this chord.
    /// Fn, Caps Lock and other non-chord flags are ignored.
    public func matches(keyCode: UInt16, modifiers: KeyModifiers) -> Bool {
        keyCode == self.keyCode && modifiers.intersection(.chordRelevant) == self.modifiers
    }

    /// Carbon modifier mask for `RegisterEventHotKey` (`cmdKey`, `shiftKey`, `optionKey`, `controlKey`).
    public var carbonModifiers: UInt32 {
        var mask: UInt32 = 0
        if modifiers.contains(.command) { mask |= CarbonModifier.command }
        if modifiers.contains(.shift) { mask |= CarbonModifier.shift }
        if modifiers.contains(.option) { mask |= CarbonModifier.option }
        if modifiers.contains(.control) { mask |= CarbonModifier.control }
        return mask
    }

    /// Symbol form, e.g. `⌥Space`, `⌃⌥⇧⌘F`.
    public var displayString: String {
        var result = ""
        if modifiers.contains(.control) { result += "⌃" }
        if modifiers.contains(.option) { result += "⌥" }
        if modifiers.contains(.shift) { result += "⇧" }
        if modifiers.contains(.command) { result += "⌘" }
        return result + Self.displayName(forKeyCode: keyCode)
    }

    /// Parseable, layout-independent form, e.g. `alt+space`, `ctrl+cmd+f`.
    public var configString: String {
        var parts: [String] = []
        if modifiers.contains(.control) { parts.append("ctrl") }
        if modifiers.contains(.option) { parts.append("alt") }
        if modifiers.contains(.shift) { parts.append("shift") }
        if modifiers.contains(.command) { parts.append("cmd") }
        parts.append(Self.tokenName(forKeyCode: keyCode))
        return parts.joined(separator: "+")
    }

    public var description: String { displayString }

    // MARK: - Tables

    /// Carbon `EventModifiers` bits (`Events.h`).
    public enum CarbonModifier {
        public static let command: UInt32 = 1 << 8
        public static let shift: UInt32 = 1 << 9
        public static let option: UInt32 = 1 << 11
        public static let control: UInt32 = 1 << 12
    }

    private static let symbolModifiers: [Character: KeyModifiers] = [
        "⌘": .command, "⌥": .option, "⌃": .control, "⇧": .shift,
    ]

    private static let modifierNames: [String: KeyModifiers] = [
        "cmd": .command, "command": .command, "super": .command,
        "alt": .option, "opt": .option, "option": .option,
        "ctrl": .control, "control": .control, "ctl": .control,
        "shift": .shift,
    ]

    private static let keyAliases: [String: String] = [
        "esc": "escape", "spacebar": "space", "backspace": "delete", "del": "forwarddelete",
        "enter": "return", "ret": "return", "arrowup": "up", "arrowdown": "down", "arrowleft": "left",
        "arrowright": "right", "pgup": "pageup", "pgdn": "pagedown", "pagedn": "pagedown",
        "←": "left", "→": "right", "↑": "up", "↓": "down", "↩": "return", "⏎": "return", "⇥": "tab",
        "⌫": "delete", "⌦": "forwarddelete", "␣": "space", "plus": "=", "minus": "-",
    ]

    private static let modifierKeyCodes: Set<UInt16> = [
        KeyCodeTable.command, KeyCodeTable.shift, KeyCodeTable.option, KeyCodeTable.control,
        KeyCodeTable.function, KeyCodeTable.capsLock, 54, 60, 61, 62,
    ]

    private static let functionKeyCodes: Set<UInt16> = Set(
        (1...20).compactMap { KeyCodeTable.named["f\($0)"] }
    )

    private static let reservedChords: Set<HotkeyChord> = [
        HotkeyChord(keyCode: 12, modifiers: .command), // ⌘Q
        HotkeyChord(keyCode: KeyCodeTable.tab, modifiers: .command), // ⌘Tab
        HotkeyChord(keyCode: KeyCodeTable.space, modifiers: .command), // ⌘Space (Spotlight)
        HotkeyChord(keyCode: 13, modifiers: .command), // ⌘W
    ]

    /// Named keys shown with a symbol or word rather than a character.
    private static let displayNames: [UInt16: String] = [
        KeyCodeTable.space: "Space", KeyCodeTable.returnKey: "↩", KeyCodeTable.keypadEnter: "⌤",
        KeyCodeTable.tab: "⇥", KeyCodeTable.delete: "⌫", KeyCodeTable.forwardDelete: "⌦",
        KeyCodeTable.escape: "⎋", 123: "←", 124: "→", 125: "↓", 126: "↑", 115: "↖", 119: "↘",
        116: "⇞", 121: "⇟",
    ]

    /// Printable ANSI characters by key code (unshifted).
    private static let characterByKeyCode: [UInt16: Character] = {
        var table: [UInt16: Character] = [:]
        let printable = "abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;',./`"
        for character in printable {
            if let entry = KeyCodeTable.ansiKey(for: character), !entry.shift {
                table[entry.keyCode] = character
            }
        }
        return table
    }()

    private static let namedByKeyCode: [UInt16: String] = {
        var table: [UInt16: String] = [:]
        for (name, code) in KeyCodeTable.named.sorted(by: { $0.key < $1.key }) where table[code] == nil {
            table[code] = name
        }
        return table
    }()

    private static func tokenize(_ string: String) -> [String] {
        var tokens: [String] = []
        for piece in string.lowercased().split(whereSeparator: { $0 == "+" || $0.isWhitespace }) {
            let token = String(piece)
            // "cmd-shift-f" style; a lone "-" is the minus key.
            if token.count > 1, token.contains("-") {
                tokens.append(contentsOf: token.split(separator: "-", omittingEmptySubsequences: true).map(String.init))
                if token.hasSuffix("--") { tokens.append("-") }
            } else {
                tokens.append(token)
            }
        }
        return tokens
    }

    private static func keyCode(forToken token: String) -> UInt16? {
        if let raw = rawKeyCode(token) { return raw }
        let name = keyAliases[token] ?? token
        if let code = KeyCodeTable.named[name] { return code }
        guard name.count == 1, let character = name.first else { return nil }
        guard let entry = KeyCodeTable.ansiKey(for: character), !entry.shift else { return nil }
        return entry.keyCode
    }

    private static func displayName(forKeyCode keyCode: UInt16) -> String {
        if let name = displayNames[keyCode] { return name }
        if let character = characterByKeyCode[keyCode] { return String(character).uppercased() }
        if let name = namedByKeyCode[keyCode] {
            return name.hasPrefix("f") && name.count <= 3 ? name.uppercased() : name.capitalized
        }
        return "Key\(keyCode)"
    }

    private static func tokenName(forKeyCode keyCode: UInt16) -> String {
        if let character = characterByKeyCode[keyCode] { return String(character) }
        if let name = namedByKeyCode[keyCode] { return name }
        return "key\(keyCode)"
    }
}

extension HotkeyChord {
    /// Parse `"key<code>"` tokens produced by `configString` for keys without a name.
    static func rawKeyCode(_ token: String) -> UInt16? {
        guard token.hasPrefix("key"), token.count > 3, let code = UInt16(token.dropFirst(3)), code < 128 else { return nil }
        return code
    }
}
