import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

#if canImport(FoundationNetworking) || canImport(Darwin)

/// `TransportFactory` backed by `URLSessionWebSocketTask` (TLS 1.3 negotiated by the system).
///
/// Each connection gets its own ephemeral `URLSession` so cookies and caches are
/// never written to disk. A WebSocket ping is sent every `pingIntervalMs`; a
/// failed ping tears the connection down so the session layer can resume.
public struct URLSessionWebSocketTransport: TransportFactory {
    /// Interval between liveness pings (CONTRACTS section 1: every 10 s).
    public var pingIntervalMs: Int
    /// Largest inbound message accepted.
    public var maximumMessageSize: Int
    /// Upper bound on connecting (TCP + TLS + upgrade).
    public var connectTimeoutMs: Int

    public init(pingIntervalMs: Int = 10_000, maximumMessageSize: Int = 4 * 1024 * 1024, connectTimeoutMs: Int = 5_000) {
        self.pingIntervalMs = pingIntervalMs
        self.maximumMessageSize = maximumMessageSize
        self.connectTimeoutMs = connectTimeoutMs
    }

    public func connect(to endpoint: TransportEndpoint) async throws -> any TransportConnection {
        let connection = URLSessionWebSocketConnection(
            endpoint: endpoint,
            maximumMessageSize: maximumMessageSize,
            connectTimeoutMs: connectTimeoutMs
        )
        try await connection.open()
        connection.startPinging(intervalMs: pingIntervalMs)
        return connection
    }
}

/// One `URLSessionWebSocketTask`, adapted to `TransportConnection`.
///
/// Thread safety: mutable state is guarded by `lock`; URLSession callbacks
/// arrive on the session's delegate queue.
final class URLSessionWebSocketConnection: NSObject, TransportConnection, URLSessionWebSocketDelegate, @unchecked Sendable {
    let incoming: AsyncThrowingStream<TransportMessage, Error>

    private let continuation: AsyncThrowingStream<TransportMessage, Error>.Continuation
    private let lock = NSLock()
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var openContinuation: CheckedContinuation<Void, Error>?
    private var isOpen = false
    private var isClosed = false
    private var receiveTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?
    private let request: URLRequest
    private let maximumMessageSize: Int

    init(endpoint: TransportEndpoint, maximumMessageSize: Int, connectTimeoutMs: Int) {
        var request = URLRequest(url: endpoint.url)
        request.timeoutInterval = TimeInterval(connectTimeoutMs) / 1000
        for (name, value) in endpoint.headers {
            request.setValue(value, forHTTPHeaderField: name)
        }
        self.request = request
        self.maximumMessageSize = maximumMessageSize
        var continuation: AsyncThrowingStream<TransportMessage, Error>.Continuation!
        incoming = AsyncThrowingStream(bufferingPolicy: .unbounded) { continuation = $0 }
        self.continuation = continuation
        super.init()
    }

    /// Start the task and wait for the WebSocket upgrade to complete.
    func open() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = request.timeoutInterval
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = maximumMessageSize
        lock.withLock {
            self.session = session
            self.task = task
        }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                let alreadyClosed = lock.withLock { () -> Bool in
                    if isClosed { return true }
                    openContinuation = cont
                    return false
                }
                if alreadyClosed {
                    cont.resume(throwing: TransportError.closed)
                } else {
                    task.resume()
                }
            }
        } onCancel: {
            self.failOpen(CancellationError())
        }
        startReceiving(task)
    }

    func send(_ message: TransportMessage) async throws {
        guard let task = lock.withLock({ isClosed ? nil : self.task }) else { throw TransportError.closed }
        switch message {
        case .text(let text): try await task.send(.string(text))
        case .binary(let data): try await task.send(.data(data))
        }
    }

    func close(code: TransportCloseCode, reason: String?) async {
        let (task, session, pingTask, receiveTask) = lock.withLock {
            () -> (URLSessionWebSocketTask?, URLSession?, Task<Void, Never>?, Task<Void, Never>?) in
            if isClosed { return (nil, nil, nil, nil) }
            isClosed = true
            return (self.task, self.session, self.pingTask, self.receiveTask)
        }
        guard let task else { return }
        pingTask?.cancel()
        receiveTask?.cancel()
        let closeCode = URLSessionWebSocketTask.CloseCode(rawValue: code.rawValue) ?? .normalClosure
        task.cancel(with: closeCode, reason: reason.map { Data($0.utf8) })
        session?.finishTasksAndInvalidate()
        failOpen(TransportError.closed)
        continuation.finish()
    }

    /// Send a ping every `intervalMs`; tear down on failure.
    func startPinging(intervalMs: Int) {
        guard intervalMs > 0 else { return }
        let pinger = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(intervalMs) * 1_000_000)
                guard let self, !Task.isCancelled else { return }
                guard let task = self.lock.withLock({ self.isClosed ? nil : self.task }) else { return }
                task.sendPing { [weak self] error in
                    if error != nil { self?.terminate(with: TransportError.connectFailed("ping failed")) }
                }
            }
        }
        lock.withLock { pingTask = pinger }
    }

    // MARK: - Internals

    private func startReceiving(_ task: URLSessionWebSocketTask) {
        let receiver = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await task.receive()
                    guard let self else { return }
                    switch message {
                    case .string(let text): self.continuation.yield(.text(text))
                    case .data(let data): self.continuation.yield(.binary(data))
                    @unknown default: break
                    }
                } catch {
                    self?.terminate(with: error)
                    return
                }
            }
        }
        lock.withLock { receiveTask = receiver }
    }

    private func failOpen(_ error: Error) {
        let cont = lock.withLock { () -> CheckedContinuation<Void, Error>? in
            defer { openContinuation = nil }
            return openContinuation
        }
        cont?.resume(throwing: error)
    }

    /// Network-level end of the connection: finish the stream with an error.
    private func terminate(with error: Error) {
        let resources = lock.withLock { () -> (URLSessionWebSocketTask?, URLSession?, Task<Void, Never>?)? in
            if isClosed { return nil }
            isClosed = true
            return (task, session, pingTask)
        }
        failOpen(TransportError.connectFailed("connection failed"))
        guard let (task, session, pingTask) = resources else { return }
        pingTask?.cancel()
        task?.cancel(with: .abnormalClosure, reason: nil)
        session?.invalidateAndCancel()
        continuation.finish(throwing: error)
    }

    // MARK: - URLSessionWebSocketDelegate

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        let cont = lock.withLock { () -> CheckedContinuation<Void, Error>? in
            isOpen = true
            defer { openContinuation = nil }
            return openContinuation
        }
        cont?.resume()
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        let shouldFinish = lock.withLock { () -> Bool in
            if isClosed { return false }
            isClosed = true
            return true
        }
        failOpen(TransportError.closed)
        guard shouldFinish else { return }
        lock.withLock { pingTask }?.cancel()
        session.finishTasksAndInvalidate()
        continuation.finish()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let wasOpen = lock.withLock { isOpen }
        if !wasOpen {
            failOpen(TransportError.connectFailed(error.map { ($0 as NSError).domain } ?? "closed before open"))
        }
        terminate(with: error ?? TransportError.closed)
    }
}

#endif
