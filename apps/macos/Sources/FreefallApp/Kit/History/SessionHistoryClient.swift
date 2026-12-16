import Foundation
import FreefallCore

// Mirror of the session-history HTTP contracts (`packages/protocol/src/http.ts`,
// `workspace.ts`: `SessionSummary`, `SessionLogEntry`, `SessionListResponse`,
// `SessionLogResponse`, `HttpErrorBody`). Enumerations decode leniently so a
// newer gateway never breaks the history view.

/// Final state of a past session.
public enum SessionOutcome: String, Sendable, Hashable {
    case completed, stopped, failed
    case inProgress = "in_progress"
    case unknown
}

/// A row of the session history list (`SessionSummary`).
public struct SessionSummaryRecord: Decodable, Sendable, Hashable, Identifiable {
    public var sessionId: String
    public var workspaceId: String
    public var startedAt: Timestamp
    public var endedAt: Timestamp?
    public var activeMinutes: Double
    public var title: String
    public var actionCount: Int
    public var outcome: SessionOutcome

    public var id: String { sessionId }

    public init(sessionId: String, workspaceId: String, startedAt: Timestamp, endedAt: Timestamp? = nil, activeMinutes: Double, title: String, actionCount: Int, outcome: SessionOutcome) {
        self.sessionId = sessionId
        self.workspaceId = workspaceId
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.activeMinutes = activeMinutes
        self.title = title
        self.actionCount = actionCount
        self.outcome = outcome
    }

    private enum CodingKeys: String, CodingKey { case sessionId, workspaceId, startedAt, endedAt, activeMinutes, title, actionCount, outcome }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        workspaceId = try c.decodeIfPresent(String.self, forKey: .workspaceId) ?? ""
        startedAt = try c.decode(Timestamp.self, forKey: .startedAt)
        endedAt = try c.decodeIfPresent(Timestamp.self, forKey: .endedAt)
        activeMinutes = try c.decodeIfPresent(Double.self, forKey: .activeMinutes) ?? 0
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        actionCount = try c.decodeIfPresent(Int.self, forKey: .actionCount) ?? 0
        outcome = (try c.decodeIfPresent(String.self, forKey: .outcome)).flatMap(SessionOutcome.init(rawValue:)) ?? .unknown
    }
}

/// Kind of a session log line (`SessionLogKind`).
public enum SessionLogKind: String, Sendable, Hashable {
    case instruction
    case agentSay = "agent_say"
    case plan, action, outcome, confirmation, veto
    case injectionAlert = "injection_alert"
    case takeover, note
    case unknown
}

/// One line of a session's text log (`SessionLogEntry`, FR-17).
public struct SessionLogRecord: Decodable, Sendable, Hashable, Identifiable {
    public var id: String
    public var sessionId: String
    public var at: Timestamp
    public var kind: SessionLogKind
    public var text: String
    public var lang: Lang?
    public var actionId: String?
    public var status: ActionStatus?

    public init(id: String, sessionId: String, at: Timestamp, kind: SessionLogKind, text: String, lang: Lang? = nil, actionId: String? = nil, status: ActionStatus? = nil) {
        self.id = id
        self.sessionId = sessionId
        self.at = at
        self.kind = kind
        self.text = text
        self.lang = lang
        self.actionId = actionId
        self.status = status
    }

    private enum CodingKeys: String, CodingKey { case id, sessionId, at, kind, text, lang, actionId, status }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        at = try c.decode(Timestamp.self, forKey: .at)
        kind = (try c.decodeIfPresent(String.self, forKey: .kind)).flatMap(SessionLogKind.init(rawValue:)) ?? .unknown
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        lang = (try c.decodeIfPresent(String.self, forKey: .lang)).flatMap(Lang.init(rawValue:))
        actionId = try c.decodeIfPresent(String.self, forKey: .actionId)
        status = (try c.decodeIfPresent(String.self, forKey: .status)).flatMap(ActionStatus.init(rawValue:))
    }
}

/// One page of `GET /v1/me/sessions`.
public struct SessionListPage: Decodable, Sendable, Hashable {
    public var sessions: [SessionSummaryRecord]
    public var nextCursor: String?

    public init(sessions: [SessionSummaryRecord], nextCursor: String? = nil) {
        self.sessions = sessions
        self.nextCursor = nextCursor
    }
}

struct SessionLogBody: Decodable {
    var sessionId: String
    var entries: [SessionLogRecord]
}

struct HTTPErrorBody: Decodable {
    struct Detail: Decodable {
        var code: String
        var message: String
    }

    var error: Detail
}

/// Errors from `SessionHistoryClient`.
public enum HistoryClientError: Error, Sendable, Hashable {
    /// 401/403 or no token configured.
    case unauthorized
    /// 404.
    case notFound
    /// Another HTTP error; `code` from `HttpErrorBody` when present.
    case server(status: Int, code: String)
    /// The response body did not match the contract.
    case invalidResponse
    /// The gateway could not be reached.
    case network
    /// The gateway URL is not configured or invalid.
    case notConfigured
}

/// Client for the user's session history (FR-17): list, review and delete
/// session text logs through the gateway HTTP API.
public struct SessionHistoryClient: Sendable {
    /// Route templates (mirror of `ROUTES` in `packages/protocol/src/http.ts`).
    public enum Route {
        public static let mySessions = "/v1/me/sessions"
        public static let mySessionLog = "/v1/me/sessions/:sessionId/log"
        public static let mySession = "/v1/me/sessions/:sessionId"
        public static let myHistory = "/v1/me/history"
    }

    private let endpoints: GatewayEndpoints
    private let tokenProvider: @Sendable () async throws -> String
    private let http: any HTTPClient

    /// - Parameters:
    ///   - endpoints: gateway endpoints (HTTP base).
    ///   - tokenProvider: bearer token source (never logged).
    ///   - http: transport (URLSession in production, fake in tests).
    public init(endpoints: GatewayEndpoints, tokenProvider: @escaping @Sendable () async throws -> String, http: any HTTPClient = URLSessionHTTPClient()) {
        self.endpoints = endpoints
        self.tokenProvider = tokenProvider
        self.http = http
    }

    /// `GET /v1/me/sessions?cursor=&limit=`.
    public func listSessions(cursor: String? = nil, limit: Int? = nil) async throws -> SessionListPage {
        var query: [URLQueryItem] = []
        if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        if let limit { query.append(URLQueryItem(name: "limit", value: String(max(1, min(100, limit))))) }
        let data = try await perform("GET", path: Route.mySessions, query: query)
        return try decode(SessionListPage.self, from: data)
    }

    /// `GET /v1/me/sessions/:sessionId/log`.
    public func sessionLog(sessionId: String) async throws -> [SessionLogRecord] {
        let path = try Self.buildPath(Route.mySessionLog, ["sessionId": sessionId])
        let data = try await perform("GET", path: path)
        return try decode(SessionLogBody.self, from: data).entries.sorted { $0.at < $1.at }
    }

    /// `DELETE /v1/me/sessions/:sessionId` (204).
    public func deleteSession(sessionId: String) async throws {
        let path = try Self.buildPath(Route.mySession, ["sessionId": sessionId])
        _ = try await perform("DELETE", path: path)
    }

    /// `DELETE /v1/me/history` (204): delete every session log of the user.
    public func deleteAllHistory() async throws {
        _ = try await perform("DELETE", path: Route.myHistory)
    }

    /// Substitute `:params` in a route template, percent-encoding each value as
    /// one path segment (mirror of `buildPath`).
    public static func buildPath(_ template: String, _ params: [String: String]) throws -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        var result = ""
        var index = template.startIndex
        while index < template.endIndex {
            if template[index] == ":" {
                var end = template.index(after: index)
                while end < template.endIndex, template[end].isLetter { end = template.index(after: end) }
                let name = String(template[template.index(after: index)..<end])
                guard let value = params[name], !value.isEmpty,
                      let encoded = value.addingPercentEncoding(withAllowedCharacters: allowed)
                else { throw HistoryClientError.invalidResponse }
                result += encoded
                index = end
            } else {
                result.append(template[index])
                index = template.index(after: index)
            }
        }
        return result
    }

    // MARK: - Private

    private func perform(_ method: String, path: String, query: [URLQueryItem] = []) async throws -> Data {
        guard let url = endpoints.httpURL(path: path, query: query) else { throw HistoryClientError.notConfigured }
        let token: String
        do {
            token = try await tokenProvider()
        } catch {
            throw HistoryClientError.unauthorized
        }
        let request = HTTPRequest(method: method, url: url, headers: [
            "Authorization": "Bearer \(token)",
            "Accept": "application/json",
        ])
        let response: HTTPResponse
        do {
            response = try await http.send(request)
        } catch {
            throw HistoryClientError.network
        }
        switch response.status {
        case 200..<300:
            return response.body
        case 401, 403:
            throw HistoryClientError.unauthorized
        case 404:
            throw HistoryClientError.notFound
        default:
            let code = (try? JSONDecoder().decode(HTTPErrorBody.self, from: response.body))?.error.code ?? "http_\(response.status)"
            throw HistoryClientError.server(status: response.status, code: code)
        }
    }

    private func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw HistoryClientError.invalidResponse
        }
    }
}
