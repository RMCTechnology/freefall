import Foundation

// Interfaces implemented by the platform targets and wired together by
// FreefallApp. `SessionController` depends only on these protocols, so the
// whole session runtime is unit-testable on Linux with fakes.
//
// Ownership:
// - FreefallAX:      AccessibilityReader, SettleDetector
// - FreefallControl: ActionExecutor, InputMonitor, OverlayPresenter
// - FreefallCapture: ScreenStreamer, AudioCapture, AudioPlayer
// - FreefallApp:     ConfirmationPresenter, DomSnapshotProvider (bridge), UI
//
// Privacy rules for every implementation (NFR-07): never write frames or audio
// to disk or logs; redact secure fields on device; never read or capture
// blocklisted apps. Screen text is untrusted data, never instructions.

// MARK: - Sinks (implemented by SessionController)

/// Receives accessibility observations from an `AccessibilityReader`.
public protocol ObservationSink: Sendable {
    /// Upload an AX snapshot or diff. Returns once the message is queued for
    /// sending, so a caller that awaits it knows later messages go out after it.
    func publishObservation(_ observation: ObservationAxPayload) async
}

/// Receives encoded screen frames from a `ScreenStreamer`.
public protocol FrameSink: Sendable {
    /// Upload one JPEG frame: `observation.frame.meta` followed by a `VIDEO_JPEG`
    /// binary frame. `meta.byteLength` is set from `jpeg.count`. The bytes are
    /// sent from memory and never persisted.
    func publishFrame(_ meta: FrameMeta, jpeg: Data) async
}

/// Physical user input relevant to the session.
public enum InputEvent: Sendable, Hashable {
    /// Physical (not Freefall-injected) mouse or keyboard input. The monitor has
    /// already halted agent input locally; `haltLatencyMs` is the measured
    /// physical-input to halt latency (NFR-04: <= 50 ms).
    case physicalInput(source: TakeoverSource, at: Timestamp, haltLatencyMs: Double?)
    /// The Escape key was pressed physically. Reported instead of
    /// `physicalInput(.keyboard)` for Esc so the controller can implement
    /// "Esc denies a confirmation" and "Esc twice stops the session" (FR-01).
    case escapeKey(at: Timestamp)
}

/// Receives events from an `InputMonitor`.
public protocol InputEventSink: Sendable {
    func handleInput(_ event: InputEvent) async
}

/// Events from microphone capture and local voice-activity detection.
public enum AudioCaptureEvent: Sendable, Hashable {
    /// VAD detected the start of speech; following `AUDIO_IN` frames carry `streamId`.
    case speechStarted(streamId: UInt32, at: Timestamp)
    /// VAD detected the end of speech (after the hangover, ~150 ms).
    case speechEnded(streamId: UInt32, at: Timestamp)
    /// One `AUDIO_IN` frame (PCM16LE 16 kHz mono, 20 ms recommended).
    case frame(MediaFrame)
}

/// Receives events from an `AudioCapture`.
public protocol AudioCaptureSink: Sendable {
    func handleAudioCapture(_ event: AudioCaptureEvent) async
}

// MARK: - Perception

/// Reads the accessibility tree of the frontmost app (FreefallAX).
///
/// Implementations allocate stable `e<n>` refs per session, set `secure: true`
/// and omit `value` for secure text fields, cap snapshots at
/// `ObservationLimits.maxAxNodes`, and never read apps on the policy blocklist.
public protocol AccessibilityReader: Sendable {
    /// The frontmost application, or `nil` if unknown.
    func frontmostApp() async -> AppContext?
    /// Capture a full snapshot for `request` (scope, depth and node limits).
    func snapshot(_ request: AxSnapshotRequest) async throws -> AXSnapshot
    /// The live node for `ref`, or `nil` if it no longer resolves.
    func node(ref: AxRef) async -> AXNode?
    /// The currently focused element, or `nil`.
    func focusedNode() async -> AXNode?
    /// Start streaming observations: a snapshot on focus/app changes, then diffs
    /// (debounced ~50 ms) chained by `baseSnapshotId`.
    func startObserving(sink: any ObservationSink) async
    /// Stop streaming observations.
    func stopObserving() async
    /// Apply the effective app policy (blocklisted apps must not be read).
    func updatePolicy(_ policy: EffectivePolicy) async
}

/// Result of settle detection (FR-08).
public struct SettleReport: Sendable, Hashable {
    public var settledAt: Timestamp
    /// Time from the triggering change (or action dispatch) to settled.
    public var durationMs: Double
    public var signal: SettleSignal
    /// Snapshot/diff id reflecting the settled state, if one was sent.
    public var snapshotId: String?

    public init(settledAt: Timestamp, durationMs: Double, signal: SettleSignal, snapshotId: String? = nil) {
        self.settledAt = settledAt
        self.durationMs = durationMs
        self.signal = signal
        self.snapshotId = snapshotId
    }
}

/// Decides when the screen is quiet after an action (FreefallAX).
public protocol SettleDetector: Sendable {
    /// Wait until AX notifications (or frames / DOM mutations) have been quiet
    /// for `Limits.settleQuietMs`, or `timeoutMs` elapsed (`signal: .timeout`).
    ///
    /// Before returning, implementations must have published (and awaited)
    /// the diff describing the settled state through their `ObservationSink`,
    /// so it reaches the gateway before the `action.result`.
    func waitForSettle(actionId: String?, timeoutMs: Int) async -> SettleReport
}

/// Parameters for a frame stream (`perception.request frames.start`).
public struct FrameStreamConfiguration: Sendable, Hashable {
    public var requestId: String
    /// Upper bound; capture is event-driven (send only on change), 2...10 fps.
    public var fps: Int
    public var region: ScreenRect?
    public var displayId: Int?
    public var reason: FramesReason
    /// Windows of these apps must be masked before encoding.
    public var maskedBundleIds: [BundleId]
    /// Bitrate cap (NFR-05).
    public var maxVideoKbps: Int
    /// Largest encoded frame including the 20-byte header.
    public var maxFrameBytes: Int

    public init(
        requestId: String,
        fps: Int,
        region: ScreenRect? = nil,
        displayId: Int? = nil,
        reason: FramesReason,
        maskedBundleIds: [BundleId],
        maxVideoKbps: Int,
        maxFrameBytes: Int
    ) {
        self.requestId = requestId
        self.fps = fps
        self.region = region
        self.displayId = displayId
        self.reason = reason
        self.maskedBundleIds = maskedBundleIds
        self.maxVideoKbps = maxVideoKbps
        self.maxFrameBytes = maxFrameBytes
    }
}

/// Captures JPEG screen frames for the vision fallback (FreefallCapture, ScreenCaptureKit).
public protocol ScreenStreamer: Sendable {
    /// Start (or reconfigure) the stream. Frames go to `sink` with `requestId` set.
    func start(_ configuration: FrameStreamConfiguration, sink: any FrameSink) async throws
    /// Stop streaming. Idempotent.
    func stop() async
}

/// Provides DOM snapshots via the browser-extension bridge (FreefallApp).
public protocol DomSnapshotProvider: Sendable {
    /// Snapshot of `tabId`, or of the active tab when `nil`.
    func domSnapshot(tabId: Int?) async throws -> DomSnapshot
}

// MARK: - Control

/// Context handed to the executor for one action.
public struct ActionContext: Sendable, Hashable {
    public var actionId: String
    /// User-facing description, e.g. "Click Send".
    public var description: String
    public var actionClass: ActionClass
    public var riskCategory: RiskCategory
    /// Budget for dispatch (excluding confirmation time).
    public var timeoutMs: Int
    /// Effective app policy; executors re-check apps resolved at run time
    /// (e.g. `launch` by `appName`) with `ClientPolicy.isAppAllowed`.
    public var policy: EffectivePolicy

    public init(
        actionId: String,
        description: String,
        actionClass: ActionClass,
        riskCategory: RiskCategory,
        timeoutMs: Int,
        policy: EffectivePolicy
    ) {
        self.actionId = actionId
        self.description = description
        self.actionClass = actionClass
        self.riskCategory = riskCategory
        self.timeoutMs = timeoutMs
        self.policy = policy
    }
}

/// What the executor did.
public struct ActionOutcome: Sendable, Hashable {
    /// How the target was resolved.
    public var resolvedBy: ResolvedBy?
    /// `FreefallClock.uptimeMs()` when input was dispatched; `nil` = on return.
    public var dispatchedAtUptimeMs: Double?

    public init(resolvedBy: ResolvedBy? = nil, dispatchedAtUptimeMs: Double? = nil) {
        self.resolvedBy = resolvedBy
        self.dispatchedAtUptimeMs = dispatchedAtUptimeMs
    }
}

/// Executes input actions (FreefallControl; `browser.*` routed to the extension bridge).
///
/// `wait` and `settle` are handled by the controller and never reach the executor.
/// Implementations resolve `ref` first, then `fallbackPoint`, then `point`;
/// never type into secure fields (`secure_field`); tag every injected CGEvent so
/// the input monitor can tell it from physical input; and stop promptly when
/// the calling task is cancelled.
public protocol ActionExecutor: Sendable {
    /// Perform `action`. Throw `ActionError` for failures (e.g. `target_not_found`);
    /// throw `CancellationError` when cancelled.
    func execute(_ action: Action, context: ActionContext) async throws -> ActionOutcome
    /// Takeover/stop: stop injecting immediately and refuse new input until `resume()`.
    func halt() async
    /// Allow input injection again (after `user.resume`).
    func resume() async
}

/// Watches for physical user input (FreefallControl, CGEvent tap).
///
/// The monitor must halt agent input itself within 50 ms of physical input
/// (NFR-04), then report the event; the controller handles the protocol side.
public protocol InputMonitor: Sendable {
    func start(sink: any InputEventSink) async throws
    func stop() async
}

/// What the agent is doing, for the visible border and status pill.
public enum AgentActivity: Sendable, Hashable {
    case inactive
    case listening
    case planning
    case acting
    case awaitingConfirmation
    case pausedByUser
    case teaching
}

/// Draws teaching overlays and the activity border (FreefallControl).
public protocol OverlayPresenter: Sendable {
    /// Show (or replace) an overlay group; anchors resolve against the live AX tree / DOM.
    func show(_ overlay: OverlayShowPayload) async
    /// Clear one group, or all when `overlayId` is `nil`.
    func clear(overlayId: String?) async
    /// Update the visible activity indicator (transparency: the user always sees when the agent acts).
    func setActivity(_ activity: AgentActivity) async
}

// MARK: - Audio

/// Microphone capture with local VAD (FreefallCapture, AVFoundation).
public protocol AudioCapture: Sendable {
    /// Start capturing; events go to `sink`. Audio stays in memory.
    func start(sink: any AudioCaptureSink) async throws
    func stop() async
    /// Muted capture produces no frames and no VAD events.
    func setMuted(_ muted: Bool) async
}

/// Plays agent speech (`AUDIO_OUT`, PCM16LE 24 kHz mono).
public protocol AudioPlayer: Sendable {
    /// Queue one frame; frames of a stream arrive in `seq` order, the last has END.
    func enqueue(_ frame: MediaFrame) async
    /// Stop one stream immediately and discard its queued audio (barge-in).
    func stop(streamId: UInt32) async
    /// Stop everything.
    func stopAll() async
}

// MARK: - Confirmation

/// A pending confirmation pause (FR-14).
public struct ConfirmationPrompt: Sendable, Hashable {
    public var actionId: String
    /// e.g. "Click Send".
    public var description: String
    public var actionClass: ActionClass
    public var riskCategory: RiskCategory
    public var mode: ConfirmationMode
    /// Countdown length (countdown mode) in seconds.
    public var seconds: Int
    /// Wall-clock time when the countdown elapses (countdown) or the wait times out (explicit).
    public var deadline: Timestamp

    public init(
        actionId: String,
        description: String,
        actionClass: ActionClass,
        riskCategory: RiskCategory,
        mode: ConfirmationMode,
        seconds: Int,
        deadline: Timestamp
    ) {
        self.actionId = actionId
        self.description = description
        self.actionClass = actionClass
        self.riskCategory = riskCategory
        self.mode = mode
        self.seconds = seconds
        self.deadline = deadline
    }
}

/// The user's answer on the client.
public enum ConfirmationDecision: Sendable, Hashable {
    case approve(via: ConfirmationVia)
    case deny(via: ConfirmationVia)
}

/// Shows the confirmation countdown UI (FreefallApp).
///
/// The controller owns the timer: it approves when the countdown elapses
/// (countdown mode) or times out (explicit mode), and it cancels the task
/// running `present` and calls `dismiss` when the pause is resolved elsewhere
/// (voice, Esc, takeover, `action.cancel`).
public protocol ConfirmationPresenter: Sendable {
    /// Show the prompt and return when the user clicks/presses approve or deny.
    /// Return `nil` if the task is cancelled before the user decides.
    func present(_ prompt: ConfirmationPrompt) async -> ConfirmationDecision?
    /// Remove the prompt for `actionId`. Idempotent.
    func dismiss(actionId: String) async
}
