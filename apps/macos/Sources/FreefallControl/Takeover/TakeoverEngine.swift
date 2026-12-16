import Foundation
import FreefallAX
import FreefallCore

/// The switch that stops agent input injection (NFR-04).
///
/// `haltAgentInput()` is called synchronously from the event-tap thread, so
/// implementations must be fast, non-blocking and thread-safe.
public protocol AgentInputHaltSwitch: Sendable {
    /// Refuse agent input injection from now on.
    func haltAgentInput()
    /// Allow agent input injection again.
    func releaseAgentInput()
}

extension HaltFlag: AgentInputHaltSwitch {
    public func haltAgentInput() { halt() }
    public func releaseAgentInput() { resume() }
}

/// Decides, after the controller has processed a reported event, whether a
/// provisional halt made by the monitor must stay in place (`true`) or be
/// released (`false`, the controller did not pause the agent).
public typealias TakeoverHaltVerifier = @Sendable (_ sink: any InputEventSink) async -> Bool

/// The platform-independent heart of takeover detection (FR-13, NFR-04).
///
/// `process(_:)` is called synchronously for every low-level input event (on
/// macOS from the event-tap thread). For deliberate physical input while the
/// agent is working it halts agent input *in that call*, measures the
/// physical-input-to-halt latency, and queues an `InputEvent` for the sink
/// (the `SessionController`). Events are delivered in order by one consumer
/// task, so the tap thread never waits for the controller.
///
/// Halts are provisional: the session state the sensitivity was derived from
/// can lag behind the controller. After the controller processed a halting
/// event, the halt verifier decides whether the halt stays; if the controller
/// did not pause (e.g. the agent had just finished), the halt is released so
/// later actions are not refused.
public final class TakeoverEngine: @unchecked Sendable {
    /// Regions of Freefall's own UI; pointer input there is not a takeover.
    public let exclusionZones: InputExclusionZones

    private struct Delivery: Sendable {
        let event: InputEvent
        let eventUptimeMs: Double
        let haltGeneration: UInt64?
    }

    private let lock = NSLock()
    private let clock: any FreefallClock
    private let haltSwitch: (any AgentInputHaltSwitch)?
    private var detector: TakeoverDetector
    private var continuation: AsyncStream<Delivery>.Continuation?
    private var consumer: Task<Void, Never>?
    private var haltGeneration: UInt64 = 0
    private var haltActive = false
    private var haltRecorder: LatencyRecorder
    private var signalRecorder: LatencyRecorder
    private var handledRecorder: LatencyRecorder
    private var reenableCount = 0
    private var releasedCount = 0
    private var doubleEscapeHandler: (@Sendable (Timestamp) -> Void)?
    private var verifier: TakeoverHaltVerifier?

    /// - Parameters:
    ///   - configuration: detection tunables.
    ///   - haltSwitch: the executor's stop switch (`HaltFlag`); `nil` reports without halting.
    ///   - clock: time source; `uptimeMs()` must share the base of `InputSample.uptimeMs`.
    ///   - exclusionZones: Freefall's own UI regions.
    public init(
        configuration: TakeoverConfiguration = TakeoverConfiguration(),
        haltSwitch: (any AgentInputHaltSwitch)?,
        clock: any FreefallClock = SystemClock(),
        exclusionZones: InputExclusionZones = InputExclusionZones()
    ) {
        self.detector = TakeoverDetector(configuration: configuration)
        self.haltSwitch = haltSwitch
        self.clock = clock
        self.exclusionZones = exclusionZones
        haltRecorder = LatencyRecorder(budgetMs: configuration.haltBudgetMs)
        signalRecorder = LatencyRecorder(budgetMs: configuration.haltBudgetMs)
        handledRecorder = LatencyRecorder(budgetMs: configuration.haltBudgetMs)
    }

    deinit {
        consumer?.cancel()
        continuation?.finish()
    }

    // MARK: - Configuration

    /// Current sensitivity.
    public var sensitivity: TakeoverSensitivity {
        lock.withLock { detector.sensitivity }
    }

    /// Set the sensitivity, normally `TakeoverSensitivity(sessionState:)` on
    /// every `SessionEvent.stateChanged`.
    public func setSensitivity(_ sensitivity: TakeoverSensitivity) {
        lock.withLock { detector.setSensitivity(sensitivity) }
    }

    /// Chords that never count as takeover (Freefall's own hotkeys).
    public func setIgnoredChords(_ chords: Set<HotkeyChord>) {
        lock.withLock { detector.setIgnoredChords(chords) }
    }

    /// Called (on the event-tap thread) with the wall-clock time of the second
    /// press whenever Esc is pressed twice within the window (FR-01).
    public func setDoubleEscapeHandler(_ handler: (@Sendable (Timestamp) -> Void)?) {
        lock.withLock { doubleEscapeHandler = handler }
    }

    /// Replace the halt verifier; `nil` restores the default
    /// (`TakeoverEngine.defaultHaltVerifier`).
    public func setHaltVerifier(_ verifier: TakeoverHaltVerifier?) {
        lock.withLock { self.verifier = verifier }
    }

    /// Default verifier: with a `SessionController` sink, the halt stays only
    /// if the controller paused (`pausedByUser`) or ended the session; any
    /// other sink keeps the halt (conservative).
    public static let defaultHaltVerifier: TakeoverHaltVerifier = { sink in
        await keepsHalt(sink)
    }

    private static func keepsHalt(_ sink: any InputEventSink) async -> Bool {
        guard let controller = sink as? SessionController else { return true }
        let state = await controller.state
        return state == .pausedByUser || state == .ended
    }

    // MARK: - Lifecycle

    /// Start delivering events to `sink`. Replaces a previous sink.
    public func attach(sink: any InputEventSink) {
        var continuation: AsyncStream<Delivery>.Continuation!
        let stream = AsyncStream<Delivery>(bufferingPolicy: .unbounded) { continuation = $0 }
        let consumer = Task { [weak self] in
            for await delivery in stream {
                guard let self else { return }
                await self.deliver(delivery, to: sink)
            }
        }
        let previous = lock.withLock { () -> (AsyncStream<Delivery>.Continuation?, Task<Void, Never>?) in
            let old = (self.continuation, self.consumer)
            self.continuation = continuation
            self.consumer = consumer
            return old
        }
        previous.0?.finish()
        previous.1?.cancel()
    }

    /// Stop delivering events; undelivered events are dropped.
    public func detach() {
        let previous = lock.withLock { () -> (AsyncStream<Delivery>.Continuation?, Task<Void, Never>?) in
            let old = (continuation, consumer)
            continuation = nil
            consumer = nil
            return old
        }
        previous.0?.finish()
        previous.1?.cancel()
    }

    /// Whether a sink is attached.
    public var isAttached: Bool {
        lock.withLock { continuation != nil }
    }

    // MARK: - Processing

    /// Classify one input sample and act on it. Synchronous and non-blocking:
    /// safe to call from an event-tap callback.
    @discardableResult
    public func process(_ sample: InputSample) -> TakeoverDecision {
        let inside = exclusionZones.contains(sample.location)
        lock.lock()
        let decision = detector.evaluate(sample, insideExcludedZone: inside)
        let wantsHalt: Bool
        switch decision {
        case let .takeover(_, haltNow): wantsHalt = haltNow
        case let .escape(haltNow, _): wantsHalt = haltNow
        case .ignore: wantsHalt = false
        }
        var generation: UInt64?
        var haltLatencyMs: Double?
        if wantsHalt, let haltSwitch {
            // Halting inside the lock orders it against a concurrent release.
            haltSwitch.haltAgentInput()
            haltLatencyMs = max(0, clock.uptimeMs() - sample.uptimeMs)
            haltGeneration &+= 1
            haltActive = true
            generation = haltGeneration
            haltRecorder.record(haltLatencyMs ?? 0)
        }
        let continuation = self.continuation
        let doubleEscapeHandler = self.doubleEscapeHandler
        lock.unlock()

        guard decision != .ignore else { return decision }
        let at = wallClockTime(of: sample)
        let event: InputEvent
        var completesDouble = false
        switch decision {
        case let .takeover(source, _):
            event = .physicalInput(source: source, at: at, haltLatencyMs: haltLatencyMs)
        case let .escape(_, double):
            event = .escapeKey(at: at)
            completesDouble = double
        case .ignore:
            return decision
        }
        continuation?.yield(Delivery(event: event, eventUptimeMs: sample.uptimeMs, haltGeneration: generation))
        if completesDouble { doubleEscapeHandler?(at) }
        return decision
    }

    /// Record that the event tap was disabled by the system and re-enabled.
    public func noteTapReenabled() {
        lock.withLock { reenableCount += 1 }
    }

    /// Current latency statistics (NFR-04).
    public func latencyReport() -> TakeoverLatencyReport {
        lock.withLock {
            TakeoverLatencyReport(
                halt: haltRecorder.summary,
                signal: signalRecorder.summary,
                handled: handledRecorder.summary,
                tapReenableCount: reenableCount,
                releasedHaltCount: releasedCount
            )
        }
    }

    /// Whether the monitor's most recent halt has not been released by the
    /// monitor (it was kept because the controller paused, or is awaiting
    /// verification). The controller resumes the executor on `user.resume`.
    public var isHaltActive: Bool {
        lock.withLock { haltActive }
    }

    // MARK: - Private

    private func deliver(_ delivery: Delivery, to sink: any InputEventSink) async {
        let started = clock.uptimeMs()
        lock.withLock { signalRecorder.record(started - delivery.eventUptimeMs) }
        await sink.handleInput(delivery.event)
        let finished = clock.uptimeMs()
        lock.withLock { handledRecorder.record(finished - delivery.eventUptimeMs) }

        guard let generation = delivery.haltGeneration else { return }
        let verify = lock.withLock { verifier } ?? Self.defaultHaltVerifier
        let keep = await verify(sink)
        guard !keep else { return }
        lock.withLock {
            // Only release our own latest halt; a newer one stands.
            guard haltActive, haltGeneration == generation else { return }
            haltActive = false
            releasedCount += 1
            haltSwitch?.releaseAgentInput()
            detector.resetCooldown()
        }
    }

    private func wallClockTime(of sample: InputSample) -> Timestamp {
        let ageMs = max(0, clock.uptimeMs() - sample.uptimeMs)
        return clock.now() - Timestamp(ageMs.rounded())
    }
}
