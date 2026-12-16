/// Decides whether the screen content changed enough to send a new frame,
/// by comparing downscaled luma thumbnails (FR-07 event-driven capture).
///
/// Comparing small box-filtered thumbnails is cheap and naturally ignores
/// sub-pixel noise; an absolute minimum of changed thumbnail pixels keeps a
/// blinking caret from producing a frame on every blink.
public struct LumaChangeDetector: Sendable, Hashable {
    /// Tuning knobs.
    public struct Configuration: Sendable, Hashable {
        /// Thumbnail bounds used for comparison.
        public var thumbnailMaxWidth: Int
        public var thumbnailMaxHeight: Int
        /// A thumbnail pixel counts as changed when its luma moves by more than this.
        public var pixelThreshold: UInt8
        /// Minimum fraction of changed thumbnail pixels (0...1) ...
        public var minChangeRatio: Double
        /// ... or minimum absolute number of changed thumbnail pixels; either suffices.
        public var minChangedPixels: Int

        public init(
            thumbnailMaxWidth: Int = 160,
            thumbnailMaxHeight: Int = 120,
            pixelThreshold: UInt8 = 16,
            minChangeRatio: Double = 0.002,
            minChangedPixels: Int = 4
        ) {
            self.thumbnailMaxWidth = max(1, thumbnailMaxWidth)
            self.thumbnailMaxHeight = max(1, thumbnailMaxHeight)
            self.pixelThreshold = pixelThreshold
            self.minChangeRatio = max(0, minChangeRatio)
            self.minChangedPixels = max(1, minChangedPixels)
        }
    }

    /// Result of one comparison.
    public struct Comparison: Sendable, Hashable {
        /// Fraction of thumbnail pixels that changed (0...1).
        public var changeRatio: Double
        /// Number of thumbnail pixels that changed.
        public var changedPixels: Int
        /// Whether the change is significant enough to send a frame.
        public var isSignificant: Bool
    }

    public var configuration: Configuration

    public init(configuration: Configuration = Configuration()) {
        self.configuration = configuration
    }

    /// Compare `current` with `baseline` (the last frame that was sent).
    ///
    /// No baseline, or a thumbnail of a different size (resolution or region
    /// change), is a full change.
    public func compare(_ current: LumaImage, to baseline: LumaImage?) -> Comparison {
        guard let baseline, baseline.width == current.width, baseline.height == current.height else {
            return Comparison(changeRatio: 1, changedPixels: current.pixels.count, isSignificant: true)
        }
        let threshold = Int(configuration.pixelThreshold)
        var changed = 0
        current.pixels.withUnsafeBufferPointer { a in
            baseline.pixels.withUnsafeBufferPointer { b in
                for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) > threshold {
                    changed += 1
                }
            }
        }
        let total = max(1, current.pixels.count)
        let ratio = Double(changed) / Double(total)
        let significant = changed > 0 && (ratio >= configuration.minChangeRatio || changed >= configuration.minChangedPixels)
        return Comparison(changeRatio: ratio, changedPixels: changed, isSignificant: significant)
    }
}
