import Foundation
import FreefallAX
import FreefallCore

/// Errors starting input monitoring.
public enum InputMonitorError: Error, Sendable, Hashable, CustomStringConvertible {
    /// Input Monitoring / Accessibility permission is missing.
    case permissionDenied
    /// The system refused to create the event tap.
    case tapUnavailable
    /// Not supported on this platform.
    case unsupportedPlatform

    public var description: String {
        switch self {
        case .permissionDenied: return "Input Monitoring permission is required to detect takeover"
        case .tapUnavailable: return "The input event tap could not be created"
        case .unsupportedPlatform: return "Input monitoring is only available on macOS"
        }
    }
}

/// A producer of low-level input samples (the CGEvent tap on macOS, a fake in tests).
public protocol InputEventSource: Sendable {
    /// Start producing samples. `onSample` is called synchronously on the
    /// source's thread; `onTapReenabled` when the system disabled the source
    /// and it re-enabled itself.
    func start(
        onSample: @escaping @Sendable (InputSample) -> Void,
        onTapReenabled: @escaping @Sendable () -> Void
    ) throws
    /// Stop producing samples. Idempotent.
    func stop()
}

/// A source for platforms without input monitoring; `start` always throws.
public struct UnavailableInputEventSource: InputEventSource {
    public init() {}

    public func start(
        onSample: @escaping @Sendable (InputSample) -> Void,
        onTapReenabled: @escaping @Sendable () -> Void
    ) throws {
        throw InputMonitorError.unsupportedPlatform
    }

    public func stop() {}
}

/// `InputMonitor` implementation: physical-input takeover detection, Esc
/// handling and NFR-04 latency measurement (FR-01, FR-13).
///
/// Wiring (FreefallApp):
/// ```swift
/// let monitor = TakeoverMonitor.system(haltSwitch: components.haltFlag)
/// monitor.setIgnoredChords([toggleChord])
/// monitor.setDoubleEscapeHandler { _ in Task { await control.stop(from: .escapeTwice) } }
/// // on every SessionEvent.stateChanged(state):
/// monitor.setSensitivity(TakeoverSensitivity(sessionState: state))
/// ```
public final class TakeoverMonitor: InputMonitor, @unchecked Sendable {
    /// The detection engine (exposed for configuration and statistics).
    public let engine: TakeoverEngine

    private let source: any InputEventSource
    private let lock = NSLock()
    private var running = false

    public init(source: any InputEventSource, engine: TakeoverEngine) {
        self.source = source
        self.engine = engine
    }

    /// - Parameters:
    ///   - source: the input source.
    ///   - haltSwitch: the executor's stop switch (shared `HaltFlag`).
    ///   - configuration: detection tunables.
    ///   - clock: time source shared with the source's sample timestamps.
    ///   - exclusionZones: Freefall's own UI regions.
    public convenience init(
        source: any InputEventSource,
        haltSwitch: (any AgentInputHaltSwitch)?,
        configuration: TakeoverConfiguration = TakeoverConfiguration(),
        clock: any FreefallClock = SystemClock(),
        exclusionZones: InputExclusionZones = InputExclusionZones()
    ) {
        self.init(
            source: source,
            engine: TakeoverEngine(configuration: configuration, haltSwitch: haltSwitch, clock: clock, exclusionZones: exclusionZones)
        )
    }

    // MARK: - InputMonitor

    public func start(sink: any InputEventSink) async throws {
        let wasRunning = lock.withLock { () -> Bool in
            defer { running = true }
            return running
        }
        if wasRunning { source.stop() }
        engine.attach(sink: sink)
        let engine = self.engine
        do {
            try source.start(
                onSample: { sample in engine.process(sample) },
                onTapReenabled: { engine.noteTapReenabled() }
            )
        } catch {
            engine.detach()
            lock.withLock { running = false }
            throw error
        }
    }

    public func stop() async {
        lock.withLock { running = false }
        source.stop()
        engine.detach()
    }

    // MARK: - Convenience

    /// Whether the monitor is running.
    public var isRunning: Bool { lock.withLock { running } }

    /// Freefall's own UI regions.
    public var exclusionZones: InputExclusionZones { engine.exclusionZones }

    /// See `TakeoverEngine.setSensitivity(_:)`.
    public func setSensitivity(_ sensitivity: TakeoverSensitivity) {
        engine.setSensitivity(sensitivity)
    }

    /// See `TakeoverEngine.setIgnoredChords(_:)`.
    public func setIgnoredChords(_ chords: Set<HotkeyChord>) {
        engine.setIgnoredChords(chords)
    }

    /// See `TakeoverEngine.setDoubleEscapeHandler(_:)`.
    public func setDoubleEscapeHandler(_ handler: (@Sendable (Timestamp) -> Void)?) {
        engine.setDoubleEscapeHandler(handler)
    }

    /// See `TakeoverEngine.setHaltVerifier(_:)`.
    public func setHaltVerifier(_ verifier: TakeoverHaltVerifier?) {
        engine.setHaltVerifier(verifier)
    }

    /// Current latency statistics (NFR-04).
    public func latencyReport() -> TakeoverLatencyReport {
        engine.latencyReport()
    }
}

extension TakeoverMonitor {
    /// The production monitor: a CGEvent tap on macOS; on other platforms a
    /// monitor whose `start` throws `InputMonitorError.unsupportedPlatform`.
    public static func system(
        haltSwitch: (any AgentInputHaltSwitch)?,
        configuration: TakeoverConfiguration = TakeoverConfiguration(),
        clock: any FreefallClock = SystemClock(),
        exclusionZones: InputExclusionZones = InputExclusionZones()
    ) -> TakeoverMonitor {
        #if os(macOS)
        let source: any InputEventSource = EventTapInputSource(clock: clock)
        #else
        let source: any InputEventSource = UnavailableInputEventSource()
        #endif
        return TakeoverMonitor(source: source, haltSwitch: haltSwitch, configuration: configuration, clock: clock, exclusionZones: exclusionZones)
    }
}
