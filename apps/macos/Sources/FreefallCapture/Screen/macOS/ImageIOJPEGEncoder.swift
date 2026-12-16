#if os(macOS)
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// JPEG encoder backed by ImageIO (`CGImageDestination`), writing into an
/// in-memory buffer only: frames never touch the file system (NFR-07).
///
/// The output carries no metadata beyond what ImageIO writes for a bare
/// `CGImage` (no EXIF, no location, no timestamps).
public struct ImageIOJPEGEncoder: JPEGEncoding {
    public init() {}

    public func encodeJPEG(_ buffer: PixelBufferBGRA, quality: Double) throws -> Data {
        guard let image = Self.makeImage(buffer) else { throw ScreenCaptureError.encodingFailed }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(
            output as CFMutableData,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            throw ScreenCaptureError.encodingFailed
        }
        let properties: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: min(max(quality, 0), 1),
        ]
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw ScreenCaptureError.encodingFailed }
        return output as Data
    }

    /// Wrap the BGRA bytes (little-endian 32-bit, alpha ignored) in an sRGB `CGImage`.
    static func makeImage(_ buffer: PixelBufferBGRA) -> CGImage? {
        guard let provider = CGDataProvider(data: Data(buffer.bytes) as CFData),
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)
        else { return nil }
        let bitmapInfo = CGBitmapInfo(
            rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        )
        return CGImage(
            width: buffer.width,
            height: buffer.height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: buffer.bytesPerRow,
            space: colorSpace,
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        )
    }
}
#endif
