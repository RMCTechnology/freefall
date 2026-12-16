import Foundation
import FreefallCore
@testable import FreefallCapture

/// Minimal thread-safe box for test state.
final class Box<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value { lock.withLock { stored } }
    func update<R>(_ body: (inout Value) -> R) -> R { lock.withLock { body(&stored) } }
    func set(_ value: Value) { lock.withLock { stored = value } }
}

/// A clock whose time only moves when the test advances it.
final class ManualClock: FreefallClock, @unchecked Sendable {
    private struct Sleeper {
        let deadline: Double
        let continuation: CheckedContinuation<Void, Error>
    }

    private let lock = NSLock()
    private var uptime: Double
    private var sleepers: [Sleeper] = []
    let epochOrigin: Timestamp = 1_800_000_000_000

    init(startMs: Double = 10_000) { uptime = startMs }

    func now() -> Timestamp { epochOrigin + Timestamp(lock.withLock { uptime }) }
    func uptimeMs() -> Double { lock.withLock { uptime } }

    func sleep(milliseconds: Int) async throws {
        try Task.checkCancellation()
        if milliseconds <= 0 { return }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            lock.withLock {
                sleepers.append(Sleeper(deadline: uptime + Double(milliseconds), continuation: continuation))
            }
        }
    }

    /// Number of suspended sleepers.
    var pendingSleepers: Int { lock.withLock { sleepers.count } }

    /// Move time forward and wake every sleeper whose deadline passed.
    func advance(by ms: Double) {
        let due: [Sleeper] = lock.withLock {
            uptime += ms
            let now = uptime
            let ready = sleepers.filter { $0.deadline <= now }
            sleepers.removeAll { $0.deadline <= now }
            return ready
        }
        for sleeper in due { sleeper.continuation.resume() }
    }
}

/// Records what the engine encodes; output size is `bytesPerQuality * quality`
/// (or a custom function).
final class FakeEncoder: JPEGEncoding, @unchecked Sendable {
    let calls = Box<[(buffer: PixelBufferBGRA, quality: Double)]>([])
    let size: @Sendable (Double) -> Int
    let failure = Box<Bool>(false)

    init(size: @escaping @Sendable (Double) -> Int = { q in Int(10_000 * q) }) {
        self.size = size
    }

    convenience init(bytesPerQuality: Double) {
        self.init(size: { q in Int(bytesPerQuality * q) })
    }

    func encodeJPEG(_ buffer: PixelBufferBGRA, quality: Double) throws -> Data {
        calls.update { $0.append((buffer, quality)) }
        if failure.value { throw ScreenCaptureError.encodingFailed }
        return Data(repeating: 0xFF, count: max(0, size(quality)))
    }
}

/// Collects published frames.
final class RecordingSink: FrameSink, @unchecked Sendable {
    let frames = Box<[(meta: FrameMeta, jpeg: Data)]>([])
    func publishFrame(_ meta: FrameMeta, jpeg: Data) async {
        frames.update { $0.append((meta, jpeg)) }
    }
    var count: Int { frames.value.count }
}

/// Poll `condition` (real time) until it holds or the timeout elapses.
func eventually(timeoutMs: Int = 2000, _ condition: @escaping () async -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
    while Date() < deadline {
        if await condition() { return true }
        try? await Task.sleep(nanoseconds: 2_000_000)
    }
    return await condition()
}

func makeStreamConfiguration(
    fps: Int = 10,
    masked: [BundleId] = [],
    maxVideoKbps: Int = Limits.maxVideoKbps,
    maxFrameBytes: Int = BinaryFraming.maxFrameBytes
) -> FrameStreamConfiguration {
    FrameStreamConfiguration(
        requestId: "req-1",
        fps: fps,
        reason: .canvasApp,
        maskedBundleIds: masked,
        maxVideoKbps: maxVideoKbps,
        maxFrameBytes: maxFrameBytes
    )
}
