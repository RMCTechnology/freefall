#if os(macOS)
import AppKit
import FreefallAX
import FreefallCapture
import FreefallControl
import FreefallCore
import Foundation

/// Late-bound reference to the control center (the assembler is created
/// before the control center, which needs the runtime that needs the assembler).
public final class ControlCenterReference: @unchecked Sendable {
    private let lock = NSLock()
    private var value: SessionControlCenter?

    public init() {}

    public var center: SessionControlCenter? {
        get { lock.withLock { value } }
        set { lock.withLock { value = newValue } }
    }
}

/// Builds the macOS components for one session and wires them together:
///
/// - FreefallAX: `AccessibilityService` (reader), `AXSettleDetector`,
///   `AXActionExecutor`, sharing one `HaltFlag` with the takeover monitor.
/// - FreefallCapture: ScreenCaptureKit streamer; secure-field rectangles from
///   every AX update are pushed to it for on-device redaction, and a frame is
///   requested after each settle.
/// - FreefallControl: `TakeoverMonitor` (CGEvent tap; ignores the start/stop
///   hotkey; Esc twice stops via the control center), the countdown
///   confirmation pill.
/// - FreefallAppKit: microphone capture + VAD, speech playback, teaching
///   overlays and activity border, status-pill exclusion zone.
/// - Transport: `URLSessionWebSocketTransport` (TLS by the system).
public struct MacSessionAssembler: SessionAssembler {
    private let settings: @Sendable () async -> AppSettings
    private let startMuted: @Sendable () async -> Bool
    private let tokenStore: any AuthTokenStore
    private let permissions: any PermissionChecker
    private let audioHost: AudioEngineHost
    private let overlays: TeachingOverlayPresenter
    private let pill: StatusPillController
    private let control: ControlCenterReference
    /// Executor for `browser.*` actions (browser-extension bridge), when available.
    private let browserExecutor: (@Sendable () -> (any ActionExecutor)?)?
    /// DOM snapshot provider (browser-extension bridge), when available.
    private let domProvider: (@Sendable () -> (any DomSnapshotProvider)?)?

    public init(
        settings: @escaping @Sendable () async -> AppSettings,
        startMuted: @escaping @Sendable () async -> Bool,
        tokenStore: any AuthTokenStore,
        permissions: any PermissionChecker,
        audioHost: AudioEngineHost,
        overlays: TeachingOverlayPresenter,
        pill: StatusPillController,
        control: ControlCenterReference,
        browserExecutor: (@Sendable () -> (any ActionExecutor)?)? = nil,
        domProvider: (@Sendable () -> (any DomSnapshotProvider)?)? = nil
    ) {
        self.settings = settings
        self.startMuted = startMuted
        self.tokenStore = tokenStore
        self.permissions = permissions
        self.audioHost = audioHost
        self.overlays = overlays
        self.pill = pill
        self.control = control
        self.browserExecutor = browserExecutor
        self.domProvider = domProvider
    }

    public func assemble(mode: SessionMode, entryPoint: ControlEntryPoint) async throws -> AssembledSession {
        let settings = await self.settings()
        var statuses: [PermissionKind: PermissionStatus] = [:]
        for kind in PermissionKind.allCases {
            statuses[kind] = await permissions.status(of: kind)
        }
        let browser = browserExecutor?()
        let dom = domProvider?()
        let capabilities = PermissionPlan.capabilities(
            statuses: statuses,
            browserExtension: ClientCapabilities.BrowserExtension(available: browser != nil && dom != nil)
        )
        let client = await MainActor.run { Self.clientInfo() }
        let configuration = try SessionConfigurationFactory.make(
            settings: settings,
            tokenStore: tokenStore,
            mode: mode,
            client: client,
            capabilities: capabilities
        )

        let clock = SystemClock()
        let haltFlag = HaltFlag()
        let policy = EffectivePolicy(appAllowlist: settings.appAllowlist, appBlocklist: settings.appBlocklist)
        let ax = FreefallAX.makeComponents(clock: clock, haltFlag: haltFlag, browser: browser, policy: policy)
        let baseReader = ax.reader
        let screen = ScreenCapture.makeStreamer(frontmostApp: { await baseReader.frontmostApp() })
        let reader = ObservedAccessibilityReader(base: baseReader) { tree in
            await screen.setSensitiveRegions(SensitiveRegionPolicy.regions(for: tree))
        }
        let settle = FrameRequestingSettleDetector(base: ax.settle) { _ in
            await screen.requestFrame()
        }

        let monitor = TakeoverMonitor.system(haltSwitch: haltFlag, clock: clock)
        if let chord = settings.hotkeyChord { monitor.setIgnoredChords([chord]) }
        let control = self.control
        monitor.setDoubleEscapeHandler { _ in
            Task { await control.center?.stop(from: .escapeTwice) }
        }

        let confirmation = CountdownConfirmationPresenter(
            display: ConfirmationPillPanel(exclusionZones: monitor.exclusionZones),
            speaker: settings.speakConfirmationsLocally ? SystemConfirmationSpeaker() : nil,
            clock: clock,
            locale: settings.language
        )

        let muted = await startMuted()
        let microphone: (any AudioCapture)? = statuses[.microphone] == .granted
            ? MicrophoneCapture(host: audioHost, clock: clock, startMuted: muted)
            : nil
        let player = SpeechPlayer(host: audioHost)

        await overlays.setResolver(AccessibilityAnchorResolver(reader: reader))
        let zones = monitor.exclusionZones
        await MainActor.run { pill.setExclusionZones(zones) }

        let dependencies = SessionDependencies(
            accessibility: reader,
            settle: settle,
            executor: ax.executor,
            input: monitor,
            overlays: overlays,
            confirmation: confirmation,
            screen: capabilities.screenRecording ? screen : nil,
            audioCapture: microphone,
            audioPlayer: player,
            dom: dom,
            transport: URLSessionWebSocketTransport(),
            clock: clock
        )
        let overlays = self.overlays
        let pill = self.pill
        return AssembledSession(
            configuration: configuration,
            dependencies: dependencies,
            options: SessionConfigurationFactory.controllerOptions(),
            onStateChanged: { state in
                monitor.setSensitivity(TakeoverSensitivity(sessionState: state))
            },
            onEnded: {
                await screen.stop()
                await overlays.setResolver(nil)
                await MainActor.run { pill.setExclusionZones(nil) }
            }
        )
    }

    /// Platform, versions and primary display.
    @MainActor
    static func clientInfo() -> ClientInfo {
        let display = (NSScreen.screens.first ?? NSScreen.main).map {
            ClientInfo.Display(w: Double($0.frame.width), h: Double($0.frame.height), scale: Double($0.backingScaleFactor))
        }
        return ClientInfo(platform: .macos, appVersion: AppInfo.version, osVersion: AppInfo.osVersion, display: display, timeZone: TimeZone.current.identifier)
    }
}
#endif
