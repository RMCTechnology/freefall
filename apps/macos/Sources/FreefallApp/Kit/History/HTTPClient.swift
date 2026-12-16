import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// One HTTP request.
public struct HTTPRequest: Sendable, Hashable {
    public var method: String
    public var url: URL
    /// Header values are never logged (they include the bearer token).
    public var headers: [String: String]
    public var body: Data?

    public init(method: String, url: URL, headers: [String: String] = [:], body: Data? = nil) {
        self.method = method
        self.url = url
        self.headers = headers
        self.body = body
    }
}

/// One HTTP response.
public struct HTTPResponse: Sendable, Hashable {
    public var status: Int
    public var body: Data

    public init(status: Int, body: Data = Data()) {
        self.status = status
        self.body = body
    }
}

/// Minimal HTTP seam so the history client is testable without a network.
public protocol HTTPClient: Sendable {
    /// Perform `request`. Throws for transport failures; HTTP error statuses are returned.
    func send(_ request: HTTPRequest) async throws -> HTTPResponse
}

/// Transport-level failure (DNS, TLS, timeout). Content-free.
public struct HTTPTransportError: Error, Sendable, Hashable {
    /// `URLError.Code` raw value when available.
    public var code: Int

    public init(code: Int) { self.code = code }
}

/// `HTTPClient` on an ephemeral `URLSession` (no cookies or caches on disk).
/// TLS is negotiated by the system (TLS 1.3 where the server supports it).
public final class URLSessionHTTPClient: HTTPClient, @unchecked Sendable {
    private let session: URLSession

    /// - Parameter timeout: request timeout in seconds.
    public init(timeout: TimeInterval = 15) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: configuration)
    }

    deinit {
        session.finishTasksAndInvalidate()
    }

    public func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        var urlRequest = URLRequest(url: request.url)
        urlRequest.httpMethod = request.method
        urlRequest.httpBody = request.body
        for (name, value) in request.headers {
            urlRequest.setValue(value, forHTTPHeaderField: name)
        }
        let session = self.session
        return try await withCheckedThrowingContinuation { continuation in
            let task = session.dataTask(with: urlRequest) { data, response, error in
                if let error {
                    continuation.resume(throwing: HTTPTransportError(code: (error as? URLError)?.code.rawValue ?? -1))
                    return
                }
                guard let http = response as? HTTPURLResponse else {
                    continuation.resume(throwing: HTTPTransportError(code: -1))
                    return
                }
                continuation.resume(returning: HTTPResponse(status: http.statusCode, body: data ?? Data()))
            }
            task.resume()
        }
    }
}
