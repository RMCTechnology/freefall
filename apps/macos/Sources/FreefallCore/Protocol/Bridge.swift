import Foundation

// Mirror of `packages/protocol/src/bridge.ts`: the loopback WebSocket bridge
// between the browser extension and this client. The extension never talks to
// the gateway directly; the client relays `observation.dom` and
// `action.result` with its own envelope `seq`/`sessionId`.

/// Bridge server constants.
public enum BridgeConstants {
    /// Loopback port of the client's bridge server (`BRIDGE_PORT`).
    public static let port = 47613
    /// WebSocket path of the bridge server (`BRIDGE_PATH`).
    public static let path = "/freefall-bridge"
    /// Native-messaging host name the extension connects to (`NATIVE_HOST_NAME`).
    public static let nativeHostName = "com.rmctechnology.freefall"
    /// Largest native message the host may send to the browser (`NATIVE_MESSAGE_MAX_BYTES`).
    public static let nativeMessageMaxBytes = 1024 * 1024
}

/// `bridge.hello`: first message from the extension after connecting.
public struct BridgeHelloPayload: Codable, Sendable, Hashable {
    public var browser: BrowserKind
    public var extensionVersion: String
    /// Long-lived token from a previous pairing (>= 16 chars).
    public var pairingToken: String?
    /// One-time 6-digit code typed by the user when pairing first.
    public var pairingCode: String?
    /// Random nonce for the mutual pairing proofs (base64url).
    public var clientNonce: String?
    /// `HMAC-SHA256(token, "freefall-bridge-hello-v1\n" + clientNonce)`, base64url.
    /// Current extensions send this instead of `pairingToken`; verify it with
    /// `BridgeProof.verify` and answer with `BridgeProof.welcome`.
    public var tokenProof: String?

    public init(
        browser: BrowserKind,
        extensionVersion: String,
        pairingToken: String? = nil,
        pairingCode: String? = nil,
        clientNonce: String? = nil,
        tokenProof: String? = nil
    ) {
        self.browser = browser
        self.extensionVersion = extensionVersion
        self.pairingToken = pairingToken
        self.pairingCode = pairingCode
        self.clientNonce = clientNonce
        self.tokenProof = tokenProof
    }
}

/// Contexts of the bridge pairing proofs (`BRIDGE_PROOF_CONTEXT`).
///
/// The bridge server must never accept a raw token from an unauthenticated
/// peer as proof of anything beyond the pairing, and must answer a token
/// proof with the matching welcome proof so the extension can tell it apart
/// from a local impostor (security review R-02). The HMAC itself is computed
/// with CryptoKit on macOS (`HMAC<SHA256>`); the contexts are shared here.
public enum BridgeProofContext {
    /// Context of `bridge.hello.tokenProof`.
    public static let hello = "freefall-bridge-hello-v1"
    /// Context of `bridge.welcome.serverProof`.
    public static let welcome = "freefall-bridge-welcome-v1"

    /// The message authenticated for a proof: `context + "\n" + nonce`.
    public static func message(context: String, nonce: String) -> Data {
        Data("\(context)\n\(nonce)".utf8)
    }
}

/// Why a bridge pairing was rejected.
public enum BridgeRejectReason: String, Codable, Sendable, CaseIterable {
    case badCode = "bad_code"
    case badToken = "bad_token"
    case originNotAllowed = "origin_not_allowed"
}

/// `bridge.welcome`: pairing outcome (discriminator: `status`).
public enum BridgeWelcomePayload: Codable, Sendable, Hashable {
    /// `serverProof` answers a hello that carried `tokenProof`.
    case paired(pairingToken: String, serverProof: String? = nil)
    case rejected(reason: BridgeRejectReason)

    private enum CodingKeys: String, CodingKey { case status, pairingToken, serverProof, reason }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let status = try c.decode(String.self, forKey: .status)
        switch status {
        case "paired":
            self = .paired(
                pairingToken: try c.decode(String.self, forKey: .pairingToken),
                serverProof: try c.decodeIfPresent(String.self, forKey: .serverProof)
            )
        case "rejected": self = .rejected(reason: try c.decode(BridgeRejectReason.self, forKey: .reason))
        default: throw DecodingError.dataCorruptedError(forKey: .status, in: c, debugDescription: "Unknown status \(status)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .paired(let token, let proof):
            try c.encode("paired", forKey: .status)
            try c.encode(token, forKey: .pairingToken)
            try c.encodeIfPresent(proof, forKey: .serverProof)
        case .rejected(let reason):
            try c.encode("rejected", forKey: .status)
            try c.encode(reason, forKey: .reason)
        }
    }
}

/// `bridge.tab`: the active tab or its document changed.
public struct BridgeTabPayload: Codable, Sendable, Hashable {
    public enum Status: String, Codable, Sendable { case loading, complete }

    public var tabId: Int
    public var url: String
    public var title: String
    public var status: Status
    public var windowId: Int?
    public var requestId: String?

    public init(tabId: Int, url: String, title: String, status: Status, windowId: Int? = nil, requestId: String? = nil) {
        self.tabId = tabId
        self.url = url
        self.title = title
        self.status = status
        self.windowId = windowId
        self.requestId = requestId
    }
}

/// `bridge.config`: policy and streaming settings pushed to the extension
/// after `bridge.welcome` and whenever the policy changes.
public struct BridgeConfigPayload: Codable, Sendable, Hashable {
    /// Origins the extension must never read or act on (`host`, `*.host` or `https://origin`).
    public var originBlocklist: [String]
    /// Whether the extension streams `observation.dom.diff` after pages settle.
    public var streamDiffs: Bool
    /// Cap on nodes per snapshot.
    public var maxNodes: Int?

    public init(originBlocklist: [String], streamDiffs: Bool = false, maxNodes: Int? = nil) {
        self.originBlocklist = originBlocklist
        self.streamDiffs = streamDiffs
        self.maxNodes = maxNodes
    }

    private enum CodingKeys: String, CodingKey { case originBlocklist, streamDiffs, maxNodes }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        originBlocklist = try c.decode([String].self, forKey: .originBlocklist)
        streamDiffs = try c.decodeIfPresent(Bool.self, forKey: .streamDiffs) ?? false
        maxNodes = try c.decodeIfPresent(Int.self, forKey: .maxNodes)
    }
}

/// `observation.dom.diff`: an incremental DOM change from the extension.
public struct ObservationDomDiffPayload: Codable, Sendable, Hashable {
    public var diff: DomDiff
    public var requestId: String?

    public init(diff: DomDiff, requestId: String? = nil) {
        self.diff = diff
        self.requestId = requestId
    }
}

/// Messages the extension sends to the client (the extended bridge set:
/// `ExtendedExtensionToClientMessage` in the protocol package).
public enum ExtensionToClientBody: MessageBody {
    case hello(BridgeHelloPayload)
    case tab(BridgeTabPayload)
    case observationDom(ObservationDomPayload)
    case observationDomDiff(ObservationDomDiffPayload)
    case observationSettled(ObservationSettledPayload)
    case actionResult(ActionResultBody)

    public static let knownTypes: Set<String> = [
        "bridge.hello", "bridge.tab", "observation.dom", "observation.dom.diff", "observation.settled", "action.result",
    ]

    public var type: String {
        switch self {
        case .hello: return "bridge.hello"
        case .tab: return "bridge.tab"
        case .observationDom: return "observation.dom"
        case .observationDomDiff: return "observation.dom.diff"
        case .observationSettled: return "observation.settled"
        case .actionResult: return "action.result"
        }
    }

    public static func decode(type: String, from c: KeyedDecodingContainer<EnvelopeKey>) throws -> ExtensionToClientBody {
        switch type {
        case "bridge.hello": return .hello(try c.payload())
        case "bridge.tab": return .tab(try c.payload())
        case "observation.dom": return .observationDom(try c.payload())
        case "observation.dom.diff": return .observationDomDiff(try c.payload())
        case "observation.settled": return .observationSettled(try c.payload())
        case "action.result": return .actionResult(try c.payload())
        default: throw ProtocolDecodingError.unknownType(type)
        }
    }

    public func encodePayload(into c: inout KeyedEncodingContainer<EnvelopeKey>) throws {
        switch self {
        case .hello(let p): try c.encodePayload(p)
        case .tab(let p): try c.encodePayload(p)
        case .observationDom(let p): try c.encodePayload(p)
        case .observationDomDiff(let p): try c.encodePayload(p)
        case .observationSettled(let p): try c.encodePayload(p)
        case .actionResult(let p): try c.encodePayload(p)
        }
    }
}

/// Messages the client sends to the extension (the extended bridge set:
/// `ExtendedClientToExtensionMessage` in the protocol package).
public enum ClientToExtensionBody: MessageBody {
    case welcome(BridgeWelcomePayload)
    case config(BridgeConfigPayload)
    case perceptionRequest(PerceptionRequestPayload)
    case actionRequest(ActionRequestPayload)
    case actionCancel(ActionCancelPayload)
    case overlayShow(OverlayShowPayload)
    case overlayClear(OverlayClearPayload)

    public static let knownTypes: Set<String> = [
        "bridge.welcome", "bridge.config", "perception.request", "action.request", "action.cancel", "overlay.show", "overlay.clear",
    ]

    public var type: String {
        switch self {
        case .welcome: return "bridge.welcome"
        case .config: return "bridge.config"
        case .overlayShow: return "overlay.show"
        case .overlayClear: return "overlay.clear"
        case .perceptionRequest: return "perception.request"
        case .actionRequest: return "action.request"
        case .actionCancel: return "action.cancel"
        }
    }

    public static func decode(type: String, from c: KeyedDecodingContainer<EnvelopeKey>) throws -> ClientToExtensionBody {
        switch type {
        case "bridge.welcome": return .welcome(try c.payload())
        case "bridge.config": return .config(try c.payload())
        case "overlay.show": return .overlayShow(try c.payload())
        case "overlay.clear": return .overlayClear(try c.payload())
        case "perception.request": return .perceptionRequest(try c.payload())
        case "action.request": return .actionRequest(try c.payload())
        case "action.cancel": return .actionCancel(try c.payload())
        default: throw ProtocolDecodingError.unknownType(type)
        }
    }

    public func encodePayload(into c: inout KeyedEncodingContainer<EnvelopeKey>) throws {
        switch self {
        case .welcome(let p): try c.encodePayload(p)
        case .config(let p): try c.encodePayload(p)
        case .overlayShow(let p): try c.encodePayload(p)
        case .overlayClear(let p): try c.encodePayload(p)
        case .perceptionRequest(let p): try c.encodePayload(p)
        case .actionRequest(let p): try c.encodePayload(p)
        case .actionCancel(let p): try c.encodePayload(p)
        }
    }
}

/// Extension -> client bridge message.
public typealias ExtensionToClientMessage = Envelope<ExtensionToClientBody>
/// Client -> extension bridge message.
public typealias ClientToExtensionMessage = Envelope<ClientToExtensionBody>
