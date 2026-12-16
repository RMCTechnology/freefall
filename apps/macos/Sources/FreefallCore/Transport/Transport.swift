import Foundation

/// One WebSocket message.
public enum TransportMessage: Sendable, Hashable {
    /// A text frame carrying a JSON control message.
    case text(String)
    /// A binary frame carrying media (see `MediaFrame`).
    case binary(Data)
}

/// Where and how to connect.
public struct TransportEndpoint: Sendable, Hashable {
    /// `wss://<region-host>/v1/session` in production.
    public var url: URL
    /// Extra HTTP headers for the upgrade request. Never logged.
    public var headers: [String: String]

    public init(url: URL, headers: [String: String] = [:]) {
        self.url = url
        self.headers = headers
    }

    /// The gateway session path (`WS_SESSION_PATH`).
    public static let sessionPath = "/v1/session"
}

/// WebSocket close codes used by the client.
public enum TransportCloseCode: Int, Sendable {
    /// Normal closure (session over).
    case normal = 1000
    /// Going away (client shutting down).
    case goingAway = 1001
    /// Protocol error (e.g. a sequence gap); the client reconnects and resumes.
    case protocolError = 1002
}

/// Errors raised by transports.
public enum TransportError: Error, Sendable, Equatable {
    /// The connection is closed; nothing can be sent.
    case closed
    /// Connecting failed (DNS, TLS, refused, HTTP error on upgrade, ...). Content-free description.
    case connectFailed(String)
    /// Connecting or the handshake did not finish in time.
    case timedOut
}

/// A live WebSocket connection.
///
/// Implementations deliver inbound frames through `incoming`, which finishes
/// normally on an orderly close and throws on a network failure. After the
/// stream ends the connection is dead and a new one must be made.
public protocol TransportConnection: Sendable {
    /// Inbound frames in arrival order. Single consumer.
    var incoming: AsyncThrowingStream<TransportMessage, Error> { get }
    /// Send one frame. Throws `TransportError.closed` after close.
    func send(_ message: TransportMessage) async throws
    /// Close the connection; `incoming` finishes afterwards. Idempotent.
    func close(code: TransportCloseCode, reason: String?) async
}

/// Opens transport connections; the seam that tests replace with an in-memory mock.
public protocol TransportFactory: Sendable {
    /// Open a connection. Must honour task cancellation.
    func connect(to endpoint: TransportEndpoint) async throws -> any TransportConnection
}
