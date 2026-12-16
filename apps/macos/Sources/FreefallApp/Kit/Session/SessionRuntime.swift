import Foundation
import FreefallControl
import FreefallCore

/// Everything needed to run one session, produced by a `SessionAssembler`.
public struct AssembledSession: Sendable {
    public var configuration: SessionConfiguration
    public var dependencies: SessionDependencies
    public var options: SessionControllerOptions
    /// Called synchronously for each state change before the UI sees it
    /// (e.g. takeover sensitivity must follow the state without delay).
    public var onStateChanged: (@Sendable (SessionState) -> Void)?
    /// Called once after the session ended, to release per-session resources.
    public var onEnded: (@Sendable () async -> Void)?

    public init(
        configuration: SessionConfiguration,
        dependencies: SessionDependencies,
        options: SessionControllerOptions = SessionControllerOptions(),
        onStateChanged: (@Sendable (SessionState) -> Void)? = nil,
        onEnded: (@Sendable () async -> Void)? = nil
    ) {
        self.configuration = configuration
        self.dependencies = dependencies
        self.options = options
        self.onStateChanged = onStateChanged
        self.onEnded = onEnded
    }
}

/// Builds the platform components of a session (macOS: `MacSessionAssembler`).
public protocol SessionAssembler: Sendable {
    /// Assemble a new session in `mode`. Throws `SessionStartFailure` when the
    /// app is not configured.
    func assemble(mode: SessionMode, entryPoint: ControlEntryPoint) async throws -> AssembledSession
}

/// Why a session could not be started (shown to the user).
public enum SessionStartFailure: Error, Sendable, Hashable {
    /// Gateway URL or workspace missing/invalid.
    case notConfigured
    /// No access token stored.
    case missingToken
    /// Connecting or the handshake failed (content-free description).
    case connectFailed(String)
}

/// Events from `SessionRuntime` to the app model.
public enum RuntimeEvent: Sendable {
    /// A session is being started.
    case starting(mode: SessionMode)
    /// Starting failed before the session became ready.
    case startFailed(SessionStartFailure)
    /// A controller event, in order.
    case session(SessionEvent)
}

/// Owns the current `SessionController` and implements the start/stop driver
/// used by `SessionControlCenter` (FR-01). Commands from the UI (typed text,
/// mute, mode, resume) are forwarded to the live controller.
public actor SessionRuntime: SessionLifecycleDriver {
    private let assembler: any SessionAssembler
    private let onEvent: @Sendable (RuntimeEvent) async -> Void

    private var controller: SessionController?
    private var pump: Task<Void, Never>?
    private var startGeneration: UInt64 = 0
    private var stopRequestedDuringAssembly = false
    private var assembling = false
    /// Mode for the next session.
    public private(set) var preferredMode: SessionMode

    /// - Parameters:
    ///   - assembler: builds the platform components per session.
    ///   - preferredMode: initial mode for new sessions.
    ///   - onEvent: receives runtime and controller events in order.
    public init(assembler: any SessionAssembler, preferredMode: SessionMode = .act, onEvent: @escaping @Sendable (RuntimeEvent) async -> Void) {
        self.assembler = assembler
        self.preferredMode = preferredMode
        self.onEvent = onEvent
    }

    /// True while a controller exists (starting or live).
    public var hasSession: Bool { controller != nil }

    /// The live controller's state, or `.idle`.
    public func state() async -> SessionState {
        guard let controller else { return .idle }
        return await controller.state
    }

    // MARK: - SessionLifecycleDriver

    public func startSession(from entryPoint: ControlEntryPoint) async throws {
        guard controller == nil, !assembling else { throw SessionClientError.alreadyStarted }
        startGeneration &+= 1
        let generation = startGeneration
        stopRequestedDuringAssembly = false
        assembling = true
        let mode = preferredMode
        await onEvent(.starting(mode: mode))
        let assembled: AssembledSession
        do {
            assembled = try await assembler.assemble(mode: mode, entryPoint: entryPoint)
        } catch {
            assembling = false
            let failure = (error as? SessionStartFailure) ?? .connectFailed(ErrorDescription.contentFree(error))
            await onEvent(.startFailed(failure))
            throw failure
        }
        assembling = false
        guard generation == startGeneration, !stopRequestedDuringAssembly else {
            await assembled.onEnded?()
            throw CancellationError()
        }
        let controller = SessionController(configuration: assembled.configuration, dependencies: assembled.dependencies, options: assembled.options)
        self.controller = controller
        let onEvent = self.onEvent
        pump = Task { [weak self] in
            for await event in controller.events {
                if case .stateChanged(let state) = event { assembled.onStateChanged?(state) }
                await onEvent(.session(event))
            }
            await assembled.onEnded?()
            await self?.controllerFinished(controller)
        }
        do {
            try await controller.start()
        } catch {
            // The controller already emitted `.ended(...)` and finalised; allow
            // a new start right away (the pump drains the remaining events).
            if self.controller === controller { self.controller = nil }
            throw SessionStartFailure.connectFailed(ErrorDescription.contentFree(error))
        }
    }

    public func stopSession(source: StopSource) async {
        if assembling { stopRequestedDuringAssembly = true }
        guard let controller else { return }
        await controller.stop(source: source)
    }

    // MARK: - Commands

    /// Send a typed instruction (FR-05). Returns the utterance id, or `nil`.
    public func sendText(_ text: String) async -> String? {
        guard let controller else { return nil }
        return await controller.sendText(text)
    }

    /// Mute or unmute the microphone.
    public func setMuted(_ muted: Bool) async {
        await controller?.setMuted(muted)
    }

    /// Switch modes; also becomes the mode of the next session.
    public func setMode(_ mode: SessionMode) async {
        preferredMode = mode
        await controller?.setMode(mode)
    }

    /// Change the session language.
    public func setLocale(_ locale: SessionLocale) async {
        await controller?.setLocale(locale)
    }

    /// Hand control back after a takeover.
    public func resumeAfterTakeover() async {
        await controller?.resumeAfterTakeover()
    }

    /// Answer an injection alert.
    public func respondToInjection(alertId: String, proceed: Bool, via: InjectionResponseVia) async {
        await controller?.respondToInjection(alertId: alertId, proceed: proceed, via: via)
    }

    // MARK: - Private

    private func controllerFinished(_ finished: SessionController) {
        guard controller === finished else { return }
        controller = nil
        pump = nil
    }
}

/// Content-free error descriptions (never include payload or screen text).
public enum ErrorDescription {
    /// The error's type, plus the case name for enum cases (e.g. `TransportError.timedOut`).
    public static func contentFree(_ error: Error) -> String {
        let typeName = String(describing: type(of: error))
        let mirror = Mirror(reflecting: error)
        if mirror.displayStyle == .enum {
            if let label = mirror.children.first?.label { return "\(typeName).\(label)" }
            return "\(typeName).\(String(describing: error))"
        }
        return typeName
    }
}
