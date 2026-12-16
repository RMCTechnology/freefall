import Foundation
import FreefallCore

/// A `ScreenStreamer` that also accepts on-device redaction input and
/// explicit frame requests. FreefallApp wires the accessibility layer's
/// secure-field and sensitive-region rectangles into it.
public protocol RedactingScreenStreamer: ScreenStreamer {
    /// Replace the sensitive regions (global points) to black out before encoding.
    func setSensitiveRegions(_ regions: [SensitiveRegion]) async
    /// Send a frame at the next opportunity even if nothing changed
    /// (e.g. after an action settles, for verification).
    func requestFrame() async
}

/// Screen streamer for platforms without ScreenCaptureKit: `start` always
/// throws `ScreenCaptureError.unsupportedPlatform`.
public struct UnsupportedScreenStreamer: RedactingScreenStreamer {
    public init() {}

    public func start(_ configuration: FrameStreamConfiguration, sink: any FrameSink) async throws {
        throw ScreenCaptureError.unsupportedPlatform
    }

    public func stop() async {}

    public func setSensitiveRegions(_ regions: [SensitiveRegion]) async {}

    public func requestFrame() async {}
}

/// Delivers only the most recent value to an async consumer, dropping values
/// that arrive while the consumer is busy (latest wins).
///
/// Capture callbacks arrive on a dispatch queue at up to the stream's frame
/// rate; processing a frame (redaction, diff, JPEG) can take longer. Rather
/// than queueing stale frames, the mailbox keeps one pending value and drains
/// it with a single task, so memory stays bounded to one frame in flight plus
/// one pending.
public final class LatestValueMailbox<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private let consumer: @Sendable (Value) async -> Void
    private var pending: Value?
    private var draining = false
    private var closed = false
    private var dropped = 0

    /// - Parameter consumer: called with each delivered value, one at a time.
    public init(consumer: @escaping @Sendable (Value) async -> Void) {
        self.consumer = consumer
    }

    /// Number of values replaced before they were consumed.
    public var droppedCount: Int { lock.withLock { dropped } }

    /// Offer a value; replaces any value not yet picked up. Ignored once closed.
    public func post(_ value: Value) {
        let startDrain: Bool = lock.withLock {
            guard !closed else { return false }
            if pending != nil { dropped += 1 }
            pending = value
            guard !draining else { return false }
            draining = true
            return true
        }
        guard startDrain else { return }
        Task { await self.drain() }
    }

    /// Stop accepting values and discard the pending one. Idempotent.
    public func close() {
        lock.withLock {
            closed = true
            pending = nil
        }
    }

    private func drain() async {
        while true {
            let next: Value? = lock.withLock {
                let value = closed ? nil : pending
                pending = nil
                if value == nil { draining = false }
                return value
            }
            guard let next else { return }
            await consumer(next)
        }
    }
}

/// Factory for the platform's screen streamer.
public enum ScreenCapture {
    /// The ScreenCaptureKit streamer on macOS; `UnsupportedScreenStreamer` elsewhere.
    ///
    /// - Parameter frontmostApp: reports the frontmost app for frame metadata
    ///   and blocklist checks (e.g. `AccessibilityReader.frontmostApp`).
    public static func makeStreamer(
        frontmostApp: (@Sendable () async -> AppContext?)? = nil
    ) -> any RedactingScreenStreamer {
        #if os(macOS)
        return ScreenCaptureKitStreamer(frontmostApp: frontmostApp)
        #else
        return UnsupportedScreenStreamer()
        #endif
    }
}
