import Foundation

/// Static configuration of a session connection.
public struct SessionConfiguration: Sendable {
    /// Gateway WebSocket endpoint (`wss://<region-host>/v1/session`).
    public var endpoint: TransportEndpoint
    /// Returns a fresh bearer token for `session.start`. Tokens are never logged.
    public var authTokenProvider: @Sendable () async throws -> String
    public var workspaceId: String
    public var locale: SessionLocale
    public var mode: SessionMode
    public var client: ClientInfo
    public var capabilities: ClientCapabilities
    /// The user's local app policy (merged server-side and locally; stricter wins).
    public var appPolicy: AppPolicySnapshot
    public var reconnect: ReconnectPolicy
    /// Upper bound on the initial connect + `session.start` handshake.
    public var handshakeTimeoutMs: Int
    /// Unacknowledged outbound messages kept for resume.
    public var replayCapacity: Int
    /// Media frames allowed to wait in the send queue before new ones are dropped.
    public var maxQueuedMediaFrames: Int

    public init(
        endpoint: TransportEndpoint,
        authTokenProvider: @escaping @Sendable () async throws -> String,
        workspaceId: String,
        locale: SessionLocale = .auto,
        mode: SessionMode = .act,
        client: ClientInfo,
        capabilities: ClientCapabilities,
        appPolicy: AppPolicySnapshot = AppPolicySnapshot(),
        reconnect: ReconnectPolicy = ReconnectPolicy(),
        handshakeTimeoutMs: Int = 5_000,
        replayCapacity: Int = 512,
        maxQueuedMediaFrames: Int = 64
    ) {
        self.endpoint = endpoint
        self.authTokenProvider = authTokenProvider
        self.workspaceId = workspaceId
        self.locale = locale
        self.mode = mode
        self.client = client
        self.capabilities = capabilities
        self.appPolicy = appPolicy
        self.reconnect = reconnect
        self.handshakeTimeoutMs = handshakeTimeoutMs
        self.replayCapacity = replayCapacity
        self.maxQueuedMediaFrames = maxQueuedMediaFrames
    }
}

/// Events emitted by `SessionClient`, in wire order.
public enum SessionClientEvent: Sendable {
    /// `session.ready` (fresh or resumed). For a resume, replayed messages precede it.
    case ready(SessionReadyPayload)
    /// Any other in-sequence server message (non-fatal errors included).
    case message(ServerMessage)
    /// An `AUDIO_OUT` binary frame.
    case media(MediaFrame)
    /// The socket dropped; reconnecting with `session.resume`.
    case connectionLost
    /// Reconnected after `attempts` attempts in `elapsedMs` (NFR-06 target: <= 2000).
    case reconnected(attempts: Int, elapsedMs: Double)
    /// Resume was refused; a new session is being started. State tied to the old session is void.
    case restarted
    /// Terminal. The event stream finishes after this.
    case ended(SessionClientEndReason)
}

/// Why a `SessionClient` ended.
public enum SessionClientEndReason: Sendable, Hashable {
    /// `close()` was called.
    case closedByClient
    /// The gateway sent `session.ended`.
    case serverEnded(SessionEndedPayload)
    /// The gateway sent a fatal `error`.
    case fatalError(ErrorPayload)
    /// Reconnecting did not succeed within the resume window.
    case resumeWindowExpired
}

/// Errors thrown by `SessionClient`.
public enum SessionClientError: Error, Sendable, Equatable {
    /// `start()` called twice.
    case alreadyStarted
    /// The client is closed.
    case closed
    /// The gateway refused the handshake with an `error`.
    case handshakeRejected(ErrorPayload)
    /// Our replay buffer no longer holds the messages the gateway is missing.
    case replayGap
}

/// The transport-level session: handshake, envelope sequencing, acknowledgements,
/// replay buffer, ordered sending, and reconnect with `session.resume`
/// (CONTRACTS sections 2 and 12.5, NFR-06).
///
/// All outbound traffic goes through one ordered queue so that `seq` stays
/// strictly increasing on the wire and `observation.frame.meta` always precedes
/// its `VIDEO_JPEG` frame. JSON messages are kept until acknowledged and are
/// replayed after a resume; media frames are real-time and are dropped while
/// disconnected.
public actor SessionClient {
    /// Session events; single consumer. Finishes after `.ended`.
    public nonisolated let events: AsyncStream<SessionClientEvent>
    private let eventsContinuation: AsyncStream<SessionClientEvent>.Continuation

    private let configuration: SessionConfiguration
    private let transport: any TransportFactory
    private let clock: any FreefallClock

    private enum Phase: Equatable { case idle, handshaking, open, reconnecting, closed }

    private var phase: Phase = .idle
    private var connection: (any TransportConnection)?
    private var generation = 0
    private var handshake: (generation: Int, waiter: OneShot<SessionReadyPayload>)?
    private var outbound = SeqCounter()
    private var replay: ReplayBuffer<String>
    private var inbound = InboundSequencer()
    private var wire: [TransportMessage] = []
    private var queuedMedia = 0
    private var pumping = false
    private var reconnectTask: Task<Void, Never>?
    private var mode: SessionMode
    private var locale: SessionLocale

    /// Current session id (after `session.ready`).
    public private(set) var sessionId: String?
    /// Limits from the latest `session.ready`.
    public private(set) var limits: SessionLimits = .default
    private var resumeToken: String?

    public init(configuration: SessionConfiguration, transport: any TransportFactory, clock: any FreefallClock = SystemClock()) {
        self.configuration = configuration
        self.transport = transport
        self.clock = clock
        self.replay = ReplayBuffer(capacity: configuration.replayCapacity)
        self.mode = configuration.mode
        self.locale = configuration.locale
        var continuation: AsyncStream<SessionClientEvent>.Continuation!
        events = AsyncStream(bufferingPolicy: .unbounded) { continuation = $0 }
        eventsContinuation = continuation
    }

    // MARK: - Public API

    /// Connect and perform the `session.start` handshake.
    ///
    /// - Returns: the `session.ready` payload (also emitted as `.ready`).
    /// - Throws: `SessionClientError.handshakeRejected` (e.g. unauthorized),
    ///   transport errors, or `TransportError.timedOut`. The client is closed on failure.
    @discardableResult
    public func start() async throws -> SessionReadyPayload {
        guard phase == .idle else { throw SessionClientError.alreadyStarted }
        phase = .handshaking
        do {
            return try await withTimeout(milliseconds: configuration.handshakeTimeoutMs, clock: clock) {
                try await self.attemptHandshake(fresh: true)
            }
        } catch {
            if case SessionClientError.handshakeRejected(let payload) = error {
                finish(.fatalError(payload))
            } else {
                finish(.closedByClient)
            }
            throw error
        }
    }

    /// Queue a JSON message. Assigns the next `seq`, stamps `ts`, `sessionId` and
    /// `ack`, keeps it for replay and sends it when connected.
    ///
    /// - Returns: the assigned `seq`, or `nil` if the client is not started/closed.
    @discardableResult
    public func send(_ body: ClientBody) -> Seq? {
        guard phase != .closed, phase != .idle, !body.isHandshake else { return nil }
        let seq = outbound.next()
        let message = ClientMessage(
            seq: seq,
            ts: clock.now(),
            sessionId: sessionId,
            ack: inbound.lastProcessed > 0 ? inbound.lastProcessed : nil,
            body: body
        )
        guard let text = try? MessageCodec.encode(message) else {
            outbound.restore(seq - 1)
            return nil
        }
        replay.push(seq: seq, text)
        if phase == .open {
            wire.append(.text(text))
            kickPump()
        }
        return seq
    }

    /// Queue a binary media frame. Dropped (returns `false`) while disconnected,
    /// when too many frames are queued, or when larger than the session limit.
    @discardableResult
    public func sendMedia(_ frame: MediaFrame) -> Bool {
        guard phase == .open, queuedMedia < configuration.maxQueuedMediaFrames,
              let data = try? frame.encoded(maxBytes: limits.maxBinaryFrameBytes)
        else { return false }
        wire.append(.binary(data))
        queuedMedia += 1
        kickPump()
        return true
    }

    /// Queue `observation.frame.meta` immediately followed by its `VIDEO_JPEG`
    /// frame (header `seq == frameSeq`), atomically: either both are queued or
    /// neither. `meta.byteLength` is set from `jpeg.count`.
    @discardableResult
    public func sendFrame(_ meta: FrameMeta, jpeg: Data) -> Bool {
        guard phase == .open, queuedMedia < configuration.maxQueuedMediaFrames, !jpeg.isEmpty,
              meta.frameSeq >= 0, meta.frameSeq <= Int(UInt32.max)
        else { return false }
        var meta = meta
        meta.byteLength = jpeg.count
        let frame = MediaFrame(kind: .videoJPEG, streamId: 0, seq: UInt32(meta.frameSeq), timestamp: meta.capturedAt, payload: jpeg)
        guard let data = try? frame.encoded(maxBytes: limits.maxBinaryFrameBytes),
              send(.observationFrameMeta(ObservationFrameMetaPayload(frame: meta))) != nil
        else { return false }
        wire.append(.binary(data))
        queuedMedia += 1
        kickPump()
        return true
    }

    /// Remember mode/locale changes so a restarted session starts with them.
    public func updatePreferences(mode: SessionMode? = nil, locale: SessionLocale? = nil) {
        if let mode { self.mode = mode }
        if let locale { self.locale = locale }
    }

    /// Close the connection and end the session client. Idempotent.
    public func close() async {
        if let conn = finish(.closedByClient) {
            await conn.close(code: .normal, reason: nil)
        }
    }

    /// Highest client `seq` allocated.
    public var lastClientSeq: Seq { outbound.last }
    /// Highest server `seq` processed.
    public var lastServerSeq: Seq { inbound.lastProcessed }
    /// Unacknowledged JSON messages held for replay.
    public var pendingReplayCount: Int { replay.count }
    /// True while connected with a ready session.
    public var isOpen: Bool { phase == .open }

    // MARK: - Handshake

    private func attemptHandshake(fresh: Bool) async throws -> SessionReadyPayload {
        let hello: ClientBody
        if fresh {
            let token = try await configuration.authTokenProvider()
            resetSessionState()
            hello = .sessionStart(SessionStartPayload(
                authToken: token,
                workspaceId: configuration.workspaceId,
                locale: locale,
                mode: mode,
                client: configuration.client,
                capabilities: configuration.capabilities,
                appPolicy: configuration.appPolicy
            ))
        } else {
            guard let resumeToken else { throw SessionClientError.replayGap }
            hello = .sessionResume(SessionResumePayload(resumeToken: resumeToken, lastSeq: inbound.lastProcessed))
        }

        let conn = try await transport.connect(to: configuration.endpoint)
        guard phase != .closed, !Task.isCancelled else {
            await conn.close(code: .normal, reason: nil)
            throw phase == .closed ? SessionClientError.closed : CancellationError()
        }
        generation += 1
        let gen = generation
        connection = conn
        let waiter = OneShot<SessionReadyPayload>()
        handshake = (gen, waiter)
        startReceiving(conn, generation: gen)
        do {
            let text = try MessageCodec.encode(ClientMessage(seq: 0, ts: clock.now(), body: hello))
            try await conn.send(.text(text))
            return try await waiter.value
        } catch {
            if handshake?.generation == gen { handshake = nil }
            if generation == gen, phase != .open { connection = nil }
            await conn.close(code: .normal, reason: nil)
            throw error
        }
    }

    private func resetSessionState() {
        outbound = SeqCounter()
        replay = ReplayBuffer(capacity: configuration.replayCapacity)
        inbound.reset()
        sessionId = nil
        resumeToken = nil
        wire.removeAll()
        queuedMedia = 0
    }

    private func handleReady(_ ready: SessionReadyPayload, generation gen: Int) {
        guard let pending = handshake, pending.generation == gen else { return }
        handshake = nil
        replay.ack(ready.lastClientSeq)
        guard let toReplay = replay.since(ready.lastClientSeq) else {
            pending.waiter.fail(SessionClientError.replayGap)
            return
        }
        sessionId = ready.sessionId
        resumeToken = ready.resumeToken
        limits = ready.limits
        mode = ready.mode
        locale = ready.locale
        wire = toReplay.map { .text($0) }
        queuedMedia = 0
        phase = .open
        emit(.ready(ready))
        pending.waiter.succeed(ready)
        kickPump()
    }

    // MARK: - Receiving

    private func startReceiving(_ conn: any TransportConnection, generation gen: Int) {
        Task { [weak self] in
            do {
                for try await message in conn.incoming {
                    guard let self else { return }
                    await self.handleIncoming(message, generation: gen)
                }
                await self?.connectionEnded(generation: gen)
            } catch {
                await self?.connectionEnded(generation: gen)
            }
        }
    }

    private func handleIncoming(_ message: TransportMessage, generation gen: Int) {
        guard gen == generation, phase != .closed else { return }
        switch message {
        case .binary(let data):
            guard let frame = try? MediaFrame.decode(data, maxBytes: limits.maxBinaryFrameBytes), frame.kind == .audioOut else { return }
            emit(.media(frame))
        case .text(let text):
            switch MessageCodec.decode(text, as: ServerBody.self) {
            case .ok(let message):
                handle(message, generation: gen)
            case .failure(_, _, let header):
                // Unknown types (newer gateway) and invalid messages are skipped, but
                // their seq is consumed so later messages are not mistaken for a gap.
                if let header, header.seq == inbound.lastProcessed + 1 {
                    _ = inbound.accept(header.seq)
                }
            }
        }
    }

    private func handle(_ message: ServerMessage, generation gen: Int) {
        switch inbound.accept(message.seq) {
        case .duplicate:
            return
        case .gap:
            // Lost messages: drop this connection; resume makes the gateway replay.
            if let conn = connection {
                Task { await conn.close(code: .protocolError, reason: "sequence gap") }
            }
            return
        case .outOfBand:
            if case .error(let error) = message.body {
                handleError(error, message: message, generation: gen)
            }
            return
        case .process:
            break
        }
        if let ack = message.ack { replay.ack(ack) }
        switch message.body {
        case .sessionReady(let ready):
            handleReady(ready, generation: gen)
        case .sessionEnded(let ended):
            finish(.serverEnded(ended))
        case .error(let error):
            handleError(error, message: message, generation: gen)
        default:
            emit(.message(message))
        }
    }

    private func handleError(_ error: ErrorPayload, message: ServerMessage, generation gen: Int) {
        if let pending = handshake, pending.generation == gen {
            handshake = nil
            pending.waiter.fail(SessionClientError.handshakeRejected(error))
        } else if error.fatal {
            finish(.fatalError(error))
        } else {
            emit(.message(message))
        }
    }

    private func connectionEnded(generation gen: Int) {
        guard gen == generation else { return }
        connection = nil
        if let pending = handshake, pending.generation == gen {
            handshake = nil
            pending.waiter.fail(TransportError.closed)
            return
        }
        guard phase == .open else { return }
        beginReconnect()
    }

    // MARK: - Reconnect

    private func beginReconnect() {
        phase = .reconnecting
        wire.removeAll()
        queuedMedia = 0
        emit(.connectionLost)
        let started = clock.uptimeMs()
        reconnectTask = Task { await self.reconnectLoop(startedAt: started) }
    }

    private func reconnectLoop(startedAt started: Double) async {
        var attempt = 0
        var fresh = false
        let window = Double(limits.resumeWindowMs)
        while phase == .reconnecting, !Task.isCancelled {
            do {
                try await clock.sleep(milliseconds: configuration.reconnect.delayMs(forAttempt: attempt))
            } catch {
                return
            }
            guard phase == .reconnecting else { return }
            if !fresh, clock.uptimeMs() - started > window {
                finish(.resumeWindowExpired)
                return
            }
            attempt += 1
            do {
                let isFresh = fresh
                _ = try await withTimeout(milliseconds: configuration.reconnect.attemptTimeoutMs, clock: clock) {
                    try await self.attemptHandshake(fresh: isFresh)
                }
                emit(.reconnected(attempts: attempt, elapsedMs: clock.uptimeMs() - started))
                return
            } catch SessionClientError.handshakeRejected(let error) {
                if error.code == .resumeFailed, !fresh {
                    fresh = true
                    emit(.restarted)
                } else if !error.retryable || error.fatal {
                    finish(.fatalError(error))
                    return
                }
            } catch SessionClientError.replayGap {
                if !fresh {
                    fresh = true
                    emit(.restarted)
                }
            } catch {
                if phase == .closed { return }
                if fresh, clock.uptimeMs() - started > window * 2 {
                    finish(.resumeWindowExpired)
                    return
                }
            }
        }
    }

    // MARK: - Sending

    private func kickPump() {
        guard !pumping, phase == .open, let conn = connection, !wire.isEmpty else { return }
        pumping = true
        let gen = generation
        Task { await self.pump(conn, generation: gen) }
    }

    private func pump(_ conn: any TransportConnection, generation gen: Int) async {
        while gen == generation, phase == .open, !wire.isEmpty {
            let next = wire.removeFirst()
            if case .binary = next { queuedMedia = max(0, queuedMedia - 1) }
            do {
                try await conn.send(next)
            } catch {
                // The message stays in the replay buffer; closing triggers resume.
                await conn.close(code: .goingAway, reason: nil)
                break
            }
        }
        pumping = false
        kickPump()
    }

    // MARK: - Ending

    /// End the client: no further sending, reconnecting or events. Returns the
    /// connection that still has to be closed, if any.
    @discardableResult
    private func finish(_ reason: SessionClientEndReason) -> (any TransportConnection)? {
        guard phase != .closed else { return nil }
        phase = .closed
        reconnectTask?.cancel()
        reconnectTask = nil
        if let pending = handshake {
            handshake = nil
            pending.waiter.fail(SessionClientError.closed)
        }
        let conn = connection
        connection = nil
        wire.removeAll()
        emit(.ended(reason))
        eventsContinuation.finish()
        if let conn {
            Task { await conn.close(code: .normal, reason: nil) }
        }
        return conn
    }

    private func emit(_ event: SessionClientEvent) {
        eventsContinuation.yield(event)
    }
}
