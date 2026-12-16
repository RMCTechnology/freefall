import XCTest
@testable import FreefallAX
import FreefallCore

final class CoordinateSpaceTests: XCTestCase {
    func testFlipBetweenTopLeftAndAppKitIsItsOwnInverse() {
        let height = 1080.0
        let point = ScreenPoint(x: 100, y: 30)
        let appKit = CoordinateSpace.flip(point, primaryDisplayHeight: height)
        XCTAssertEqual(appKit, ScreenPoint(x: 100, y: 1050))
        XCTAssertEqual(CoordinateSpace.flip(appKit, primaryDisplayHeight: height), point)

        // A window whose top-left is at (100, 30) and is 400x300 has its AppKit origin (bottom-left) at y = 750.
        let frame = rect(100, 30, 400, 300)
        let flipped = CoordinateSpace.flip(frame, primaryDisplayHeight: height)
        XCTAssertEqual(flipped, rect(100, 750, 400, 300))
        XCTAssertEqual(CoordinateSpace.flip(flipped, primaryDisplayHeight: height), frame)

        // A display above the primary one has negative top-left y and AppKit y beyond the primary height.
        XCTAssertEqual(CoordinateSpace.flip(ScreenPoint(x: 0, y: -200), primaryDisplayHeight: height).y, 1280)
    }

    func testIntersection() {
        XCTAssertEqual(CoordinateSpace.intersection(rect(0, 0, 10, 10), rect(5, 5, 10, 10)), rect(5, 5, 5, 5))
        XCTAssertNil(CoordinateSpace.intersection(rect(0, 0, 10, 10), rect(10, 0, 5, 5)))
    }

    func testDisplayLayoutContainsAndClickPoint() {
        let layout = DisplayLayout(displays: [rect(0, 0, 1440, 900), rect(1440, -180, 1920, 1080)])
        XCTAssertEqual(layout.primaryHeight, 900)
        XCTAssertTrue(layout.contains(ScreenPoint(x: 0, y: 0)))
        XCTAssertTrue(layout.contains(ScreenPoint(x: 2000, y: -100)))
        XCTAssertTrue(layout.contains(ScreenPoint(x: 1440, y: 899.5)), "the shared edge belongs to the display on the right")
        XCTAssertFalse(layout.contains(ScreenPoint(x: 100, y: 900)), "the far edge is outside")
        XCTAssertFalse(layout.contains(ScreenPoint(x: -1, y: 10)))
        XCTAssertFalse(layout.contains(ScreenPoint(x: .nan, y: 10)))

        XCTAssertEqual(layout.clickPoint(for: rect(100, 100, 50, 20)), ScreenPoint(x: 125, y: 110))
        // Half off the bottom of the primary display: click the visible part.
        XCTAssertEqual(layout.clickPoint(for: rect(100, 880, 50, 100)), ScreenPoint(x: 125, y: 890))
        XCTAssertNil(layout.clickPoint(for: rect(100, 2000, 50, 20)), "fully off screen")
        XCTAssertNil(layout.clickPoint(for: rect(100, 100, 0, 20)), "empty frame")
        XCTAssertEqual(DisplayLayout(displays: []).clickPoint(for: rect(0, 0, 10, 10)), ScreenPoint(x: 5, y: 5))
        XCTAssertTrue(DisplayLayout(displays: []).contains(ScreenPoint(x: 5, y: 5)))
    }

    func testDragPath() {
        let path = DragPlanner.path(from: ScreenPoint(x: 0, y: 0), to: ScreenPoint(x: 100, y: 50), durationMs: 200)
        XCTAssertEqual(path.count, 20)
        XCTAssertEqual(path.last, ScreenPoint(x: 100, y: 50))
        XCTAssertTrue(zip(path, path.dropFirst()).allSatisfy { $0.x <= $1.x && $0.y <= $1.y }, "monotonic")
        XCTAssertGreaterThan(path[0].x, 0)
        XCTAssertEqual(DragPlanner.path(from: ScreenPoint(x: 0, y: 0), to: ScreenPoint(x: 1, y: 1), durationMs: 0).count, 4)
        XCTAssertEqual(DragPlanner.path(from: ScreenPoint(x: 0, y: 0), to: ScreenPoint(x: 1, y: 1), durationMs: 60_000).count, 240)
        XCTAssertEqual(DragPlanner.stepDelayMs(durationMs: 200, count: 20), 10)
        XCTAssertEqual(DragPlanner.stepDelayMs(durationMs: nil, count: 0), 0)
    }

    func testScrollStepsUseQuartzSignsAndSumToTotal() {
        XCTAssertEqual(ScrollPlanner.steps(dx: 0, dy: 0), [])
        // Protocol: positive dy scrolls towards the end; Quartz: negative wheel1.
        XCTAssertEqual(ScrollPlanner.steps(dx: 0, dy: 100), [ScrollStep(wheelVertical: -100, wheelHorizontal: 0)])
        XCTAssertEqual(ScrollPlanner.steps(dx: -30, dy: 0), [ScrollStep(wheelVertical: 0, wheelHorizontal: 30)])

        let steps = ScrollPlanner.steps(dx: 101, dy: -1000)
        XCTAssertEqual(steps.count, 5)
        XCTAssertEqual(steps.reduce(0) { $0 + Int($1.wheelVertical) }, 1000)
        XCTAssertEqual(steps.reduce(0) { $0 + Int($1.wheelHorizontal) }, -101)
        XCTAssertTrue(steps.allSatisfy { abs($0.wheelVertical) <= Int32(ScrollPlanner.maxPixelsPerEvent) })

        XCTAssertEqual(ScrollPlanner.steps(dx: 0, dy: 1_000_000).count, ScrollPlanner.maxEvents)
        XCTAssertEqual(ScrollPlanner.steps(dx: .nan, dy: .infinity), [])
    }
}

final class KeyCodeTests: XCTestCase {
    func testEveryProtocolKeyNameHasAKeyCode() {
        for name in KeyNames.named + KeyNames.modifiers {
            XCTAssertNotNil(KeyCodeTable.named[name], name)
        }
        XCTAssertEqual(KeyCodeTable.named["return"], 36)
        XCTAssertEqual(KeyCodeTable.named["escape"], 53)
        XCTAssertEqual(KeyCodeTable.named["left"], 123)
        XCTAssertEqual(KeyCodeTable.named["f1"], 122)
        XCTAssertEqual(Set(KeyCodeTable.named.values).count, KeyCodeTable.named.count, "no two names share a key code")
    }

    func testAnsiLookup() {
        XCTAssertEqual(KeyCodeTable.ansiKey(for: "a")?.keyCode, 0)
        XCTAssertEqual(KeyCodeTable.ansiKey(for: "a")?.shift, false)
        XCTAssertEqual(KeyCodeTable.ansiKey(for: "A")?.keyCode, 0)
        XCTAssertEqual(KeyCodeTable.ansiKey(for: "A")?.shift, true)
        XCTAssertEqual(KeyCodeTable.ansiKey(for: "?")?.keyCode, 44)
        XCTAssertEqual(KeyCodeTable.ansiKey(for: "?")?.shift, true)
        XCTAssertEqual(KeyCodeTable.ansiKey(for: "5")?.keyCode, 23)
        XCTAssertNil(KeyCodeTable.ansiKey(for: "ş"))
        XCTAssertNil(KeyCodeTable.ansiKey(for: "İ"))
        XCTAssertEqual(Set(KeyCodeTable.ansiUnshifted.values).count, KeyCodeTable.ansiUnshifted.count)
    }

    func testModifiersUseQuartzFlagBits() {
        XCTAssertEqual(KeyModifiers.command.rawValue, 0x100000)
        XCTAssertEqual(KeyModifiers.shift.rawValue, 0x20000)
        XCTAssertEqual(KeyModifiers.control.rawValue, 0x40000)
        XCTAssertEqual(KeyModifiers.option.rawValue, 0x80000)
        XCTAssertEqual(KeyModifiers.function.rawValue, 0x800000)
        XCTAssertEqual(KeyModifiers(names: ["cmd", "shift"]), [.command, .shift])
        XCTAssertEqual(KeyModifiers(names: []), [])
        XCTAssertNil(KeyModifiers(names: ["cmd", "a"]))
        XCTAssertEqual(KeyModifiers([.command, .shift]).keyCodes, [56, 55])
    }

    func testChordResolution() throws {
        XCTAssertEqual(try KeyChord.resolve(["cmd", "s"]).get(), KeyStroke(keyCode: 1, modifiers: .command))
        XCTAssertEqual(try KeyChord.resolve(["cmd", "shift", "z"]).get(), KeyStroke(keyCode: 6, modifiers: [.command, .shift]))
        XCTAssertEqual(try KeyChord.resolve(["return"]).get(), KeyStroke(keyCode: 36))
        XCTAssertEqual(try KeyChord.resolve(["alt", "left"]).get(), KeyStroke(keyCode: 123, modifiers: .option))
        XCTAssertEqual(try KeyChord.resolve(["S"]).get(), KeyStroke(keyCode: 1, modifiers: .shift))
        XCTAssertEqual(try KeyChord.resolve(["shift"]).get(), KeyStroke(keyCode: 56, modifiers: .shift, modifiersOnly: true))
        // No key on the ANSI layout produces "ş": fall back to a Unicode event.
        XCTAssertEqual(try KeyChord.resolve(["ş"]).get(), KeyStroke(keyCode: 0, unicode: "ş"))

        for bad in [[], ["a", "b"], ["bogus"], ["cmd", "  "]] as [[String]] {
            XCTAssertThrowsError(try KeyChord.resolve(bad).get()) { error in
                XCTAssertEqual((error as? ActionError)?.code, .invalidAction)
            }
        }
    }

    func testTurkishLayoutIsRespected() throws {
        // Turkish Q: the ANSI "i" position (34) produces dotless ı; "i" is on the ANSI quote key (39).
        let turkish = KeyboardLayoutMap(entries: [
            "ı": .init(keyCode: 34, shift: false), "I": .init(keyCode: 34, shift: true),
            "i": .init(keyCode: 39, shift: false), "İ": .init(keyCode: 39, shift: true),
            "ş": .init(keyCode: 41, shift: false), "ğ": .init(keyCode: 33, shift: false),
            "c": .init(keyCode: 8, shift: false),
        ])
        XCTAssertEqual(try KeyChord.resolve(["cmd", "i"], layout: turkish).get(), KeyStroke(keyCode: 39, modifiers: .command))
        XCTAssertEqual(try KeyChord.resolve(["ş"], layout: turkish).get(), KeyStroke(keyCode: 41))
        XCTAssertEqual(try KeyChord.resolve(["İ"], layout: turkish).get(), KeyStroke(keyCode: 39, modifiers: .shift))
        // ";" is at ANSI position 41, which this layout gives to "ş": typing must not press it.
        XCTAssertEqual(try KeyChord.resolve([";"], layout: turkish).get(), KeyStroke(keyCode: 0, unicode: ";"))
        // A shortcut still falls back to the key position.
        XCTAssertEqual(try KeyChord.resolve(["cmd", ";"], layout: turkish).get(), KeyStroke(keyCode: 41, modifiers: .command))
        // A character the layout does not claim keeps its ANSI position.
        XCTAssertEqual(turkish.key(for: "x"), .init(keyCode: 7, shift: false))
    }
}

final class TypingPlannerTests: XCTestCase {
    private func text(of steps: [TypingStep]) -> String {
        steps.map { step -> String in
            switch step {
            case .text(let text): return text
            case .key(let code): return code == KeyCodeTable.returnKey ? "\n" : "\t"
            }
        }.joined()
    }

    func testTurkishTextSurvivesChunking() {
        let input = "Merhaba dünya! Çağrı İstanbul'da ışıl ışıl gülüyor: ğüşiöç ĞÜŞİÖÇ"
        let steps = TypingPlanner.plan(input)
        XCTAssertEqual(text(of: steps), input)
        for case .text(let chunk) in steps {
            XCTAssertLessThanOrEqual(chunk.utf16.count, TypingPlanner.defaultUnitsPerEvent)
            XCTAssertFalse(chunk.isEmpty)
        }
        XCTAssertGreaterThan(steps.count, 1)
    }

    func testLineBreaksAndTabsBecomeKeys() {
        XCTAssertEqual(TypingPlanner.plan("a\nb\tc\r\nd"), [
            .text("a"), .key(36), .text("b"), .key(48), .text("c"), .key(36), .text("d"),
        ])
        XCTAssertEqual(TypingPlanner.plan(""), [])
    }

    func testGraphemeClustersAreNeverSplit() {
        let family = "👨‍👩‍👧‍👦" // 11 UTF-16 units, one Character
        let steps = TypingPlanner.plan("ab" + family + family, unitsPerEvent: 12)
        XCTAssertEqual(steps, [.text("ab"), .text(family), .text(family)])
        // A cluster longer than the limit still goes out whole.
        XCTAssertEqual(TypingPlanner.plan(family, unitsPerEvent: 4), [.text(family)])
        // Combining sequences stay together.
        let combined = "e\u{301}"
        XCTAssertEqual(TypingPlanner.plan("aaa" + combined, unitsPerEvent: 4), [.text("aaa"), .text(combined)])
    }

    func testLimitIsCappedAtTwentyUnits() {
        let steps = TypingPlanner.plan(String(repeating: "x", count: 100), unitsPerEvent: 500)
        XCTAssertEqual(steps.count, 5)
    }
}

final class MenuPathTests: XCTestCase {
    func testNormalization() {
        XCTAssertEqual(MenuPathMatcher.normalize("  Export as PDF…  "), "export as pdf")
        XCTAssertEqual(MenuPathMatcher.normalize("Save As..."), "save as")
        XCTAssertEqual(MenuPathMatcher.normalize("Find\u{00A0}Next"), "find next")
        XCTAssertEqual(MenuPathMatcher.normalize("…"), "")
    }

    func testMatching() {
        let titles = ["New", "", "Open…", "open…", "Farklı Kaydet…", "Close"]
        XCTAssertEqual(MenuPathMatcher.bestMatch(for: "Open…", in: titles), 2)
        XCTAssertEqual(MenuPathMatcher.bestMatch(for: "open…", in: titles), 3, "exact match beats normalized match")
        XCTAssertEqual(MenuPathMatcher.bestMatch(for: "OPEN", in: titles), 2)
        XCTAssertEqual(MenuPathMatcher.bestMatch(for: "Farklı Kaydet...", in: titles), 4)
        XCTAssertNil(MenuPathMatcher.bestMatch(for: "Quit", in: titles))
        XCTAssertNil(MenuPathMatcher.bestMatch(for: "", in: titles), "separators never match")
        // Dotted and dotless i are different letters in Turkish and must not be conflated.
        XCTAssertNil(MenuPathMatcher.bestMatch(for: "Farkli Kaydet", in: titles))
    }

    func testPathValidation() {
        XCTAssertTrue(MenuPathMatcher.isValid(path: ["File", "Export…"]))
        XCTAssertFalse(MenuPathMatcher.isValid(path: []))
        XCTAssertFalse(MenuPathMatcher.isValid(path: ["File", " "]))
        XCTAssertFalse(MenuPathMatcher.isValid(path: Array(repeating: "x", count: 9)))
    }
}

final class ScriptSupportTests: XCTestCase {
    private func code<T>(_ result: Result<T, ActionError>) -> ActionErrorCode? {
        if case .failure(let error) = result { return error.code }
        return nil
    }

    func testURLValidation() throws {
        XCTAssertEqual(try ScriptSupport.validateURL(" https://example.com/a?b=1 ").get().host, "example.com")
        XCTAssertEqual(try ScriptSupport.validateURL("mailto:a@example.com").get().scheme, "mailto")
        XCTAssertEqual(try ScriptSupport.validateURL("x-apple.systempreferences:com.apple.preference.security").get().scheme, "x-apple.systempreferences")
        XCTAssertEqual(code(ScriptSupport.validateURL("file:///etc/passwd")), .policyDenied)
        XCTAssertEqual(code(ScriptSupport.validateURL("JavaScript:alert(1)")), .policyDenied)
        XCTAssertEqual(code(ScriptSupport.validateURL("data:text/html,hi")), .policyDenied)
        XCTAssertEqual(code(ScriptSupport.validateURL("no scheme here")), .invalidAction)
        XCTAssertEqual(code(ScriptSupport.validateURL("")), .invalidAction)
        XCTAssertEqual(code(ScriptSupport.validateURL("https://a.example\nhttps://b.example")), .invalidAction)
    }

    func testShortcutNames() throws {
        XCTAssertEqual(try ScriptSupport.validateShortcutName("  Günlük Rapor ").get(), "Günlük Rapor")
        XCTAssertEqual(ScriptSupport.shortcutArguments(name: "Daily Report"), ["run", "Daily Report"])
        XCTAssertEqual(code(ScriptSupport.validateShortcutName("--input-path /etc/passwd")), .invalidAction)
        XCTAssertEqual(code(ScriptSupport.validateShortcutName("")), .invalidAction)
        XCTAssertEqual(code(ScriptSupport.validateShortcutName("a\u{0}b")), .invalidAction)
        XCTAssertEqual(code(ScriptSupport.validateShortcutName(String(repeating: "x", count: 201))), .invalidAction)
    }

    func testCodeExecutionEscapesAreRejected() {
        let denied = [
            (ScriptLanguage.applescript, "do shell script \"rm -rf ~\""),
            (.applescript, "DO  SHELL\tSCRIPT \"x\""),
            (.applescript, "run script \"beep\""),
            (.applescript, "use framework \"Foundation\""),
            (.jxa, "app.doShellScript('ls')"),
            (.jxa, "ObjC.import('Foundation')"),
            (.jxa, "$.NSTask.alloc"),
            (.jxa, "eval('1')"),
        ]
        for (language, source) in denied {
            XCTAssertEqual(ScriptSupport.checkSource(source, language: language)?.code, .policyDenied, source)
        }
        XCTAssertNil(ScriptSupport.checkSource("tell application \"Mail\" to activate", language: .applescript))
        XCTAssertNil(ScriptSupport.checkSource("Application('Notes').activate()", language: .jxa))
        XCTAssertNil(ScriptSupport.checkSource("do shell script", language: .shortcut), "only script languages are scanned")
    }

    func testReferencedApplications() {
        let apple = """
        tell application "Mail" to activate
        tell application id "com.apple.Notes" to activate
        tell application "System Events" to tell process "1Password" to click button 1
        tell application "/Applications/Safari.app" to activate
        tell application "mail" to activate
        """
        XCTAssertEqual(ScriptSupport.referencedApplications(in: apple, language: .applescript), [
            .bundleId("com.apple.Notes"), .name("Mail"), .name("System Events"), .name("Safari"), .name("mail"), .name("1Password"),
        ])
        let jxa = "Application('com.apple.mail').activate(); Application(\"Finder\"); Application('System Events').processes['Slack']"
        XCTAssertEqual(ScriptSupport.referencedApplications(in: jxa, language: .jxa), [
            .bundleId("com.apple.mail"), .name("Finder"), .name("System Events"), .name("Slack"),
        ])
        XCTAssertEqual(ScriptSupport.referencedApplications(in: apple, language: .url), [])
    }

    func testSyntheticEventMarker() {
        XCTAssertTrue(SyntheticEventMarker.isSynthetic(userData: SyntheticEventMarker.userData))
        XCTAssertFalse(SyntheticEventMarker.isSynthetic(userData: 0))
        let bytes = withUnsafeBytes(of: (SyntheticEventMarker.userData >> 32).bigEndian) { Array($0.suffix(4)) }
        XCTAssertEqual(String(decoding: bytes, as: UTF8.self), "FRFL")
        XCTAssertNotEqual(SyntheticEventMarker.userData & 0xFFFF_FFFF, 0)
    }

    /// Security review R-06: the old public constant and foreign processes are not trusted.
    func testSyntheticEventMarkerResistsSpoofing() {
        XCTAssertFalse(SyntheticEventMarker.isSynthetic(userData: 0x4652_4545_4641_4C4C))
        XCTAssertFalse(SyntheticEventMarker.isSynthetic(userData: SyntheticEventMarker.tag << 32))
        let marker = SyntheticEventMarker.userData
        XCTAssertTrue(SyntheticEventMarker.isSynthetic(userData: marker, sourceProcessID: 42, ownProcessID: 42))
        XCTAssertTrue(SyntheticEventMarker.isSynthetic(userData: marker, sourceProcessID: 0, ownProcessID: 42))
        XCTAssertFalse(SyntheticEventMarker.isSynthetic(userData: marker, sourceProcessID: 666, ownProcessID: 42))
        XCTAssertFalse(SyntheticEventMarker.isSynthetic(userData: marker ^ 1, sourceProcessID: 42, ownProcessID: 42))
    }

    func testHaltFlag() {
        let flag = HaltFlag()
        XCTAssertFalse(flag.isHalted)
        flag.halt()
        flag.halt()
        XCTAssertTrue(flag.isHalted)
        XCTAssertEqual(flag.haltCount, 1)
        flag.resume()
        XCTAssertFalse(flag.isHalted)
        flag.halt()
        XCTAssertEqual(flag.haltCount, 2)
    }
}
