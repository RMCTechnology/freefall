import Foundation

/// Client session state shown by the app (status pill, menu, border).
///
/// ```
/// idle -> connecting -> listening <-> planning <-> acting <-> awaitingConfirmation
///                          ^  |                                     |
///                          |  +--------- takeover --> pausedByUser <+
///                          +---- user.resume ------------+
/// any active state -- socket drop --> reconnecting -- session.ready --> (previous)
/// any state -- user.stop / session.ended / fatal error --> ended
/// ```
public enum SessionState: String, Sendable, CaseIterable {
    /// Not started.
    case idle
    /// Connecting and performing the `session.start` handshake.
    case connecting
    /// Ready; waiting for the user (the agent may be speaking).
    case listening
    /// The agent is thinking about the next step.
    case planning
    /// An action is being executed (or queued for execution).
    case acting
    /// A confirmation pause is running (FR-14).
    case awaitingConfirmation
    /// The user took over (FR-13); no agent input until resumed.
    case pausedByUser
    /// The connection dropped; resuming (NFR-06).
    case reconnecting
    /// Terminal.
    case ended
}

/// How a session ended.
public enum SessionEndInfo: Sendable, Hashable {
    /// The user stopped it (button, Esc twice, hotkey, voice, menu).
    case userStopped(StopSource)
    /// The gateway ended it.
    case server(SessionEndedPayload)
    /// The gateway sent a fatal error (e.g. unauthorized, quota exhausted).
    case fatal(ErrorPayload)
    /// Reconnecting failed within the resume window.
    case connectionLost
    /// `start()` failed before the session was ready (content-free description).
    case startFailed(String)
}

/// Events for the app UI, in order.
public enum SessionEvent: Sendable {
    case stateChanged(SessionState)
    case ready(SessionReadyPayload)
    case agentState(AgentStateValue)
    case modeChanged(SessionMode)
    /// Live caption; `isFinal` for `transcript.final`.
    case transcript(utteranceId: String, text: String, lang: Lang?, isFinal: Bool)
    /// Agent speech text (captions, log). Screen-derived content is never in here.
    case agentSaid(AgentSayPayload)
    case agentSpeechCancelled(utteranceId: String)
    case planUpdated(PlanUpdatePayload)
    case actionStarted(ActionRequestPayload)
    case actionFinished(ActionResultBody)
    case takeover(TakeoverSource)
    case resumedByUser
    case usageWarning(UsageWarningPayload)
    case guardVeto(GuardVetoPayload)
    /// Suspicious screen text; answer with `respondToInjection`.
    case injectionAlert(InjectionAlertPayload)
    case recipeList(RecipeListResultPayload)
    case recipeSaved(RecipeSavedPayload)
    case recipeDeleted(RecipeDeletedPayload)
    case serverError(ErrorPayload)
    case connectionLost
    case reconnected(attempts: Int, elapsedMs: Double)
    /// Resume failed and a new session replaced the old one.
    case sessionRestarted
    /// A platform component failed (content-free description).
    case warning(String)
    case ended(SessionEndInfo)
}

/// Platform components the controller drives.
public struct SessionDependencies: Sendable {
    public var accessibility: any AccessibilityReader
    public var settle: any SettleDetector
    public var executor: any ActionExecutor
    public var input: any InputMonitor
    public var overlays: any OverlayPresenter
    public var confirmation: any ConfirmationPresenter
    public var screen: (any ScreenStreamer)?
    public var audioCapture: (any AudioCapture)?
    public var audioPlayer: (any AudioPlayer)?
    public var dom: (any DomSnapshotProvider)?
    public var transport: any TransportFactory
    public var clock: any FreefallClock

    public init(
        accessibility: any AccessibilityReader,
        settle: any SettleDetector,
        executor: any ActionExecutor,
        input: any InputMonitor,
        overlays: any OverlayPresenter,
        confirmation: any ConfirmationPresenter,
        screen: (any ScreenStreamer)? = nil,
        audioCapture: (any AudioCapture)? = nil,
        audioPlayer: (any AudioPlayer)? = nil,
        dom: (any DomSnapshotProvider)? = nil,
        transport: any TransportFactory,
        clock: any FreefallClock = SystemClock()
    ) {
        self.accessibility = accessibility
        self.settle = settle
        self.executor = executor
        self.input = input
        self.overlays = overlays
        self.confirmation = confirmation
        self.screen = screen
        self.audioCapture = audioCapture
        self.audioPlayer = audioPlayer
        self.dom = dom
        self.transport = transport
        self.clock = clock
    }
}

/// Tunables of the controller.
public struct SessionControllerOptions: Sendable, Hashable {
    /// Two Esc presses within this window stop the session (FR-01).
    public var escapeTwiceWindowMs: Double
    /// After `user.stop`, wait this long for `session.ended` before closing.
    public var stopGraceMs: Int
    /// Countdown used when the server asks for confirmation with 0 seconds.
    public var defaultConfirmationSeconds: Int

    public init(escapeTwiceWindowMs: Double = 600, stopGraceMs: Int = 1000, defaultConfirmationSeconds: Int = ActionLimits.defaultConfirmationSeconds) {
        self.escapeTwiceWindowMs = escapeTwiceWindowMs
        self.stopGraceMs = stopGraceMs
        self.defaultConfirmationSeconds = defaultConfirmationSeconds
    }
}

/// The client session state machine.
///
/// Owns the `SessionClient` (connection, sequencing, resume) and drives the
/// platform components: executes `action.request`s one at a time through the
/// `ActionExecutor` after the local policy check and, when required, a
/// confirmation pause; answers `perception.request`s; plays agent audio and
/// stops it locally on barge-in; pauses on physical user input (takeover) and
/// stops on Esc twice. Guarantees exactly one `action.result` per
/// `action.request`.
public actor SessionController: ObservationSink, FrameSink, InputEventSink, AudioCaptureSink {
    /// UI events; single consumer. Finishes after `.ended`.
    public nonisolated let events: AsyncStream<SessionEvent>
    private let eventsContinuation: AsyncStream<SessionEvent>.Continuation

    private let client: SessionClient
    private let deps: SessionDependencies
    private let options: SessionControllerOptions
    private let capabilities: ClientCapabilities
    private var clock: any FreefallClock { deps.clock }

    private enum Lifecycle: Equatable { case idle, connecting, active, reconnecting, ended }

    private var lifecycle: Lifecycle = .idle
    private var agentState: AgentStateValue = .idle
    private var mode: SessionMode
    private var policy: ClientPolicy
    private var limiter = ActionRateLimiter()
    private var limits: SessionLimits = .default
    private var paused = false
    private var stopping = false
    private var stopSource: StopSource?
    private var muted = false
    private var publishedState: SessionState = .idle
    private var publishedActivity: AgentActivity = .inactive
    private var activityChain: Task<Void, Never>?
    private var eventLoop: Task<Void, Never>?
    private let readySignal = OneShot<Void>()
    private let endedSignal = OneShot<Void>()
    private var lastEscapeAt: Double?
    private var peripheralsStarted = false

    // Actions
    private struct QueuedAction: Sendable {
        let request: ActionRequestPayload
        let receivedAt: Double
    }

    private enum Stage: Equatable { case checking, confirming, executing, settling }

    private enum ConfirmationOutcome: Sendable {
        case client(ConfirmationDecision)
        case countdownElapsed
        case server(approved: Bool)
        case timedOut
        case cancelled
    }

    private struct RunningAction {
        let request: ActionRequestPayload
        var task: Task<Void, Never>?
        var stage: Stage = .checking
        var gate: OneShot<ConfirmationOutcome>?
        /// The result was already sent (cancelled); the task is winding down.
        var abandoned = false
    }

    private var queue: [QueuedAction] = []
    private var current: RunningAction?
    private var completedIds = Set<String>()
    private var completedOrder: [String] = []

    // Audio
    private var playingStreams: [UInt32: Bool] = [:]
    private var speechStreams: [String: UInt32] = [:]
    private var stoppedStreams = Set<UInt32>()
    private var localUtterances: [UInt32: String] = [:]

    // DOM snapshots relayed from the extension, by tab.
    private var domSnapshots: [Int: DomSnapshot] = [:]

    /// - Parameters:
    ///   - configuration: connection and session parameters.
    ///   - dependencies: platform components (fakes in tests).
    ///   - options: controller tunables.
    public init(configuration: SessionConfiguration, dependencies: SessionDependencies, options: SessionControllerOptions = SessionControllerOptions()) {
        self.deps = dependencies
        self.options = options
        self.capabilities = configuration.capabilities
        self.mode = configuration.mode
        self.policy = ClientPolicy(local: configuration.appPolicy)
        self.client = SessionClient(configuration: configuration, transport: dependencies.transport, clock: dependencies.clock)
        var continuation: AsyncStream<SessionEvent>.Continuation!
        events = AsyncStream(bufferingPolicy: .unbounded) { continuation = $0 }
        eventsContinuation = continuation
    }

    // MARK: - Public API

    /// Current state.
    public var state: SessionState { publishedState }
    /// Current mode.
    public var currentMode: SessionMode { mode }
    /// The merged policy enforced locally.
    public var effectivePolicy: EffectivePolicy { policy.effective }

    /// Connect and start the session; returns once `session.ready` was processed
    /// and capture/observation have started.
    public func start() async throws {
        guard lifecycle == .idle else { throw SessionClientError.alreadyStarted }
        lifecycle = .connecting
        refreshState()
        let events = client.events
        eventLoop = Task { [weak self] in
            for await event in events {
                guard let self else { return }
                await self.handleClientEvent(event)
            }
        }
        do {
            try await client.start()
            try await readySignal.value
        } catch {
            // The client's event stream reports the same failure (see `.ended`
            // in `handleClientEvent`); both must name the same reason, whichever
            // runs first: the gateway's error for a refused handshake, otherwise
            // a failed start.
            if case SessionClientError.handshakeRejected(let payload) = error {
                await finalize(.fatal(payload))
            } else {
                await finalize(.startFailed(MessageCodec.describe(error)))
            }
            throw error
        }
    }

    /// End the session (FR-01): cancel actions, send `user.stop`, wait briefly
    /// for `session.ended`, close the socket.
    public func stop(source: StopSource = .button) async {
        guard lifecycle != .ended, lifecycle != .idle, !stopping else { return }
        stopping = true
        stopSource = source
        await deps.executor.halt()
        let via: ConfirmationVia
        switch source {
        case .button, .menu: via = .click
        case .escapeTwice, .hotkey: via = .key
        case .voice: via = .voice
        }
        await cancelEverything(code: .userDenied, message: "Session stopped by the user", confirmationVia: via)
        await client.send(.userStop(UserStopPayload(source: source, at: clock.now())))
        let signal = endedSignal
        _ = try? await withTimeout(milliseconds: options.stopGraceMs, clock: clock) { try await signal.value }
        await client.close()
        await finalize(.userStopped(source))
    }

    /// Send a typed instruction (FR-05). Returns the utterance id, or `nil` if empty or not active.
    @discardableResult
    public func sendText(_ text: String) async -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isLive, !trimmed.isEmpty else { return nil }
        let utteranceId = makeClientId(prefix: "t")
        await client.send(.textInput(TextInputPayload(utteranceId: utteranceId, text: String(trimmed.prefix(4000)))))
        return utteranceId
    }

    /// Switch between acting and teaching (FR-15).
    public func setMode(_ newMode: SessionMode) async {
        guard isLive, newMode != mode else { return }
        mode = newMode
        await client.updatePreferences(mode: newMode)
        if newMode == .teach {
            await cancelEverything(code: .policyDenied, message: "Switched to teaching mode", confirmationVia: .click)
        } else {
            await deps.overlays.clear(overlayId: nil)
        }
        await client.send(.modeSet(ModeSetPayload(mode: newMode)))
        emit(.modeChanged(newMode))
        refreshState()
    }

    /// Change the session locale (FR-04).
    public func setLocale(_ locale: SessionLocale) async {
        guard isLive else { return }
        await client.updatePreferences(locale: locale)
        await client.send(.localeSet(LocaleSetPayload(locale: locale)))
    }

    /// Mute or unmute the microphone.
    public func setMuted(_ muted: Bool) async {
        guard isLive, muted != self.muted else { return }
        self.muted = muted
        await deps.audioCapture?.setMuted(muted)
        await client.send(.audioControl(AudioControlPayload(event: muted ? .mute : .unmute, at: clock.now())))
    }

    /// Hand control back to the agent after a takeover.
    public func resumeAfterTakeover() async {
        guard isLive, paused else { return }
        paused = false
        await deps.executor.resume()
        await client.send(.userResume(UserResumePayload(at: clock.now())))
        emit(.resumedByUser)
        refreshState()
        // The user may have changed the screen: send fresh state.
        await sendSnapshot(scope: .focusedWindow, requestId: nil)
    }

    /// Answer an `injection.alert`.
    public func respondToInjection(alertId: String, proceed: Bool, via: InjectionResponseVia) async {
        guard isLive else { return }
        await client.send(.injectionResponse(InjectionResponsePayload(alertId: alertId, proceed: proceed, via: via)))
    }

    /// Request the user's recipes; the answer arrives as `.recipeList`.
    @discardableResult
    public func listRecipes() async -> String {
        let requestId = makeClientId(prefix: "r")
        await client.send(.recipeList(RecipeListPayload(requestId: requestId)))
        return requestId
    }

    /// Save the current session's task as a recipe (FR-16).
    @discardableResult
    public func saveRecipe(name: String, description: String? = nil, params: [RecipeParam]? = nil) async -> String {
        let requestId = makeClientId(prefix: "r")
        await client.send(.recipeSave(RecipeSavePayload(requestId: requestId, name: name, description: description, params: params)))
        return requestId
    }

    /// Run a recipe by id or name.
    @discardableResult
    public func runRecipe(recipeId: String? = nil, name: String? = nil, args: RecipeArgs = [:]) async -> String? {
        guard recipeId != nil || name != nil else { return nil }
        let requestId = makeClientId(prefix: "r")
        await client.send(.recipeRun(RecipeRunPayload(requestId: requestId, recipeId: recipeId, name: name, args: args)))
        return requestId
    }

    /// Delete a recipe.
    @discardableResult
    public func deleteRecipe(recipeId: String) async -> String {
        let requestId = makeClientId(prefix: "r")
        await client.send(.recipeDelete(RecipeDeletePayload(requestId: requestId, recipeId: recipeId)))
        return requestId
    }

    /// Relay a DOM snapshot from the browser-extension bridge (sanitised, re-sequenced).
    public func relayDomObservation(_ snapshot: DomSnapshot, requestId: String? = nil) async {
        guard isLive else { return }
        var snapshot = snapshot
        snapshot.root = snapshot.root.sanitizedForUpload()
        domSnapshots[snapshot.tabId] = snapshot
        if domSnapshots.count > 16, let oldest = domSnapshots.values.min(by: { $0.capturedAt < $1.capturedAt }) {
            domSnapshots.removeValue(forKey: oldest.tabId)
        }
        await client.send(.observationDom(ObservationDomPayload(snapshot: snapshot, requestId: requestId)))
    }

    // MARK: - Sinks

    public func publishObservation(_ observation: ObservationAxPayload) async {
        // Observations describe current state: while reconnecting they are
        // dropped (not replayed) and a fresh snapshot follows the resume.
        guard lifecycle == .active else { return }
        switch observation {
        case let .snapshot(snapshot, requestId):
            await client.send(.observationAx(.snapshot(sanitize(snapshot), requestId: requestId)))
        case let .diff(diff, requestId):
            if let app = diff.app, !policy.isAppAllowed(app.bundleId) { return }
            await client.send(.observationAx(.diff(sanitize(diff), requestId: requestId)))
        }
    }

    public func publishFrame(_ meta: FrameMeta, jpeg: Data) async {
        guard lifecycle == .active, policy.effective.allowFrameStreaming else { return }
        if let app = meta.app, !policy.isAppAllowed(app.bundleId) { return }
        await client.sendFrame(meta, jpeg: jpeg)
    }

    public func handleInput(_ event: InputEvent) async {
        guard isLive, !stopping else { return }
        switch event {
        case let .physicalInput(source, at, haltLatencyMs):
            await takeover(source: source, at: at, haltLatencyMs: haltLatencyMs)
        case .escapeKey(let at):
            await handleEscape(at: at)
        }
    }

    public func handleAudioCapture(_ event: AudioCaptureEvent) async {
        guard isLive else { return }
        switch event {
        case let .speechStarted(streamId, at):
            let utteranceId = makeClientId(prefix: "u")
            localUtterances[streamId] = utteranceId
            await client.send(.audioControl(AudioControlPayload(event: .vadStart, utteranceId: utteranceId, streamId: Int(streamId), at: at)))
            // Barge-in (FR-03): stop interruptible agent speech locally, without waiting for the server.
            for (stream, interruptible) in playingStreams where interruptible {
                playingStreams.removeValue(forKey: stream)
                markStopped(stream)
                await deps.audioPlayer?.stop(streamId: stream)
            }
        case let .speechEnded(streamId, at):
            let utteranceId = localUtterances.removeValue(forKey: streamId)
            await client.send(.audioControl(AudioControlPayload(event: .vadEnd, utteranceId: utteranceId, streamId: Int(streamId), at: at)))
        case .frame(let frame):
            guard !muted, frame.kind == .audioIn else { return }
            await client.sendMedia(frame)
        }
    }

    // MARK: - Client events

    private func handleClientEvent(_ event: SessionClientEvent) async {
        switch event {
        case .ready(let ready):
            await onReady(ready)
        case .message(let message):
            await handleServer(message.body)
        case .media(let frame):
            await handleAudioOut(frame)
        case .connectionLost:
            guard lifecycle == .active else { return }
            lifecycle = .reconnecting
            emit(.connectionLost)
            refreshState()
        case let .reconnected(attempts, elapsedMs):
            emit(.reconnected(attempts: attempts, elapsedMs: elapsedMs))
        case .restarted:
            // The old session is gone server-side: its actions need no results.
            abandonAllActions()
            if paused {
                paused = false
                await deps.executor.resume()
            }
            emit(.sessionRestarted)
            refreshState()
        case .ended(let reason):
            switch reason {
            case .closedByClient:
                // While connecting, the client closes itself only because the start
                // failed; `start()` reports why. It is not the user stopping.
                guard lifecycle != .connecting else { return }
                await finalize(.userStopped(stopSource ?? .button))
            case .serverEnded(let payload): await finalize(stopSource.map { .userStopped($0) } ?? .server(payload))
            case .fatalError(let payload): await finalize(.fatal(payload))
            case .resumeWindowExpired: await finalize(.connectionLost)
            }
        }
    }

    private func onReady(_ ready: SessionReadyPayload) async {
        lifecycle = .active
        policy.update(server: ready.policy)
        limits = ready.limits
        limiter.maxPerMinute = max(1, ready.limits.maxActionsPerMinute)
        if mode != ready.mode {
            mode = ready.mode
            emit(.modeChanged(mode))
        }
        await deps.accessibility.updatePolicy(policy.effective)
        emit(.ready(ready))
        refreshState()
        if !peripheralsStarted {
            peripheralsStarted = true
            await startPeripherals()
        }
        // Initial state, or fresh state after a reconnect (observations are not
        // queued while disconnected, so the server's AX chain must restart).
        await sendSnapshot(scope: .focusedWindow, requestId: nil)
        readySignal.succeed(())
    }

    private func startPeripherals() async {
        await deps.accessibility.startObserving(sink: self)
        do {
            try await deps.input.start(sink: self)
        } catch {
            emit(.warning("input monitor unavailable"))
        }
        if let capture = deps.audioCapture {
            do {
                try await capture.start(sink: self)
            } catch {
                emit(.warning("microphone unavailable"))
            }
        }
    }

    private func handleServer(_ body: ServerBody) async {
        switch body {
        case .agentState(let payload):
            agentState = payload.state
            emit(.agentState(payload.state))
            refreshState()
        case .transcriptPartial(let p):
            emit(.transcript(utteranceId: p.utteranceId, text: p.text, lang: p.lang, isFinal: false))
        case .transcriptFinal(let p):
            emit(.transcript(utteranceId: p.utteranceId, text: p.text, lang: p.lang, isFinal: true))
        case .agentSay(let p):
            if let stream = p.audioStreamId.flatMap(UInt32.init(exactly:)) {
                speechStreams[p.utteranceId] = stream
                if !stoppedStreams.contains(stream) { playingStreams[stream] = p.interruptible }
            }
            emit(.agentSaid(p))
        case .agentSayCancel(let p):
            if let stream = speechStreams.removeValue(forKey: p.utteranceId) {
                playingStreams.removeValue(forKey: stream)
                markStopped(stream)
                await deps.audioPlayer?.stop(streamId: stream)
            }
            emit(.agentSpeechCancelled(utteranceId: p.utteranceId))
        case .planUpdate(let p):
            emit(.planUpdated(p))
        case .actionRequest(let p):
            await enqueueAction(p)
        case .actionCancel(let p):
            let (code, message) = Self.cancelError(for: p.reason)
            await cancelAction(p.actionId, code: code, message: message, confirmationVia: nil)
        case .confirmationResolve(let p):
            if let running = current, running.request.actionId == p.actionId, let gate = running.gate {
                gate.succeed(.server(approved: p.approved))
            }
        case .perceptionRequest(let p):
            Task { await self.handlePerception(p) }
        case .overlayShow(let p):
            await deps.overlays.show(p)
        case .overlayClear(let p):
            await deps.overlays.clear(overlayId: p.overlayId)
        case .usageWarning(let p):
            emit(.usageWarning(p))
        case .guardVeto(let p):
            emit(.guardVeto(p))
        case .injectionAlert(let p):
            emit(.injectionAlert(p))
        case .recipeListResult(let p):
            emit(.recipeList(p))
        case .recipeSaved(let p):
            emit(.recipeSaved(p))
        case .recipeDeleted(let p):
            emit(.recipeDeleted(p))
        case .error(let p):
            emit(.serverError(p))
        case .sessionReady, .sessionEnded:
            // Handled by SessionClient.
            break
        }
    }

    private func handleAudioOut(_ frame: MediaFrame) async {
        guard !stoppedStreams.contains(frame.streamId), let player = deps.audioPlayer else { return }
        if playingStreams[frame.streamId] == nil { playingStreams[frame.streamId] = true }
        await player.enqueue(frame)
        if frame.isEndOfStream { playingStreams.removeValue(forKey: frame.streamId) }
    }

    private func markStopped(_ stream: UInt32) {
        stoppedStreams.insert(stream)
        if stoppedStreams.count > 256, let any = stoppedStreams.first { stoppedStreams.remove(any) }
    }

    // MARK: - Perception

    private func handlePerception(_ request: PerceptionRequestPayload) async {
        guard isLive else { return }
        switch request {
        case .axSnapshot(let r):
            await sendSnapshot(scope: r.scope, requestId: r.requestId, maxDepth: r.maxDepth, maxNodes: r.maxNodes)
        case .framesStart(let r):
            guard policy.effective.allowFrameStreaming, let screen = deps.screen else { return }
            let upper = max(limits.minFps, min(limits.maxFps, capabilities.maxFps))
            let configuration = FrameStreamConfiguration(
                requestId: r.requestId,
                fps: min(max(r.fps, limits.minFps), upper),
                region: r.region,
                displayId: r.displayId,
                reason: r.reason,
                maskedBundleIds: policy.effective.appBlocklist,
                maxVideoKbps: limits.maxVideoKbps,
                maxFrameBytes: limits.maxBinaryFrameBytes
            )
            do {
                try await screen.start(configuration, sink: self)
            } catch {
                emit(.warning("screen capture unavailable"))
            }
        case .framesStop:
            await deps.screen?.stop()
        case .domSnapshot(let r):
            guard let dom = deps.dom else { return }
            do {
                let snapshot = try await dom.domSnapshot(tabId: r.tabId)
                await relayDomObservation(snapshot, requestId: r.requestId)
            } catch {
                emit(.warning("browser extension unavailable"))
            }
        }
    }

    private func sendSnapshot(scope: AxSnapshotScope, requestId: String?, maxDepth: Int? = nil, maxNodes: Int? = nil) async {
        let request = AxSnapshotRequest(requestId: requestId ?? makeClientId(prefix: "snap"), scope: scope, maxDepth: maxDepth, maxNodes: maxNodes)
        do {
            let snapshot = try await deps.accessibility.snapshot(request)
            guard isLive else { return }
            await client.send(.observationAx(.snapshot(sanitize(snapshot), requestId: requestId)))
        } catch {
            emit(.warning("accessibility snapshot failed"))
        }
    }

    /// Redact secure values, truncate long values and hide blocklisted apps.
    private func sanitize(_ snapshot: AXSnapshot) -> AXSnapshot {
        var snapshot = snapshot
        guard policy.isAppAllowed(snapshot.app.bundleId) else {
            snapshot.root = AXNode(
                ref: "e0",
                role: "AXApplication",
                label: "Content hidden: this app is blocked by policy",
                frame: ScreenRect(x: 0, y: 0, w: 0, h: 0),
                enabled: false
            )
            snapshot.focusedRef = nil
            snapshot.truncated = true
            snapshot.nodeCount = 1
            return snapshot
        }
        snapshot.root = snapshot.root.sanitizedForUpload()
        return snapshot
    }

    private func sanitize(_ diff: AXDiff) -> AXDiff {
        var diff = diff
        diff.changes = diff.changes.map { change in
            switch change {
            case let .add(parentRef, index, node):
                return .add(parentRef: parentRef, index: index, node: node.sanitizedForUpload())
            case let .update(ref, patch):
                var patch = patch
                if patch.secure == true || patch.subrole == "AXSecureTextField" {
                    patch.value = nil
                    patch.valueTruncated = nil
                } else if let value = patch.value, value.count > ObservationLimits.maxValueChars {
                    patch.value = String(value.prefix(ObservationLimits.maxValueChars))
                    patch.valueTruncated = true
                }
                return .update(ref: ref, patch: patch)
            case .remove:
                return change
            }
        }
        return diff
    }

    // MARK: - Actions

    private func enqueueAction(_ request: ActionRequestPayload) async {
        let id = request.actionId
        guard !completedIds.contains(id), current?.request.actionId != id, !queue.contains(where: { $0.request.actionId == id }) else { return }
        if paused {
            // Paused by the user: no new actions until user.resume.
            await sendResult(ActionResultBody(actionId: id, status: .cancelled, error: ActionError(code: .userTakeover, message: "The user has taken over"), latencyMs: 0))
            return
        }
        queue.append(QueuedAction(request: request, receivedAt: clock.uptimeMs()))
        pumpActions()
        refreshState()
    }

    private func pumpActions() {
        guard current == nil, isLive, !queue.isEmpty else { return }
        let next = queue.removeFirst()
        current = RunningAction(request: next.request)
        emit(.actionStarted(next.request))
        current?.task = Task { await self.runAction(next) }
    }

    private func runAction(_ queued: QueuedAction) async {
        let result = await perform(queued)
        guard current?.request.actionId == queued.request.actionId else { return }
        current = nil
        await sendResult(result)
        pumpActions()
        refreshState()
    }

    private func perform(_ queued: QueuedAction) async -> ActionResultBody {
        let request = queued.request
        let id = request.actionId
        var startedAt = queued.receivedAt
        func result(_ status: ActionStatus, _ error: ActionError? = nil, settledAt: Timestamp? = nil, resolvedBy: ResolvedBy? = nil, dispatchedAt: Double? = nil) -> ActionResultBody {
            let latency = max(0, (dispatchedAt ?? clock.uptimeMs()) - startedAt)
            return ActionResultBody(actionId: id, status: status, error: error, latencyMs: latency, settledAt: settledAt, resolvedBy: resolvedBy)
        }
        let cancelled = result(.cancelled)

        // 1. Local policy (defence in depth behind the server guard).
        let context = await policyContext(for: request)
        if Task.isCancelled { return cancelled }
        if paused { return result(.cancelled, ActionError(code: .userTakeover, message: "The user has taken over")) }
        if let error = policy.check(request, context: context) {
            return result(.blocked, error, resolvedBy: ResolvedBy.none)
        }

        // 2. Confirmation pause (FR-14); always for confirmation risks.
        if request.requiresConfirmation || request.riskCategory.requiresConfirmation {
            switch await confirm(request) {
            case .client(.approve(let via)):
                await client.send(.confirmationResponse(ConfirmationResponsePayload(actionId: id, approved: true, via: via)))
            case .countdownElapsed:
                await client.send(.confirmationResponse(ConfirmationResponsePayload(actionId: id, approved: true, via: .countdownElapsed)))
            case .server(approved: true):
                break
            case .client(.deny(let via)):
                await client.send(.confirmationResponse(ConfirmationResponsePayload(actionId: id, approved: false, via: via)))
                return result(.cancelled, ActionError(code: .userDenied, message: "The user declined"))
            case .server(approved: false):
                return result(.cancelled, ActionError(code: .userDenied, message: "The user declined"))
            case .timedOut:
                return result(.timeout, ActionError(code: .userDenied, message: "No approval received"))
            case .cancelled:
                return cancelled
            }
            startedAt = clock.uptimeMs()
            if Task.isCancelled { return cancelled }
            if paused { return result(.cancelled, ActionError(code: .userTakeover, message: "The user has taken over")) }
        }

        // 3. Passive actions run locally.
        switch request.action {
        case .wait(let wait):
            setStage(.executing)
            do {
                try await clock.sleep(milliseconds: min(wait.ms, ActionLimits.maxWaitMs))
            } catch {
                return cancelled
            }
            return result(.ok, dispatchedAt: startedAt)
        case .settle(let settle):
            setStage(.settling)
            let report = await deps.settle.waitForSettle(actionId: id, timeoutMs: settle.timeoutMs ?? Limits.settleTimeoutMs)
            if Task.isCancelled { return cancelled }
            await sendSettled(report, actionId: id)
            return result(.ok, settledAt: report.settledAt, dispatchedAt: startedAt)
        default:
            break
        }

        // 4. Throughput limit (NFR-03).
        let delay = limiter.delayBeforeNext(nowMs: clock.uptimeMs())
        if delay > 0 {
            do {
                try await clock.sleep(milliseconds: Int(delay.rounded(.up)))
            } catch {
                return cancelled
            }
        }
        if Task.isCancelled { return cancelled }
        if paused { return result(.cancelled, ActionError(code: .userTakeover, message: "The user has taken over")) }
        limiter.record(nowMs: clock.uptimeMs())

        // 5. Execute.
        setStage(.executing)
        let executor = deps.executor
        let action = request.action
        let actionContext = ActionContext(
            actionId: id,
            description: request.description,
            actionClass: request.actionClass,
            riskCategory: request.riskCategory,
            timeoutMs: request.timeoutMs,
            policy: policy.effective
        )
        let outcome: ActionOutcome
        do {
            outcome = try await withTimeout(milliseconds: request.timeoutMs, clock: clock) {
                try await executor.execute(action, context: actionContext)
            }
        } catch let error as ActionError {
            let blockedCodes: Set<ActionErrorCode> = [.secureField, .appBlocked, .policyDenied]
            return result(blockedCodes.contains(error.code) ? .blocked : .failed, error)
        } catch TransportError.timedOut {
            return result(.timeout)
        } catch is CancellationError {
            return cancelled
        } catch {
            return result(.failed, ActionError(code: .internal, message: "Action execution failed"))
        }
        if Task.isCancelled { return cancelled }
        let dispatchedAt = outcome.dispatchedAtUptimeMs ?? clock.uptimeMs()

        // 6. Settle (FR-08) so the next step starts from the settled screen (NFR-02).
        var settledAt: Timestamp?
        if request.expectSettle {
            setStage(.settling)
            let report = await deps.settle.waitForSettle(actionId: id, timeoutMs: Limits.settleTimeoutMs)
            if Task.isCancelled { return cancelled }
            await sendSettled(report, actionId: id)
            settledAt = report.settledAt
        }
        return result(.ok, settledAt: settledAt, resolvedBy: outcome.resolvedBy, dispatchedAt: dispatchedAt)
    }

    private func sendSettled(_ report: SettleReport, actionId: String) async {
        await client.send(.observationSettled(ObservationSettledPayload(
            actionId: actionId,
            settledAt: report.settledAt,
            durationMs: report.durationMs,
            signal: report.signal,
            snapshotId: report.snapshotId
        )))
    }

    private func policyContext(for request: ActionRequestPayload) async -> PolicyContext {
        let action = request.action
        guard !action.isPassive else { return PolicyContext(mode: mode) }
        let reader = deps.accessibility
        var nodes: [AxRef: AXNode] = [:]
        for case let ref? in action.targets.map(\.ref) where nodes[ref] == nil {
            if let node = await reader.node(ref: ref) { nodes[ref] = node }
        }
        var focused: AXNode?
        switch action {
        case .type, .key: focused = await reader.focusedNode()
        default: break
        }
        let frontmost = action.isBrowserAction ? nil : await reader.frontmostApp()
        var domNode: DomNode?
        if case .browserFill(let fill) = action {
            let candidates = fill.tabId.flatMap { domSnapshots[$0].map { [$0] } } ?? Array(domSnapshots.values)
            domNode = candidates.lazy.compactMap { $0.root.find(ref: fill.ref) }.first
        }
        return PolicyContext(mode: mode, frontmostApp: frontmost, targetNodes: nodes, focusedNode: focused, domNode: domNode)
    }

    private func confirm(_ request: ActionRequestPayload) async -> ConfirmationOutcome {
        let id = request.actionId
        let gate = OneShot<ConfirmationOutcome>()
        guard current?.request.actionId == id else { return .cancelled }
        current?.gate = gate
        setStage(.confirming)

        let seconds = request.confirmationSeconds > 0 ? request.confirmationSeconds : options.defaultConfirmationSeconds
        let waitMs = request.confirmationMode == .countdown ? seconds * 1000 : max(seconds * 1000, request.timeoutMs)
        let prompt = ConfirmationPrompt(
            actionId: id,
            description: request.description,
            actionClass: request.actionClass,
            riskCategory: request.riskCategory,
            mode: request.confirmationMode,
            seconds: seconds,
            deadline: clock.now() + Timestamp(waitMs)
        )
        let presenter = deps.confirmation
        let clock = self.clock
        let elapsedOutcome: ConfirmationOutcome = request.confirmationMode == .countdown ? .countdownElapsed : .timedOut
        let presenterTask = Task {
            if let decision = await presenter.present(prompt) { gate.succeed(.client(decision)) }
        }
        let timerTask = Task {
            do {
                try await clock.sleep(milliseconds: waitMs)
                gate.succeed(elapsedOutcome)
            } catch {}
        }
        let outcome = (try? await gate.value) ?? .cancelled
        presenterTask.cancel()
        timerTask.cancel()
        await presenter.dismiss(actionId: id)
        if current?.request.actionId == id { current?.gate = nil }
        return outcome
    }

    private func setStage(_ stage: Stage) {
        guard current != nil else { return }
        current?.stage = stage
        refreshState()
    }

    /// Cancel one action (queued, confirming or executing) and send its result.
    private func cancelAction(_ id: String, code: ActionErrorCode?, message: String, confirmationVia: ConfirmationVia?) async {
        let bodies = cancelLocally([id], code: code, message: message, confirmationVia: confirmationVia)
        await sendInOrder(bodies)
    }

    /// Cancel the running action and everything queued, sending their results.
    private func cancelEverything(code: ActionErrorCode, message: String, confirmationVia: ConfirmationVia?) async {
        var ids = queue.map(\.request.actionId)
        if let running = current, !running.abandoned { ids.insert(running.request.actionId, at: 0) }
        let bodies = cancelLocally(ids, code: code, message: message, confirmationVia: confirmationVia)
        await sendInOrder(bodies)
    }

    /// Synchronously cancel `ids` and record their results; returns the messages
    /// to send, in order. Doing all state changes before the first suspension
    /// keeps the queue from starting an action that is being cancelled.
    private func cancelLocally(_ ids: [String], code: ActionErrorCode?, message: String, confirmationVia: ConfirmationVia?) -> [ClientBody] {
        let error = code.map { ActionError(code: $0, message: message) }
        var bodies: [ClientBody] = []
        for id in ids {
            if let index = queue.firstIndex(where: { $0.request.actionId == id }) {
                queue.remove(at: index)
            } else if var running = current, running.request.actionId == id, !running.abandoned {
                if let gate = running.gate, let via = confirmationVia, !gate.isResolved {
                    // Decided on the client: tell the gateway the user said no.
                    bodies.append(.confirmationResponse(ConfirmationResponsePayload(actionId: id, approved: false, via: via)))
                }
                running.gate?.succeed(.cancelled)
                running.abandoned = true
                running.task?.cancel()
                current = running
            } else {
                continue
            }
            if let body = recordResult(ActionResultBody(actionId: id, status: .cancelled, error: error, latencyMs: 0)) {
                bodies.append(body)
            }
        }
        refreshState()
        return bodies
    }

    /// Drop all actions without sending results (the session they belong to is gone).
    private func abandonAllActions() {
        for queued in queue { markCompleted(queued.request.actionId) }
        queue.removeAll()
        if var running = current {
            running.gate?.succeed(.cancelled)
            running.task?.cancel()
            running.abandoned = true
            markCompleted(running.request.actionId)
            current = running
        }
    }

    /// Record the single result of an action; returns the message to send, or
    /// `nil` if a result was already recorded (exactly one per `action.request`).
    private func recordResult(_ result: ActionResultBody) -> ClientBody? {
        guard markCompleted(result.actionId) else { return nil }
        emit(.actionFinished(result))
        return .actionResult(result)
    }

    @discardableResult
    private func markCompleted(_ id: String) -> Bool {
        guard completedIds.insert(id).inserted else { return false }
        completedOrder.append(id)
        if completedOrder.count > 1024 {
            for old in completedOrder.prefix(256) { completedIds.remove(old) }
            completedOrder.removeFirst(256)
        }
        return true
    }

    private func sendResult(_ result: ActionResultBody) async {
        if let body = recordResult(result) { await client.send(body) }
    }

    private func sendInOrder(_ bodies: [ClientBody]) async {
        for body in bodies { await client.send(body) }
    }

    private static func cancelError(for reason: ActionCancelReason) -> (ActionErrorCode?, String) {
        switch reason {
        case .bargeIn: return (.userDenied, "Cancelled by new user speech")
        case .userStop: return (.userDenied, "Cancelled: the user stopped")
        case .denied: return (.userDenied, "Cancelled: the user declined")
        case .takeover: return (.userTakeover, "Cancelled: the user took over")
        case .guard: return (.policyDenied, "Cancelled by the safety guard")
        case .replan: return (nil, "Cancelled: plan changed")
        case .timeout: return (nil, "Cancelled: timed out")
        case .sessionEnd: return (nil, "Cancelled: session ended")
        }
    }

    // MARK: - Takeover and Escape

    private func takeover(source: TakeoverSource, at: Timestamp, haltLatencyMs: Double?) async {
        guard !paused else { return }
        // Only an agent that is working can be taken over; idle listening ignores input.
        guard isAgentWorking else { return }
        paused = true
        refreshState()
        await deps.executor.halt()
        await cancelEverything(code: .userTakeover, message: "The user took over", confirmationVia: source == .mouse ? .click : .key)
        await client.send(.userTakeover(UserTakeoverPayload(source: source, at: at, haltLatencyMs: haltLatencyMs)))
        emit(.takeover(source))
        refreshState()
    }

    private func handleEscape(at: Timestamp) async {
        let now = clock.uptimeMs()
        if let last = lastEscapeAt, now - last <= options.escapeTwiceWindowMs {
            lastEscapeAt = nil
            await stop(source: .escapeTwice)
            return
        }
        lastEscapeAt = now
        if let running = current, let gate = running.gate, !running.abandoned {
            gate.succeed(.client(.deny(via: .key)))
            return
        }
        if isAgentWorking {
            await takeover(source: .keyboard, at: at, haltLatencyMs: nil)
        }
    }

    // MARK: - State

    private var isLive: Bool { lifecycle == .active || lifecycle == .reconnecting }

    /// True while the agent is planning, acting or waiting for a confirmation
    /// (also during a reconnect, when local actions may still be running).
    private var isAgentWorking: Bool {
        if let running = current, !running.abandoned { return true }
        if !queue.isEmpty { return true }
        return agentState == .thinking || agentState == .acting || agentState == .awaitingConfirmation
    }

    private func computeState() -> SessionState {
        switch lifecycle {
        case .idle: return .idle
        case .connecting: return .connecting
        case .ended: return .ended
        case .reconnecting: return .reconnecting
        case .active:
            if paused { return .pausedByUser }
            if let running = current, !running.abandoned {
                return running.stage == .confirming ? .awaitingConfirmation : .acting
            }
            if !queue.isEmpty { return .acting }
            switch agentState {
            case .thinking: return .planning
            case .acting, .awaitingConfirmation: return .acting
            default: return .listening
            }
        }
    }

    private func refreshState() {
        let state = computeState()
        if state != publishedState {
            publishedState = state
            emit(.stateChanged(state))
        }
        let activity: AgentActivity
        switch state {
        case .idle, .connecting, .ended, .reconnecting: activity = .inactive
        case .listening: activity = mode == .teach ? .teaching : .listening
        case .planning: activity = .planning
        case .acting: activity = .acting
        case .awaitingConfirmation: activity = .awaitingConfirmation
        case .pausedByUser: activity = .pausedByUser
        }
        // The indicator also depends on the mode: switching act <-> teach while
        // listening changes it although the session state stays the same.
        guard activity != publishedActivity else { return }
        publishedActivity = activity
        let overlays = deps.overlays
        let previous = activityChain
        activityChain = Task {
            await previous?.value
            await overlays.setActivity(activity)
        }
    }

    private func finalize(_ info: SessionEndInfo) async {
        guard lifecycle != .ended else { return }
        lifecycle = .ended
        abandonAllActions()
        refreshState()
        readySignal.fail(SessionClientError.closed)
        await client.close()
        await deps.executor.halt()
        await deps.input.stop()
        await deps.audioCapture?.stop()
        await deps.screen?.stop()
        await deps.accessibility.stopObserving()
        await deps.audioPlayer?.stopAll()
        await deps.overlays.clear(overlayId: nil)
        emit(.ended(info))
        eventsContinuation.finish()
        endedSignal.succeed(())
    }

    private func emit(_ event: SessionEvent) {
        eventsContinuation.yield(event)
    }
}
