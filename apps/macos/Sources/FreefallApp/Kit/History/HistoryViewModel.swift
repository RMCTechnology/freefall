import Foundation
import FreefallCore
import Observation

/// View model of the session-history window (FR-17: the user can review and
/// delete the text log of past sessions).
@MainActor
@Observable
public final class HistoryViewModel {
    /// Loaded sessions, newest first as returned by the gateway.
    public private(set) var sessions: [SessionSummaryRecord] = []
    /// Cursor for the next page; `nil` when everything is loaded.
    public private(set) var nextCursor: String?
    /// The selected session (change it with `select(_:)`).
    public private(set) var selectedSessionId: String?
    /// Log lines of the selected session.
    public private(set) var entries: [SessionLogRecord] = []
    /// A list request is running.
    public private(set) var isLoading = false
    /// A log request is running.
    public private(set) var isLoadingLog = false
    /// Localised error, if the last request failed.
    public private(set) var errorMessage: String?
    /// UI language.
    public var lang: Lang

    @ObservationIgnored private let clientProvider: @MainActor () -> SessionHistoryClient?
    @ObservationIgnored private let pageSize: Int
    @ObservationIgnored private var logRequestGeneration = 0

    /// - Parameters:
    ///   - lang: UI language.
    ///   - pageSize: sessions per page.
    ///   - clientProvider: returns a client for the current settings, or `nil`
    ///     when the gateway is not configured.
    public init(lang: Lang, pageSize: Int = 30, clientProvider: @escaping @MainActor () -> SessionHistoryClient?) {
        self.lang = lang
        self.pageSize = pageSize
        self.clientProvider = clientProvider
    }

    /// The selected session's summary.
    public var selectedSession: SessionSummaryRecord? {
        sessions.first { $0.sessionId == selectedSessionId }
    }

    /// Select a session and load its log; `nil` clears the selection.
    public func select(_ sessionId: String?) async {
        guard sessionId != selectedSessionId else { return }
        selectedSessionId = sessionId
        entries = []
        logRequestGeneration += 1
        guard let sessionId else {
            isLoadingLog = false
            return
        }
        await loadLog(sessionId: sessionId)
    }

    /// Reload the first page.
    public func refresh() async {
        guard let client = clientProvider() else {
            errorMessage = Strings.historyNotConfigured(lang)
            return
        }
        isLoading = true
        defer { isLoading = false }
        do {
            let page = try await client.listSessions(limit: pageSize)
            sessions = page.sessions
            nextCursor = page.nextCursor
            errorMessage = nil
            if let id = selectedSessionId, !sessions.contains(where: { $0.sessionId == id }) {
                await select(nil)
            }
        } catch {
            errorMessage = message(for: error)
        }
    }

    /// Load the next page, if any.
    public func loadMore() async {
        guard let cursor = nextCursor, !isLoading, let client = clientProvider() else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let page = try await client.listSessions(cursor: cursor, limit: pageSize)
            let known = Set(sessions.map(\.sessionId))
            sessions.append(contentsOf: page.sessions.filter { !known.contains($0.sessionId) })
            nextCursor = page.nextCursor
            errorMessage = nil
        } catch {
            errorMessage = message(for: error)
        }
    }

    /// Delete one session's log. Returns `true` on success.
    @discardableResult
    public func delete(sessionId: String) async -> Bool {
        guard let client = clientProvider() else { return false }
        do {
            try await client.deleteSession(sessionId: sessionId)
        } catch HistoryClientError.notFound {
            // Already gone: treat as deleted.
        } catch {
            errorMessage = message(for: error)
            return false
        }
        sessions.removeAll { $0.sessionId == sessionId }
        if selectedSessionId == sessionId { await select(nil) }
        errorMessage = nil
        return true
    }

    /// Delete all history. Returns `true` on success.
    @discardableResult
    public func deleteAll() async -> Bool {
        guard let client = clientProvider() else { return false }
        do {
            try await client.deleteAllHistory()
        } catch {
            errorMessage = message(for: error)
            return false
        }
        sessions = []
        nextCursor = nil
        await select(nil)
        errorMessage = nil
        return true
    }

    /// Localised outcome label.
    public func outcomeText(_ outcome: SessionOutcome) -> String {
        switch outcome {
        case .completed: return Strings.outcomeCompleted(lang)
        case .stopped: return Strings.outcomeStopped(lang)
        case .failed: return Strings.outcomeFailed(lang)
        case .inProgress: return Strings.outcomeInProgress(lang)
        case .unknown: return Strings.outcomeUnknown(lang)
        }
    }

    /// Localised error text.
    public func message(for error: Error) -> String {
        switch error as? HistoryClientError {
        case .unauthorized?: return Strings.historyUnauthorized(lang)
        case .notFound?: return Strings.historyNotFound(lang)
        case .network?: return Strings.historyNetwork(lang)
        case .notConfigured?: return Strings.historyNotConfigured(lang)
        case .server(_, let code)?: return Strings.historyServer.format(lang, ["code": code])
        case .invalidResponse?, nil: return Strings.historyServer.format(lang, ["code": "invalid_response"])
        }
    }

    // MARK: - Private

    private func loadLog(sessionId: String) async {
        guard let client = clientProvider() else { return }
        let generation = logRequestGeneration
        isLoadingLog = true
        defer { if generation == logRequestGeneration { isLoadingLog = false } }
        do {
            let log = try await client.sessionLog(sessionId: sessionId)
            guard generation == logRequestGeneration, selectedSessionId == sessionId else { return }
            entries = log
            errorMessage = nil
        } catch {
            guard generation == logRequestGeneration else { return }
            errorMessage = message(for: error)
        }
    }
}
