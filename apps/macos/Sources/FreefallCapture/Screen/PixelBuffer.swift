import Foundation

/// An integer rectangle in image pixel coordinates (origin top-left, y down).
public struct PixelRect: Sendable, Hashable {
    public var x: Int
    public var y: Int
    public var width: Int
    public var height: Int

    public init(x: Int, y: Int, width: Int, height: Int) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    /// True when the rectangle covers no pixels.
    public var isEmpty: Bool { width <= 0 || height <= 0 }

    /// Number of pixels covered (0 for empty rectangles).
    public var area: Int { isEmpty ? 0 : width * height }

    /// Exclusive right edge.
    public var maxX: Int { x + width }

    /// Exclusive bottom edge.
    public var maxY: Int { y + height }

    /// Overlap with `other`, or `nil` when they do not overlap.
    public func intersection(_ other: PixelRect) -> PixelRect? {
        let x0 = max(x, other.x)
        let y0 = max(y, other.y)
        let x1 = min(maxX, other.maxX)
        let y1 = min(maxY, other.maxY)
        guard x1 > x0, y1 > y0 else { return nil }
        return PixelRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0)
    }

    /// True if `other` lies entirely inside this rectangle.
    public func contains(_ other: PixelRect) -> Bool {
        other.x >= x && other.y >= y && other.maxX <= maxX && other.maxY <= maxY
    }

    /// The same rectangle in a bottom-left-origin space (e.g. `CGContext`) of
    /// an image `imageHeight` pixels tall. The mapping is its own inverse.
    public func flippedVertically(imageHeight: Int) -> PixelRect {
        PixelRect(x: x, y: imageHeight - y - height, width: width, height: height)
    }
}

/// A single-channel 8-bit luma image, used for cheap change detection.
public struct LumaImage: Sendable, Hashable {
    public let width: Int
    public let height: Int
    /// Row-major luma values, `width * height` bytes.
    public let pixels: [UInt8]

    /// Create a luma image; returns `nil` when `pixels.count != width * height`.
    public init?(width: Int, height: Int, pixels: [UInt8]) {
        guard width > 0, height > 0, pixels.count == width * height else { return nil }
        self.width = width
        self.height = height
        self.pixels = pixels
    }
}

/// A tightly owned 32-bit BGRA (little-endian ARGB, alpha ignored) pixel
/// buffer, row 0 at the top.
///
/// This is the in-memory working copy of one captured frame: redaction is
/// applied to it before change detection and encoding. It is never written to
/// disk (NFR-07).
public struct PixelBufferBGRA: Sendable, Hashable {
    /// Bytes per pixel (B, G, R, A).
    public static let bytesPerPixel = 4

    public let width: Int
    public let height: Int
    /// Stride of one row in bytes (>= `width * 4`).
    public let bytesPerRow: Int
    /// Raw pixel bytes, `bytesPerRow * height` long.
    public private(set) var bytes: [UInt8]

    /// Wrap existing bytes. Returns `nil` if the dimensions do not match.
    public init?(width: Int, height: Int, bytesPerRow: Int, bytes: [UInt8]) {
        guard width > 0, height > 0, bytesPerRow >= width * Self.bytesPerPixel,
              bytes.count >= bytesPerRow * height
        else { return nil }
        self.width = width
        self.height = height
        self.bytesPerRow = bytesPerRow
        self.bytes = bytes
    }

    /// A solid-colour buffer (mainly for tests and placeholders).
    public init(width: Int, height: Int, blue: UInt8 = 0, green: UInt8 = 0, red: UInt8 = 0) {
        precondition(width > 0 && height > 0, "PixelBufferBGRA needs a positive size")
        self.width = width
        self.height = height
        self.bytesPerRow = width * Self.bytesPerPixel
        var bytes = [UInt8](repeating: 255, count: width * height * Self.bytesPerPixel)
        var i = 0
        while i < bytes.count {
            bytes[i] = blue
            bytes[i + 1] = green
            bytes[i + 2] = red
            i += Self.bytesPerPixel
        }
        self.bytes = bytes
    }

    /// Copy pixels out of a foreign buffer (e.g. a locked `CVPixelBuffer`),
    /// dropping any row padding. The source must hold at least
    /// `sourceBytesPerRow * height` readable bytes.
    public static func copying(
        from base: UnsafeRawPointer,
        width: Int,
        height: Int,
        sourceBytesPerRow: Int
    ) -> PixelBufferBGRA? {
        let rowBytes = width * bytesPerPixel
        guard width > 0, height > 0, sourceBytesPerRow >= rowBytes else { return nil }
        var bytes = [UInt8](repeating: 0, count: rowBytes * height)
        bytes.withUnsafeMutableBytes { destination in
            guard let out = destination.baseAddress else { return }
            for row in 0..<height {
                (out + row * rowBytes).copyMemory(from: base + row * sourceBytesPerRow, byteCount: rowBytes)
            }
        }
        return PixelBufferBGRA(width: width, height: height, bytesPerRow: rowBytes, bytes: bytes)
    }

    /// The whole image as a rectangle.
    public var bounds: PixelRect { PixelRect(x: 0, y: 0, width: width, height: height) }

    /// Read one pixel as (blue, green, red, alpha). Coordinates must be in bounds.
    public func pixel(x: Int, y: Int) -> (blue: UInt8, green: UInt8, red: UInt8, alpha: UInt8) {
        precondition(x >= 0 && x < width && y >= 0 && y < height, "pixel out of bounds")
        let i = y * bytesPerRow + x * Self.bytesPerPixel
        return (bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3])
    }

    /// Paint `rect` (clipped to the image) with an opaque colour; black by default.
    public mutating func fill(_ rect: PixelRect, blue: UInt8 = 0, green: UInt8 = 0, red: UInt8 = 0) {
        guard let clipped = rect.intersection(bounds) else { return }
        let stride = bytesPerRow
        bytes.withUnsafeMutableBufferPointer { buffer in
            for row in clipped.y..<clipped.maxY {
                var i = row * stride + clipped.x * Self.bytesPerPixel
                for _ in 0..<clipped.width {
                    buffer[i] = blue
                    buffer[i + 1] = green
                    buffer[i + 2] = red
                    buffer[i + 3] = 255
                    i += Self.bytesPerPixel
                }
            }
        }
    }

    /// Black out every rectangle (clipped to the image).
    public mutating func redact(_ rects: [PixelRect]) {
        for rect in rects { fill(rect) }
    }

    /// Box-filtered luma thumbnail no larger than `maxWidth` x `maxHeight`,
    /// preserving the aspect ratio. Luma uses BT.601 integer weights.
    public func lumaThumbnail(maxWidth: Int, maxHeight: Int) -> LumaImage {
        let factor = max(1, Int((Double(width) / Double(max(1, maxWidth))).rounded(.up)),
                         Int((Double(height) / Double(max(1, maxHeight))).rounded(.up)))
        let outWidth = max(1, (width + factor - 1) / factor)
        let outHeight = max(1, (height + factor - 1) / factor)
        var sums = [UInt32](repeating: 0, count: outWidth * outHeight)
        var counts = [UInt32](repeating: 0, count: outWidth * outHeight)
        let stride = bytesPerRow
        bytes.withUnsafeBufferPointer { source in
            for y in 0..<height {
                let outRow = (y / factor) * outWidth
                var i = y * stride
                for x in 0..<width {
                    let b = UInt32(source[i])
                    let g = UInt32(source[i + 1])
                    let r = UInt32(source[i + 2])
                    let luma = (77 * r + 150 * g + 29 * b) >> 8
                    let o = outRow + x / factor
                    sums[o] &+= luma
                    counts[o] &+= 1
                    i += Self.bytesPerPixel
                }
            }
        }
        var pixels = [UInt8](repeating: 0, count: outWidth * outHeight)
        for o in 0..<pixels.count where counts[o] > 0 {
            pixels[o] = UInt8(min(255, sums[o] / counts[o]))
        }
        // Dimensions are consistent by construction.
        return LumaImage(width: outWidth, height: outHeight, pixels: pixels)!
    }
}
