import FreefallCore

/// A screen area that must be blacked out before a frame leaves the device
/// (NFR-07, app policy masking).
public struct SensitiveRegion: Sendable, Hashable {
    /// Why the area is masked.
    public enum Kind: String, Sendable, Hashable, CaseIterable {
        /// A secure (password) text field reported by the accessibility layer.
        case secureField
        /// An area explicitly marked sensitive (by the AX layer, policy or the user).
        case markedSensitive
        /// A window of a blocklisted app (defence in depth on top of the capture filter).
        case blockedWindow
        /// One of Freefall's own overlay windows.
        case ownOverlay
    }

    /// Area in global display points (origin top-left of the primary display, y down).
    public var rect: ScreenRect
    public var kind: Kind

    public init(rect: ScreenRect, kind: Kind) {
        self.rect = rect
        self.kind = kind
    }
}

/// The redaction to apply to one captured image.
public struct RedactionPlan: Sendable, Hashable {
    /// Rectangles to black out, in image pixels (origin top-left).
    public var pixelRects: [PixelRect]
    /// The same areas in global points, clipped to the captured region, for
    /// `FrameMeta.maskedRegions`.
    public var maskedRegions: [ScreenRect]
    /// True when an invalid sensitive rectangle forced the whole image to be
    /// blacked out (fail closed).
    public var redactsEverything: Bool

    public init(pixelRects: [PixelRect] = [], maskedRegions: [ScreenRect] = [], redactsEverything: Bool = false) {
        self.pixelRects = pixelRects
        self.maskedRegions = maskedRegions
        self.redactsEverything = redactsEverything
    }

    /// No redaction.
    public static let none = RedactionPlan()

    /// True if nothing needs to be masked.
    public var isEmpty: Bool { pixelRects.isEmpty }
}

/// Converts sensitive rectangles from global display points to image pixels.
///
/// The captured region is given in global points; the encoded image covers it
/// with `imageWidth` x `imageHeight` pixels, so the pixels-per-point factor
/// (2 on a Retina display captured at native resolution, less when the stream
/// is downscaled) is derived per axis. Conversions round outwards so masks
/// never shrink below the sensitive area.
public enum RedactionGeometry {
    /// Pixels per point along each axis for an image covering `region`.
    public static func scale(region: ScreenRect, imageWidth: Int, imageHeight: Int) -> (x: Double, y: Double) {
        guard region.w > 0, region.h > 0 else { return (1, 1) }
        return (Double(imageWidth) / region.w, Double(imageHeight) / region.h)
    }

    /// `rect` (global points, grown by `padding` points on every side) as image
    /// pixels clipped to the image, or `nil` when it does not intersect it.
    public static func pixelRect(
        for rect: ScreenRect,
        region: ScreenRect,
        imageWidth: Int,
        imageHeight: Int,
        padding: Double = 0
    ) -> PixelRect? {
        guard isValid(rect), isValid(region), region.w > 0, region.h > 0, imageWidth > 0, imageHeight > 0 else { return nil }
        let r = standardized(rect)
        guard r.w > 0, r.h > 0 else { return nil }
        let s = scale(region: region, imageWidth: imageWidth, imageHeight: imageHeight)
        let pad = max(0, padding.isFinite ? padding : 0)
        let x0 = ((r.x - pad - region.x) * s.x).rounded(.down)
        let y0 = ((r.y - pad - region.y) * s.y).rounded(.down)
        let x1 = ((r.x + r.w + pad - region.x) * s.x).rounded(.up)
        let y1 = ((r.y + r.h + pad - region.y) * s.y).rounded(.up)
        let cx0 = Int(max(0, min(Double(imageWidth), x0)))
        let cy0 = Int(max(0, min(Double(imageHeight), y0)))
        let cx1 = Int(max(0, min(Double(imageWidth), x1)))
        let cy1 = Int(max(0, min(Double(imageHeight), y1)))
        guard cx1 > cx0, cy1 > cy0 else { return nil }
        return PixelRect(x: cx0, y: cy0, width: cx1 - cx0, height: cy1 - cy0)
    }

    /// `pixel` (image pixels) back in global points.
    public static func screenRect(for pixel: PixelRect, region: ScreenRect, imageWidth: Int, imageHeight: Int) -> ScreenRect {
        let s = scale(region: region, imageWidth: imageWidth, imageHeight: imageHeight)
        return ScreenRect(
            x: region.x + Double(pixel.x) / s.x,
            y: region.y + Double(pixel.y) / s.y,
            w: Double(pixel.width) / s.x,
            h: Double(pixel.height) / s.y
        )
    }

    /// Build the redaction plan for an image covering `region`.
    ///
    /// Rectangles outside the region are ignored and empty ones skipped. A
    /// rectangle with non-finite coordinates means the sensitive area's
    /// position is unknown, so the whole image is blacked out (fail closed).
    /// Rectangles fully contained in another are dropped.
    public static func plan(
        for regions: [SensitiveRegion],
        region: ScreenRect,
        imageWidth: Int,
        imageHeight: Int,
        paddingPoints: Double = 0
    ) -> RedactionPlan {
        guard imageWidth > 0, imageHeight > 0 else { return .none }
        let full = PixelRect(x: 0, y: 0, width: imageWidth, height: imageHeight)
        if !isValid(region) || region.w <= 0 || region.h <= 0 || regions.contains(where: { !isValid($0.rect) }) {
            return RedactionPlan(pixelRects: [full], maskedRegions: isValid(region) ? [region] : [], redactsEverything: true)
        }
        var rects: [PixelRect] = []
        for sensitive in regions {
            if let px = pixelRect(for: sensitive.rect, region: region, imageWidth: imageWidth, imageHeight: imageHeight, padding: paddingPoints) {
                rects.append(px)
            }
        }
        rects = removingContained(rects)
        let everything = rects.contains { $0.contains(full) }
        if everything { rects = [full] }
        let masked = rects.map { screenRect(for: $0, region: region, imageWidth: imageWidth, imageHeight: imageHeight) }
        return RedactionPlan(pixelRects: rects, maskedRegions: masked, redactsEverything: everything)
    }

    /// Drop exact duplicates and rectangles contained in another, keeping order.
    public static func removingContained(_ rects: [PixelRect]) -> [PixelRect] {
        let candidates = rects.filter { !$0.isEmpty }
        var result: [PixelRect] = []
        for (i, rect) in candidates.enumerated() {
            let covered = candidates.enumerated().contains { j, other in
                j != i && other.contains(rect) && (other != rect || j < i)
            }
            if !covered { result.append(rect) }
        }
        return result
    }

    /// Normalise negative widths/heights.
    static func standardized(_ rect: ScreenRect) -> ScreenRect {
        var r = rect
        if r.w < 0 { r.x += r.w; r.w = -r.w }
        if r.h < 0 { r.y += r.h; r.h = -r.h }
        return r
    }

    static func isValid(_ rect: ScreenRect) -> Bool {
        rect.x.isFinite && rect.y.isFinite && rect.w.isFinite && rect.h.isFinite
    }
}

/// Collects sensitive regions from accessibility data.
public enum SensitiveRegionCollector {
    /// Frames of all secure text fields in `root` (depth-first), as
    /// `.secureField` regions. Zero-sized frames (hidden fields) are skipped.
    public static func secureFields(in root: AXNode) -> [SensitiveRegion] {
        var result: [SensitiveRegion] = []
        collect(root, into: &result) { $0.isSecureField }
        return result
    }

    /// Frames of nodes matching `isSensitive` in `root`, as regions of `kind`.
    public static func regions(
        in root: AXNode,
        kind: SensitiveRegion.Kind = .markedSensitive,
        where isSensitive: (AXNode) -> Bool
    ) -> [SensitiveRegion] {
        var result: [SensitiveRegion] = []
        collect(root, into: &result, kind: kind, where: isSensitive)
        return result
    }

    private static func collect(
        _ node: AXNode,
        into result: inout [SensitiveRegion],
        kind: SensitiveRegion.Kind = .secureField,
        where isSensitive: (AXNode) -> Bool
    ) {
        if isSensitive(node) {
            let f = node.frame
            let invalid = !(f.x.isFinite && f.y.isFinite && f.w.isFinite && f.h.isFinite)
            // Invalid frames are kept so the redaction plan fails closed.
            if invalid || (f.w != 0 && f.h != 0) {
                result.append(SensitiveRegion(rect: f, kind: kind))
            }
        }
        for child in node.children {
            collect(child, into: &result, kind: kind, where: isSensitive)
        }
    }
}
