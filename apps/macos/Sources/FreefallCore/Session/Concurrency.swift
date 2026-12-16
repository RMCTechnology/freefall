import Foundation

/// A single-assignment, thread-safe promise.
///
/// The first `resolve` wins; later calls are ignored. Awaiting `value` from a
/// cancelled task resolves the promise with `CancellationError`.
public final class OneShot<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var result: Result<Value, Error>?
    private var waiters: [CheckedContinuation<Value, Error>] = []

    public init() {}

    /// True once resolved.
    public var isResolved: Bool { lock.withLock { result != nil } }

    /// Resolve with `result`; returns `false` if already resolved.
    @discardableResult
    public func resolve(_ result: Result<Value, Error>) -> Bool {
        let pending = lock.withLock { () -> [CheckedContinuation<Value, Error>]? in
            if self.result != nil { return nil }
            self.result = result
            defer { waiters = [] }
            return waiters
        }
        guard let pending else { return false }
        for waiter in pending { waiter.resume(with: result) }
        return true
    }

    /// Resolve successfully.
    @discardableResult
    public func succeed(_ value: Value) -> Bool { resolve(.success(value)) }

    /// Resolve with an error.
    @discardableResult
    public func fail(_ error: Error) -> Bool { resolve(.failure(error)) }

    /// Wait for the value.
    public var value: Value {
        get async throws {
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Value, Error>) in
                    let ready = lock.withLock { () -> Result<Value, Error>? in
                        if let result { return result }
                        waiters.append(continuation)
                        return nil
                    }
                    if let ready { continuation.resume(with: ready) }
                }
            } onCancel: {
                self.fail(CancellationError())
            }
        }
    }
}

/// Run `operation`, failing with `TransportError.timedOut` after `milliseconds`
/// on `clock`. The operation is cancelled on timeout.
public func withTimeout<T: Sendable>(
    milliseconds: Int,
    clock: any FreefallClock,
    _ operation: @escaping @Sendable () async throws -> T
) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await operation() }
        group.addTask {
            try await clock.sleep(milliseconds: milliseconds)
            throw TransportError.timedOut
        }
        defer { group.cancelAll() }
        guard let first = try await group.next() else { throw CancellationError() }
        return first
    }
}

/// Short random identifier for client-allocated ids (utterances, requests).
public func makeClientId(prefix: String) -> String {
    let raw = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    return "\(prefix)_\(raw.prefix(12))"
}
