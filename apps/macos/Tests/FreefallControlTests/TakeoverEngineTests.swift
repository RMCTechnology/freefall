import Foundation
import XCTest
@testable import FreefallControl
import FreefallAX
import FreefallCore

final class TakeoverEngineTests: XCTestCase {
    private func makeEngine(
        clock: ManualClock = ManualClock(),
        halt: FakeHaltSwitch = FakeHaltSwitch(),
        configuration: TakeoverConfiguration = TakeoverConfiguration(reportCooldownMs: 0),
        keepHalt: Bool = true
    ) -> TakeoverEngine {
        let engine = TakeoverEngine(configuration: configuration, haltSwitch: halt, clock: clock)
        engine.setHaltVerifier { _ in keepHalt }
        return engine
    }

    func testPhysicalInputWhileActingHaltsSynchronouslyAndReportsLatency() async {
        let clock = ManualClock()
        let halt = FakeHaltSwitch()
        halt.onHalt = { clock.advance(0.4) }
        let engine = makeEngine(clock: clock, halt: halt)
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.acting)

        // The event happened 3 ms before the tap saw it.
        let decision = engine.process(.click(at: clock.uptimeMs() - 3))
        XCTAssertEqual(decision, .takeover(.mouse, haltNow: true))
        // Halted before `process` returned: no await in between.
        XCTAssertTrue(halt.isHalted)

        await eventually { await sink.events.count == 1 }
        guard case let .physicalInput(source, at, latency)? = await sink.events.first else {
            return XCTFail("expected physicalInput")
        }
        XCTAssertEqual(source, .mouse)
        XCTAssertEqual(Double(at), Double(clock.now() - 3), accuracy: 1)
        XCTAssertEqual(latency ?? -1, 3.4, accuracy: 0.001)

        let report = engine.latencyReport()
        XCTAssertEqual(report.halt.count, 1)
        XCTAssertEqual(report.halt.lastMs ?? -1, 3.4, accuracy: 0.001)
        XCTAssertTrue(report.halt.isWithinBudget)
        await eventually { engine.latencyReport().handled.count == 1 }
        XCTAssertEqual(engine.latencyReport().signal.count, 1)
    }

    func testObservingReportsWithoutHalting() async {
        let halt = FakeHaltSwitch()
        let engine = makeEngine(halt: halt)
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.observing)
        engine.process(.key(0, at: 10_000))
        await eventually { await sink.events.count == 1 }
        XCTAssertEqual(halt.halts, 0)
        guard case let .physicalInput(source, _, latency)? = await sink.events.first else { return XCTFail() }
        XCTAssertEqual(source, .keyboard)
        XCTAssertNil(latency)
    }

    func testSyntheticInputNeverHaltsOrReports() async throws {
        let halt = FakeHaltSwitch()
        let engine = makeEngine(halt: halt)
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.acting)
        engine.process(.move(80, at: 10_000, synthetic: true))
        engine.process(.click(at: 10_001, synthetic: true))
        engine.process(.key(4, at: 10_002, synthetic: true))
        try await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertEqual(halt.halts, 0)
        let events = await sink.events
        XCTAssertTrue(events.isEmpty)
    }

    func testEventsAreDeliveredInOrder() async {
        let engine = makeEngine()
        let sink = RecordingSink()
        await sink.setDelay(ms: 2)
        engine.attach(sink: sink)
        engine.setSensitivity(.observing)
        engine.process(.click(at: 1))
        engine.process(.escape(at: 2))
        engine.process(.key(0, at: 3))
        await eventually { await sink.events.count == 3 }
        let events = await sink.events
        guard case .physicalInput(.mouse, _, _) = events[0],
              case .escapeKey = events[1],
              case .physicalInput(.keyboard, _, _) = events[2] else {
            return XCTFail("unexpected order: \(events)")
        }
    }

    func testHaltIsReleasedWhenControllerDidNotPause() async {
        let halt = FakeHaltSwitch()
        let engine = makeEngine(halt: halt, configuration: TakeoverConfiguration(reportCooldownMs: 10_000), keepHalt: false)
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.acting)
        engine.process(.click(at: 10_000))
        XCTAssertTrue(halt.isHalted)
        await eventually { halt.releases == 1 }
        XCTAssertFalse(halt.isHalted)
        XCTAssertFalse(engine.isHaltActive)
        XCTAssertEqual(engine.latencyReport().releasedHaltCount, 1)
        // The release cleared the cooldown, so the next input halts again at once.
        XCTAssertEqual(engine.process(.click(at: 10_001)), .takeover(.mouse, haltNow: true))
        XCTAssertTrue(halt.isHalted)
    }

    func testHaltStaysWhenControllerPaused() async throws {
        let halt = FakeHaltSwitch()
        let engine = makeEngine(halt: halt, keepHalt: true)
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.acting)
        engine.process(.key(0, at: 10_000))
        await eventually { await sink.events.count == 1 }
        try await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertTrue(halt.isHalted)
        XCTAssertEqual(halt.releases, 0)
        XCTAssertTrue(engine.isHaltActive)
    }

    func testOlderVerificationDoesNotReleaseANewerHalt() async {
        let halt = FakeHaltSwitch()
        let engine = TakeoverEngine(configuration: TakeoverConfiguration(reportCooldownMs: 0), haltSwitch: halt, clock: ManualClock())
        let gate = AsyncGate()
        let verifications = Counter()
        // First verification waits until a second halt happened, then says "release".
        engine.setHaltVerifier { _ in
            let n = verifications.increment()
            if n == 1 { await gate.wait() }
            return n != 1 ? true : false
        }
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.acting)
        engine.process(.click(at: 1))
        await eventually { verifications.value == 1 }
        engine.process(.click(at: 2)) // newer halt (generation 2)
        await gate.open()
        await eventually { verifications.value == 2 }
        try? await Task.sleep(nanoseconds: 10_000_000)
        XCTAssertTrue(halt.isHalted, "the stale verification must not release the newer halt")
        XCTAssertEqual(halt.releases, 0)
    }

    func testDoubleEscapeHandlerFires() async {
        let clock = ManualClock()
        let engine = makeEngine(clock: clock)
        let fired = Counter()
        engine.setDoubleEscapeHandler { _ in fired.increment() }
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.process(.escape(at: 100))
        XCTAssertEqual(fired.value, 0)
        engine.process(.escape(at: 450))
        XCTAssertEqual(fired.value, 1)
        // Both presses still reach the controller (Esc denies a confirmation).
        await eventually { await sink.events.count == 2 }
    }

    func testExclusionZonesSuppressClicksOnOwnUI() async throws {
        let engine = makeEngine()
        engine.exclusionZones.set(ScreenRect(x: 100, y: 0, w: 200, h: 50), id: "pill")
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.confirming)
        XCTAssertEqual(engine.process(.click(at: 1, location: ScreenPoint(x: 150, y: 20))), .ignore)
        XCTAssertEqual(engine.process(.click(at: 2, location: ScreenPoint(x: 500, y: 20))), .takeover(.mouse, haltNow: false))
        engine.exclusionZones.remove(id: "pill")
        XCTAssertEqual(engine.process(.click(at: 3, location: ScreenPoint(x: 150, y: 20))), .takeover(.mouse, haltNow: false))
        XCTAssertTrue(engine.exclusionZones.snapshot.isEmpty)
    }

    func testDetachedEngineStillHaltsButDeliversNothing() async throws {
        let halt = FakeHaltSwitch()
        let engine = makeEngine(halt: halt)
        let sink = RecordingSink()
        engine.attach(sink: sink)
        XCTAssertTrue(engine.isAttached)
        engine.detach()
        XCTAssertFalse(engine.isAttached)
        engine.setSensitivity(.acting)
        engine.process(.click(at: 1))
        XCTAssertTrue(halt.isHalted)
        try await Task.sleep(nanoseconds: 20_000_000)
        let events = await sink.events
        XCTAssertTrue(events.isEmpty)
    }

    func testWithoutHaltSwitchNothingIsHalted() async {
        let engine = TakeoverEngine(haltSwitch: nil, clock: ManualClock())
        engine.setHaltVerifier { _ in false }
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.acting)
        engine.process(.click(at: 1))
        await eventually { await sink.events.count == 1 }
        guard case let .physicalInput(_, _, latency)? = await sink.events.first else { return XCTFail() }
        XCTAssertNil(latency)
        XCTAssertEqual(engine.latencyReport().halt.count, 0)
    }

    func testRealHaltFlagIsDrivenByEngine() async {
        let flag = HaltFlag()
        let engine = TakeoverEngine(configuration: TakeoverConfiguration(reportCooldownMs: 0), haltSwitch: flag, clock: SystemClock())
        engine.setHaltVerifier { _ in false }
        let sink = RecordingSink()
        engine.attach(sink: sink)
        engine.setSensitivity(.acting)
        let before = flag.haltCount
        engine.process(.click(at: SystemClock().uptimeMs()))
        XCTAssertEqual(flag.haltCount, before + 1)
        await eventually { !flag.isHalted }
        let summary = engine.latencyReport().halt
        XCTAssertLessThan(summary.maxMs ?? .infinity, ControlDefaults.haltBudgetMs)
    }

    func testDefaultVerifierKeepsHaltForUnknownSinks() async {
        let keep = await TakeoverEngine.defaultHaltVerifier(RecordingSink())
        XCTAssertTrue(keep)
    }

    func testTapReenableCounted() {
        let engine = makeEngine()
        engine.noteTapReenabled()
        engine.noteTapReenabled()
        XCTAssertEqual(engine.latencyReport().tapReenableCount, 2)
    }
}

final class TakeoverMonitorTests: XCTestCase {
    /// Source that lets the test inject samples.
    final class FakeSource: InputEventSource, @unchecked Sendable {
        private let lock = NSLock()
        private var handler: (@Sendable (InputSample) -> Void)?
        private var reenabled: (@Sendable () -> Void)?
        var failure: Error?
        private(set) var starts = 0
        private(set) var stops = 0

        func start(onSample: @escaping @Sendable (InputSample) -> Void, onTapReenabled: @escaping @Sendable () -> Void) throws {
            if let failure { throw failure }
            lock.withLock {
                handler = onSample
                reenabled = onTapReenabled
                starts += 1
            }
        }

        func stop() {
            lock.withLock {
                handler = nil
                stops += 1
            }
        }

        func emit(_ sample: InputSample) {
            let handler = lock.withLock { self.handler }
            handler?(sample)
        }

        func simulateTapReenable() {
            let callback = lock.withLock { reenabled }
            callback?()
        }
    }

    func testStartForwardsSamplesAndStopDetaches() async throws {
        let source = FakeSource()
        let halt = FakeHaltSwitch()
        let monitor = TakeoverMonitor(source: source, haltSwitch: halt, configuration: TakeoverConfiguration(reportCooldownMs: 0), clock: ManualClock())
        monitor.setHaltVerifier { _ in true }
        let sink = RecordingSink()
        try await monitor.start(sink: sink)
        XCTAssertTrue(monitor.isRunning)
        monitor.setSensitivity(.acting)
        source.emit(.click(at: 10_000))
        XCTAssertTrue(halt.isHalted)
        await eventually { await sink.events.count == 1 }
        source.simulateTapReenable()
        XCTAssertEqual(monitor.latencyReport().tapReenableCount, 1)

        await monitor.stop()
        XCTAssertFalse(monitor.isRunning)
        XCTAssertEqual(source.stops, 1)
        XCTAssertFalse(monitor.engine.isAttached)
    }

    func testStartFailurePropagatesAndLeavesMonitorStopped() async {
        let source = FakeSource()
        source.failure = InputMonitorError.permissionDenied
        let monitor = TakeoverMonitor(source: source, haltSwitch: nil)
        do {
            try await monitor.start(sink: RecordingSink())
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? InputMonitorError, .permissionDenied)
        }
        XCTAssertFalse(monitor.isRunning)
        XCTAssertFalse(monitor.engine.isAttached)
    }

    func testRestartStopsPreviousSource() async throws {
        let source = FakeSource()
        let monitor = TakeoverMonitor(source: source, haltSwitch: nil)
        try await monitor.start(sink: RecordingSink())
        try await monitor.start(sink: RecordingSink())
        XCTAssertEqual(source.starts, 2)
        XCTAssertEqual(source.stops, 1)
    }

    func testIgnoredChordsAndDoubleEscapeViaMonitor() async throws {
        let source = FakeSource()
        let monitor = TakeoverMonitor(source: source, haltSwitch: FakeHaltSwitch(), clock: ManualClock())
        let doubles = Counter()
        monitor.setDoubleEscapeHandler { _ in doubles.increment() }
        monitor.setIgnoredChords([.defaultToggle])
        let sink = RecordingSink()
        try await monitor.start(sink: sink)
        monitor.setSensitivity(.acting)
        source.emit(.key(KeyCodeTable.space, .option, at: 1))
        source.emit(.escape(at: 2))
        source.emit(.escape(at: 100))
        XCTAssertEqual(doubles.value, 1)
        await eventually { await sink.events.count == 2 }
        let events = await sink.events
        XCTAssertTrue(events.allSatisfy { if case .escapeKey = $0 { return true } else { return false } })
    }

    func testSystemMonitorOnThisPlatform() async {
        let monitor = TakeoverMonitor.system(haltSwitch: HaltFlag())
        #if os(macOS)
        XCTAssertFalse(monitor.isRunning)
        #else
        do {
            try await monitor.start(sink: RecordingSink())
            XCTFail("expected unsupportedPlatform")
        } catch {
            XCTAssertEqual(error as? InputMonitorError, .unsupportedPlatform)
        }
        #endif
    }

    func testErrorDescriptionsAreContentFree() {
        XCTAssertFalse(InputMonitorError.permissionDenied.description.isEmpty)
        XCTAssertFalse(InputMonitorError.tapUnavailable.description.isEmpty)
    }
}

/// Thread-safe counter.
final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    @discardableResult
    func increment() -> Int {
        lock.withLock {
            count += 1
            return count
        }
    }

    var value: Int { lock.withLock { count } }
}

/// A gate tasks can wait on until it is opened.
actor AsyncGate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func open() {
        isOpen = true
        let pending = waiters
        waiters = []
        pending.forEach { $0.resume() }
    }
}
