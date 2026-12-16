import Foundation

// Mirror of `packages/protocol/src/envelope.ts` and the decode/encode helpers
// of `packages/protocol/src/codec.ts`.

/// Coding keys of the JSON envelope `{ type, seq, ts, sessionId?, ack?, payload }`.
public enum EnvelopeKey: String, CodingKey, Sendable {
    case type, seq, ts, sessionId, ack, payload
}

/// A family of messages sharing one envelope (client->gateway, gateway->client, bridge).
///
/// Conforming enums map the `type` discriminator to a typed payload.
public protocol MessageBody: Sendable, Hashable {
    /// The wire `type` discriminator of this body.
    var type: String { get }
    /// Every `type` this family understands; anything else is `unknown_type`.
    static var knownTypes: Set<String> { get }
    /// Decode the payload for `type` from the envelope container.
    static func decode(type: String, from container: KeyedDecodingContainer<EnvelopeKey>) throws -> Self
    /// Encode the payload into the envelope container (under `EnvelopeKey.payload`).
    func encodePayload(into container: inout KeyedEncodingContainer<EnvelopeKey>) throws
}

/// Envelope header fields without the payload, for routing, logging and error replies.
public struct EnvelopeHeader: Codable, Sendable, Hashable {
    public var type: String
    public var seq: Seq
    public var ts: Timestamp
    public var sessionId: String?
    public var ack: Seq?

    public init(type: String, seq: Seq, ts: Timestamp, sessionId: String? = nil, ack: Seq? = nil) {
        self.type = type
        self.seq = seq
        self.ts = ts
        self.sessionId = sessionId
        self.ack = ack
    }
}

/// Errors thrown while decoding envelopes.
public enum ProtocolDecodingError: Error, Sendable, Equatable {
    /// The `type` is not part of this message family (newer peer); receivers ignore it.
    case unknownType(String)
}

/// A JSON control message: envelope fields plus a typed body.
///
/// - `seq`: per-direction counter starting at 1; handshakes and pre-session errors use 0.
/// - `ts`: sender wall clock, epoch ms.
/// - `sessionId`: set on every message once `session.ready` has been exchanged.
/// - `ack`: highest peer `seq` processed, lets the peer trim its replay buffer.
public struct Envelope<Body: MessageBody>: Codable, Sendable, Hashable {
    public var seq: Seq
    public var ts: Timestamp
    public var sessionId: String?
    public var ack: Seq?
    public var body: Body

    public init(seq: Seq, ts: Timestamp, sessionId: String? = nil, ack: Seq? = nil, body: Body) {
        self.seq = seq
        self.ts = ts
        self.sessionId = sessionId
        self.ack = ack
        self.body = body
    }

    /// The wire `type` discriminator.
    public var type: String { body.type }

    /// Header fields of this message.
    public var header: EnvelopeHeader {
        EnvelopeHeader(type: type, seq: seq, ts: ts, sessionId: sessionId, ack: ack)
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: EnvelopeKey.self)
        let type = try c.decode(String.self, forKey: .type)
        guard Body.knownTypes.contains(type) else { throw ProtocolDecodingError.unknownType(type) }
        seq = try c.decode(Seq.self, forKey: .seq)
        ts = try c.decode(Timestamp.self, forKey: .ts)
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
        ack = try c.decodeIfPresent(Seq.self, forKey: .ack)
        guard seq >= 0, ts >= 0, (ack ?? 0) >= 0 else {
            throw DecodingError.dataCorrupted(.init(codingPath: c.codingPath, debugDescription: "negative seq, ts or ack"))
        }
        body = try Body.decode(type: type, from: c)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: EnvelopeKey.self)
        try c.encode(type, forKey: .type)
        try c.encode(seq, forKey: .seq)
        try c.encode(ts, forKey: .ts)
        try c.encodeIfPresent(sessionId, forKey: .sessionId)
        try c.encodeIfPresent(ack, forKey: .ack)
        try body.encodePayload(into: &c)
    }
}

/// Outcome of decoding a control message; never throws (mirrors `DecodeResult` in TypeScript).
public enum DecodeResult<Message: Sendable>: Sendable {
    case ok(Message)
    /// `reason` is `invalidJSON`, `unknownType` (ignore, newer peer) or `invalid` (protocol error).
    case failure(reason: DecodeFailureReason, error: String, header: EnvelopeHeader?)

    /// The decoded message, if successful.
    public var message: Message? {
        if case .ok(let message) = self { return message }
        return nil
    }
}

/// Why a message could not be decoded.
public enum DecodeFailureReason: String, Sendable, Equatable {
    case invalidJSON = "invalid_json"
    case unknownType = "unknown_type"
    case invalid
}

/// JSON encoding/decoding of control messages.
public enum MessageCodec {
    /// Decode a message of the given family from JSON text.
    public static func decode<Body: MessageBody>(_ text: String, as _: Body.Type = Body.self) -> DecodeResult<Envelope<Body>> {
        decode(Data(text.utf8), as: Body.self)
    }

    /// Decode a message of the given family from UTF-8 JSON bytes.
    public static func decode<Body: MessageBody>(_ data: Data, as _: Body.Type = Body.self) -> DecodeResult<Envelope<Body>> {
        guard (try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) != nil else {
            return .failure(reason: .invalidJSON, error: "Malformed JSON", header: nil)
        }
        let decoder = JSONDecoder()
        let header = try? decoder.decode(EnvelopeHeader.self, from: data)
        if let header, !Body.knownTypes.contains(header.type) {
            return .failure(reason: .unknownType, error: "unknown message type \"\(header.type)\"", header: header)
        }
        do {
            return .ok(try decoder.decode(Envelope<Body>.self, from: data))
        } catch ProtocolDecodingError.unknownType(let type) {
            return .failure(reason: .unknownType, error: "unknown message type \"\(type)\"", header: header)
        } catch {
            return .failure(reason: .invalid, error: describe(error), header: header)
        }
    }

    /// Decode a gateway -> client message.
    public static func decodeServerMessage(_ text: String) -> DecodeResult<ServerMessage> { decode(text) }

    /// Decode a client -> gateway message (used by tests and the bridge relay).
    public static func decodeClientMessage(_ text: String) -> DecodeResult<ClientMessage> { decode(text) }

    /// Serialise any envelope to compact JSON text.
    public static func encode<Body: MessageBody>(_ message: Envelope<Body>) throws -> String {
        let data = try encoder.encode(message)
        return String(decoding: data, as: UTF8.self)
    }

    /// Serialise any envelope to UTF-8 JSON bytes.
    public static func encodeData<Body: MessageBody>(_ message: Envelope<Body>) throws -> Data {
        try encoder.encode(message)
    }

    private static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return encoder
    }

    /// Content-free description of a decoding error (paths and kinds only, never values).
    static func describe(_ error: Error) -> String {
        func path(_ codingPath: [CodingKey]) -> String {
            let joined = codingPath.map { $0.intValue.map(String.init) ?? $0.stringValue }.joined(separator: ".")
            return joined.isEmpty ? "<root>" : joined
        }
        switch error {
        case DecodingError.keyNotFound(let key, let context):
            return "\(path(context.codingPath + [key])): required"
        case DecodingError.typeMismatch(_, let context), DecodingError.valueNotFound(_, let context):
            return "\(path(context.codingPath)): wrong type"
        case DecodingError.dataCorrupted(let context):
            return "\(path(context.codingPath)): \(context.debugDescription)"
        default:
            return String(describing: error)
        }
    }
}

// MARK: - Payload helpers shared by the message families

extension KeyedDecodingContainer where Key == EnvelopeKey {
    /// Decode the `payload` member as `T`.
    func payload<T: Decodable>(_: T.Type = T.self) throws -> T {
        try decode(T.self, forKey: .payload)
    }
}

extension KeyedEncodingContainer where Key == EnvelopeKey {
    /// Encode `value` as the `payload` member.
    mutating func encodePayload<T: Encodable>(_ value: T) throws {
        try encode(value, forKey: .payload)
    }
}
