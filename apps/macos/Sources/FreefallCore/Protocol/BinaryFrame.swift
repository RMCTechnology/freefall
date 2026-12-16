import Foundation

// Mirror of `packages/protocol/src/binary.ts`.
//
// Layout (big-endian), 20-byte header then payload:
//
// | offset | size | field     |
// |-------:|-----:|-----------|
// |      0 |    1 | version   |
// |      1 |    1 | kind      |
// |      2 |    2 | flags     |
// |      4 |    4 | streamId  |
// |      8 |    4 | seq       |
// |     12 |    8 | timestamp |
// |     20 |    n | payload   |
//
// Frames and audio are processed in memory only and never persisted (NFR-07).

/// Binary framing constants.
public enum BinaryFraming {
    /// Binary frame format version (`BINARY_VERSION`).
    public static let version: UInt8 = 1
    /// Header size in bytes (`BINARY_HEADER_BYTES`).
    public static let headerBytes = 20
    /// Maximum frame size accepted by default, header included (`MAX_BINARY_FRAME_BYTES`).
    public static let maxFrameBytes = 1024 * 1024
    /// Recommended microphone frame duration (`AUDIO_IN_FRAME_MS`).
    public static let audioInFrameMs = 20
    /// Largest timestamp representable in JavaScript (`Number.MAX_SAFE_INTEGER`).
    public static let maxSafeTimestamp: UInt64 = 9_007_199_254_740_991
}

/// Media kinds carried in binary frames.
public enum MediaKind: UInt8, Sendable, CaseIterable {
    /// Client -> gateway microphone audio, PCM16LE 16 kHz mono.
    case audioIn = 1
    /// Client -> gateway JPEG screen frame; `seq == FrameMeta.frameSeq`.
    case videoJPEG = 2
    /// Gateway -> client agent speech, PCM16LE 24 kHz mono.
    case audioOut = 3
}

/// Header flag bits.
public struct MediaFlags: OptionSet, Sendable, Hashable {
    public let rawValue: UInt16

    public init(rawValue: UInt16) { self.rawValue = rawValue }

    /// Last frame of the stream (end of utterance / end of agent speech).
    public static let end = MediaFlags(rawValue: 1 << 0)
}

/// Errors raised while encoding or decoding binary frames.
public enum BinaryFrameError: Error, Sendable, Equatable {
    case shorterThanHeader(Int)
    case tooLarge(Int, max: Int)
    case unsupportedVersion(UInt8)
    case unknownKind(UInt8)
    case timestampOutOfRange
}

/// A decoded binary media frame.
public struct MediaFrame: Sendable, Hashable {
    public var kind: MediaKind
    public var flags: MediaFlags
    /// Utterance / stream id (uint32).
    public var streamId: UInt32
    /// Per-stream counter starting at 0 (uint32).
    public var seq: UInt32
    /// Capture time, Unix epoch ms.
    public var timestamp: Timestamp
    public var payload: Data

    public init(kind: MediaKind, flags: MediaFlags = [], streamId: UInt32, seq: UInt32, timestamp: Timestamp, payload: Data) {
        self.kind = kind
        self.flags = flags
        self.streamId = streamId
        self.seq = seq
        self.timestamp = timestamp
        self.payload = payload
    }

    /// True if the END flag is set.
    public var isEndOfStream: Bool { flags.contains(.end) }

    /// Encode header + payload into one buffer.
    ///
    /// - Throws: `BinaryFrameError.tooLarge` above `maxBytes`, `.timestampOutOfRange`
    ///   for negative timestamps or timestamps beyond JavaScript's safe-integer range.
    public func encoded(maxBytes: Int = BinaryFraming.maxFrameBytes) throws -> Data {
        guard timestamp >= 0, UInt64(timestamp) <= BinaryFraming.maxSafeTimestamp else {
            throw BinaryFrameError.timestampOutOfRange
        }
        let total = BinaryFraming.headerBytes + payload.count
        guard total <= maxBytes else { throw BinaryFrameError.tooLarge(total, max: maxBytes) }
        var out = Data(capacity: total)
        out.append(BinaryFraming.version)
        out.append(kind.rawValue)
        Self.appendBigEndian(flags.rawValue, to: &out)
        Self.appendBigEndian(streamId, to: &out)
        Self.appendBigEndian(seq, to: &out)
        Self.appendBigEndian(UInt64(timestamp), to: &out)
        out.append(payload)
        return out
    }

    /// Decode a binary frame. The payload is copied into a fresh, zero-based `Data`.
    public static func decode(_ data: Data, maxBytes: Int = BinaryFraming.maxFrameBytes) throws -> MediaFrame {
        let bytes = [UInt8](data)
        guard bytes.count >= BinaryFraming.headerBytes else { throw BinaryFrameError.shorterThanHeader(bytes.count) }
        guard bytes.count <= maxBytes else { throw BinaryFrameError.tooLarge(bytes.count, max: maxBytes) }
        guard bytes[0] == BinaryFraming.version else { throw BinaryFrameError.unsupportedVersion(bytes[0]) }
        guard let kind = MediaKind(rawValue: bytes[1]) else { throw BinaryFrameError.unknownKind(bytes[1]) }
        let flags = UInt16(readBigEndian(bytes, at: 2, count: 2))
        let streamId = UInt32(readBigEndian(bytes, at: 4, count: 4))
        let seq = UInt32(readBigEndian(bytes, at: 8, count: 4))
        let timestamp = readBigEndian(bytes, at: 12, count: 8)
        guard timestamp <= BinaryFraming.maxSafeTimestamp else { throw BinaryFrameError.timestampOutOfRange }
        return MediaFrame(
            kind: kind,
            flags: MediaFlags(rawValue: flags),
            streamId: streamId,
            seq: seq,
            timestamp: Timestamp(timestamp),
            payload: Data(bytes[BinaryFraming.headerBytes...])
        )
    }

    /// Duration in ms of a PCM16 mono payload at `sampleRate`.
    public static func pcm16DurationMs(byteLength: Int, sampleRate: Int) -> Double {
        Double(byteLength) / 2 / Double(sampleRate) * 1000
    }

    private static func appendBigEndian<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
        withUnsafeBytes(of: value.bigEndian) { data.append(contentsOf: $0) }
    }

    private static func readBigEndian(_ bytes: [UInt8], at offset: Int, count: Int) -> UInt64 {
        var value: UInt64 = 0
        for index in offset..<(offset + count) {
            value = (value << 8) | UInt64(bytes[index])
        }
        return value
    }
}
