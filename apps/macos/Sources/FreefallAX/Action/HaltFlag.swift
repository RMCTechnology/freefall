import Foundation

/// Process-wide "stop injecting input" switch (NFR-04).
///
/// The takeover monitor sets it synchronously from its event-tap callback the
/// moment physical input is seen; the executor and its backend check it before
/// every injected event, so agent input stops within one event of a takeover.
public final class HaltFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var halted = false
    private var epoch: UInt64 = 0

    public init() {}

    /// Whether injection is currently refused.
    public var isHalted: Bool {
        lock.lock()
        defer { lock.unlock() }
        return halted
    }

    /// Number of times `halt()` took effect; lets a long action notice a
    /// halt/resume cycle that happened while it was suspended.
    public var haltCount: UInt64 {
        lock.lock()
        defer { lock.unlock() }
        return epoch
    }

    /// Refuse injection until `resume()`. Safe to call from any thread,
    /// including an event-tap callback. Idempotent.
    public func halt() {
        lock.lock()
        if !halted {
            halted = true
            epoch &+= 1
        }
        lock.unlock()
    }

    /// Allow injection again.
    public func resume() {
        lock.lock()
        halted = false
        lock.unlock()
    }
}
