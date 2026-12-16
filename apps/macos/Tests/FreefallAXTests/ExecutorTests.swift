import XCTest
@testable import FreefallAX
import FreefallCore

/// Records every primitive the executor asks for.
final class FakeActionBackend: ActionBackend, @unchecked Sendable {
    enum Call: Equatable {
        case action(String, AxRef)
        case focus(AxRef)
        case setText(AxRef, String, Bool)
        case click(ScreenPoint, MouseButton, Int, KeyModifiers)
        case drag(ScreenPoint, ScreenPoint, Int)
        case scroll(ScreenPoint, [ScrollStep])
        case press(KeyStroke)
        case type([TypingStep])
        case menu([String], Int)
        case launch(BundleId?)
        case script(ScriptRequest)
    }

    let calls = Locked<[Call]>([])
    let trusted = Locked(true)
    let front = Locked<AppContext?>(mailApp)
    let nodes = Locked<[AxRef: AXLiveNode]>([:])
    let focusedRef = Locked<AxRef?>(nil)
    /// Elements under points, keyed by "x,y".
    let hits = Locked<[String: AXLiveNode]>([:])
    let actionSucceeds = Locked(true)
    let focusSucceeds = Locked(true)
    let setTextSucceeds = Locked(false)
    let apps = Locked<[String: ResolvedApplication]>([:])
    let running = Locked<[BundleId: AppContext]>([:])
    let urlHandler = Locked<ResolvedApplication?>(nil)
    let layout = Locked(KeyboardLayoutMap.ansi)
    let menuError = Locked<ActionError?>(nil)
    let haltFlag: HaltFlag
    /// Invoked before every injected primitive (to simulate a takeover mid-action).
    let beforeInput = Locked<(@Sendable () -> Void)?>(nil)
    let contentReads = Locked(0)

    init(haltFlag: HaltFlag) { self.haltFlag = haltFlag }

    func add(_ node: AXNode, pid: Int = 100, bundleId: BundleId? = "com.apple.mail") {
        nodes.update { $0[node.ref] = AXLiveNode(node: node, pid: pid, bundleId: bundleId) }
    }

    private func record(_ call: Call) throws {
        beforeInput.get()?()
        if haltFlag.isHalted { throw ActionError(code: .userTakeover, message: "The user has taken over") }
        calls.update { $0.append(call) }
    }

    private func lookup(_ live: AXLiveNode?, _ allowing: AppFilter) -> AXLookup {
        guard let live else { return .missing }
        guard allowing(live.bundleId) else { return .blocked(bundleId: live.bundleId) }
        contentReads.update { $0 += 1 }
        return .found(live)
    }

    func hasAccessibilityPermission() async -> Bool { trusted.get() }
    func frontmostApp() async -> AppContext? { front.get() }
    func runningApplication(bundleId: BundleId) async -> AppContext? { running.get()[bundleId] }
    func displayLayout() async -> DisplayLayout { DisplayLayout(displays: [rect(0, 0, 1440, 900)]) }
    func keyboardLayout() async -> KeyboardLayoutMap { layout.get() }
    func cursorLocation() async -> ScreenPoint { ScreenPoint(x: 700, y: 450) }

    func liveNode(ref: AxRef, allowing: @escaping AppFilter) async -> AXLookup { lookup(nodes.get()[ref], allowing) }

    func focusedNode(allowing: @escaping AppFilter) async -> AXLookup {
        lookup(focusedRef.get().flatMap { nodes.get()[$0] }, allowing)
    }

    func node(at point: ScreenPoint, allowing: @escaping AppFilter) async -> AXLookup {
        lookup(hits.get()["\(Int(point.x)),\(Int(point.y))"], allowing)
    }

    func ownerPid(at point: ScreenPoint) async -> Int? { hits.get()["\(Int(point.x)),\(Int(point.y))"]?.pid }

    func performAction(_ name: String, ref: AxRef) async -> Bool {
        guard actionSucceeds.get() else { return false }
        calls.update { $0.append(.action(name, ref)) }
        return true
    }

    func focus(ref: AxRef) async -> Bool {
        guard focusSucceeds.get() else { return false }
        calls.update { $0.append(.focus(ref)) }
        focusedRef.set(ref)
        return true
    }

    func setText(ref: AxRef, text: String, replaceAll: Bool) async -> Bool {
        guard setTextSucceeds.get() else { return false }
        calls.update { $0.append(.setText(ref, text, replaceAll)) }
        return true
    }

    func click(at point: ScreenPoint, button: MouseButton, clickCount: Int, modifiers: KeyModifiers) async throws {
        try record(.click(point, button, clickCount, modifiers))
    }

    func drag(from: ScreenPoint, path: [ScreenPoint], stepDelayMs: Int) async throws {
        try record(.drag(from, path.last ?? from, path.count))
    }

    func scroll(at point: ScreenPoint, steps: [ScrollStep]) async throws { try record(.scroll(point, steps)) }
    func press(_ stroke: KeyStroke) async throws { try record(.press(stroke)) }
    func type(_ steps: [TypingStep]) async throws { try record(.type(steps)) }

    func selectMenu(path: [String], pid: Int) async throws {
        if let error = menuError.get() { throw error }
        try record(.menu(path, pid))
    }

    func resolveApplication(bundleId: BundleId?, name: String?) async -> ResolvedApplication? {
        if let bundleId, let app = apps.get()[bundleId] { return app }
        if let name, let app = apps.get()[name] { return app }
        return nil
    }

    func handlerApplication(for url: URL) async -> ResolvedApplication? { urlHandler.get() }
    func launch(_ application: ResolvedApplication) async throws { try record(.launch(application.bundleId)) }
    func runScript(_ request: ScriptRequest) async throws { try record(.script(request)) }
}

final class AXActionExecutorTests: XCTestCase {
    private var haltFlag: HaltFlag!
    private var backend: FakeActionBackend!
    private var executor: AXActionExecutor!
    private var clock: ManualClock!

    private let sendButton = AXNode(ref: "e5", role: "AXButton", label: "Send", frame: rect(100, 100, 80, 20), actions: ["AXPress", "AXShowMenu"])
    private let subjectField = AXNode(ref: "e6", role: "AXTextField", label: "Subject", frame: rect(100, 200, 300, 20))
    private let passwordField = AXNode(ref: "e7", role: "AXTextField", subrole: "AXSecureTextField", frame: rect(100, 300, 300, 20), secure: true)
    private let safari = ResolvedApplication(bundleId: "com.apple.Safari", name: "Safari", url: URL(fileURLWithPath: "/Applications/Safari.app"))

    override func setUp() {
        haltFlag = HaltFlag()
        backend = FakeActionBackend(haltFlag: haltFlag)
        clock = ManualClock()
        executor = AXActionExecutor(backend: backend, clock: clock, haltFlag: haltFlag)
        backend.add(sendButton)
        backend.add(subjectField)
        backend.add(passwordField)
    }

    private func context(_ policy: EffectivePolicy = EffectivePolicy()) -> ActionContext {
        ActionContext(actionId: "a1", description: "test", actionClass: .reversible, riskCategory: .none, timeoutMs: 10_000, policy: policy)
    }

    private func run(_ action: Action, policy: EffectivePolicy = EffectivePolicy()) async throws -> ActionOutcome {
        try await executor.execute(action, context: context(policy))
    }

    private func assertFails(
        _ action: Action,
        _ code: ActionErrorCode,
        policy: EffectivePolicy = EffectivePolicy(),
        file: StaticString = #filePath,
        line: UInt = #line
    ) async {
        do {
            _ = try await run(action, policy: policy)
            XCTFail("expected \(code)", file: file, line: line)
        } catch let error as ActionError {
            XCTAssertEqual(error.code, code, error.message, file: file, line: line)
        } catch {
            XCTFail("unexpected error \(error)", file: file, line: line)
        }
    }

    // MARK: Click

    func testClickByRefUsesAXPressFirst() async throws {
        let outcome = try await run(.click(ClickAction(target: .ref("e5"))))
        XCTAssertEqual(outcome.resolvedBy, .ref)
        XCTAssertEqual(outcome.dispatchedAtUptimeMs, clock.uptimeMs())
        XCTAssertEqual(backend.calls.get(), [.action("AXPress", "e5")])
    }

    func testRightClickUsesShowMenuAndComplexClicksUseCoordinates() async throws {
        _ = try await run(.click(ClickAction(target: .ref("e5"), button: .right)))
        _ = try await run(.click(ClickAction(target: .ref("e5"), clickCount: 2)))
        _ = try await run(.click(ClickAction(target: .ref("e5"), modifiers: ["cmd"])))
        XCTAssertEqual(backend.calls.get(), [
            .action("AXShowMenu", "e5"),
            .click(ScreenPoint(x: 140, y: 110), .left, 2, []),
            .click(ScreenPoint(x: 140, y: 110), .left, 1, .command),
        ])
    }

    func testClickFallsBackToCoordinatesWhenAXPressFailsOrIsMissing() async throws {
        backend.actionSucceeds.set(false)
        let outcome = try await run(.click(ClickAction(target: .ref("e5"))))
        XCTAssertEqual(outcome.resolvedBy, .ref)
        _ = try await run(.click(ClickAction(target: .ref("e6"))))
        XCTAssertEqual(backend.calls.get(), [
            .click(ScreenPoint(x: 140, y: 110), .left, 1, []),
            .click(ScreenPoint(x: 250, y: 210), .left, 1, []),
        ])
    }

    func testTargetResolutionOrder() async throws {
        // Stale ref with a fallback point.
        let fallback = try await run(.click(ClickAction(target: .refWithFallback(ref: "e404", fallbackPoint: ScreenPoint(x: 10, y: 20)))))
        XCTAssertEqual(fallback.resolvedBy, .fallbackPoint)
        // Live ref wins over its fallback point.
        let live = try await run(.click(ClickAction(target: .refWithFallback(ref: "e5", fallbackPoint: ScreenPoint(x: 10, y: 20)))))
        XCTAssertEqual(live.resolvedBy, .ref)
        let point = try await run(.click(ClickAction(target: .point(ScreenPoint(x: 30, y: 40)), button: .middle)))
        XCTAssertEqual(point.resolvedBy, .point)
        XCTAssertEqual(backend.calls.get(), [
            .click(ScreenPoint(x: 10, y: 20), .left, 1, []),
            .action("AXPress", "e5"),
            .click(ScreenPoint(x: 30, y: 40), .middle, 1, []),
        ])
        await assertFails(.click(ClickAction(target: .ref("e404"))), .targetNotFound)
    }

    func testClickGuards() async {
        var disabled = sendButton
        disabled.ref = "e8"
        disabled.enabled = false
        backend.add(disabled)
        await assertFails(.click(ClickAction(target: .ref("e8"))), .targetDisabled)

        var offscreen = subjectField
        offscreen.ref = "e9"
        offscreen.frame = rect(100, 5000, 50, 20)
        backend.add(offscreen)
        await assertFails(.click(ClickAction(target: .ref("e9"))), .targetOffscreen)
        await assertFails(.click(ClickAction(target: .point(ScreenPoint(x: 5000, y: 10)))), .targetOffscreen)

        // Another app's window covers the element's click point.
        backend.hits.set(["250,210": AXLiveNode(node: node("e50"), pid: 999, bundleId: "com.other.app")])
        await assertFails(.click(ClickAction(target: .ref("e6"))), .targetOffscreen)

        await assertFails(.click(ClickAction(target: .ref("e5"), clickCount: 9)), .invalidAction)
        await assertFails(.click(ClickAction(target: .ref("e5"), modifiers: ["hyper"])), .invalidAction)
        XCTAssertTrue(backend.calls.get().isEmpty)
    }

    func testScrollsElementIntoViewBeforeClicking() async throws {
        var hidden = subjectField
        hidden.ref = "e9"
        hidden.frame = rect(100, 5000, 50, 20)
        hidden.actions = ["AXScrollToVisible"]
        backend.add(hidden)
        // The fake does not move the element, so the click still fails, but only after trying.
        await assertFails(.click(ClickAction(target: .ref("e9"))), .targetOffscreen)
        XCTAssertEqual(backend.calls.get(), [.action("AXScrollToVisible", "e9")])
    }

    // MARK: App policy

    func testBlockedAppsAreNeverActedOn() async {
        let policy = EffectivePolicy(appBlocklist: ["com.agilebits.onepassword7"])
        backend.front.set(vaultApp)
        for action in [
            Action.click(ClickAction(target: .ref("e5"))),
            .type(TypeTextAction(text: "x")),
            .key(KeyAction(keys: ["return"])),
            .scroll(ScrollAction(dy: 10)),
            .drag(DragAction(from: .point(ScreenPoint(x: 1, y: 1)), to: .point(ScreenPoint(x: 2, y: 2)))),
            .menu(MenuAction(path: ["File"])),
        ] {
            await assertFails(action, .appBlocked, policy: policy)
        }
        XCTAssertTrue(backend.calls.get().isEmpty)

        // Frontmost app is fine, but the element / point belongs to a blocked app.
        backend.front.set(mailApp)
        backend.add(AXNode(ref: "e20", role: "AXButton", frame: rect(0, 0, 10, 10), actions: ["AXPress"]), pid: 200, bundleId: vaultApp.bundleId)
        backend.hits.set(["500,500": AXLiveNode(node: node("e21"), pid: 200, bundleId: vaultApp.bundleId)])
        let readsBefore = backend.contentReads.get()
        await assertFails(.click(ClickAction(target: .ref("e20"))), .appBlocked, policy: policy)
        await assertFails(.click(ClickAction(target: .point(ScreenPoint(x: 500, y: 500)))), .appBlocked, policy: policy)
        await assertFails(.menu(MenuAction(path: ["File"], bundleId: vaultApp.bundleId)), .appBlocked, policy: policy)
        XCTAssertEqual(backend.contentReads.get(), readsBefore, "nothing is read from a blocked app's elements")
        XCTAssertTrue(backend.calls.get().isEmpty)
    }

    func testAllowlistRequiresKnownFrontmostApp() async {
        let policy = EffectivePolicy(appAllowlist: ["com.apple.mail"])
        backend.front.set(nil)
        await assertFails(.key(KeyAction(keys: ["return"])), .appBlocked, policy: policy)
        backend.front.set(AppContext(bundleId: "com.apple.Notes", name: "Notes", pid: 5))
        await assertFails(.key(KeyAction(keys: ["return"])), .appBlocked, policy: policy)
    }

    // MARK: Type

    func testTypeFocusesThenTypesWithUnicodeEvents() async throws {
        let outcome = try await run(.type(TypeTextAction(target: .ref("e6"), text: "Toplantı özeti\nİyi günler")))
        XCTAssertEqual(outcome.resolvedBy, .ref)
        XCTAssertEqual(backend.calls.get(), [
            .focus("e6"),
            .type([.text("Toplantı özeti"), .key(36), .text("İyi günler")]),
        ])
    }

    func testTypeUsesAXValueWhenTheBackendAccepts() async throws {
        backend.setTextSucceeds.set(true)
        _ = try await run(.type(TypeTextAction(target: .ref("e6"), text: "Merhaba", clearFirst: true)))
        XCTAssertEqual(backend.calls.get(), [.setText("e6", "Merhaba", true)])
    }

    func testTypeClearFirstAndClickToFocusFallback() async throws {
        backend.focusSucceeds.set(false)
        backend.focusedRef.set("e6")
        let before = clock.uptimeMs()
        _ = try await run(.type(TypeTextAction(target: .ref("e6"), text: "hi", clearFirst: true)))
        XCTAssertEqual(backend.calls.get(), [
            .click(ScreenPoint(x: 250, y: 210), .left, 1, []),
            .press(KeyStroke(keyCode: 0, modifiers: .command)),
            .press(KeyStroke(keyCode: 51)),
            .type([.text("hi")]),
        ])
        XCTAssertGreaterThan(clock.uptimeMs(), before, "focus is given time to move after the click")
    }

    func testTypeWithoutTargetGoesToTheFocusedElement() async throws {
        backend.focusedRef.set("e6")
        let outcome = try await run(.type(TypeTextAction(text: "abc")))
        XCTAssertEqual(outcome.resolvedBy, ResolvedBy.none)
        XCTAssertEqual(backend.calls.get(), [.type([.text("abc")])])
    }

    func testNeverTypesIntoSecureFields() async {
        // By ref.
        await assertFails(.type(TypeTextAction(target: .ref("e7"), text: "secret")), .secureField)
        // Focus is already in a secure field.
        backend.focusedRef.set("e7")
        await assertFails(.type(TypeTextAction(text: "secret")), .secureField)
        await assertFails(.key(KeyAction(keys: ["a"])), .secureField)
        await assertFails(.key(KeyAction(keys: ["space"])), .secureField)
        // By point: the element under the point is secure.
        backend.hits.set(["120,310": AXLiveNode(node: passwordField, pid: 100, bundleId: "com.apple.mail")])
        await assertFails(.type(TypeTextAction(target: .point(ScreenPoint(x: 120, y: 310)), text: "secret")), .secureField)
        // A click on a non-secure spot that lands focus in a secure field is caught after focusing.
        await assertFails(.type(TypeTextAction(target: .point(ScreenPoint(x: 10, y: 10)), text: "secret")), .secureField)
        XCTAssertFalse(backend.calls.get().contains { if case .type = $0 { return true } else { return false } })
        XCTAssertFalse(backend.calls.get().contains { if case .press = $0 { return true } else { return false } })
        XCTAssertFalse(backend.calls.get().contains { if case .setText = $0 { return true } else { return false } })
    }

    func testShortcutsAndNavigationKeysAreAllowedInSecureFields() async throws {
        backend.focusedRef.set("e7")
        _ = try await run(.key(KeyAction(keys: ["cmd", "a"])))
        _ = try await run(.key(KeyAction(keys: ["tab"])))
        XCTAssertEqual(backend.calls.get(), [
            .press(KeyStroke(keyCode: 0, modifiers: .command)),
            .press(KeyStroke(keyCode: 48)),
        ])
    }

    func testTextLengthLimit() async {
        await assertFails(.type(TypeTextAction(text: String(repeating: "x", count: ActionLimits.maxTypeTextChars + 1))), .invalidAction)
    }

    // MARK: Key, scroll, drag

    func testKeyRepeatAndLayout() async throws {
        _ = try await run(.key(KeyAction(keys: ["down"], repeat: 3)))
        XCTAssertEqual(backend.calls.get(), Array(repeating: .press(KeyStroke(keyCode: 125)), count: 3))
        backend.calls.set([])
        _ = try await run(.key(KeyAction(keys: ["down"], repeat: 100_000)))
        XCTAssertEqual(backend.calls.get().count, 100)
        backend.calls.set([])
        backend.layout.set(KeyboardLayoutMap(entries: ["i": .init(keyCode: 39, shift: false)]))
        _ = try await run(.key(KeyAction(keys: ["cmd", "i"])))
        XCTAssertEqual(backend.calls.get(), [.press(KeyStroke(keyCode: 39, modifiers: .command))])
        await assertFails(.key(KeyAction(keys: [])), .invalidAction)
    }

    func testScrollTargets() async throws {
        _ = try await run(.scroll(ScrollAction(target: .ref("e6"), dy: 100)))
        backend.focusedRef.set("e5")
        _ = try await run(.scroll(ScrollAction(dx: 20)))
        backend.focusedRef.set(nil)
        _ = try await run(.scroll(ScrollAction(dy: -50)))
        let noop = try await run(.scroll(ScrollAction()))
        XCTAssertEqual(noop.resolvedBy, ResolvedBy.none)
        XCTAssertEqual(backend.calls.get(), [
            .scroll(ScreenPoint(x: 250, y: 210), [ScrollStep(wheelVertical: -100, wheelHorizontal: 0)]),
            .scroll(ScreenPoint(x: 140, y: 110), [ScrollStep(wheelVertical: 0, wheelHorizontal: -20)]),
            .scroll(ScreenPoint(x: 700, y: 450), [ScrollStep(wheelVertical: 50, wheelHorizontal: 0)]),
        ])
    }

    func testDragResolvesBothEnds() async throws {
        let outcome = try await run(.drag(DragAction(from: .ref("e5"), to: .point(ScreenPoint(x: 400, y: 400)), durationMs: 100)))
        XCTAssertEqual(outcome.resolvedBy, .ref)
        XCTAssertEqual(backend.calls.get(), [.drag(ScreenPoint(x: 140, y: 110), ScreenPoint(x: 400, y: 400), 10)])
        await assertFails(.drag(DragAction(from: .ref("e5"), to: .ref("e404"))), .targetNotFound)
    }

    // MARK: Menu, launch, script

    func testMenuSelection() async throws {
        _ = try await run(.menu(MenuAction(path: ["File", "Export…"])))
        backend.running.set(["com.apple.Safari": AppContext(bundleId: "com.apple.Safari", name: "Safari", pid: 42)])
        _ = try await run(.menu(MenuAction(path: ["View"], bundleId: "com.apple.Safari")))
        XCTAssertEqual(backend.calls.get(), [.menu(["File", "Export…"], 100), .menu(["View"], 42)])

        await assertFails(.menu(MenuAction(path: ["View"], bundleId: "com.not.running")), .appNotFound)
        await assertFails(.menu(MenuAction(path: [])), .invalidAction)
        backend.menuError.set(ActionError(code: .menuNotFound, message: "nope"))
        await assertFails(.menu(MenuAction(path: ["Nope"])), .menuNotFound)
    }

    func testLaunchAppliesPolicyToTheResolvedApp() async throws {
        backend.apps.set(["com.apple.Safari": safari, "Safari": safari])
        _ = try await run(.launch(LaunchAction(bundleId: "com.apple.Safari")))
        _ = try await run(.launch(LaunchAction(appName: "Safari")))
        XCTAssertEqual(backend.calls.get(), [.launch("com.apple.Safari"), .launch("com.apple.Safari")])

        backend.calls.set([])
        let blocked = EffectivePolicy(appBlocklist: ["com.apple.safari"])
        await assertFails(.launch(LaunchAction(appName: "Safari")), .appBlocked, policy: blocked)
        await assertFails(.launch(LaunchAction(bundleId: "com.apple.Safari")), .appBlocked, policy: blocked)
        await assertFails(.launch(LaunchAction(appName: "Safari")), .appBlocked, policy: EffectivePolicy(appAllowlist: ["com.apple.mail"]))
        await assertFails(.launch(LaunchAction(appName: "Missing")), .appNotFound)
        await assertFails(.launch(LaunchAction()), .invalidAction)
        XCTAssertTrue(backend.calls.get().isEmpty)
    }

    func testScriptsRespectPolicy() async throws {
        let noScripts = EffectivePolicy(allowScripts: false)
        await assertFails(.script(ScriptAction(language: .applescript, source: "beep")), .policyDenied, policy: noScripts)
        await assertFails(.script(ScriptAction(language: .url, source: "https://example.com")), .policyDenied, policy: noScripts)

        backend.apps.set(["Mail": ResolvedApplication(bundleId: "com.apple.mail", name: "Mail", url: URL(fileURLWithPath: "/System/Applications/Mail.app")),
                          "1Password": ResolvedApplication(bundleId: vaultApp.bundleId, name: "1Password", url: URL(fileURLWithPath: "/Applications/1Password.app"))])
        let source = "tell application \"Mail\" to activate"
        _ = try await run(.script(ScriptAction(language: .applescript, source: source)))
        _ = try await run(.script(ScriptAction(language: .jxa, source: "Application('Mail').activate()")))
        _ = try await run(.script(ScriptAction(language: .shortcut, source: "Daily Report", input: "bugün")))
        XCTAssertEqual(backend.calls.get(), [
            .script(.appleScript(source: source)),
            .script(.javaScript(source: "Application('Mail').activate()")),
            .script(.shortcut(name: "Daily Report", input: "bugün")),
        ])

        backend.calls.set([])
        let blocklist = EffectivePolicy(appBlocklist: [vaultApp.bundleId])
        await assertFails(.script(ScriptAction(language: .applescript, source: "tell application \"1Password\" to activate")), .appBlocked, policy: blocklist)
        await assertFails(.script(ScriptAction(language: .applescript, source: "tell application id \"\(vaultApp.bundleId)\" to quit")), .appBlocked, policy: blocklist)
        await assertFails(.script(ScriptAction(language: .jxa, source: "Application('1Password').quit()")), .appBlocked, policy: blocklist)
        // With an allowlist an app that cannot be identified is refused.
        await assertFails(.script(ScriptAction(language: .applescript, source: "tell application \"Mystery\" to quit")), .appBlocked, policy: EffectivePolicy(appAllowlist: ["com.apple.mail"]))
        await assertFails(.script(ScriptAction(language: .applescript, source: "do shell script \"whoami\"")), .policyDenied)
        await assertFails(.script(ScriptAction(language: .shortcut, source: "-x")), .invalidAction)
        XCTAssertTrue(backend.calls.get().isEmpty)
    }

    func testURLScripts() async throws {
        await assertFails(.script(ScriptAction(language: .url, source: "https://example.com")), .appNotFound)
        backend.urlHandler.set(safari)
        _ = try await run(.script(ScriptAction(language: .url, source: "https://example.com/a")))
        XCTAssertEqual(backend.calls.get(), [.script(.openURL(URL(string: "https://example.com/a")!))])
        await assertFails(.script(ScriptAction(language: .url, source: "file:///etc/hosts")), .policyDenied)
        await assertFails(.script(ScriptAction(language: .url, source: "https://example.com")), .appBlocked, policy: EffectivePolicy(appBlocklist: ["com.apple.Safari"]))
    }

    // MARK: Halt, cancellation, routing

    func testHaltStopsBeforeDispatchAndResumeRestores() async throws {
        await executor.halt()
        XCTAssertTrue(haltFlag.isHalted)
        await assertFails(.click(ClickAction(target: .ref("e5"))), .userTakeover)
        XCTAssertTrue(backend.calls.get().isEmpty)
        await executor.resume()
        _ = try await run(.click(ClickAction(target: .ref("e5"))))
        XCTAssertEqual(backend.calls.get().count, 1)
    }

    func testTakeoverInTheMiddleOfAnActionStopsFurtherInput() async {
        backend.focusedRef.set("e6")
        let flag = haltFlag!
        let presses = Locked(0)
        backend.beforeInput.set {
            // Physical input arrives after the second key press.
            if presses.update({ value -> Int in value += 1; return value }) == 3 { flag.halt() }
        }
        await assertFails(.key(KeyAction(keys: ["down"], repeat: 10)), .userTakeover)
        XCTAssertEqual(backend.calls.get().count, 2)
    }

    func testCancellationAndPermission() async {
        let executor = self.executor!
        let context = self.context()
        let task = Task { () -> Bool in
            withUnsafeCurrentTask { $0?.cancel() }
            do {
                _ = try await executor.execute(.click(ClickAction(target: .ref("e5"))), context: context)
                return false
            } catch {
                return error is CancellationError
            }
        }
        let cancelled = await task.value
        XCTAssertTrue(cancelled)

        backend.trusted.set(false)
        await assertFails(.click(ClickAction(target: .ref("e5"))), .permissionDenied)
        XCTAssertTrue(backend.calls.get().isEmpty)
    }

    func testPassiveAndBrowserActionsAreRouted() async throws {
        await assertFails(.wait(WaitAction(ms: 10)), .invalidAction)
        await assertFails(.settle(SettleAction()), .invalidAction)
        await assertFails(.browserClick(BrowserClickAction(ref: "d1")), .extensionUnavailable)

        final class Bridge: ActionExecutor, @unchecked Sendable {
            let seen = Locked<[String]>([])
            let halts = Locked(0)
            func execute(_ action: Action, context: ActionContext) async throws -> ActionOutcome {
                seen.update { $0.append(action.typeName) }
                return ActionOutcome(resolvedBy: .dom)
            }
            func halt() async { halts.update { $0 += 1 } }
            func resume() async {}
        }
        let bridge = Bridge()
        let routed = AXActionExecutor(backend: backend, clock: clock, haltFlag: haltFlag, browser: bridge)
        backend.trusted.set(false) // browser actions do not need the Accessibility permission
        let outcome = try await routed.execute(.browserFill(BrowserFillAction(ref: "d2", value: "x")), context: context())
        XCTAssertEqual(outcome.resolvedBy, .dom)
        XCTAssertEqual(bridge.seen.get(), ["browser.fill"])
        await routed.halt()
        XCTAssertEqual(bridge.halts.get(), 1)
    }
}
