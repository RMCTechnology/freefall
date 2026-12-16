import Foundation
import XCTest
@testable import FreefallAppKit
import FreefallControl
import FreefallCore

// MARK: - Helpers

/// Wait until `condition` holds, polling every 2 ms (real time).
func eventually(
    timeout: TimeInterval = 3,
    _ message: @autoclosure () -> String = "condition not met in time",
    file: StaticString = #filePath,
    line: UInt = #line,
    _ condition: @Sendable () async -> Bool
) async {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if await condition() { return }
        try? await Task.sleep(nanoseconds: 2_000_000)
    }
    XCTFail(message(), file: file, line: line)
}

/// Main-actor variant of `eventually` for view-model state.
@MainActor
func eventuallyOnMain(
    timeout: TimeInterval = 3,
    _ message: @autoclosure () -> String = "condition not met in time",
    file: StaticString = #filePath,
    line: UInt = #line,
    _ condition: @MainActor () -> Bool
) async {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if condition() { return }
        try? await Task.sleep(nanoseconds: 2_000_000)
    }
    XCTFail(message(), file: file, line: line)
}

/// A thread-safe box for test bookkeeping.
final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ value: Value) { self.value = value }

    func get() -> Value { lock.withLock { value } }
    func set(_ newValue: Value) { lock.withLock { value = newValue } }
    @discardableResult
    func update<R>(_ body: (inout Value) throws -> R) rethrows -> R {
        lock.lock()
        defer { lock.unlock() }
        return try body(&value)
    }
}

/// Manually advanced clock; `sleep` only yields.
final class ManualClock: FreefallClock, @unchecked Sendable {
    private let lock = NSLock()
    private var uptime: Double
    private var wall: Timestamp

    init(uptimeMs: Double = 10_000, now: Timestamp = 1_797_415_200_000) {
        uptime = uptimeMs
        wall = now
    }

    func now() -> Timestamp { lock.withLock { wall } }
    func uptimeMs() -> Double { lock.withLock { uptime } }

    func sleep(milliseconds: Int) async throws {
        try Task.checkCancellation()
        try await Task.sleep(nanoseconds: 1_000_000)
    }

    func advance(_ ms: Double) {
        lock.withLock {
            uptime += ms
            wall += Timestamp(ms.rounded())
        }
    }
}

// MARK: - Mock transport

struct MockNetworkError: Error {}

/// In-memory WebSocket connection; the test plays the gateway.
final class MockConnection: TransportConnection, @unchecked Sendable {
    let incoming: AsyncThrowingStream<TransportMessage, Error>
    private let continuation: AsyncThrowingStream<TransportMessage, Error>.Continuation
    private let state = Locked<(sent: [TransportMessage], closed: Bool)>(([], false))

    init() {
        var continuation: AsyncThrowingStream<TransportMessage, Error>.Continuation!
        incoming = AsyncThrowingStream(bufferingPolicy: .unbounded) { continuation = $0 }
        self.continuation = continuation
    }

    var isClosed: Bool { state.get().closed }

    func send(_ message: TransportMessage) async throws {
        try state.update { s in
            if s.closed { throw TransportError.closed }
            s.sent.append(message)
        }
    }

    func close(code: TransportCloseCode, reason: String?) async {
        let first = state.update { s -> Bool in
            if s.closed { return false }
            s.closed = true
            return true
        }
        if first { continuation.finish() }
    }

    /// Deliver a server message to the client.
    func deliver(_ message: ServerMessage) {
        continuation.yield(.text(try! MessageCodec.encode(message)))
    }

    /// All JSON messages sent so far, decoded.
    var sentMessages: [ClientMessage] {
        state.get().sent.compactMap {
            if case .text(let t) = $0 { return MessageCodec.decodeClientMessage(t).message } else { return nil }
        }
    }

    /// Wait until the client sent a message of `type`.
    func waitForMessage(ofType type: String, timeout: TimeInterval = 3, file: StaticString = #filePath, line: UInt = #line) async -> ClientMessage? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let message = sentMessages.first(where: { $0.type == type }) { return message }
            try? await Task.sleep(nanoseconds: 2_000_000)
        }
        XCTFail("timed out waiting for \(type)", file: file, line: line)
        return nil
    }
}

/// Hands out `MockConnection`s.
final class MockTransportFactory: TransportFactory, @unchecked Sendable {
    private let state = Locked<[MockConnection]>([])

    var connections: [MockConnection] { state.get() }

    func connect(to endpoint: TransportEndpoint) async throws -> any TransportConnection {
        state.update { list -> MockConnection in
            let connection = MockConnection()
            list.append(connection)
            return connection
        }
    }

    func connection(_ index: Int, timeout: TimeInterval = 3, file: StaticString = #filePath, line: UInt = #line) async throws -> MockConnection {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            let all = connections
            if all.count > index { return all[index] }
            try await Task.sleep(nanoseconds: 2_000_000)
        }
        XCTFail("timed out waiting for connection \(index)", file: file, line: line)
        throw MockNetworkError()
    }
}

/// Gateway message builders.
enum Gateway {
    static let sessionId = "sess_app_test"

    static func ready(
        resumed: Bool = false,
        mode: SessionMode = .act,
        allowFrameStreaming: Bool = false
    ) -> ServerBody {
        .sessionReady(SessionReadyPayload(
            sessionId: sessionId,
            resumeToken: "rt_1",
            resumed: resumed,
            lastClientSeq: 0,
            limits: .default,
            plan: PlanState(tier: .business, minutesUsed: 1, minutesIncluded: 1200, percentUsed: 0.1),
            policy: EffectivePolicy(allowFrameStreaming: allowFrameStreaming),
            mode: mode,
            locale: .auto
        ))
    }

    static func message(_ seq: Seq, _ body: ServerBody) -> ServerMessage {
        ServerMessage(seq: seq, ts: 1_797_415_200_000 + Timestamp(seq), sessionId: seq == 0 ? nil : sessionId, body: body)
    }
}

// MARK: - Platform fakes

let mailApp = AppContext(bundleId: "com.apple.mail", name: "Mail", pid: 4242, windowTitle: "New Message")

func sampleTree() -> AXNode {
    AXNode(ref: "e1", role: "AXWindow", label: "New Message", frame: ScreenRect(x: 0, y: 0, w: 800, h: 600), children: [
        AXNode(ref: "e3", role: "AXTextField", label: "Subject:", value: "", frame: ScreenRect(x: 10, y: 10, w: 300, h: 22), focused: true),
        AXNode(ref: "e5", role: "AXButton", label: "Send", frame: ScreenRect(x: 10, y: 40, w: 40, h: 28), actions: ["AXPress"]),
        AXNode(ref: "e6", role: "AXTextField", subrole: "AXSecureTextField", label: "Password", value: "", frame: ScreenRect(x: 10, y: 80, w: 300, h: 22), secure: true),
    ])
}

final class FakeAccessibility: AccessibilityReader, @unchecked Sendable {
    let tree = Locked<AXNode>(sampleTree())
    let sink = Locked<(any ObservationSink)?>(nil)
    let snapshots = Locked(0)
    let stops = Locked(0)

    func frontmostApp() async -> AppContext? { mailApp }

    func snapshot(_ request: AxSnapshotRequest) async throws -> AXSnapshot {
        let count = snapshots.update { value -> Int in
            value += 1
            return value
        }
        return AXSnapshot(snapshotId: "ax-\(count)", app: mailApp, focusedRef: "e3", root: tree.get(), capturedAt: 1, truncated: false)
    }

    func node(ref: AxRef) async -> AXNode? { tree.get().find(ref: ref) }

    func focusedNode() async -> AXNode? { tree.get().find(ref: "e3") }

    func startObserving(sink: any ObservationSink) async { self.sink.set(sink) }

    func stopObserving() async { stops.update { $0 += 1 } }

    func updatePolicy(_ policy: EffectivePolicy) async {}
}

final class RecordingObservationSink: ObservationSink, @unchecked Sendable {
    let received = Locked<[ObservationAxPayload]>([])
    func publishObservation(_ observation: ObservationAxPayload) async {
        received.update { $0.append(observation) }
    }
}

final class FakeSettle: SettleDetector, @unchecked Sendable {
    let calls = Locked(0)

    func waitForSettle(actionId: String?, timeoutMs: Int) async -> SettleReport {
        calls.update { $0 += 1 }
        return SettleReport(settledAt: 1_797_415_200_500, durationMs: 120, signal: .ax, snapshotId: "ax-settled")
    }
}

final class FakeExecutor: ActionExecutor, @unchecked Sendable {
    func execute(_ action: Action, context: ActionContext) async throws -> ActionOutcome { ActionOutcome(resolvedBy: .ref) }
    func halt() async {}
    func resume() async {}
}

final class FakeInputMonitor: InputMonitor, @unchecked Sendable {
    func start(sink: any InputEventSink) async throws {}
    func stop() async {}
}

final class FakeOverlays: OverlayPresenter, @unchecked Sendable {
    let activities = Locked<[AgentActivity]>([])
    func show(_ overlay: OverlayShowPayload) async {}
    func clear(overlayId: String?) async {}
    func setActivity(_ activity: AgentActivity) async { activities.update { $0.append(activity) } }
}

final class FakeConfirmation: ConfirmationPresenter, @unchecked Sendable {
    func present(_ prompt: ConfirmationPrompt) async -> ConfirmationDecision? {
        while !Task.isCancelled { try? await Task.sleep(nanoseconds: 2_000_000) }
        return nil
    }

    func dismiss(actionId: String) async {}
}

final class FakeAudioCapture: AudioCapture, @unchecked Sendable {
    let muted = Locked<[Bool]>([])
    func start(sink: any AudioCaptureSink) async throws {}
    func stop() async {}
    func setMuted(_ muted: Bool) async { self.muted.update { $0.append(muted) } }
}

// MARK: - App fakes

/// Scripted HTTP client: responses are matched by method and path.
final class FakeHTTPClient: HTTPClient, @unchecked Sendable {
    struct Route: Hashable {
        var method: String
        var path: String
    }

    let requests = Locked<[HTTPRequest]>([])
    let responses = Locked<[Route: HTTPResponse]>([:])
    let failNetwork = Locked(false)

    func respond(_ method: String, _ path: String, status: Int = 200, json: String = "") {
        responses.update { $0[Route(method: method, path: path)] = HTTPResponse(status: status, body: Data(json.utf8)) }
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.update { $0.append(request) }
        if failNetwork.get() { throw HTTPTransportError(code: -1009) }
        let path = URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? ""
        return responses.get()[Route(method: request.method, path: path)] ?? HTTPResponse(status: 404, body: Data(#"{"error":{"code":"not_found","message":"missing"}}"#.utf8))
    }
}

/// Permission checker with scripted statuses.
final class FakePermissionChecker: PermissionChecker, @unchecked Sendable {
    let statuses = Locked<[PermissionKind: PermissionStatus]>([:])
    /// Status a request moves each kind to.
    let grantsOnRequest = Locked<Set<PermissionKind>>([])
    let requested = Locked<[PermissionKind]>([])
    let opened = Locked<[PermissionKind]>([])

    func status(of kind: PermissionKind) async -> PermissionStatus { statuses.get()[kind] ?? .notDetermined }

    func request(_ kind: PermissionKind) async -> PermissionStatus {
        requested.update { $0.append(kind) }
        let result: PermissionStatus = grantsOnRequest.get().contains(kind) ? .granted : .denied
        statuses.update { $0[kind] = result }
        return result
    }

    func openSettings(for kind: PermissionKind) async { opened.update { $0.append(kind) } }
}

/// Records rendered overlay states.
final class FakeRenderer: OverlayRendering, @unchecked Sendable {
    let states = Locked<[OverlayRenderState]>([])
    let displays = Locked<[ScreenRect]>([ScreenRect(x: 0, y: 0, w: 1440, h: 900)])

    func displayFrames() async -> [ScreenRect] { displays.get() }
    func render(_ state: OverlayRenderState) async { states.update { $0.append(state) } }

    var last: OverlayRenderState? { states.get().last }
}

/// Fake global hotkey registrar.
final class FakeHotkeys: GlobalHotkeyRegistrar, @unchecked Sendable {
    let registered = Locked<[HotkeyChord]>([])
    let refuse = Locked(false)
    private let counter = Locked<UInt32>(0)

    func register(_ chord: HotkeyChord, handler: @escaping @Sendable () -> Void) async throws -> HotkeyRegistration {
        if refuse.get() { throw HotkeyRegistrationError.alreadyInUse(chord) }
        registered.update { $0.append(chord) }
        let id = counter.update { value -> UInt32 in
            value += 1
            return value
        }
        return HotkeyRegistration(id: id, chord: chord)
    }

    func unregister(_ registration: HotkeyRegistration) async {
        registered.update { list in list.removeAll { $0 == registration.chord } }
    }
}

/// Disclosure speaker recording what was spoken.
final class FakeDisclosure: DisclosureSpeaking, @unchecked Sendable {
    let spoken = Locked<[String]>([])
    let stops = Locked(0)
    func speak(_ text: String, lang: Lang) async { spoken.update { $0.append(text) } }
    func stopSpeaking() async { stops.update { $0 += 1 } }
}

/// Assembler using in-memory platform fakes and a mock transport.
final class FakeAssembler: SessionAssembler, @unchecked Sendable {
    let transport = MockTransportFactory()
    let audio = FakeAudioCapture()
    let overlays = FakeOverlays()
    let failure = Locked<SessionStartFailure?>(nil)
    let delayMs = Locked(0)
    let assembled = Locked<[SessionMode]>([])
    let ended = Locked(0)
    let states = Locked<[SessionState]>([])

    func assemble(mode: SessionMode, entryPoint: ControlEntryPoint) async throws -> AssembledSession {
        let delay = delayMs.get()
        if delay > 0 { try? await Task.sleep(nanoseconds: UInt64(delay) * 1_000_000) }
        if let failure = failure.get() { throw failure }
        assembled.update { $0.append(mode) }
        let configuration = SessionConfiguration(
            endpoint: TransportEndpoint(url: URL(string: "wss://gateway.test/v1/session")!),
            authTokenProvider: { "dev.test-token" },
            workspaceId: "ws_demo",
            mode: mode,
            client: ClientInfo(appVersion: "0.1.0", osVersion: "14.6"),
            capabilities: ClientCapabilities(accessibility: true, screenRecording: false, microphone: true),
            reconnect: ReconnectPolicy(attemptTimeoutMs: 1000),
            handshakeTimeoutMs: 2000
        )
        let dependencies = SessionDependencies(
            accessibility: FakeAccessibility(),
            settle: FakeSettle(),
            executor: FakeExecutor(),
            input: FakeInputMonitor(),
            overlays: overlays,
            confirmation: FakeConfirmation(),
            audioCapture: audio,
            transport: transport
        )
        let states = self.states
        let ended = self.ended
        return AssembledSession(
            configuration: configuration,
            dependencies: dependencies,
            options: SessionConfigurationFactory.controllerOptions(),
            onStateChanged: { state in states.update { $0.append(state) } },
            onEnded: { ended.update { $0 += 1 } }
        )
    }
}

/// A fully configured settings value.
func configuredSettings(_ modify: (inout AppSettings) -> Void = { _ in }) -> AppSettings {
    var settings = AppSettings(
        language: .en,
        gatewayURL: "https://gateway.test",
        workspaceId: "ws_demo",
        onboardingCompleted: true,
        acknowledgedNoticeVersion: Strings.noticeVersion
    )
    modify(&settings)
    return settings
}
