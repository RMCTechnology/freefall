import Foundation
import FreefallCore

/// Problems found while the real client talked to the real gateway; any entry fails the run.
final class Problems: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [String] = []

    func add(_ item: String) {
        lock.withLock { if items.count < 200 { items.append(item) } }
    }

    func drain() -> [String] {
        lock.withLock {
            defer { items = [] }
            return items
        }
    }
}

// MARK: - Transport tap

/// A transport (the real `URLSessionWebSocketTransport` where it can connect,
/// see `TransportChoice`) with every inbound frame inspected:
/// a text frame must decode as a `ServerMessage` and survive a Codable round
/// trip without losing fields; a binary frame must decode as a media frame.
/// (`SessionClient` skips undecodable messages silently, so without this a
/// protocol mismatch would only show up as a hang.)
final class TappedTransport: TransportFactory, @unchecked Sendable {
    private let inner: any TransportFactory
    private let problems: Problems
    private let lock = NSLock()
    private var opened = 0
    private var types: [String: Int] = [:]
    private var binaryFrames = 0

    init(inner: any TransportFactory, problems: Problems) {
        self.inner = inner
        self.problems = problems
    }

    var connectionsOpened: Int { lock.withLock { opened } }
    var inboundTypes: [String: Int] { lock.withLock { types } }
    var inboundBinaryFrames: Int { lock.withLock { binaryFrames } }

    func connect(to endpoint: TransportEndpoint) async throws -> any TransportConnection {
        let connection = try await inner.connect(to: endpoint)
        lock.withLock { opened += 1 }
        return TappedConnection(inner: connection) { [weak self] message in self?.inspect(message) }
    }

    private func inspect(_ message: TransportMessage) {
        switch message {
        case .binary(let data):
            lock.withLock { binaryFrames += 1 }
            do {
                let frame = try MediaFrame.decode(data)
                if frame.kind != .audioOut { problems.add("gateway sent a binary frame of kind \(frame.kind)") }
            } catch {
                problems.add("undecodable binary frame (\(data.count) bytes): \(error)")
            }
        case .text(let text):
            let raw = try? JSONSerialization.jsonObject(with: Data(text.utf8))
            let type = (raw as? [String: Any])?["type"] as? String ?? "?"
            lock.withLock { types[type, default: 0] += 1 }
            switch MessageCodec.decodeServerMessage(text) {
            case .ok(let decoded):
                guard let raw,
                      let again = try? MessageCodec.encodeData(decoded),
                      let mirrored = try? JSONSerialization.jsonObject(with: again)
                else {
                    problems.add("\(type): could not re-encode")
                    return
                }
                for path in droppedPaths(raw: raw, mirrored: mirrored) {
                    problems.add("\(type): Swift mirror drops \(path)")
                }
            case .failure(let reason, let error, _):
                problems.add("\(type): Swift could not decode a gateway message (\(reason)): \(error)")
            }
        }
    }
}

final class TappedConnection: TransportConnection, @unchecked Sendable {
    let incoming: AsyncThrowingStream<TransportMessage, Error>
    private let inner: any TransportConnection

    init(inner: any TransportConnection, inspect: @escaping @Sendable (TransportMessage) -> Void) {
        self.inner = inner
        let source = inner.incoming
        incoming = AsyncThrowingStream(bufferingPolicy: .unbounded) { continuation in
            let pump = Task {
                do {
                    for try await message in source {
                        inspect(message)
                        continuation.yield(message)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in pump.cancel() }
        }
    }

    func send(_ message: TransportMessage) async throws { try await inner.send(message) }
    func close(code: TransportCloseCode, reason: String?) async { await inner.close(code: code, reason: reason) }
}

// MARK: - The simulated Mac (lives in the Node harness)

/// `AccessibilityReader` + `SettleDetector` backed by the harness' simulated
/// desktop. Snapshots arrive as protocol JSON and go through the real Swift
/// Codable mirror on the way in and out.
actor SimMac: AccessibilityReader, SettleDetector {
    private let control: Control
    private let problems: Problems
    private var sink: (any ObservationSink)?
    private var counter = 0
    private let settleMs: Int
    private(set) var snapshotsTaken = 0

    init(control: Control, problems: Problems, settleMs: Int = 30) {
        self.control = control
        self.problems = problems
        self.settleMs = settleMs
    }

    private func fetchSnapshot() async throws -> AXSnapshot {
        counter += 1
        let data = try await control.postRaw("/ax/snapshot", ["snapshotId": "swift-ax-\(counter)"])
        let snapshot = try JSONDecoder().decode(AXSnapshot.self, from: data)
        snapshotsTaken += 1
        if let raw = try? JSONSerialization.jsonObject(with: data),
           let again = try? JSONEncoder().encode(snapshot),
           let mirrored = try? JSONSerialization.jsonObject(with: again) {
            for path in droppedPaths(raw: raw, mirrored: mirrored).prefix(5) {
                problems.add("AXSnapshot: Swift mirror drops \(path)")
            }
        }
        return snapshot
    }

    private struct NodeBox: Decodable { let node: AXNode? }

    func frontmostApp() async -> AppContext? { try? await fetchSnapshot().app }

    func snapshot(_ request: AxSnapshotRequest) async throws -> AXSnapshot { try await fetchSnapshot() }

    func node(ref: AxRef) async -> AXNode? {
        (try? await control.post("/ax/node", ["ref": ref], as: NodeBox.self))?.node
    }

    func focusedNode() async -> AXNode? {
        (try? await control.post("/ax/focused", as: NodeBox.self))?.node
    }

    /// The screen changed on its own (the user did something): publish it as the AX observer would.
    func publishCurrentScreen() async {
        guard let sink, let snapshot = try? await fetchSnapshot() else { return }
        await sink.publishObservation(.snapshot(snapshot, requestId: nil))
    }

    func startObserving(sink: any ObservationSink) async { self.sink = sink }
    func stopObserving() async { sink = nil }
    func updatePolicy(_ policy: EffectivePolicy) async {}

    func waitForSettle(actionId: String?, timeoutMs: Int) async -> SettleReport {
        let started = Date()
        try? await Task.sleep(nanoseconds: UInt64(settleMs) * 1_000_000)
        var snapshotId: String?
        if let snapshot = try? await fetchSnapshot(), let sink {
            await sink.publishObservation(.snapshot(snapshot, requestId: nil))
            snapshotId = snapshot.snapshotId
        }
        let now = Date()
        return SettleReport(
            settledAt: Timestamp((now.timeIntervalSince1970 * 1000).rounded()),
            durationMs: now.timeIntervalSince(started) * 1000,
            signal: .ax,
            snapshotId: snapshotId
        )
    }
}

/// `ActionExecutor` that applies actions to the harness' simulated desktop.
actor SimExecutor: ActionExecutor {
    private let control: Control
    private let confirmation: ScriptedConfirmation
    private var halted = false
    private var dispatchMs: Int
    private(set) var applied: [String] = []
    private(set) var haltCount = 0

    init(control: Control, confirmation: ScriptedConfirmation, dispatchMs: Int = 5) {
        self.control = control
        self.confirmation = confirmation
        self.dispatchMs = dispatchMs
    }

    func setDispatchMs(_ ms: Int) { dispatchMs = ms }

    func execute(_ action: Action, context: ActionContext) async throws -> ActionOutcome {
        if halted { throw CancellationError() }
        try await Task.sleep(nanoseconds: UInt64(dispatchMs) * 1_000_000)
        try Task.checkCancellation()
        if halted { throw CancellationError() }
        let actionJSON = try JSONSerialization.jsonObject(with: JSONEncoder().encode(action))
        let outcome: ApplyOutcome = try await control.post("/action/apply", [
            "actionId": context.actionId,
            "action": actionJSON,
            "confirmed": confirmation.wasPrompted(context.actionId),
        ])
        applied.append(context.actionId)
        guard outcome.status == "ok" else {
            let code = outcome.error.flatMap { ActionErrorCode(rawValue: $0.code) } ?? .internal
            throw ActionError(code: code, message: outcome.error?.message ?? "simulated failure")
        }
        return ActionOutcome(resolvedBy: outcome.resolvedBy.flatMap(ResolvedBy.init(rawValue:)))
    }

    func halt() async {
        halted = true
        haltCount += 1
    }

    func resume() async { halted = false }
}

struct IdleInputMonitor: InputMonitor {
    func start(sink: any InputEventSink) async throws {}
    func stop() async {}
}

actor RecordingOverlays: OverlayPresenter {
    private(set) var activities: [AgentActivity] = []
    private(set) var shown: [OverlayShowPayload] = []
    private(set) var clears = 0
    private var onShow: (@Sendable (OverlayShowPayload) async -> Void)?

    func setOnShow(_ handler: @escaping @Sendable (OverlayShowPayload) async -> Void) { onShow = handler }

    func show(_ overlay: OverlayShowPayload) async {
        shown.append(overlay)
        if let onShow {
            // The "user" reacts on their own time, not inside the controller's message loop.
            Task { await onShow(overlay) }
        }
    }

    func clear(overlayId: String?) async { clears += 1 }
    func setActivity(_ activity: AgentActivity) async { activities.append(activity) }
}

/// What the "user" does at the confirmation pill.
enum ConfirmationScript: Sendable {
    /// Do nothing: the countdown runs out (countdown mode approves).
    case wait
    /// Click approve / deny after a short reaction time.
    case approve
    case deny
}

final class ScriptedConfirmation: ConfirmationPresenter, @unchecked Sendable {
    private let lock = NSLock()
    private var script: ConfirmationScript = .wait
    private var prompts: [ConfirmationPrompt] = []
    private var dismissed: [String] = []
    private let reactionMs: UInt64 = 60

    func set(_ script: ConfirmationScript) { lock.withLock { self.script = script } }
    var prompted: [ConfirmationPrompt] { lock.withLock { prompts } }
    var dismissedIds: [String] { lock.withLock { dismissed } }
    func wasPrompted(_ actionId: String) -> Bool { lock.withLock { prompts.contains { $0.actionId == actionId } } }

    func present(_ prompt: ConfirmationPrompt) async -> ConfirmationDecision? {
        let script = lock.withLock { () -> ConfirmationScript in
            prompts.append(prompt)
            return self.script
        }
        switch script {
        case .wait:
            // Stay up until the controller cancels us (countdown elapsed or resolved elsewhere).
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000)
            }
            return nil
        case .approve, .deny:
            do {
                try await Task.sleep(nanoseconds: reactionMs * 1_000_000)
            } catch {
                return nil
            }
            if case .approve = script { return .approve(via: .click) }
            return .deny(via: .click)
        }
    }

    func dismiss(actionId: String) async { lock.withLock { dismissed.append(actionId) } }
}

/// Microphone stand-in; the scenario pushes VAD events and frames into the sink itself.
actor ManualAudioCapture: AudioCapture {
    private(set) var sink: (any AudioCaptureSink)?
    func start(sink: any AudioCaptureSink) async throws { self.sink = sink }
    func stop() async { sink = nil }
    func setMuted(_ muted: Bool) async {}
}

actor CollectingAudioPlayer: AudioPlayer {
    private(set) var frames: [MediaFrame] = []
    private(set) var stopped: [UInt32] = []
    func enqueue(_ frame: MediaFrame) async { frames.append(frame) }
    func stop(streamId: UInt32) async { stopped.append(streamId) }
    func stopAll() async {}
    func frames(of streamId: UInt32) -> [MediaFrame] { frames.filter { $0.streamId == streamId } }
}
