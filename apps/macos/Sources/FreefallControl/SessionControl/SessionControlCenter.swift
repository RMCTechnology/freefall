import FreefallCore

/// Where a start/stop request came from (FR-01).
public enum ControlEntryPoint: String, Sendable, Hashable, CaseIterable {
    /// The global start/stop hotkey (default ⌥Space).
    case hotkey
    /// The menu-bar icon or its menu.
    case menuBar
    /// The Dock icon (click or Dock menu).
    case dock
    /// The stop button on the status pill.
    case stopButton
    /// Esc pressed twice.
    case escapeTwice
    /// A spoken "stop" handled on the client.
    case voice

    /// The `user.stop` source reported for a stop from this entry point.
    public var stopSource: StopSource {
        switch self {
        case .hotkey: return .hotkey
        case .menuBar, .dock: return .menu
        case .stopButton: return .button
        case .escapeTwice: return .escapeTwice
        case .voice: return .voice
        }
    }
}

/// Creates and ends sessions on behalf of `SessionControlCenter` (FreefallApp).
///
/// `startSession` builds a `SessionController` and awaits its `start()`;
/// `stopSession` calls `SessionController.stop(source:)` and must also work
/// while `startSession` is still connecting (cancel the start).
public protocol SessionLifecycleDriver: Sendable {
    /// Create and start a session; returns once it is ready. Throws on failure.
    func startSession(from entryPoint: ControlEntryPoint) async throws
    /// End the running or starting session.
    func stopSession(source: StopSource) async
}

/// Lifecycle phase as seen by the control layer.
public enum SessionControlPhase: String, Sendable, Hashable {
    case idle
    case starting
    case active
    case stopping
}

/// Result of a start/stop/toggle request.
public enum SessionControlOutcome: Sendable, Hashable {
    /// A session was started and is ready.
    case started
    /// The session was stopped.
    case stopped
    /// Nothing was done.
    case ignored(SessionControlIgnoreReason)
    /// Starting failed (content-free description).
    case failed(String)
}

/// Why a request was ignored.
public enum SessionControlIgnoreReason: String, Sendable, Hashable {
    /// A repeat of the previous request from the same entry point.
    case debounced
    /// A session is already starting.
    case alreadyStarting
    /// A session is already running.
    case alreadyActive
    /// No session is running.
    case notRunning
    /// The session is already stopping.
    case alreadyStopping
    /// The start was cancelled by a stop request while connecting.
    case cancelledByStop
}

/// Events for the UI (menu titles, Dock menu, hotkey preferences).
public enum SessionControlEvent: Sendable, Hashable {
    case phaseChanged(SessionControlPhase)
    /// The toggle hotkey changed (`nil` = disabled).
    case hotkeyChanged(HotkeyChord?)
    /// Registering the hotkey failed (content-free description).
    case hotkeyUnavailable(String)
}

/// The single start/stop API used by every entry point (FR-01): the global
/// hotkey, the menu-bar icon, the Dock icon, the stop button, Esc twice and
/// voice all call `toggle`, `start` or `stop` here, so they behave the same.
///
/// Requests are serialized: a toggle while connecting cancels the start, a
/// second stop while stopping is ignored, and repeats from the same entry
/// point within `debounceMs` (hotkey auto-repeat, double clicks) are dropped.
public actor SessionControlCenter {
    /// UI events; single consumer.
    public nonisolated let events: AsyncStream<SessionControlEvent>
    private let eventsContinuation: AsyncStream<SessionControlEvent>.Continuation

    private let driver: any SessionLifecycleDriver
    private let hotkeys: (any GlobalHotkeyRegistrar)?
    private let clock: any FreefallClock
    private let debounceMs: Double

    private var currentPhase: SessionControlPhase = .idle
    private var startGeneration: UInt64 = 0
    private var lastToggle: [ControlEntryPoint: Double] = [:]
    private var hotkeyRegistration: HotkeyRegistration?

    /// - Parameters:
    ///   - driver: creates and ends sessions.
    ///   - hotkeys: global hotkey registrar (`CarbonHotkeyRegistrar.shared` on macOS); `nil` disables hotkeys.
    ///   - clock: time source for debouncing.
    ///   - debounceMs: repeat window per entry point.
    public init(
        driver: any SessionLifecycleDriver,
        hotkeys: (any GlobalHotkeyRegistrar)? = nil,
        clock: any FreefallClock = SystemClock(),
        debounceMs: Double = ControlDefaults.toggleDebounceMs
    ) {
        self.driver = driver
        self.hotkeys = hotkeys
        self.clock = clock
        self.debounceMs = max(0, debounceMs)
        var continuation: AsyncStream<SessionControlEvent>.Continuation!
        events = AsyncStream(bufferingPolicy: .bufferingNewest(64)) { continuation = $0 }
        eventsContinuation = continuation
    }

    deinit {
        eventsContinuation.finish()
    }

    // MARK: - State

    /// Current phase.
    public var phase: SessionControlPhase { currentPhase }

    /// The registered toggle hotkey, if any.
    public var toggleHotkey: HotkeyChord? { hotkeyRegistration?.chord }

    // MARK: - Commands

    /// Start when idle, stop when starting or running.
    @discardableResult
    public func toggle(from entryPoint: ControlEntryPoint) async -> SessionControlOutcome {
        let now = clock.uptimeMs()
        if let last = lastToggle[entryPoint], now >= last, now - last < debounceMs {
            return .ignored(.debounced)
        }
        lastToggle[entryPoint] = now
        switch currentPhase {
        case .idle:
            return await start(from: entryPoint)
        case .starting, .active:
            return await stop(from: entryPoint)
        case .stopping:
            return .ignored(.alreadyStopping)
        }
    }

    /// Start a session if none is running.
    @discardableResult
    public func start(from entryPoint: ControlEntryPoint) async -> SessionControlOutcome {
        switch currentPhase {
        case .starting: return .ignored(.alreadyStarting)
        case .active: return .ignored(.alreadyActive)
        case .stopping: return .ignored(.alreadyStopping)
        case .idle: break
        }
        startGeneration &+= 1
        let generation = startGeneration
        setPhase(.starting)
        do {
            try await driver.startSession(from: entryPoint)
        } catch {
            guard isCurrentStart(generation) else { return .ignored(.cancelledByStop) }
            setPhase(.idle)
            return .failed(Self.describe(error))
        }
        guard isCurrentStart(generation) else { return .ignored(.cancelledByStop) }
        setPhase(.active)
        return .started
    }

    /// Stop the starting or running session.
    @discardableResult
    public func stop(from entryPoint: ControlEntryPoint) async -> SessionControlOutcome {
        switch currentPhase {
        case .idle: return .ignored(.notRunning)
        case .stopping: return .ignored(.alreadyStopping)
        case .starting, .active: break
        }
        setPhase(.stopping)
        await driver.stopSession(source: entryPoint.stopSource)
        if currentPhase == .stopping { setPhase(.idle) }
        return .stopped
    }

    /// The session ended on its own (server end, fatal error, connection
    /// lost). Call on `SessionEvent.ended`.
    public func sessionDidEnd() {
        if currentPhase == .active { setPhase(.idle) }
    }

    // MARK: - Hotkey

    /// Register `chord` as the start/stop hotkey, replacing the previous one;
    /// `nil` disables the hotkey.
    public func setToggleHotkey(_ chord: HotkeyChord?) async throws {
        if let chord, let problem = chord.validationError { throw problem }
        guard let hotkeys else {
            if chord != nil { throw HotkeyRegistrationError.unsupportedPlatform }
            return
        }
        if let previous = hotkeyRegistration {
            if previous.chord == chord { return }
            await hotkeys.unregister(previous)
            hotkeyRegistration = nil
        }
        guard let chord else {
            eventsContinuation.yield(.hotkeyChanged(nil))
            return
        }
        do {
            hotkeyRegistration = try await hotkeys.register(chord) { [weak self] in
                guard let self else { return }
                Task { await self.toggle(from: .hotkey) }
            }
            eventsContinuation.yield(.hotkeyChanged(chord))
        } catch {
            eventsContinuation.yield(.hotkeyUnavailable(String(describing: error)))
            throw error
        }
    }

    /// Parse and register a hotkey string such as `"⌥Space"`.
    @discardableResult
    public func setToggleHotkey(string: String) async throws -> HotkeyChord {
        let chord = try HotkeyChord.parse(string).get()
        try await setToggleHotkey(chord)
        return chord
    }

    // MARK: - Private

    /// Content-free error description: the error's type, plus the case name
    /// for enum cases with associated values. Never includes payload text.
    static func describe(_ error: Error) -> String {
        let typeName = String(describing: type(of: error))
        let mirror = Mirror(reflecting: error)
        if mirror.displayStyle == .enum, let label = mirror.children.first?.label {
            return "\(typeName).\(label)"
        }
        return typeName
    }

    private func isCurrentStart(_ generation: UInt64) -> Bool {
        generation == startGeneration && currentPhase == .starting
    }

    private func setPhase(_ phase: SessionControlPhase) {
        guard phase != currentPhase else { return }
        currentPhase = phase
        eventsContinuation.yield(.phaseChanged(phase))
    }
}
