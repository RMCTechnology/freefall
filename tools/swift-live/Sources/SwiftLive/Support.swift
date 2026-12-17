import Foundation
import FreefallCore

/// Thread-safe log of the controller's UI events with polling waits.
final class Recorder: @unchecked Sendable {
    private let lock = NSLock()
    private var log: [SessionEvent] = []
    private var finished = false

    func attach(_ events: AsyncStream<SessionEvent>) {
        Task {
            for await event in events {
                lock.withLock { log.append(event) }
            }
            lock.withLock { finished = true }
        }
    }

    var events: [SessionEvent] { lock.withLock { log } }
    var isFinished: Bool { lock.withLock { finished } }

    func compact<T>(_ pick: (SessionEvent) -> T?) -> [T] { events.compactMap(pick) }

    var started: [ActionRequestPayload] { compact { if case .actionStarted(let p) = $0 { return p } else { return nil } } }
    var results: [ActionResultBody] { compact { if case .actionFinished(let p) = $0 { return p } else { return nil } } }
    var plans: [PlanUpdatePayload] { compact { if case .planUpdated(let p) = $0 { return p } else { return nil } } }
    var said: [AgentSayPayload] { compact { if case .agentSaid(let p) = $0 { return p } else { return nil } } }
    var states: [SessionState] { compact { if case .stateChanged(let s) = $0 { return s } else { return nil } } }
    var agentStates: [AgentStateValue] { compact { if case .agentState(let s) = $0 { return s } else { return nil } } }
    var readies: [SessionReadyPayload] { compact { if case .ready(let p) = $0 { return p } else { return nil } } }
    var serverErrors: [ErrorPayload] { compact { if case .serverError(let p) = $0 { return p } else { return nil } } }
    var warnings: [String] { compact { if case .warning(let w) = $0 { return w } else { return nil } } }
    var ended: SessionEndInfo? { compact { if case .ended(let i) = $0 { return i } else { return nil } }.first }
    var transcripts: [(text: String, lang: Lang?, isFinal: Bool)] {
        compact { if case let .transcript(_, text, lang, isFinal) = $0 { return (text, lang, isFinal) } else { return nil } }
    }
    var reconnects: [(attempts: Int, elapsedMs: Double)] {
        compact { if case let .reconnected(attempts, elapsedMs) = $0 { return (attempts, elapsedMs) } else { return nil } }
    }
    var lastPlanReason: PlanUpdateReason? { plans.last?.reason }
    var modes: [SessionMode] { compact { if case .modeChanged(let m) = $0 { return m } else { return nil } } }
    var recipeLists: [RecipeListResultPayload] { compact { if case .recipeList(let p) = $0 { return p } else { return nil } } }
    var restarts: Int { compact { if case .sessionRestarted = $0 { return true } else { return nil } }.count }

    /// The terminal event, once the controller's event stream has delivered it.
    func waitForEnd(timeoutMs: Int = 3000) async -> SessionEndInfo? {
        try? await until("the ended event", timeoutMs: timeoutMs) { self.ended != nil }
        return ended
    }
}

/// Poll `condition` every 10 ms until it holds; throws after `timeoutMs`.
func until(_ what: String, timeoutMs: Int = 10_000, _ condition: @Sendable () async -> Bool) async throws {
    let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
    while Date() < deadline {
        if await condition() { return }
        try await Task.sleep(nanoseconds: 10_000_000)
    }
    if await condition() { return }
    throw LiveError("timed out after \(timeoutMs) ms waiting for \(what)")
}

func sleepMs(_ ms: Int) async {
    try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000)
}

func nowMs() -> Timestamp { Timestamp((Date().timeIntervalSince1970 * 1000).rounded()) }

/// Soft assertions for one scenario: every failure is collected, the scenario keeps going.
final class Expect: @unchecked Sendable {
    private let lock = NSLock()
    private var failed: [String] = []
    private var count = 0

    func check(_ condition: Bool, _ what: @autoclosure () -> String) {
        lock.withLock {
            count += 1
            if !condition { failed.append(what()) }
        }
    }

    func equal<T: Equatable>(_ actual: T, _ expected: T, _ what: String) {
        check(actual == expected, "\(what): expected \(expected), got \(actual)")
    }

    func fail(_ what: String) { lock.withLock { failed.append(what) } }
    var failures: [String] { lock.withLock { failed } }
    var checks: Int { lock.withLock { count } }
}

/// Which WebSocket transport the scenarios run on.
enum TransportChoice: String {
    /// `URLSessionWebSocketTransport`, the transport the app ships.
    case urlSession = "urlsession"
    /// `PosixWebSocketTransport`, the test-only fallback for Linux without WebSocket support in libcurl.
    case posix

    var factory: any TransportFactory {
        switch self {
        case .urlSession: return URLSessionWebSocketTransport()
        case .posix: return PosixWebSocketTransport()
        }
    }

    /// `FREEFALL_LIVE_TRANSPORT` if set. Otherwise URLSession on Apple platforms and the
    /// test-only POSIX transport on Linux.
    ///
    /// Linux needs the fallback for two reasons, both in Foundation rather than in FreefallCore:
    /// stock libcurl builds (e.g. Ubuntu 24.04) have no WebSocket support, so the task cannot
    /// connect at all; and with a WebSocket-enabled libcurl, swift-corelibs-foundation 6.0
    /// loses a message that is immediately followed by the close frame (see `lossyClose`).
    static func choose(for url: URL) async throws -> TransportChoice {
        if let forced = ProcessInfo.processInfo.environment["FREEFALL_LIVE_TRANSPORT"], !forced.isEmpty {
            guard let choice = TransportChoice(rawValue: forced) else { throw LiveError("FREEFALL_LIVE_TRANSPORT must be urlsession or posix") }
            if choice == .urlSession {
                do {
                    let probe = try await URLSessionWebSocketTransport(connectTimeoutMs: 3000).connect(to: TransportEndpoint(url: url))
                    await probe.close(code: .normal, reason: nil)
                } catch {
                    throw LiveError("FREEFALL_LIVE_TRANSPORT=urlsession, but URLSessionWebSocketTask cannot open \(url.scheme ?? "ws"):// here (\(error)). On Linux, Foundation needs a libcurl built with WebSocket support (put one on LD_LIBRARY_PATH).")
                }
            }
            return choice
        }
        #if os(Linux)
        return .posix
        #else
        return .urlSession
        #endif
    }

    /// True where the platform's WebSocket task can drop the last message before a close frame
    /// (swift-corelibs-foundation: `receive()` fails with -1005 although the frame arrived).
    /// The gateway's final messages (`session.ended`, a fatal `error`) are exactly that case,
    /// so scenarios do not insist on seeing them on this combination.
    var lossyClose: Bool {
        #if os(Linux)
        return self == .urlSession
        #else
        return false
        #endif
    }
}

/// Where the gateway and the harness are.
struct LiveEnvironment {
    let wsURL: URL
    let control: Control
    let token: String
    let workspaceId: String
    let filter: Set<String>
    var transport: TransportChoice = .urlSession

    static func fromProcess() throws -> LiveEnvironment {
        let env = ProcessInfo.processInfo.environment
        func need(_ name: String) throws -> String {
            guard let value = env[name], !value.isEmpty else {
                throw LiveError("\(name) is not set; run through `pnpm --filter @freefall/swift-live test` (or `serve`)")
            }
            return value
        }
        guard let ws = URL(string: try need("FREEFALL_LIVE_WS_URL")), let control = URL(string: try need("FREEFALL_LIVE_CONTROL_URL")) else {
            throw LiveError("invalid URL in FREEFALL_LIVE_WS_URL / FREEFALL_LIVE_CONTROL_URL")
        }
        let filter = (env["FREEFALL_LIVE_FILTER"] ?? "").split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return LiveEnvironment(wsURL: ws, control: Control(base: control), token: try need("FREEFALL_LIVE_TOKEN"), workspaceId: try need("FREEFALL_LIVE_WORKSPACE"), filter: Set(filter))
    }
}

/// One real `SessionController` wired to the real WebSocket transport and the simulated Mac.
final class Live: @unchecked Sendable {
    let env: LiveEnvironment
    let task: TaskInfo
    let problems = Problems()
    let recorder = Recorder()
    let transport: TappedTransport
    let mac: SimMac
    let executor: SimExecutor
    let confirmation = ScriptedConfirmation()
    let overlays = RecordingOverlays()
    let capture = ManualAudioCapture()
    let player = CollectingAudioPlayer()
    let controller: SessionController
    var control: Control { env.control }

    /// Select `taskId` on the harness (fresh desktop + scripted planner) and build a controller for it.
    init(env: LiveEnvironment, taskId: String, dispatchMs: Int = 5, token: String? = nil) async throws {
        self.env = env
        task = try await env.control.post("/task", ["taskId": taskId])
        transport = TappedTransport(inner: env.transport.factory, problems: problems)
        mac = SimMac(control: env.control, problems: problems)
        executor = SimExecutor(control: env.control, confirmation: confirmation, dispatchMs: dispatchMs)
        let token = token ?? env.token
        let configuration = SessionConfiguration(
            endpoint: TransportEndpoint(url: env.wsURL),
            authTokenProvider: { token },
            workspaceId: env.workspaceId,
            locale: .auto,
            mode: .act,
            client: ClientInfo(appVersion: "0.1.0-live", osVersion: "14.5", display: .init(w: 1440, h: 900, scale: 2)),
            capabilities: ClientCapabilities(accessibility: true, screenRecording: false, microphone: true)
        )
        let dependencies = SessionDependencies(
            accessibility: mac,
            settle: mac,
            executor: executor,
            input: IdleInputMonitor(),
            overlays: overlays,
            confirmation: confirmation,
            audioCapture: capture,
            audioPlayer: player,
            transport: transport
        )
        controller = SessionController(configuration: configuration, dependencies: dependencies)
        recorder.attach(controller.events)
    }

    func wire() async throws -> WireStats { try await control.post("/wire") }

    func checks(outcome: String) async throws -> TaskChecks {
        let overlays = try await overlays.shown.flatMap(\.items).map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) }
        return try await control.post("/checks", ["outcome": outcome, "spoken": recorder.said.map(\.text), "overlays": overlays])
    }

    /// Wait until the scripted task is over: a terminal `plan.update` and nothing left running locally.
    func finished(timeoutMs: Int = 15_000) async throws {
        let recorder = self.recorder
        let controller = self.controller
        try await until("the task to finish (last plan reason: \(String(describing: recorder.lastPlanReason)))", timeoutMs: timeoutMs) {
            guard let reason = recorder.lastPlanReason, [.completed, .cancelled, .failed].contains(reason) else { return false }
            let state = await controller.state
            return state == .listening && recorder.started.count == recorder.results.count
        }
    }

    /// Checks every scenario shares: nothing undecodable or stripped in either direction,
    /// no protocol errors from the gateway, exactly one result per action request.
    func verifyWire(_ t: Expect, expectReplays: Bool = false) async throws {
        let stats = try await wire()
        if ProcessInfo.processInfo.environment["FREEFALL_LIVE_VERBOSE"] != nil {
            let sent = stats.types.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
            let received = transport.inboundTypes.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
            print("      client -> gateway: \(sent) | replayed=\(stats.replayed) sockets=\(stats.connections) audioIn=\(stats.media.audioIn)")
            print("      gateway -> client: \(received) | binary=\(transport.inboundBinaryFrames)")
            if ProcessInfo.processInfo.environment["FREEFALL_LIVE_VERBOSE"] == "2" {
                for event in recorder.events {
                    switch event {
                    case .actionStarted(let p): print("        started \(p.actionId) \(p.action.typeName) confirm=\(p.requiresConfirmation) \(p.confirmationSeconds)s")
                    case .actionFinished(let r): print("        finished \(r.actionId) \(r.status.rawValue) \(r.error?.code.rawValue ?? "")")
                    case .agentSaid(let p): print("        say [\(p.actionId ?? "-")] \(p.text.prefix(70))")
                    case .planUpdated(let p): print("        plan \(p.reason.rawValue) rev \(p.revision)")
                    case .agentState(let s): print("        agent.state \(s.rawValue)")
                    case .stateChanged(let s): print("        state \(s.rawValue)")
                    case .ready(let r): print("        ready resumed=\(r.resumed) lastClientSeq=\(r.lastClientSeq)")
                    case .connectionLost: print("        connectionLost")
                    case .reconnected(let a, let ms): print("        reconnected attempts=\(a) \(Int(ms))ms")
                    default: break
                    }
                }
                print("        prompts: \(confirmation.prompted.map(\.actionId)) dismissed: \(confirmation.dismissedIds)")
            }
            print("      results: \(recorder.results.map { "\($0.status.rawValue)\($0.error.map { "(\($0.code.rawValue))" } ?? "")" }.joined(separator: " "))")
        }
        for violation in stats.violations {
            t.fail("gateway-side wire violation [\(violation.kind)] \(violation.type ?? ""): \(violation.detail)")
        }
        for problem in problems.drain() { t.fail("client-side: \(problem)") }
        for error in recorder.serverErrors { t.fail("gateway answered error \(error.code.rawValue): \(error.message)") }
        for warning in recorder.warnings { t.fail("controller warning: \(warning)") }
        let requested = recorder.started.map(\.actionId)
        t.equal(Set(requested).count, requested.count, "action ids are unique")
        for id in requested {
            t.equal(stats.results[id]?.count ?? 0, 1, "action.result messages on the wire for \(id)")
        }
        t.equal(stats.results.count, requested.count, "results on the wire vs. requests started")
        if !expectReplays { t.equal(stats.replayed, 0, "replayed client messages") }
    }
}
