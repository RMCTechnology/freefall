import Foundation

// Mirror of `packages/protocol/src/client-messages.ts` (client -> gateway).

/// Client platform / build information.
public struct ClientInfo: Codable, Sendable, Hashable {
    public enum Platform: String, Codable, Sendable {
        case macos, windows
        case browserExtension = "browser-extension"
        case sdk
    }

    /// Primary display size in points.
    public struct Display: Codable, Sendable, Hashable {
        public var w: Double
        public var h: Double
        public var scale: Double

        public init(w: Double, h: Double, scale: Double) {
            self.w = w
            self.h = h
            self.scale = scale
        }
    }

    public var platform: Platform
    public var appVersion: String
    public var osVersion: String
    public var display: Display?
    /// IANA time zone of this Mac (e.g. "Europe/Istanbul"), so the agent resolves "Friday" or "tomorrow" locally.
    public var timeZone: String?

    public init(platform: Platform = .macos, appVersion: String, osVersion: String, display: Display? = nil, timeZone: String? = nil) {
        self.platform = platform
        self.appVersion = appVersion
        self.osVersion = osVersion
        self.display = display
        self.timeZone = timeZone
    }
}

/// What the client can do right now (permissions granted, extension connected, ...).
public struct ClientCapabilities: Codable, Sendable, Hashable {
    public struct BrowserExtension: Codable, Sendable, Hashable {
        public var available: Bool
        public var browsers: [BrowserKind]

        public init(available: Bool, browsers: [BrowserKind] = []) {
            self.available = available
            self.browsers = browsers
        }

        private enum CodingKeys: String, CodingKey { case available, browsers }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            available = try c.decode(Bool.self, forKey: .available)
            browsers = try c.decodeIfPresent([BrowserKind].self, forKey: .browsers) ?? []
        }
    }

    /// Accessibility permission granted (AX read + input injection).
    public var accessibility: Bool
    /// Screen Recording permission granted (frame fallback).
    public var screenRecording: Bool
    public var microphone: Bool
    public var browserExtension: BrowserExtension
    public var axDiff: Bool
    public var audioOutput: Bool
    public var overlays: Bool
    public var scripts: Bool
    /// Maximum frame rate the client is willing to stream (2...10).
    public var maxFps: Int

    public init(
        accessibility: Bool,
        screenRecording: Bool,
        microphone: Bool,
        browserExtension: BrowserExtension = BrowserExtension(available: false),
        axDiff: Bool = true,
        audioOutput: Bool = true,
        overlays: Bool = true,
        scripts: Bool = true,
        maxFps: Int = 10
    ) {
        self.accessibility = accessibility
        self.screenRecording = screenRecording
        self.microphone = microphone
        self.browserExtension = browserExtension
        self.axDiff = axDiff
        self.audioOutput = audioOutput
        self.overlays = overlays
        self.scripts = scripts
        self.maxFps = maxFps
    }

    private enum CodingKeys: String, CodingKey {
        case accessibility, screenRecording, microphone, browserExtension, axDiff, audioOutput, overlays, scripts, maxFps
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        accessibility = try c.decode(Bool.self, forKey: .accessibility)
        screenRecording = try c.decode(Bool.self, forKey: .screenRecording)
        microphone = try c.decode(Bool.self, forKey: .microphone)
        browserExtension = try c.decode(BrowserExtension.self, forKey: .browserExtension)
        axDiff = try c.decodeIfPresent(Bool.self, forKey: .axDiff) ?? true
        audioOutput = try c.decodeIfPresent(Bool.self, forKey: .audioOutput) ?? true
        overlays = try c.decodeIfPresent(Bool.self, forKey: .overlays) ?? true
        scripts = try c.decodeIfPresent(Bool.self, forKey: .scripts) ?? true
        maxFps = try c.decodeIfPresent(Int.self, forKey: .maxFps) ?? 10
    }
}

/// `session.start`: open a new session (sent with `seq: 0`).
public struct SessionStartPayload: Codable, Sendable, Hashable {
    public var protocolVersion: String
    /// Bearer token from the account service. Never logged.
    public var authToken: String
    public var workspaceId: String
    public var locale: SessionLocale
    public var mode: SessionMode
    public var client: ClientInfo
    public var capabilities: ClientCapabilities
    public var appPolicy: AppPolicySnapshot

    public init(
        protocolVersion: String = FreefallCore.protocolVersion,
        authToken: String,
        workspaceId: String,
        locale: SessionLocale = .auto,
        mode: SessionMode = .act,
        client: ClientInfo,
        capabilities: ClientCapabilities,
        appPolicy: AppPolicySnapshot = AppPolicySnapshot()
    ) {
        self.protocolVersion = protocolVersion
        self.authToken = authToken
        self.workspaceId = workspaceId
        self.locale = locale
        self.mode = mode
        self.client = client
        self.capabilities = capabilities
        self.appPolicy = appPolicy
    }

    private enum CodingKeys: String, CodingKey {
        case protocolVersion, authToken, workspaceId, locale, mode, client, capabilities, appPolicy
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        protocolVersion = try c.decodeIfPresent(String.self, forKey: .protocolVersion) ?? FreefallCore.protocolVersion
        authToken = try c.decode(String.self, forKey: .authToken)
        workspaceId = try c.decode(String.self, forKey: .workspaceId)
        locale = try c.decodeIfPresent(SessionLocale.self, forKey: .locale) ?? .auto
        mode = try c.decodeIfPresent(SessionMode.self, forKey: .mode) ?? .act
        client = try c.decode(ClientInfo.self, forKey: .client)
        capabilities = try c.decode(ClientCapabilities.self, forKey: .capabilities)
        appPolicy = try c.decode(AppPolicySnapshot.self, forKey: .appPolicy)
    }
}

/// `session.resume`: resume a dropped connection (sent with `seq: 0`).
public struct SessionResumePayload: Codable, Sendable, Hashable {
    public var resumeToken: String
    /// Highest server `seq` the client processed.
    public var lastSeq: Seq

    public init(resumeToken: String, lastSeq: Seq) {
        self.resumeToken = resumeToken
        self.lastSeq = lastSeq
    }
}

/// `text.input`: typed instruction (FR-05).
public struct TextInputPayload: Codable, Sendable, Hashable {
    public var utteranceId: String
    public var text: String

    public init(utteranceId: String, text: String) {
        self.utteranceId = utteranceId
        self.text = text
    }
}

/// `audio.control`: microphone / VAD control (FR-02, FR-03).
public struct AudioControlPayload: Codable, Sendable, Hashable {
    public enum Event: String, Codable, Sendable {
        case vadStart = "vad.start"
        case vadEnd = "vad.end"
        case mute, unmute
    }

    public var event: Event
    public var utteranceId: String?
    /// `streamId` of the `AUDIO_IN` binary frames of this utterance.
    public var streamId: Int?
    /// Client-side VAD timestamp of the speech edge.
    public var at: Timestamp

    public init(event: Event, utteranceId: String? = nil, streamId: Int? = nil, at: Timestamp) {
        self.event = event
        self.utteranceId = utteranceId
        self.streamId = streamId
        self.at = at
    }
}

/// `observation.ax`: full snapshot or diff (discriminator: `kind`).
public enum ObservationAxPayload: Codable, Sendable, Hashable {
    case snapshot(AXSnapshot, requestId: String?)
    case diff(AXDiff, requestId: String?)

    private enum CodingKeys: String, CodingKey { case kind, snapshot, diff, requestId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        let requestId = try c.decodeIfPresent(String.self, forKey: .requestId)
        switch kind {
        case "snapshot": self = .snapshot(try c.decode(AXSnapshot.self, forKey: .snapshot), requestId: requestId)
        case "diff": self = .diff(try c.decode(AXDiff.self, forKey: .diff), requestId: requestId)
        default: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown observation kind \(kind)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .snapshot(snapshot, requestId):
            try c.encode("snapshot", forKey: .kind)
            try c.encode(snapshot, forKey: .snapshot)
            try c.encodeIfPresent(requestId, forKey: .requestId)
        case let .diff(diff, requestId):
            try c.encode("diff", forKey: .kind)
            try c.encode(diff, forKey: .diff)
            try c.encodeIfPresent(requestId, forKey: .requestId)
        }
    }

    /// The `perception.request` id this observation answers, if any.
    public var requestId: String? {
        switch self {
        case .snapshot(_, let id), .diff(_, let id): return id
        }
    }

    /// The app the observation belongs to, when known.
    public var app: AppContext? {
        switch self {
        case .snapshot(let snapshot, _): return snapshot.app
        case .diff(let diff, _): return diff.app
        }
    }
}

/// `observation.dom`: DOM snapshot relayed from the browser extension.
public struct ObservationDomPayload: Codable, Sendable, Hashable {
    public var snapshot: DomSnapshot
    public var requestId: String?

    public init(snapshot: DomSnapshot, requestId: String? = nil) {
        self.snapshot = snapshot
        self.requestId = requestId
    }
}

/// `observation.frame.meta`: metadata for the next `VIDEO_JPEG` binary frame.
public struct ObservationFrameMetaPayload: Codable, Sendable, Hashable {
    public var frame: FrameMeta

    public init(frame: FrameMeta) { self.frame = frame }
}

/// `observation.settled`: the screen settled (FR-08).
public struct ObservationSettledPayload: Codable, Sendable, Hashable {
    public var actionId: String?
    public var settledAt: Timestamp
    public var durationMs: DurationMs
    public var signal: SettleSignal
    public var snapshotId: String?

    public init(actionId: String? = nil, settledAt: Timestamp, durationMs: DurationMs, signal: SettleSignal, snapshotId: String? = nil) {
        self.actionId = actionId
        self.settledAt = settledAt
        self.durationMs = durationMs
        self.signal = signal
        self.snapshotId = snapshotId
    }
}

/// Source of physical input that triggered a takeover.
public enum TakeoverSource: String, Codable, Sendable, CaseIterable {
    case mouse, keyboard
}

/// `user.takeover`: physical input detected; agent input already halted locally (FR-13).
public struct UserTakeoverPayload: Codable, Sendable, Hashable {
    public var source: TakeoverSource
    public var at: Timestamp
    /// Physical-input to agent-input-halted latency (NFR-04).
    public var haltLatencyMs: DurationMs?

    public init(source: TakeoverSource, at: Timestamp, haltLatencyMs: DurationMs? = nil) {
        self.source = source
        self.at = at
        self.haltLatencyMs = haltLatencyMs
    }
}

/// `user.resume`: the user hands control back.
public struct UserResumePayload: Codable, Sendable, Hashable {
    public var at: Timestamp

    public init(at: Timestamp) { self.at = at }
}

/// How the user ended the session.
public enum StopSource: String, Codable, Sendable, CaseIterable {
    case button
    case escapeTwice = "escape_twice"
    case hotkey, voice, menu
}

/// `user.stop`: the user ended the session (FR-01).
public struct UserStopPayload: Codable, Sendable, Hashable {
    public var source: StopSource
    public var at: Timestamp

    public init(source: StopSource, at: Timestamp) {
        self.source = source
        self.at = at
    }
}

/// How a confirmation was answered.
public enum ConfirmationVia: String, Codable, Sendable, CaseIterable {
    case click, key
    case countdownElapsed = "countdown_elapsed"
    case voice
}

/// `confirmation.response`: the user's answer to a confirmation pause (FR-14).
public struct ConfirmationResponsePayload: Codable, Sendable, Hashable {
    public var actionId: String
    public var approved: Bool
    public var via: ConfirmationVia

    public init(actionId: String, approved: Bool, via: ConfirmationVia) {
        self.actionId = actionId
        self.approved = approved
        self.via = via
    }
}

/// How the user answered an injection alert.
public enum InjectionResponseVia: String, Codable, Sendable, CaseIterable {
    case click, key, voice
}

/// `injection.response`: continue despite suspicious screen text, or stop.
public struct InjectionResponsePayload: Codable, Sendable, Hashable {
    public var alertId: String
    public var proceed: Bool
    public var via: InjectionResponseVia

    public init(alertId: String, proceed: Bool, via: InjectionResponseVia) {
        self.alertId = alertId
        self.proceed = proceed
        self.via = via
    }
}

/// `recipe.list`.
public struct RecipeListPayload: Codable, Sendable, Hashable {
    public var requestId: String

    public init(requestId: String) { self.requestId = requestId }
}

/// `recipe.save` (FR-16).
public struct RecipeSavePayload: Codable, Sendable, Hashable {
    public var requestId: String
    public var name: String
    public var description: String?
    /// Defaults to the current session.
    public var sessionId: String?
    public var params: [RecipeParam]?

    public init(requestId: String, name: String, description: String? = nil, sessionId: String? = nil, params: [RecipeParam]? = nil) {
        self.requestId = requestId
        self.name = name
        self.description = description
        self.sessionId = sessionId
        self.params = params
    }
}

/// `recipe.run`: by id or by name.
public struct RecipeRunPayload: Codable, Sendable, Hashable {
    public var requestId: String
    public var recipeId: String?
    public var name: String?
    public var args: RecipeArgs

    public init(requestId: String, recipeId: String? = nil, name: String? = nil, args: RecipeArgs = [:]) {
        self.requestId = requestId
        self.recipeId = recipeId
        self.name = name
        self.args = args
    }

    private enum CodingKeys: String, CodingKey { case requestId, recipeId, name, args }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        requestId = try c.decode(String.self, forKey: .requestId)
        recipeId = try c.decodeIfPresent(String.self, forKey: .recipeId)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        args = try c.decodeIfPresent(RecipeArgs.self, forKey: .args) ?? [:]
        if recipeId == nil, name == nil {
            throw DecodingError.dataCorrupted(.init(codingPath: c.codingPath, debugDescription: "recipeId or name required"))
        }
    }
}

/// `recipe.delete`.
public struct RecipeDeletePayload: Codable, Sendable, Hashable {
    public var requestId: String
    public var recipeId: String

    public init(requestId: String, recipeId: String) {
        self.requestId = requestId
        self.recipeId = recipeId
    }
}

/// `mode.set`: switch between acting and teaching (FR-15).
public struct ModeSetPayload: Codable, Sendable, Hashable {
    public var mode: SessionMode

    public init(mode: SessionMode) { self.mode = mode }
}

/// `locale.set`: change the session locale (FR-04).
public struct LocaleSetPayload: Codable, Sendable, Hashable {
    public var locale: SessionLocale

    public init(locale: SessionLocale) { self.locale = locale }
}

/// Every client -> gateway message body (discriminator: envelope `type`).
public enum ClientBody: MessageBody {
    case sessionStart(SessionStartPayload)
    case sessionResume(SessionResumePayload)
    case textInput(TextInputPayload)
    case audioControl(AudioControlPayload)
    case observationAx(ObservationAxPayload)
    case observationDom(ObservationDomPayload)
    case observationFrameMeta(ObservationFrameMetaPayload)
    case observationSettled(ObservationSettledPayload)
    case actionResult(ActionResultBody)
    case userTakeover(UserTakeoverPayload)
    case userResume(UserResumePayload)
    case userStop(UserStopPayload)
    case confirmationResponse(ConfirmationResponsePayload)
    case injectionResponse(InjectionResponsePayload)
    case recipeList(RecipeListPayload)
    case recipeSave(RecipeSavePayload)
    case recipeRun(RecipeRunPayload)
    case recipeDelete(RecipeDeletePayload)
    case modeSet(ModeSetPayload)
    case localeSet(LocaleSetPayload)

    /// All client message type names (`CLIENT_MESSAGE_TYPES`).
    public static let allTypes: [String] = [
        "session.start", "session.resume", "text.input", "audio.control", "observation.ax", "observation.dom",
        "observation.frame.meta", "observation.settled", "action.result", "user.takeover", "user.resume", "user.stop",
        "confirmation.response", "injection.response", "recipe.list", "recipe.save", "recipe.run", "recipe.delete",
        "mode.set", "locale.set",
    ]

    public static let knownTypes = Set(allTypes)

    public var type: String {
        switch self {
        case .sessionStart: return "session.start"
        case .sessionResume: return "session.resume"
        case .textInput: return "text.input"
        case .audioControl: return "audio.control"
        case .observationAx: return "observation.ax"
        case .observationDom: return "observation.dom"
        case .observationFrameMeta: return "observation.frame.meta"
        case .observationSettled: return "observation.settled"
        case .actionResult: return "action.result"
        case .userTakeover: return "user.takeover"
        case .userResume: return "user.resume"
        case .userStop: return "user.stop"
        case .confirmationResponse: return "confirmation.response"
        case .injectionResponse: return "injection.response"
        case .recipeList: return "recipe.list"
        case .recipeSave: return "recipe.save"
        case .recipeRun: return "recipe.run"
        case .recipeDelete: return "recipe.delete"
        case .modeSet: return "mode.set"
        case .localeSet: return "locale.set"
        }
    }

    /// True for handshake messages, which use `seq: 0` and sit outside the sequence.
    public var isHandshake: Bool {
        switch self {
        case .sessionStart, .sessionResume: return true
        default: return false
        }
    }

    public static func decode(type: String, from c: KeyedDecodingContainer<EnvelopeKey>) throws -> ClientBody {
        switch type {
        case "session.start": return .sessionStart(try c.payload())
        case "session.resume": return .sessionResume(try c.payload())
        case "text.input": return .textInput(try c.payload())
        case "audio.control": return .audioControl(try c.payload())
        case "observation.ax": return .observationAx(try c.payload())
        case "observation.dom": return .observationDom(try c.payload())
        case "observation.frame.meta": return .observationFrameMeta(try c.payload())
        case "observation.settled": return .observationSettled(try c.payload())
        case "action.result": return .actionResult(try c.payload())
        case "user.takeover": return .userTakeover(try c.payload())
        case "user.resume": return .userResume(try c.payload())
        case "user.stop": return .userStop(try c.payload())
        case "confirmation.response": return .confirmationResponse(try c.payload())
        case "injection.response": return .injectionResponse(try c.payload())
        case "recipe.list": return .recipeList(try c.payload())
        case "recipe.save": return .recipeSave(try c.payload())
        case "recipe.run": return .recipeRun(try c.payload())
        case "recipe.delete": return .recipeDelete(try c.payload())
        case "mode.set": return .modeSet(try c.payload())
        case "locale.set": return .localeSet(try c.payload())
        default: throw ProtocolDecodingError.unknownType(type)
        }
    }

    public func encodePayload(into c: inout KeyedEncodingContainer<EnvelopeKey>) throws {
        switch self {
        case .sessionStart(let p): try c.encodePayload(p)
        case .sessionResume(let p): try c.encodePayload(p)
        case .textInput(let p): try c.encodePayload(p)
        case .audioControl(let p): try c.encodePayload(p)
        case .observationAx(let p): try c.encodePayload(p)
        case .observationDom(let p): try c.encodePayload(p)
        case .observationFrameMeta(let p): try c.encodePayload(p)
        case .observationSettled(let p): try c.encodePayload(p)
        case .actionResult(let p): try c.encodePayload(p)
        case .userTakeover(let p): try c.encodePayload(p)
        case .userResume(let p): try c.encodePayload(p)
        case .userStop(let p): try c.encodePayload(p)
        case .confirmationResponse(let p): try c.encodePayload(p)
        case .injectionResponse(let p): try c.encodePayload(p)
        case .recipeList(let p): try c.encodePayload(p)
        case .recipeSave(let p): try c.encodePayload(p)
        case .recipeRun(let p): try c.encodePayload(p)
        case .recipeDelete(let p): try c.encodePayload(p)
        case .modeSet(let p): try c.encodePayload(p)
        case .localeSet(let p): try c.encodePayload(p)
        }
    }
}

/// A client -> gateway JSON message.
public typealias ClientMessage = Envelope<ClientBody>
