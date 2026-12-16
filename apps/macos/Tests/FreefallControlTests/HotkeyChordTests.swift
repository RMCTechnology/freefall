import XCTest
@testable import FreefallControl
import FreefallAX
#if os(macOS)
import Carbon.HIToolbox
#endif

final class HotkeyChordTests: XCTestCase {
    func testDefaultToggleIsOptionSpace() throws {
        let chord = try XCTUnwrap(HotkeyChord(ControlDefaults.toggleHotkey))
        XCTAssertEqual(chord, .defaultToggle)
        XCTAssertEqual(chord.keyCode, 49)
        XCTAssertEqual(chord.modifiers, .option)
        XCTAssertEqual(chord.displayString, "⌥Space")
        XCTAssertEqual(chord.configString, "alt+space")
    }

    func testParsesManySpellings() {
        let expected = HotkeyChord(keyCode: 3, modifiers: [.command, .shift]) // F
        for text in ["cmd+shift+f", "⌘⇧F", "Command-Shift-F", "shift cmd f", "⇧⌘ f", "super+SHIFT+F"] {
            XCTAssertEqual(HotkeyChord(text), expected, text)
        }
        XCTAssertEqual(HotkeyChord("ctrl+alt+space"), HotkeyChord(keyCode: 49, modifiers: [.control, .option]))
        XCTAssertEqual(HotkeyChord("opt+esc"), nil, "Esc is reserved")
        XCTAssertEqual(HotkeyChord("ctrl+opt+-"), HotkeyChord(keyCode: 27, modifiers: [.control, .option]))
        XCTAssertEqual(HotkeyChord("cmd-opt--"), HotkeyChord(keyCode: 27, modifiers: [.command, .option]))
        XCTAssertEqual(HotkeyChord("⌃⌥↑"), HotkeyChord(keyCode: 126, modifiers: [.control, .option]))
        XCTAssertEqual(HotkeyChord("alt+return"), HotkeyChord(keyCode: 36, modifiers: .option))
    }

    func testFunctionKeysNeedNoModifier() throws {
        let chord = try XCTUnwrap(HotkeyChord("F5"))
        XCTAssertEqual(chord.keyCode, 96)
        XCTAssertEqual(chord.modifiers, [])
        XCTAssertEqual(chord.displayString, "F5")
        XCTAssertEqual(chord.configString, "f5")
    }

    func testErrors() {
        XCTAssertEqual(HotkeyChord.parse(""), .failure(.empty))
        XCTAssertEqual(HotkeyChord.parse("   "), .failure(.empty))
        XCTAssertEqual(HotkeyChord.parse("cmd+shift"), .failure(.missingKey))
        XCTAssertEqual(HotkeyChord.parse("cmd+a+b"), .failure(.multipleKeys))
        XCTAssertEqual(HotkeyChord.parse("cmd+banana"), .failure(.unknownKey("banana")))
        XCTAssertEqual(HotkeyChord.parse("space"), .failure(.missingModifier))
        XCTAssertEqual(HotkeyChord.parse("shift+a"), .failure(.missingModifier))
        XCTAssertEqual(HotkeyChord.parse("cmd+q"), .failure(.reserved))
        XCTAssertEqual(HotkeyChord.parse("cmd+space"), .failure(.reserved))
        XCTAssertEqual(HotkeyChord.parse("alt+escape"), .failure(.reserved))
        XCTAssertEqual(HotkeyChord.parse("cmd+fn"), .failure(.missingKey))
        XCTAssertFalse(HotkeyParseError.unknownKey("x").description.isEmpty)
    }

    func testDisplayOrderIsControlOptionShiftCommand() {
        let chord = HotkeyChord(keyCode: 0, modifiers: [.command, .shift, .option, .control])
        XCTAssertEqual(chord.displayString, "⌃⌥⇧⌘A")
        XCTAssertEqual(chord.configString, "ctrl+alt+shift+cmd+a")
        XCTAssertEqual(chord.description, chord.displayString)
    }

    func testConfigStringRoundTrips() {
        let chords = [
            HotkeyChord.defaultToggle,
            HotkeyChord(keyCode: 122, modifiers: []),
            HotkeyChord(keyCode: 47, modifiers: [.command, .option]),
            HotkeyChord(keyCode: 123, modifiers: [.control]),
            HotkeyChord(keyCode: 36, modifiers: [.option, .shift]),
            HotkeyChord(keyCode: 105, modifiers: []), // F13
        ]
        for chord in chords {
            XCTAssertEqual(HotkeyChord(chord.configString), chord, chord.configString)
        }
    }

    func testRawKeyCodeToken() {
        XCTAssertEqual(HotkeyChord("cmd+key10"), HotkeyChord(keyCode: 10, modifiers: .command))
        XCTAssertNil(HotkeyChord("cmd+key999"))
    }

    func testCarbonModifierMask() {
        XCTAssertEqual(HotkeyChord.defaultToggle.carbonModifiers, 0x0800)
        let all = HotkeyChord(keyCode: 0, modifiers: [.command, .shift, .option, .control])
        XCTAssertEqual(all.carbonModifiers, 0x0100 | 0x0200 | 0x0800 | 0x1000)
        XCTAssertEqual(HotkeyChord(keyCode: 96, modifiers: []).carbonModifiers, 0)
    }

    func testMatchingIgnoresFnAndCapsLockBits() {
        let chord = HotkeyChord.defaultToggle
        XCTAssertTrue(chord.matches(keyCode: 49, modifiers: [.option, .function]))
        XCTAssertTrue(chord.matches(keyCode: 49, modifiers: KeyModifiers(rawValue: KeyModifiers.option.rawValue | 0x0001_0000)))
        XCTAssertFalse(chord.matches(keyCode: 49, modifiers: [.option, .command]))
        XCTAssertFalse(chord.matches(keyCode: 48, modifiers: .option))
        // Non-chord bits are dropped at construction.
        XCTAssertEqual(HotkeyChord(keyCode: 49, modifiers: [.option, .function]), chord)
    }

    #if os(macOS)
    func testCarbonConstantsMatchHIToolbox() {
        XCTAssertEqual(HotkeyChord.CarbonModifier.command, UInt32(cmdKey))
        XCTAssertEqual(HotkeyChord.CarbonModifier.shift, UInt32(shiftKey))
        XCTAssertEqual(HotkeyChord.CarbonModifier.option, UInt32(optionKey))
        XCTAssertEqual(HotkeyChord.CarbonModifier.control, UInt32(controlKey))
        XCTAssertEqual(HotkeyChord.defaultToggle.keyCode, UInt16(kVK_Space))
    }
    #endif
}
