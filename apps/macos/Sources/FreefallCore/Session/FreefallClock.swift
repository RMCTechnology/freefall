import Foundation

/// Time source used by the session runtime, injectable for tests.
///
/// `now()` is wall-clock epoch milliseconds (for `ts`/`at` fields); `uptimeMs()`
/// is a monotonic clock for latency measurements; `sleep` suspends the caller
/// and throws `CancellationError` when the task is cancelled.
public protocol FreefallClock: Sendable {
    /// Wall clock, Unix epoch milliseconds.
    func now() -> Timestamp
    /// Monotonic milliseconds since an arbitrary origin.
    func uptimeMs() -> Double
    /// Suspend for `milliseconds` (scaled by test clocks).
    func sleep(milliseconds: Int) async throws
}

/// The real clock. `timeScale` < 1 makes time run faster (tests); production uses 1.
///
/// With a scale, `sleep` and `uptimeMs` are scaled consistently (a 3 s
/// countdown at `0.01` takes 30 ms of real time and advances `uptimeMs` by
/// 3000), while `now()` stays the real wall clock.
public struct SystemClock: FreefallClock {
    /// Factor applied to every sleep; `0.01` turns a 3 s countdown into 30 ms.
    public let timeScale: Double

    public init(timeScale: Double = 1) {
        self.timeScale = max(0.0001, timeScale)
    }

    public func now() -> Timestamp {
        Timestamp((Date().timeIntervalSince1970 * 1000).rounded())
    }

    public func uptimeMs() -> Double {
        Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000 / timeScale
    }

    public func sleep(milliseconds: Int) async throws {
        guard milliseconds > 0 else {
            try Task.checkCancellation()
            return
        }
        let nanos = Double(milliseconds) * 1_000_000 * timeScale
        try await Task.sleep(nanoseconds: UInt64(max(0, nanos)))
    }
}
