import XCTest
@testable import FreefallControl
import FreefallCore

/// Driver whose start can be held open to simulate connecting.
actor FakeDriver: SessionLifecycleDriver {
    struct StartFailure: Error {}

    private(set) var starts: [ControlEntryPoint] = []
    private(set) var stops: [StopSource] = []
    private var holdStart = false
    private var failStart = false
    private var pendingStart: CheckedContinuation<Void, Error>?

    func configure(hold: Bool = false, fail: Bool = false) {
        holdStart = hold
        failStart = fail
    }

    func startSession(from entryPoint: ControlEntryPoint) async throws {
        starts.append(entryPoint)
        if failStart { throw StartFailure() }
        if holdStart {
            try await withCheckedThrowingContinuation { pendingStart = $0 }
        }
    }

    func stopSession(source: StopSource) async {
        stops.append(source)
        // Stopping while connecting cancels the start.
        pendingStart?.resume(throwing: CancellationError())
        pendingStart = nil
    }

    var isStartPending: Bool { pendingStart != nil }
}

/// Registrar recording registrations; can simulate a conflict.
actor FakeRegistrar: GlobalHotkeyRegistrar {
    private(set) var registered: [HotkeyRegistration] = []
    private(set) var unregistered: [HotkeyRegistration] = []
    private var handlers: [UInt32: @Sendable () -> Void] = [:]
    private var nextId: UInt32 = 1
    var conflict: HotkeyChord?

    func setConflict(_ chord: HotkeyChord?) { conflict = chord }

    func register(_ chord: HotkeyChord, handler: @escaping @Sendable () -> Void) async throws -> HotkeyRegistration {
        if chord == conflict { throw HotkeyRegistrationError.alreadyInUse(chord) }
        let registration = HotkeyRegistration(id: nextId, chord: chord)
        nextId += 1
        registered.append(registration)
        handlers[registration.id] = handler
        return registration
    }

    func unregister(_ registration: HotkeyRegistration) async {
        unregistered.append(registration)
        handlers.removeValue(forKey: registration.id)
    }

    /// Simulate a key press of the most recent registration.
    func press() {
        guard let last = registered.last, let handler = handlers[last.id] else { return }
        handler()
    }
}

final class SessionControlCenterTests: XCTestCase {
    func testToggleStartsThenStopsWithEntryPointSource() async {
        let driver = FakeDriver()
        let clock = ManualClock()
        let center = SessionControlCenter(driver: driver, clock: clock)
        let started = await center.toggle(from: .menuBar)
        XCTAssertEqual(started, .started)
        let phase = await center.phase
        XCTAssertEqual(phase, .active)
        clock.advance(1000)
        let stopped = await center.toggle(from: .hotkey)
        XCTAssertEqual(stopped, .stopped)
        let stops = await driver.stops
        XCTAssertEqual(stops, [.hotkey])
        let finalPhase = await center.phase
        XCTAssertEqual(finalPhase, .idle)
    }

    func testEntryPointsMapToStopSources() {
        XCTAssertEqual(ControlEntryPoint.hotkey.stopSource, .hotkey)
        XCTAssertEqual(ControlEntryPoint.menuBar.stopSource, .menu)
        XCTAssertEqual(ControlEntryPoint.dock.stopSource, .menu)
        XCTAssertEqual(ControlEntryPoint.stopButton.stopSource, .button)
        XCTAssertEqual(ControlEntryPoint.escapeTwice.stopSource, .escapeTwice)
        XCTAssertEqual(ControlEntryPoint.voice.stopSource, .voice)
    }

    func testRepeatsFromSameEntryPointAreDebounced() async {
        let driver = FakeDriver()
        let clock = ManualClock()
        let center = SessionControlCenter(driver: driver, clock: clock, debounceMs: 350)
        let first = await center.toggle(from: .hotkey)
        XCTAssertEqual(first, .started)
        clock.advance(100)
        let repeatPress = await center.toggle(from: .hotkey)
        XCTAssertEqual(repeatPress, .ignored(.debounced))
        // A different entry point is not debounced.
        let dock = await center.toggle(from: .dock)
        XCTAssertEqual(dock, .stopped)
        let starts = await driver.starts
        XCTAssertEqual(starts, [.hotkey])
    }

    func testToggleWhileConnectingCancelsTheStart() async {
        let driver = FakeDriver()
        await driver.configure(hold: true)
        let center = SessionControlCenter(driver: driver, clock: ManualClock())
        let startTask = Task { await center.toggle(from: .dock) }
        await eventually { await driver.isStartPending }
        let phase = await center.phase
        XCTAssertEqual(phase, .starting)
        let second = await center.start(from: .menuBar)
        XCTAssertEqual(second, .ignored(.alreadyStarting))

        let stop = await center.toggle(from: .hotkey)
        XCTAssertEqual(stop, .stopped)
        let startOutcome = await startTask.value
        XCTAssertEqual(startOutcome, .ignored(.cancelledByStop))
        let finalPhase = await center.phase
        XCTAssertEqual(finalPhase, .idle)
    }

    func testFailedStartReturnsToIdleWithContentFreeReason() async {
        let driver = FakeDriver()
        await driver.configure(fail: true)
        let center = SessionControlCenter(driver: driver, clock: ManualClock())
        let outcome = await center.start(from: .menuBar)
        guard case .failed(let reason) = outcome else { return XCTFail("expected failure") }
        XCTAssertTrue(reason.contains("StartFailure"))
        let phase = await center.phase
        XCTAssertEqual(phase, .idle)
    }

    func testStopWhenIdleAndDoubleStart() async {
        let center = SessionControlCenter(driver: FakeDriver(), clock: ManualClock())
        let idleStop = await center.stop(from: .escapeTwice)
        XCTAssertEqual(idleStop, .ignored(.notRunning))
        _ = await center.start(from: .menuBar)
        let again = await center.start(from: .dock)
        XCTAssertEqual(again, .ignored(.alreadyActive))
    }

    func testSessionDidEndReturnsToIdle() async {
        let center = SessionControlCenter(driver: FakeDriver(), clock: ManualClock())
        _ = await center.start(from: .menuBar)
        await center.sessionDidEnd()
        let phase = await center.phase
        XCTAssertEqual(phase, .idle)
    }

    func testPhaseEventsAreEmitted() async {
        let center = SessionControlCenter(driver: FakeDriver(), clock: ManualClock())
        _ = await center.start(from: .menuBar)
        _ = await center.stop(from: .stopButton)
        var iterator = center.events.makeAsyncIterator()
        var phases: [SessionControlPhase] = []
        for _ in 0..<4 {
            if case .phaseChanged(let phase)? = await iterator.next() { phases.append(phase) }
        }
        XCTAssertEqual(phases, [.starting, .active, .stopping, .idle])
    }

    func testHotkeyRegistrationTogglesSession() async throws {
        let driver = FakeDriver()
        let registrar = FakeRegistrar()
        let center = SessionControlCenter(driver: driver, hotkeys: registrar, clock: ManualClock())
        let chord = try await center.setToggleHotkey(string: "⌥Space")
        XCTAssertEqual(chord, .defaultToggle)
        let current = await center.toggleHotkey
        XCTAssertEqual(current, .defaultToggle)

        await registrar.press()
        await eventually { await center.phase == .active }
        let starts = await driver.starts
        XCTAssertEqual(starts, [.hotkey])
    }

    func testChangingHotkeyUnregistersThePreviousOne() async throws {
        let registrar = FakeRegistrar()
        let center = SessionControlCenter(driver: FakeDriver(), hotkeys: registrar, clock: ManualClock())
        try await center.setToggleHotkey(.defaultToggle)
        try await center.setToggleHotkey(.defaultToggle) // unchanged: no churn
        let newChord = try XCTUnwrap(HotkeyChord("ctrl+alt+f"))
        try await center.setToggleHotkey(newChord)
        let registered = await registrar.registered.map(\.chord)
        let unregistered = await registrar.unregistered.map(\.chord)
        XCTAssertEqual(registered, [.defaultToggle, newChord])
        XCTAssertEqual(unregistered, [.defaultToggle])
        try await center.setToggleHotkey(nil)
        let current = await center.toggleHotkey
        XCTAssertNil(current)
    }

    func testHotkeyConflictAndInvalidChords() async {
        let registrar = FakeRegistrar()
        await registrar.setConflict(.defaultToggle)
        let center = SessionControlCenter(driver: FakeDriver(), hotkeys: registrar, clock: ManualClock())
        do {
            try await center.setToggleHotkey(.defaultToggle)
            XCTFail("expected conflict")
        } catch {
            XCTAssertEqual(error as? HotkeyRegistrationError, .alreadyInUse(.defaultToggle))
        }
        do {
            _ = try await center.setToggleHotkey(string: "cmd+q")
            XCTFail("expected reserved")
        } catch {
            XCTAssertEqual(error as? HotkeyParseError, .reserved)
        }
        let withoutRegistrar = SessionControlCenter(driver: FakeDriver(), clock: ManualClock())
        do {
            try await withoutRegistrar.setToggleHotkey(.defaultToggle)
            XCTFail("expected unsupported")
        } catch {
            XCTAssertEqual(error as? HotkeyRegistrationError, .unsupportedPlatform)
        }
    }

    func testDescribeIsContentFree() {
        enum Sample: Error { case withText(String) }
        let text = SessionControlCenter.describe(Sample.withText("secret screen text"))
        XCTAssertFalse(text.contains("secret"))
        XCTAssertTrue(text.contains("withText"))
    }
}
