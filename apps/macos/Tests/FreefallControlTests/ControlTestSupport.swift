import Foundation
import XCTest
@testable import FreefallControl
import FreefallAX
import FreefallCore

/// Manually advanced clock. `uptimeMs` and `now` move together.
final class ManualClock: FreefallClock, @unchecked Sendable {
    private let lock = NSLock()
    private var uptime: Double
    private var wall: Timestamp

    init(uptimeMs: Double = 10_000, now: Timestamp = 1_700_000_000_000) {
        uptime = uptimeMs
        wall = now
    }

    func now() -> Timestamp { lock.withLock { wall } }
    func uptimeMs() -> Double { lock.withLock { uptime } }

    func sleep(milliseconds: Int) async throws {
        try Task.checkCancellation()
        await Task.yield()
    }

    func advance(_ ms: Double) {
        lock.withLock {
            uptime += ms
            wall += Timestamp(ms.rounded())
        }
    }
}

/// Records halts/releases.
final class FakeHaltSwitch: AgentInputHaltSwitch, @unchecked Sendable {
    private let lock = NSLock()
    private var halted = false
    private var haltCalls = 0
    private var releaseCalls = 0
    /// Advances the clock on halt (simulated halt cost).
    var onHalt: (() -> Void)?

    func haltAgentInput() {
        onHalt?()
        lock.withLock {
            halted = true
            haltCalls += 1
        }
    }

    func releaseAgentInput() {
        lock.withLock {
            halted = false
            releaseCalls += 1
        }
    }

    var isHalted: Bool { lock.withLock { halted } }
    var halts: Int { lock.withLock { haltCalls } }
    var releases: Int { lock.withLock { releaseCalls } }
}

/// Records delivered input events.
actor RecordingSink: InputEventSink {
    private(set) var events: [InputEvent] = []
    private var delayMs: UInt64 = 0

    func setDelay(ms: UInt64) { delayMs = ms }

    func handleInput(_ event: InputEvent) async {
        if delayMs > 0 { try? await Task.sleep(nanoseconds: delayMs * 1_000_000) }
        events.append(event)
    }
}

/// Polls `condition` until true or `timeout` seconds pass.
func eventually(
    timeout: TimeInterval = 2,
    file: StaticString = #filePath,
    line: UInt = #line,
    _ condition: @escaping @Sendable () async -> Bool
) async {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if await condition() { return }
        try? await Task.sleep(nanoseconds: 2_000_000)
    }
    XCTFail("condition not met within \(timeout) s", file: file, line: line)
}

extension InputSample {
    static func move(_ dx: Double, _ dy: Double = 0, at t: Double, synthetic: Bool = false, location: ScreenPoint? = nil) -> InputSample {
        InputSample(kind: .mouseMove(dx: dx, dy: dy), location: location, uptimeMs: t, isSynthetic: synthetic)
    }

    static func click(at t: Double, location: ScreenPoint? = nil, synthetic: Bool = false) -> InputSample {
        InputSample(kind: .mouseDown(.left), location: location, uptimeMs: t, isSynthetic: synthetic)
    }

    static func key(_ code: UInt16, _ modifiers: KeyModifiers = [], at t: Double, repeat isRepeat: Bool = false, synthetic: Bool = false) -> InputSample {
        InputSample(kind: .keyDown(keyCode: code, modifiers: modifiers, isRepeat: isRepeat), uptimeMs: t, isSynthetic: synthetic)
    }

    static func escape(at t: Double, repeat isRepeat: Bool = false) -> InputSample {
        key(KeyCodeTable.escape, at: t, repeat: isRepeat)
    }

    static func scroll(_ dy: Double, at t: Double, momentum: Bool = false) -> InputSample {
        InputSample(kind: .scroll(dx: 0, dy: dy, isMomentum: momentum), uptimeMs: t)
    }
}
