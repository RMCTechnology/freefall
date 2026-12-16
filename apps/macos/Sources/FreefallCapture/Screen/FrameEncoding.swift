import Foundation
import FreefallCore

/// Encodes a (redacted) pixel buffer to JPEG, entirely in memory.
///
/// The macOS implementation is `ImageIOJPEGEncoder`; tests inject fakes.
public protocol JPEGEncoding: Sendable {
    /// Encode `buffer` with `quality` in 0...1. Must not touch the file system.
    func encodeJPEG(_ buffer: PixelBufferBGRA, quality: Double) throws -> Data
}

/// Errors from the screen capture layer. Messages are content-free.
public enum ScreenCaptureError: Error, Sendable, Hashable, CustomStringConvertible {
    /// ScreenCaptureKit is not available on this platform.
    case unsupportedPlatform
    /// The user has not granted Screen Recording permission.
    case permissionDenied
    /// The requested display does not exist.
    case displayNotFound
    /// The requested region does not overlap the display.
    case invalidRegion
    /// The capture system failed to start or stopped.
    case captureFailed(String)
    /// The image could not be encoded.
    case encodingFailed

    public var description: String {
        switch self {
        case .unsupportedPlatform: return "screen capture is not supported on this platform"
        case .permissionDenied: return "screen recording permission not granted"
        case .displayNotFound: return "display not found"
        case .invalidRegion: return "capture region does not overlap the display"
        case .captureFailed(let reason): return "screen capture failed: \(reason)"
        case .encodingFailed: return "frame encoding failed"
        }
    }
}

/// One encoded screen frame ready for upload: its metadata and JPEG bytes.
public struct ScreenFrame: Sendable, Hashable {
    /// Binary stream id used for video frames (the gateway keys video by `seq`).
    public static let videoStreamId: UInt32 = 0

    public var meta: FrameMeta
    public var jpeg: Data

    public init(meta: FrameMeta, jpeg: Data) {
        var meta = meta
        meta.byteLength = jpeg.count
        self.meta = meta
        self.jpeg = jpeg
    }

    /// The `VIDEO_JPEG` binary frame carrying the bytes (shared 20-byte header,
    /// `seq == meta.frameSeq`, `timestamp == meta.capturedAt`).
    public var mediaFrame: MediaFrame {
        MediaFrame(
            kind: .videoJPEG,
            streamId: Self.videoStreamId,
            seq: UInt32(clamping: max(0, meta.frameSeq)),
            timestamp: meta.capturedAt,
            payload: jpeg
        )
    }

    /// Largest JPEG payload that fits a binary frame of `maxFrameBytes` (header included).
    public static func maxPayloadBytes(maxFrameBytes: Int) -> Int {
        max(0, maxFrameBytes - BinaryFraming.headerBytes)
    }
}
