import Foundation
import XCTest
@testable import FreefallAppKit
import FreefallCore

private let listJSON = """
{"sessions":[
 {"sessionId":"sess_1","workspaceId":"ws_demo","startedAt":1797415200000,"endedAt":1797415500000,"activeMinutes":5,"title":"Send the report","actionCount":3,"outcome":"completed"},
 {"sessionId":"sess_2","workspaceId":"ws_demo","startedAt":1797415100000,"activeMinutes":1.5,"title":"","actionCount":0,"outcome":"something_new"}
],"nextCursor":"c2"}
"""

private let page2JSON = """
{"sessions":[
 {"sessionId":"sess_2","workspaceId":"ws_demo","startedAt":1797415100000,"activeMinutes":1.5,"title":"","actionCount":0,"outcome":"stopped"},
 {"sessionId":"sess_3","workspaceId":"ws_demo","startedAt":1797415000000,"activeMinutes":2,"title":"Old","actionCount":1,"outcome":"failed"}
]}
"""

private let logJSON = """
{"sessionId":"sess_1","entries":[
 {"id":"l2","sessionId":"sess_1","at":1797415200200,"kind":"action","text":"Click Send","actionId":"a1","status":"ok"},
 {"id":"l1","sessionId":"sess_1","at":1797415200100,"kind":"instruction","text":"Send the report","lang":"en"},
 {"id":"l3","sessionId":"sess_1","at":1797415200300,"kind":"brand_new_kind","text":"?"}
]}
"""

final class SessionHistoryClientTests: XCTestCase {
    private func makeClient(_ http: FakeHTTPClient, token: String? = "tok_123") throws -> SessionHistoryClient {
        let endpoints = try GatewayEndpoints.parse("https://gw.example/base").get()
        return SessionHistoryClient(endpoints: endpoints, tokenProvider: InMemoryTokenStore(token: token).tokenProvider(), http: http)
    }

    func testListSessionsSendsBearerAndDecodesLeniently() async throws {
        let http = FakeHTTPClient()
        http.respond("GET", "/base/v1/me/sessions", json: listJSON)
        let client = try makeClient(http)
        let page = try await client.listSessions(cursor: "c1", limit: 500)
        XCTAssertEqual(page.sessions.map(\.sessionId), ["sess_1", "sess_2"])
        XCTAssertEqual(page.sessions[0].outcome, .completed)
        XCTAssertEqual(page.sessions[1].outcome, .unknown)
        XCTAssertNil(page.sessions[1].endedAt)
        XCTAssertEqual(page.nextCursor, "c2")

        let request = try XCTUnwrap(http.requests.get().first)
        XCTAssertEqual(request.method, "GET")
        XCTAssertEqual(request.headers["Authorization"], "Bearer tok_123")
        let query = URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(query.first { $0.name == "cursor" }?.value, "c1")
        XCTAssertEqual(query.first { $0.name == "limit" }?.value, "100", "limit is clamped to the contract maximum")
    }

    func testSessionLogIsSortedAndLenient() async throws {
        let http = FakeHTTPClient()
        http.respond("GET", "/base/v1/me/sessions/sess_1/log", json: logJSON)
        let entries = try await makeClient(http).sessionLog(sessionId: "sess_1")
        XCTAssertEqual(entries.map(\.id), ["l1", "l2", "l3"])
        XCTAssertEqual(entries[0].kind, .instruction)
        XCTAssertEqual(entries[0].lang, .en)
        XCTAssertEqual(entries[1].status, .ok)
        XCTAssertEqual(entries[2].kind, .unknown)
    }

    func testDeletesAndErrorMapping() async throws {
        let http = FakeHTTPClient()
        http.respond("DELETE", "/base/v1/me/sessions/sess_1", status: 204)
        http.respond("DELETE", "/base/v1/me/history", status: 204)
        http.respond("GET", "/base/v1/me/sessions", status: 500, json: #"{"error":{"code":"internal","message":"boom"}}"#)
        let client = try makeClient(http)
        try await client.deleteSession(sessionId: "sess_1")
        try await client.deleteAllHistory()
        XCTAssertEqual(http.requests.get().map(\.method), ["DELETE", "DELETE"])

        do {
            _ = try await client.listSessions()
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? HistoryClientError, .server(status: 500, code: "internal"))
        }
        do {
            try await client.deleteSession(sessionId: "missing")
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? HistoryClientError, .notFound)
        }

        http.respond("GET", "/base/v1/me/sessions", status: 401)
        await XCTAssertThrowsAsync(try await client.listSessions(), .unauthorized)

        http.respond("GET", "/base/v1/me/sessions", json: "not json")
        await XCTAssertThrowsAsync(try await client.listSessions(), .invalidResponse)

        http.failNetwork.set(true)
        await XCTAssertThrowsAsync(try await client.listSessions(), .network)
    }

    func testMissingTokenIsUnauthorizedWithoutRequest() async throws {
        let http = FakeHTTPClient()
        let client = try makeClient(http, token: nil)
        await XCTAssertThrowsAsync(try await client.listSessions(), .unauthorized)
        XCTAssertTrue(http.requests.get().isEmpty, "no request without a token")
    }

    func testBuildPathEncodesSegments() throws {
        XCTAssertEqual(try SessionHistoryClient.buildPath("/v1/me/sessions/:sessionId/log", ["sessionId": "a/b c"]), "/v1/me/sessions/a%2Fb%20c/log")
        XCTAssertThrowsError(try SessionHistoryClient.buildPath("/v1/me/sessions/:sessionId", [:]))
    }
}

@MainActor
final class HistoryViewModelTests: XCTestCase {
    private func makeModel(_ http: FakeHTTPClient, configured: Bool = true) -> HistoryViewModel {
        HistoryViewModel(lang: .en, pageSize: 2) {
            guard configured else { return nil }
            let endpoints = try! GatewayEndpoints.parse("https://gw.example").get()
            return SessionHistoryClient(endpoints: endpoints, tokenProvider: { "tok" }, http: http)
        }
    }

    func testRefreshLoadMoreSelectAndDelete() async {
        let http = FakeHTTPClient()
        http.respond("GET", "/v1/me/sessions", json: listJSON)
        http.respond("GET", "/v1/me/sessions/sess_1/log", json: logJSON)
        http.respond("DELETE", "/v1/me/sessions/sess_1", status: 204)
        let model = makeModel(http)

        await model.refresh()
        XCTAssertEqual(model.sessions.map(\.sessionId), ["sess_1", "sess_2"])
        XCTAssertEqual(model.nextCursor, "c2")
        XCTAssertNil(model.errorMessage)
        XCTAssertFalse(model.isLoading)

        http.respond("GET", "/v1/me/sessions", json: page2JSON)
        await model.loadMore()
        XCTAssertEqual(model.sessions.map(\.sessionId), ["sess_1", "sess_2", "sess_3"], "duplicates are skipped")
        XCTAssertNil(model.nextCursor)

        await model.select("sess_1")
        XCTAssertEqual(model.selectedSession?.title, "Send the report")
        XCTAssertEqual(model.entries.map(\.id), ["l1", "l2", "l3"])
        XCTAssertFalse(model.isLoadingLog)

        let deleted = await model.delete(sessionId: "sess_1")
        XCTAssertTrue(deleted)
        XCTAssertEqual(model.sessions.map(\.sessionId), ["sess_2", "sess_3"])
        XCTAssertNil(model.selectedSessionId)
        XCTAssertTrue(model.entries.isEmpty)
    }

    func testDeleteOfMissingSessionCountsAsDeleted() async {
        let http = FakeHTTPClient()
        http.respond("GET", "/v1/me/sessions", json: listJSON)
        let model = makeModel(http)
        await model.refresh()
        let deleted = await model.delete(sessionId: "sess_2")
        XCTAssertTrue(deleted)
        XCTAssertEqual(model.sessions.map(\.sessionId), ["sess_1"])
    }

    func testDeleteAllAndErrors() async {
        let http = FakeHTTPClient()
        http.respond("GET", "/v1/me/sessions", json: listJSON)
        let model = makeModel(http)
        await model.refresh()

        let failed = await model.deleteAll()
        XCTAssertFalse(failed)
        XCTAssertEqual(model.errorMessage, Strings.historyNotFound(.en))
        XCTAssertEqual(model.sessions.count, 2, "nothing removed locally on failure")

        http.respond("DELETE", "/v1/me/history", status: 204)
        let succeeded = await model.deleteAll()
        XCTAssertTrue(succeeded)
        XCTAssertTrue(model.sessions.isEmpty)
        XCTAssertNil(model.errorMessage)

        http.respond("GET", "/v1/me/sessions", status: 403)
        await model.refresh()
        XCTAssertEqual(model.errorMessage, Strings.historyUnauthorized(.en))
    }

    func testNotConfigured() async {
        let model = makeModel(FakeHTTPClient(), configured: false)
        await model.refresh()
        XCTAssertEqual(model.errorMessage, Strings.historyNotConfigured(.en))
        XCTAssertEqual(model.outcomeText(.inProgress), Strings.outcomeInProgress(.en))
        XCTAssertEqual(model.message(for: HistoryClientError.server(status: 502, code: "bad_gateway")), Strings.historyServer.format(.en, ["code": "bad_gateway"]))
    }
}

/// Assert that `expression` throws `expected`.
func XCTAssertThrowsAsync<T>(
    _ expression: @autoclosure () async throws -> T,
    _ expected: HistoryClientError,
    file: StaticString = #filePath,
    line: UInt = #line
) async {
    do {
        _ = try await expression()
        XCTFail("expected \(expected)", file: file, line: line)
    } catch {
        XCTAssertEqual(error as? HistoryClientError, expected, file: file, line: line)
    }
}
