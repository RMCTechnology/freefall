import Foundation

// Mirror of `packages/protocol/src/server-messages.ts` (gateway -> client).

/// PCM audio format descriptor (`AudioFormat` in TypeScript).
public struct PCMAudioFormat: Codable, Sendable, Hashable {
    /// Always `pcm16le`.
    public var encoding: String
    public var sampleRate: Int
    /// Always 1 (mono).
    public var channels: Int

    public init(encoding: String = "pcm16le", sampleRate: Int, channels: Int = 1) {
        self.encoding = encoding
        self.sampleRate = sampleRate
        self.channels = channels
    }

    /// Microphone input: PCM16LE 16 kHz mono (`AUDIO_IN_FORMAT`).
    public static let audioIn = PCMAudioFormat(sampleRate: 16_000)
    /// Agent speech: PCM16LE 24 kHz mono (`AUDIO_OUT_FORMAT`).
    public static let audioOut = PCMAudioFormat(sampleRate: 24_000)

    private enum CodingKeys: String, CodingKey { case encoding, sampleRate, channels }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        encoding = try c.decode(String.self, forKey: .encoding)
        sampleRate = try c.decode(Int.self, forKey: .sampleRate)
        channels = try c.decode(Int.self, forKey: .channels)
        guard encoding == "pcm16le", channels == 1, sampleRate > 0 else {
            throw DecodingError.dataCorrupted(.init(codingPath: c.codingPath, debugDescription: "Only pcm16le mono is supported"))
        }
    }
}

/// Limits the client must respect for this session.
public struct SessionLimits: Codable, Sendable, Hashable {
    public var minFps: Int
    public var maxFps: Int
    public var maxVideoKbps: Int
    public var maxBinaryFrameBytes: Int
    public var maxActionsPerMinute: Int
    public var resumeWindowMs: Int
    public var audioIn: PCMAudioFormat
    public var audioOut: PCMAudioFormat

    public init(
        minFps: Int,
        maxFps: Int,
        maxVideoKbps: Int,
        maxBinaryFrameBytes: Int,
        maxActionsPerMinute: Int,
        resumeWindowMs: Int,
        audioIn: PCMAudioFormat,
        audioOut: PCMAudioFormat
    ) {
        self.minFps = minFps
        self.maxFps = maxFps
        self.maxVideoKbps = maxVideoKbps
        self.maxBinaryFrameBytes = maxBinaryFrameBytes
        self.maxActionsPerMinute = maxActionsPerMinute
        self.resumeWindowMs = resumeWindowMs
        self.audioIn = audioIn
        self.audioOut = audioOut
    }

    /// `DEFAULT_SESSION_LIMITS`.
    public static let `default` = SessionLimits(
        minFps: Limits.minFps,
        maxFps: Limits.maxFps,
        maxVideoKbps: Limits.maxVideoKbps,
        maxBinaryFrameBytes: BinaryFraming.maxFrameBytes,
        maxActionsPerMinute: Limits.maxActionsPerMinute,
        resumeWindowMs: Limits.resumeWindowMs,
        audioIn: .audioIn,
        audioOut: .audioOut
    )
}

/// Plan and quota state at session start.
public struct PlanState: Codable, Sendable, Hashable {
    public var tier: PlanTier
    public var minutesUsed: Double
    public var minutesIncluded: Double
    public var percentUsed: Double

    public init(tier: PlanTier, minutesUsed: Double, minutesIncluded: Double, percentUsed: Double) {
        self.tier = tier
        self.minutesUsed = minutesUsed
        self.minutesIncluded = minutesIncluded
        self.percentUsed = percentUsed
    }
}

/// Effective (merged workspace + local) app policy the client must enforce.
public struct EffectivePolicy: Codable, Sendable, Hashable {
    public var appAllowlist: [BundleId]
    public var appBlocklist: [BundleId]
    public var allowScripts: Bool
    public var allowFrameStreaming: Bool

    public init(appAllowlist: [BundleId] = [], appBlocklist: [BundleId] = [], allowScripts: Bool = true, allowFrameStreaming: Bool = true) {
        self.appAllowlist = appAllowlist
        self.appBlocklist = appBlocklist
        self.allowScripts = allowScripts
        self.allowFrameStreaming = allowFrameStreaming
    }
}

/// `session.ready`: session accepted (fresh or resumed).
public struct SessionReadyPayload: Codable, Sendable, Hashable {
    public var sessionId: String
    /// Opaque, single-use; rotated on every `session.ready`.
    public var resumeToken: String
    public var resumed: Bool
    /// Highest client `seq` the gateway processed; the client replays anything newer.
    public var lastClientSeq: Seq
    public var limits: SessionLimits
    public var plan: PlanState
    public var policy: EffectivePolicy
    public var mode: SessionMode
    public var locale: SessionLocale

    public init(
        sessionId: String,
        resumeToken: String,
        resumed: Bool,
        lastClientSeq: Seq,
        limits: SessionLimits,
        plan: PlanState,
        policy: EffectivePolicy,
        mode: SessionMode,
        locale: SessionLocale
    ) {
        self.sessionId = sessionId
        self.resumeToken = resumeToken
        self.resumed = resumed
        self.lastClientSeq = lastClientSeq
        self.limits = limits
        self.plan = plan
        self.policy = policy
        self.mode = mode
        self.locale = locale
    }
}

/// `transcript.partial`: interim speech recognition result.
public struct TranscriptPartialPayload: Codable, Sendable, Hashable {
    public var utteranceId: String
    public var text: String
    public var lang: Lang?

    public init(utteranceId: String, text: String, lang: Lang? = nil) {
        self.utteranceId = utteranceId
        self.text = text
        self.lang = lang
    }
}

/// `transcript.final`: final speech recognition result.
public struct TranscriptFinalPayload: Codable, Sendable, Hashable {
    public var utteranceId: String
    public var text: String
    public var lang: Lang
    public var confidence: Double?

    public init(utteranceId: String, text: String, lang: Lang, confidence: Double? = nil) {
        self.utteranceId = utteranceId
        self.text = text
        self.lang = lang
        self.confidence = confidence
    }
}

/// `agent.say`: the agent speaks; audio follows as `AUDIO_OUT` frames with `streamId == audioStreamId`.
public struct AgentSayPayload: Codable, Sendable, Hashable {
    public var utteranceId: String
    public var text: String
    public var lang: Lang
    public var audioStreamId: Int?
    /// Whether user speech may interrupt (false only for safety prompts).
    public var interruptible: Bool
    /// Associated action for confirmation prompts.
    public var actionId: String?

    public init(utteranceId: String, text: String, lang: Lang, audioStreamId: Int? = nil, interruptible: Bool = true, actionId: String? = nil) {
        self.utteranceId = utteranceId
        self.text = text
        self.lang = lang
        self.audioStreamId = audioStreamId
        self.interruptible = interruptible
        self.actionId = actionId
    }

    private enum CodingKeys: String, CodingKey { case utteranceId, text, lang, audioStreamId, interruptible, actionId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        utteranceId = try c.decode(String.self, forKey: .utteranceId)
        text = try c.decode(String.self, forKey: .text)
        lang = try c.decode(Lang.self, forKey: .lang)
        audioStreamId = try c.decodeIfPresent(Int.self, forKey: .audioStreamId)
        interruptible = try c.decodeIfPresent(Bool.self, forKey: .interruptible) ?? true
        actionId = try c.decodeIfPresent(String.self, forKey: .actionId)
    }
}

/// `agent.say.cancel`: stop playing an utterance immediately (barge-in).
public struct AgentSayCancelPayload: Codable, Sendable, Hashable {
    public var utteranceId: String

    public init(utteranceId: String) { self.utteranceId = utteranceId }
}

/// Agent state shown by the status pill and visible border.
public enum AgentStateValue: String, Codable, Sendable, CaseIterable {
    case idle, listening, thinking, acting, speaking
    case awaitingConfirmation = "awaiting_confirmation"
    case awaitingUser = "awaiting_user"
    case paused, teaching
}

/// `agent.state`.
public struct AgentStatePayload: Codable, Sendable, Hashable {
    public var state: AgentStateValue

    public init(state: AgentStateValue) { self.state = state }
}

/// Status of a plan step.
public enum PlanStepStatus: String, Codable, Sendable, CaseIterable {
    case pending, active, done, failed, skipped, cancelled
}

/// A plan step as shown to the user.
public struct PlanStep: Codable, Sendable, Hashable {
    public var id: String
    public var description: String
    public var status: PlanStepStatus

    public init(id: String, description: String, status: PlanStepStatus) {
        self.id = id
        self.description = description
        self.status = status
    }
}

/// Why a plan revision was issued.
public enum PlanUpdateReason: String, Codable, Sendable, CaseIterable {
    case initial, refined
    case bargeIn = "barge_in"
    case replan, recipe, completed, cancelled, failed
}

/// `plan.update`: full replacement of the agent's plan.
public struct PlanUpdatePayload: Codable, Sendable, Hashable {
    public var planId: String
    public var revision: Int
    public var goal: String
    public var steps: [PlanStep]
    public var reason: PlanUpdateReason

    public init(planId: String, revision: Int, goal: String, steps: [PlanStep], reason: PlanUpdateReason) {
        self.planId = planId
        self.revision = revision
        self.goal = goal
        self.steps = steps
        self.reason = reason
    }
}

/// `action.request`: execute an action (after guard approval).
public struct ActionRequestPayload: Codable, Sendable, Hashable {
    public var actionId: String
    public var planStepId: String?
    public var action: Action
    public var actionClass: ActionClass
    public var riskCategory: RiskCategory
    public var requiresConfirmation: Bool
    /// Countdown length when `requiresConfirmation` (0...30), else 0.
    public var confirmationSeconds: Int
    public var confirmationMode: ConfirmationMode
    /// Short user-facing description, e.g. "Click Send".
    public var description: String
    /// Whether the client must wait for settle before reporting `action.result`.
    public var expectSettle: Bool
    /// Client gives up (status `timeout`) after this long, excluding confirmation time.
    public var timeoutMs: Int

    public init(
        actionId: String,
        planStepId: String? = nil,
        action: Action,
        actionClass: ActionClass,
        riskCategory: RiskCategory,
        requiresConfirmation: Bool,
        confirmationSeconds: Int,
        confirmationMode: ConfirmationMode = .countdown,
        description: String,
        expectSettle: Bool = true,
        timeoutMs: Int = Limits.defaultActionTimeoutMs
    ) {
        self.actionId = actionId
        self.planStepId = planStepId
        self.action = action
        self.actionClass = actionClass
        self.riskCategory = riskCategory
        self.requiresConfirmation = requiresConfirmation
        self.confirmationSeconds = confirmationSeconds
        self.confirmationMode = confirmationMode
        self.description = description
        self.expectSettle = expectSettle
        self.timeoutMs = timeoutMs
    }

    private enum CodingKeys: String, CodingKey {
        case actionId, planStepId, action, actionClass, riskCategory, requiresConfirmation, confirmationSeconds
        case confirmationMode, description, expectSettle, timeoutMs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        actionId = try c.decode(String.self, forKey: .actionId)
        planStepId = try c.decodeIfPresent(String.self, forKey: .planStepId)
        action = try c.decode(Action.self, forKey: .action)
        actionClass = try c.decode(ActionClass.self, forKey: .actionClass)
        riskCategory = try c.decode(RiskCategory.self, forKey: .riskCategory)
        requiresConfirmation = try c.decode(Bool.self, forKey: .requiresConfirmation)
        confirmationSeconds = try c.decode(Int.self, forKey: .confirmationSeconds)
        confirmationMode = try c.decodeIfPresent(ConfirmationMode.self, forKey: .confirmationMode) ?? .countdown
        description = try c.decode(String.self, forKey: .description)
        expectSettle = try c.decodeIfPresent(Bool.self, forKey: .expectSettle) ?? true
        timeoutMs = try c.decodeIfPresent(Int.self, forKey: .timeoutMs) ?? Limits.defaultActionTimeoutMs
    }
}

/// Why the server cancelled an action.
public enum ActionCancelReason: String, Codable, Sendable, CaseIterable {
    case bargeIn = "barge_in"
    case userStop = "user_stop"
    case takeover, replan, `guard`, denied, timeout
    case sessionEnd = "session_end"
}

/// `action.cancel`: cancel a pending or in-flight action.
public struct ActionCancelPayload: Codable, Sendable, Hashable {
    public var actionId: String
    public var reason: ActionCancelReason

    public init(actionId: String, reason: ActionCancelReason) {
        self.actionId = actionId
        self.reason = reason
    }
}

/// `confirmation.resolve`: a confirmation was resolved server-side (voice).
public struct ConfirmationResolvePayload: Codable, Sendable, Hashable {
    public var actionId: String
    public var approved: Bool
    /// Always `voice`.
    public var via: String

    public init(actionId: String, approved: Bool, via: String = "voice") {
        self.actionId = actionId
        self.approved = approved
        self.via = via
    }
}

/// Scope of an AX snapshot request.
public enum AxSnapshotScope: String, Codable, Sendable, CaseIterable {
    case focusedWindow = "focused_window"
    case focusedApp = "focused_app"
    case menuBar = "menu_bar"
}

/// Why the server asked for frames.
public enum FramesReason: String, Codable, Sendable, CaseIterable {
    case poorAccessibility = "poor_accessibility"
    case canvasApp = "canvas_app"
    case verification, teaching
}

/// `perception.request` kind `ax.snapshot`.
public struct AxSnapshotRequest: Codable, Sendable, Hashable {
    public var requestId: String
    public var scope: AxSnapshotScope
    public var maxDepth: Int?
    public var maxNodes: Int?

    public init(requestId: String, scope: AxSnapshotScope = .focusedWindow, maxDepth: Int? = nil, maxNodes: Int? = nil) {
        self.requestId = requestId
        self.scope = scope
        self.maxDepth = maxDepth
        self.maxNodes = maxNodes
    }

    private enum CodingKeys: String, CodingKey { case requestId, scope, maxDepth, maxNodes }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        requestId = try c.decode(String.self, forKey: .requestId)
        scope = try c.decodeIfPresent(AxSnapshotScope.self, forKey: .scope) ?? .focusedWindow
        maxDepth = try c.decodeIfPresent(Int.self, forKey: .maxDepth)
        maxNodes = try c.decodeIfPresent(Int.self, forKey: .maxNodes)
    }
}

/// `perception.request` kind `frames.start`.
public struct FramesStartRequest: Codable, Sendable, Hashable {
    public var requestId: String
    /// Event-driven upper bound (2...10 fps).
    public var fps: Int
    public var region: ScreenRect?
    public var displayId: Int?
    public var reason: FramesReason

    public init(requestId: String, fps: Int, region: ScreenRect? = nil, displayId: Int? = nil, reason: FramesReason) {
        self.requestId = requestId
        self.fps = fps
        self.region = region
        self.displayId = displayId
        self.reason = reason
    }
}

/// `perception.request` kind `dom.snapshot`.
public struct DomSnapshotRequest: Codable, Sendable, Hashable {
    public var requestId: String
    public var tabId: Int?

    public init(requestId: String, tabId: Int? = nil) {
        self.requestId = requestId
        self.tabId = tabId
    }
}

/// `perception.request`: ask the client for perception data (discriminator: `kind`).
public enum PerceptionRequestPayload: Codable, Sendable, Hashable {
    case axSnapshot(AxSnapshotRequest)
    case framesStart(FramesStartRequest)
    case framesStop(requestId: String)
    case domSnapshot(DomSnapshotRequest)

    private enum CodingKeys: String, CodingKey { case kind, requestId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "ax.snapshot": self = .axSnapshot(try AxSnapshotRequest(from: decoder))
        case "frames.start": self = .framesStart(try FramesStartRequest(from: decoder))
        case "frames.stop": self = .framesStop(requestId: try c.decode(String.self, forKey: .requestId))
        case "dom.snapshot": self = .domSnapshot(try DomSnapshotRequest(from: decoder))
        default: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown perception kind \(kind)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        switch self {
        case .axSnapshot(let r): try r.encode(to: encoder)
        case .framesStart(let r): try r.encode(to: encoder)
        case .framesStop(let requestId):
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(requestId, forKey: .requestId)
        case .domSnapshot(let r): try r.encode(to: encoder)
        }
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(kind, forKey: .kind)
    }

    /// The wire `kind` discriminator.
    public var kind: String {
        switch self {
        case .axSnapshot: return "ax.snapshot"
        case .framesStart: return "frames.start"
        case .framesStop: return "frames.stop"
        case .domSnapshot: return "dom.snapshot"
        }
    }

    /// The request id the response must echo.
    public var requestId: String {
        switch self {
        case .axSnapshot(let r): return r.requestId
        case .framesStart(let r): return r.requestId
        case .framesStop(let id): return id
        case .domSnapshot(let r): return r.requestId
        }
    }
}

/// Where an overlay item is anchored.
public enum OverlayAnchor: Codable, Sendable, Hashable {
    case ref(AxRef)
    case domRef(DomRef, tabId: Int?)
    case rect(ScreenRect)
    case point(ScreenPoint)

    private enum CodingKeys: String, CodingKey { case ref, domRef, tabId, rect, point }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let keys = Set(c.allKeys.map(\.stringValue))
        if keys == ["ref"] {
            self = .ref(try c.decode(AxRef.self, forKey: .ref))
        } else if keys == ["domRef"] || keys == ["domRef", "tabId"] {
            self = .domRef(try c.decode(DomRef.self, forKey: .domRef), tabId: try c.decodeIfPresent(Int.self, forKey: .tabId))
        } else if keys == ["rect"] {
            self = .rect(try c.decode(ScreenRect.self, forKey: .rect))
        } else if keys == ["point"] {
            self = .point(try c.decode(ScreenPoint.self, forKey: .point))
        } else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid overlay anchor"))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .ref(let ref): try c.encode(ref, forKey: .ref)
        case let .domRef(ref, tabId):
            try c.encode(ref, forKey: .domRef)
            try c.encodeIfPresent(tabId, forKey: .tabId)
        case .rect(let rect): try c.encode(rect, forKey: .rect)
        case .point(let point): try c.encode(point, forKey: .point)
        }
    }
}

/// Highlight shape.
public enum HighlightShape: String, Codable, Sendable, CaseIterable {
    case box, circle
}

/// Caption placement.
public enum CaptionPosition: String, Codable, Sendable, CaseIterable {
    case near, top, bottom
}

/// One teaching-mode overlay element (FR-15).
public enum OverlayItem: Codable, Sendable, Hashable {
    case highlight(anchor: OverlayAnchor, shape: HighlightShape, label: String?)
    case pointer(anchor: OverlayAnchor, label: String?)
    case caption(text: String, anchor: OverlayAnchor?, position: CaptionPosition)

    private enum CodingKeys: String, CodingKey { case type, anchor, shape, label, text, position }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = try c.decode(String.self, forKey: .type)
        switch type {
        case "highlight":
            self = .highlight(
                anchor: try c.decode(OverlayAnchor.self, forKey: .anchor),
                shape: try c.decodeIfPresent(HighlightShape.self, forKey: .shape) ?? .box,
                label: try c.decodeIfPresent(String.self, forKey: .label)
            )
        case "pointer":
            self = .pointer(anchor: try c.decode(OverlayAnchor.self, forKey: .anchor), label: try c.decodeIfPresent(String.self, forKey: .label))
        case "caption":
            self = .caption(
                text: try c.decode(String.self, forKey: .text),
                anchor: try c.decodeIfPresent(OverlayAnchor.self, forKey: .anchor),
                position: try c.decodeIfPresent(CaptionPosition.self, forKey: .position) ?? .near
            )
        default:
            throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown overlay item \(type)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .highlight(anchor, shape, label):
            try c.encode("highlight", forKey: .type)
            try c.encode(anchor, forKey: .anchor)
            try c.encode(shape, forKey: .shape)
            try c.encodeIfPresent(label, forKey: .label)
        case let .pointer(anchor, label):
            try c.encode("pointer", forKey: .type)
            try c.encode(anchor, forKey: .anchor)
            try c.encodeIfPresent(label, forKey: .label)
        case let .caption(text, anchor, position):
            try c.encode("caption", forKey: .type)
            try c.encode(text, forKey: .text)
            try c.encodeIfPresent(anchor, forKey: .anchor)
            try c.encode(position, forKey: .position)
        }
    }
}

/// `overlay.show`: show (or replace) an overlay group.
public struct OverlayShowPayload: Codable, Sendable, Hashable {
    public var overlayId: String
    public var items: [OverlayItem]
    /// Auto-clear after this long; `nil` = until cleared.
    public var ttlMs: Int?

    public init(overlayId: String, items: [OverlayItem], ttlMs: Int? = nil) {
        self.overlayId = overlayId
        self.items = items
        self.ttlMs = ttlMs
    }
}

/// `overlay.clear`: clear one group, or all when `overlayId` is `nil`.
public struct OverlayClearPayload: Codable, Sendable, Hashable {
    public var overlayId: String?

    public init(overlayId: String? = nil) { self.overlayId = overlayId }
}

/// `usage.warning`: usage threshold crossed (FR-19).
public struct UsageWarningPayload: Codable, Sendable, Hashable {
    public var threshold: UsageThreshold
    public var minutesUsed: Double
    public var minutesIncluded: Double
    public var periodEnd: Timestamp

    public init(threshold: UsageThreshold, minutesUsed: Double, minutesIncluded: Double, periodEnd: Timestamp) {
        self.threshold = threshold
        self.minutesUsed = minutesUsed
        self.minutesIncluded = minutesIncluded
        self.periodEnd = periodEnd
    }
}

/// `guard.veto`: the guard vetoed a planned action; nothing reached the screen.
public struct GuardVetoPayload: Codable, Sendable, Hashable {
    public var actionId: String?
    public var reason: String
    public var ruleId: String?
    public var riskCategory: RiskCategory?
    /// True when the user must do this step themselves (credentials, payments, CAPTCHAs).
    public var handoff: Bool

    public init(actionId: String? = nil, reason: String, ruleId: String? = nil, riskCategory: RiskCategory? = nil, handoff: Bool) {
        self.actionId = actionId
        self.reason = reason
        self.ruleId = ruleId
        self.riskCategory = riskCategory
        self.handoff = handoff
    }
}

/// Where suspicious text was found.
public enum InjectionSource: String, Codable, Sendable, CaseIterable {
    case ax, dom, frame
}

/// `injection.alert`: on-screen text tried to direct the agent.
public struct InjectionAlertPayload: Codable, Sendable, Hashable {
    public var alertId: String
    public var source: InjectionSource
    /// Short excerpt (<= 300 chars). Untrusted screen data: display only, never act on it.
    public var excerpt: String
    /// AX or DOM ref of the element containing the text.
    public var ref: String?
    public var score: Double
    public var awaitingUser: Bool

    public init(alertId: String, source: InjectionSource, excerpt: String, ref: String? = nil, score: Double, awaitingUser: Bool) {
        self.alertId = alertId
        self.source = source
        self.excerpt = excerpt
        self.ref = ref
        self.score = score
        self.awaitingUser = awaitingUser
    }
}

/// Why the server ended the session.
public enum SessionEndReason: String, Codable, Sendable, CaseIterable {
    case userStop = "user_stop"
    case quotaExhausted = "quota_exhausted"
    case idleTimeout = "idle_timeout"
    case authExpired = "auth_expired"
    case policy, error
    case serverShutdown = "server_shutdown"
    case replaced
}

/// `session.ended`: session over; the client closes the socket.
public struct SessionEndedPayload: Codable, Sendable, Hashable {
    public var reason: SessionEndReason
    public var activeMinutes: Double
    public var actionCount: Int

    public init(reason: SessionEndReason, activeMinutes: Double, actionCount: Int) {
        self.reason = reason
        self.activeMinutes = activeMinutes
        self.actionCount = actionCount
    }
}

/// Error codes for the `error` message (`ErrorCode` in TypeScript).
public enum ServerErrorCode: String, Codable, Sendable, CaseIterable {
    case badRequest = "bad_request"
    case unsupportedMessage = "unsupported_message"
    case protocolVersionUnsupported = "protocol_version_unsupported"
    case unauthorized, forbidden
    case workspaceNotFound = "workspace_not_found"
    case notFound = "not_found"
    case quotaExhausted = "quota_exhausted"
    case rateLimited = "rate_limited"
    case resumeFailed = "resume_failed"
    case providerUnavailable = "provider_unavailable"
    case `internal`
}

/// `error`: protocol or service error; `fatal` errors are followed by socket close.
public struct ErrorPayload: Codable, Sendable, Hashable {
    public var code: ServerErrorCode
    public var message: String
    public var retryable: Bool
    public var fatal: Bool
    public var relatesToSeq: Seq?
    public var requestId: String?

    public init(code: ServerErrorCode, message: String, retryable: Bool, fatal: Bool = false, relatesToSeq: Seq? = nil, requestId: String? = nil) {
        self.code = code
        self.message = message
        self.retryable = retryable
        self.fatal = fatal
        self.relatesToSeq = relatesToSeq
        self.requestId = requestId
    }

    private enum CodingKeys: String, CodingKey { case code, message, retryable, fatal, relatesToSeq, requestId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = try c.decode(ServerErrorCode.self, forKey: .code)
        message = try c.decode(String.self, forKey: .message)
        retryable = try c.decode(Bool.self, forKey: .retryable)
        fatal = try c.decodeIfPresent(Bool.self, forKey: .fatal) ?? false
        relatesToSeq = try c.decodeIfPresent(Seq.self, forKey: .relatesToSeq)
        requestId = try c.decodeIfPresent(String.self, forKey: .requestId)
    }
}

/// `recipe.list.result`.
public struct RecipeListResultPayload: Codable, Sendable, Hashable {
    public var requestId: String
    public var recipes: [RecipeSummary]

    public init(requestId: String, recipes: [RecipeSummary]) {
        self.requestId = requestId
        self.recipes = recipes
    }
}

/// `recipe.saved`.
public struct RecipeSavedPayload: Codable, Sendable, Hashable {
    public var requestId: String
    public var recipe: RecipeSummary

    public init(requestId: String, recipe: RecipeSummary) {
        self.requestId = requestId
        self.recipe = recipe
    }
}

/// `recipe.deleted`.
public struct RecipeDeletedPayload: Codable, Sendable, Hashable {
    public var requestId: String
    public var recipeId: String

    public init(requestId: String, recipeId: String) {
        self.requestId = requestId
        self.recipeId = recipeId
    }
}

/// Every gateway -> client message body (discriminator: envelope `type`).
public enum ServerBody: MessageBody {
    case sessionReady(SessionReadyPayload)
    case transcriptPartial(TranscriptPartialPayload)
    case transcriptFinal(TranscriptFinalPayload)
    case agentSay(AgentSayPayload)
    case agentSayCancel(AgentSayCancelPayload)
    case agentState(AgentStatePayload)
    case planUpdate(PlanUpdatePayload)
    case actionRequest(ActionRequestPayload)
    case actionCancel(ActionCancelPayload)
    case confirmationResolve(ConfirmationResolvePayload)
    case perceptionRequest(PerceptionRequestPayload)
    case overlayShow(OverlayShowPayload)
    case overlayClear(OverlayClearPayload)
    case usageWarning(UsageWarningPayload)
    case guardVeto(GuardVetoPayload)
    case injectionAlert(InjectionAlertPayload)
    case sessionEnded(SessionEndedPayload)
    case error(ErrorPayload)
    case recipeListResult(RecipeListResultPayload)
    case recipeSaved(RecipeSavedPayload)
    case recipeDeleted(RecipeDeletedPayload)

    /// All server message type names (`SERVER_MESSAGE_TYPES`).
    public static let allTypes: [String] = [
        "session.ready", "transcript.partial", "transcript.final", "agent.say", "agent.say.cancel", "agent.state",
        "plan.update", "action.request", "action.cancel", "confirmation.resolve", "perception.request", "overlay.show",
        "overlay.clear", "usage.warning", "guard.veto", "injection.alert", "session.ended", "error",
        "recipe.list.result", "recipe.saved", "recipe.deleted",
    ]

    public static let knownTypes = Set(allTypes)

    public var type: String {
        switch self {
        case .sessionReady: return "session.ready"
        case .transcriptPartial: return "transcript.partial"
        case .transcriptFinal: return "transcript.final"
        case .agentSay: return "agent.say"
        case .agentSayCancel: return "agent.say.cancel"
        case .agentState: return "agent.state"
        case .planUpdate: return "plan.update"
        case .actionRequest: return "action.request"
        case .actionCancel: return "action.cancel"
        case .confirmationResolve: return "confirmation.resolve"
        case .perceptionRequest: return "perception.request"
        case .overlayShow: return "overlay.show"
        case .overlayClear: return "overlay.clear"
        case .usageWarning: return "usage.warning"
        case .guardVeto: return "guard.veto"
        case .injectionAlert: return "injection.alert"
        case .sessionEnded: return "session.ended"
        case .error: return "error"
        case .recipeListResult: return "recipe.list.result"
        case .recipeSaved: return "recipe.saved"
        case .recipeDeleted: return "recipe.deleted"
        }
    }

    public static func decode(type: String, from c: KeyedDecodingContainer<EnvelopeKey>) throws -> ServerBody {
        switch type {
        case "session.ready": return .sessionReady(try c.payload())
        case "transcript.partial": return .transcriptPartial(try c.payload())
        case "transcript.final": return .transcriptFinal(try c.payload())
        case "agent.say": return .agentSay(try c.payload())
        case "agent.say.cancel": return .agentSayCancel(try c.payload())
        case "agent.state": return .agentState(try c.payload())
        case "plan.update": return .planUpdate(try c.payload())
        case "action.request": return .actionRequest(try c.payload())
        case "action.cancel": return .actionCancel(try c.payload())
        case "confirmation.resolve": return .confirmationResolve(try c.payload())
        case "perception.request": return .perceptionRequest(try c.payload())
        case "overlay.show": return .overlayShow(try c.payload())
        case "overlay.clear": return .overlayClear(try c.payload())
        case "usage.warning": return .usageWarning(try c.payload())
        case "guard.veto": return .guardVeto(try c.payload())
        case "injection.alert": return .injectionAlert(try c.payload())
        case "session.ended": return .sessionEnded(try c.payload())
        case "error": return .error(try c.payload())
        case "recipe.list.result": return .recipeListResult(try c.payload())
        case "recipe.saved": return .recipeSaved(try c.payload())
        case "recipe.deleted": return .recipeDeleted(try c.payload())
        default: throw ProtocolDecodingError.unknownType(type)
        }
    }

    public func encodePayload(into c: inout KeyedEncodingContainer<EnvelopeKey>) throws {
        switch self {
        case .sessionReady(let p): try c.encodePayload(p)
        case .transcriptPartial(let p): try c.encodePayload(p)
        case .transcriptFinal(let p): try c.encodePayload(p)
        case .agentSay(let p): try c.encodePayload(p)
        case .agentSayCancel(let p): try c.encodePayload(p)
        case .agentState(let p): try c.encodePayload(p)
        case .planUpdate(let p): try c.encodePayload(p)
        case .actionRequest(let p): try c.encodePayload(p)
        case .actionCancel(let p): try c.encodePayload(p)
        case .confirmationResolve(let p): try c.encodePayload(p)
        case .perceptionRequest(let p): try c.encodePayload(p)
        case .overlayShow(let p): try c.encodePayload(p)
        case .overlayClear(let p): try c.encodePayload(p)
        case .usageWarning(let p): try c.encodePayload(p)
        case .guardVeto(let p): try c.encodePayload(p)
        case .injectionAlert(let p): try c.encodePayload(p)
        case .sessionEnded(let p): try c.encodePayload(p)
        case .error(let p): try c.encodePayload(p)
        case .recipeListResult(let p): try c.encodePayload(p)
        case .recipeSaved(let p): try c.encodePayload(p)
        case .recipeDeleted(let p): try c.encodePayload(p)
        }
    }
}

/// A gateway -> client JSON message.
public typealias ServerMessage = Envelope<ServerBody>
