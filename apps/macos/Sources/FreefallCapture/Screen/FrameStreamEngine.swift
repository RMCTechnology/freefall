import Foundation
import FreefallCore

/// Tuning for `FrameStreamEngine`.
public struct FrameEngineOptions: Sendable, Hashable {
    /// Change detection on downscaled luma.
    public var changeDetection: LumaChangeDetector.Configuration
    /// Bitrate control. `maxKbps` is further capped by the stream's `maxVideoKbps`.
    public var bitrate: BitrateController.Configuration
    /// Sensitive rectangles are grown by this many points on every side, so a
    /// field that moved slightly since the AX layer reported it stays covered.
    public var redactionPaddingPoints: Double
    /// Send a frame at least this often without changes (`nil` = only on change/request).
    public var heartbeatMs: Double?
    /// Encode attempts per frame when the result exceeds the byte limit.
    public var maxEncodeAttempts: Int
    /// Lowest quality used when re-encoding an oversized frame.
    public var minEncodeQuality: Double

    public init(
        changeDetection: LumaChangeDetector.Configuration = .init(),
        bitrate: BitrateController.Configuration = .init(),
        redactionPaddingPoints: Double = 4,
        heartbeatMs: Double? = nil,
        maxEncodeAttempts: Int = 3,
        minEncodeQuality: Double = 0.1
    ) {
        self.changeDetection = changeDetection
        self.bitrate = bitrate
        self.redactionPaddingPoints = max(0, redactionPaddingPoints)
        self.heartbeatMs = heartbeatMs
        self.maxEncodeAttempts = max(1, maxEncodeAttempts)
        self.minEncodeQuality = min(max(0.01, minEncodeQuality), 1)
    }
}

/// Where a captured image sits on screen.
public struct CaptureGeometry: Sendable, Hashable {
    /// Captured region in global display points.
    public var region: ScreenRect
    /// The display the region belongs to (`CGDirectDisplayID`).
    public var displayId: Int

    public init(region: ScreenRect, displayId: Int) {
        self.region = region
        self.displayId = displayId
    }
}

/// One raw captured image, before redaction.
public struct CapturedFrame: Sendable {
    public var buffer: PixelBufferBGRA
    public var geometry: CaptureGeometry
    /// Capture wall-clock time (epoch ms); `nil` = when the engine receives it.
    public var capturedAt: Timestamp?

    public init(buffer: PixelBufferBGRA, geometry: CaptureGeometry, capturedAt: Timestamp? = nil) {
        self.buffer = buffer
        self.geometry = geometry
        self.capturedAt = capturedAt
    }
}

/// Why a frame was not sent.
public enum FrameDropReason: String, Sendable, Hashable {
    /// The frontmost app is on the policy blocklist.
    case blockedApp
    /// Even the lowest quality exceeded the byte limit.
    case tooLarge
    /// The encoder failed.
    case encodingFailed
    /// The captured frame had an unusable geometry.
    case invalidFrame
}

/// What happened to a captured frame or a frame request.
public enum FrameOutcome: Sendable, Hashable {
    /// Sent to the sink.
    case sent(FrameMeta)
    /// No significant change; nothing sent.
    case unchanged
    /// Due, but held back by the frame-rate or bitrate cap; a flush is
    /// scheduled for this uptime (ms) and will send the latest content.
    case deferred(untilMs: Double)
    /// Dropped.
    case dropped(FrameDropReason)
    /// A frame was requested but nothing has been captured yet; the first
    /// capture will be sent.
    case awaitingCapture
    /// The engine is not streaming.
    case inactive
}

/// Counters for diagnostics (content-free).
public struct FrameStreamStats: Sendable, Hashable {
    public var framesCaptured = 0
    public var framesSent = 0
    public var framesUnchanged = 0
    public var framesDeferred = 0
    public var framesDropped = 0
    public var bytesSent = 0
    /// Change ratio of the last sent frame.
    public var lastChangeRatio: Double?

    public init() {}
}

/// The platform-independent core of the screen streamer.
///
/// For every captured image it, in order:
/// 1. blacks out secure fields, marked sensitive regions and blocklisted
///    windows (on-device redaction, NFR-07) — before anything else looks at
///    the pixels, so masked content cannot even influence change detection;
/// 2. compares a downscaled luma thumbnail with the last sent frame and lets
///    the `FrameScheduler` decide (event-driven, 2-10 fps, FR-07);
/// 3. encodes JPEG at the `BitrateController`'s adaptive quality, re-encoding
///    smaller when the frame would exceed the binary frame limit, and holds
///    the frame back while the 2 Mbps window is full (NFR-05);
/// 4. hands `FrameMeta` + JPEG bytes to the `FrameSink`, in order.
///
/// Frames live only in memory; the engine retains just the latest redacted
/// image so it can serve explicit requests and deferred flushes.
public actor FrameStreamEngine {
    private struct Retained {
        var buffer: PixelBufferBGRA
        var geometry: CaptureGeometry
        var maskedRegions: [ScreenRect]
        var thumbnail: LumaImage
        var capturedAt: Timestamp
        var regionsVersion: Int
    }

    private let encoder: any JPEGEncoding
    private let clock: any FreefallClock
    private let options: FrameEngineOptions
    private let detector: LumaChangeDetector

    private var configuration: FrameStreamConfiguration?
    private var sink: (any FrameSink)?
    private var scheduler: FrameScheduler
    private var bitrate: BitrateController
    private var sensitiveRegions: [SensitiveRegion] = []
    private var blockedWindows: [ScreenRect] = []
    private var regionsVersion = 0
    private var app: AppContext?
    private var latest: Retained?
    private var baseline: LumaImage?
    private var lastSentBytes: Int?
    private var nextFrameSeq = 0
    private var flushTask: Task<Void, Never>?
    private var flushDeadline: Double?
    private var flushToken = 0
    private var publishTail: Task<Void, Never>?
    private var resolutionHandler: (@Sendable (Double) -> Void)?
    private var reportedResolutionScale: Double = 1

    /// Diagnostics counters.
    public private(set) var stats = FrameStreamStats()

    public init(encoder: any JPEGEncoding, clock: any FreefallClock = SystemClock(), options: FrameEngineOptions = .init()) {
        self.encoder = encoder
        self.clock = clock
        self.options = options
        self.detector = LumaChangeDetector(configuration: options.changeDetection)
        self.scheduler = FrameScheduler(fps: Limits.minFps, heartbeatMs: options.heartbeatMs)
        self.bitrate = BitrateController(configuration: options.bitrate)
    }

    // MARK: - Lifecycle

    /// Whether a stream is configured.
    public var isActive: Bool { configuration != nil }

    /// The active configuration, if any.
    public var activeConfiguration: FrameStreamConfiguration? { configuration }

    /// JPEG quality the next frame will use.
    public var currentQuality: Double { bitrate.quality }

    /// Output resolution recommended by the bitrate controller (0.5...1).
    public var resolutionScale: Double { bitrate.resolutionScale }

    /// Start (or restart) a stream. The first captured frame is always sent.
    public func start(_ configuration: FrameStreamConfiguration, sink: any FrameSink) {
        cancelFlush()
        self.configuration = configuration
        self.sink = sink
        scheduler = FrameScheduler(fps: configuration.fps, heartbeatMs: options.heartbeatMs)
        var bitrateConfiguration = options.bitrate
        if configuration.maxVideoKbps > 0 {
            bitrateConfiguration.maxKbps = min(bitrateConfiguration.maxKbps, configuration.maxVideoKbps)
        }
        bitrate = BitrateController(configuration: bitrateConfiguration)
        reportedResolutionScale = 1
        latest = nil
        baseline = nil
        lastSentBytes = nil
    }

    /// Stop streaming and release the retained frame. Idempotent.
    public func stop() {
        cancelFlush()
        configuration = nil
        sink = nil
        latest = nil
        baseline = nil
    }

    /// Called whenever the recommended resolution scale changes, so the
    /// capture layer can reconfigure its output size.
    public func setResolutionScaleHandler(_ handler: (@Sendable (Double) -> Void)?) {
        resolutionHandler = handler
    }

    // MARK: - Inputs

    /// Replace the sensitive regions (secure fields and marked regions from the
    /// AX layer, own overlays). Applied to every later frame and immediately to
    /// the retained frame.
    public func setSensitiveRegions(_ regions: [SensitiveRegion]) {
        sensitiveRegions = regions
        regionsVersion += 1
        refreshRetainedRedaction()
    }

    /// Replace the on-screen frames of blocklisted apps' windows (defence in
    /// depth on top of the capture filter).
    public func setBlockedWindowRegions(_ rects: [ScreenRect]) {
        blockedWindows = rects
        regionsVersion += 1
        refreshRetainedRedaction()
    }

    /// The frontmost app, reported in `FrameMeta.app`. While it is on the
    /// stream's masked list, no frames are sent.
    public func setApp(_ app: AppContext?) {
        self.app = app
    }

    /// Process one captured image.
    @discardableResult
    public func ingest(_ frame: CapturedFrame) async -> FrameOutcome {
        guard configuration != nil, sink != nil else { return .inactive }
        stats.framesCaptured += 1
        let region = frame.geometry.region
        guard region.w > 0, region.h > 0, region.x.isFinite, region.y.isFinite, region.w.isFinite, region.h.isFinite else {
            stats.framesDropped += 1
            return .dropped(.invalidFrame)
        }
        let plan = RedactionGeometry.plan(
            for: allRegions(),
            region: region,
            imageWidth: frame.buffer.width,
            imageHeight: frame.buffer.height,
            paddingPoints: options.redactionPaddingPoints
        )
        var buffer = frame.buffer
        buffer.redact(plan.pixelRects)
        latest = Retained(
            buffer: buffer,
            geometry: frame.geometry,
            maskedRegions: plan.maskedRegions,
            thumbnail: thumbnail(of: buffer),
            capturedAt: frame.capturedAt ?? clock.now(),
            regionsVersion: regionsVersion
        )
        return await evaluate()
    }

    /// Send a frame as soon as the rate caps allow, even without changes.
    @discardableResult
    public func requestFrame() async -> FrameOutcome {
        guard configuration != nil else { return .inactive }
        scheduler.requestFrame()
        guard latest != nil else { return .awaitingCapture }
        return await evaluate()
    }

    // MARK: - Pipeline

    private func allRegions() -> [SensitiveRegion] {
        sensitiveRegions + blockedWindows.map { SensitiveRegion(rect: $0, kind: .blockedWindow) }
    }

    private func thumbnail(of buffer: PixelBufferBGRA) -> LumaImage {
        buffer.lumaThumbnail(
            maxWidth: options.changeDetection.thumbnailMaxWidth,
            maxHeight: options.changeDetection.thumbnailMaxHeight
        )
    }

    /// Apply regions that changed since the retained frame was captured.
    /// Redaction is additive: areas masked earlier stay masked.
    private func refreshRetainedRedaction() {
        guard var retained = latest, retained.regionsVersion != regionsVersion else { return }
        let plan = RedactionGeometry.plan(
            for: allRegions(),
            region: retained.geometry.region,
            imageWidth: retained.buffer.width,
            imageHeight: retained.buffer.height,
            paddingPoints: options.redactionPaddingPoints
        )
        retained.buffer.redact(plan.pixelRects)
        for rect in plan.maskedRegions where !retained.maskedRegions.contains(rect) {
            retained.maskedRegions.append(rect)
        }
        if !plan.isEmpty { retained.thumbnail = thumbnail(of: retained.buffer) }
        retained.regionsVersion = regionsVersion
        latest = retained
    }

    private func evaluate() async -> FrameOutcome {
        guard let configuration, sink != nil else { return .inactive }
        guard let latest else { return .awaitingCapture }
        if let app, configuration.maskedBundleIds.contains(app.bundleId) {
            stats.framesDropped += 1
            return .dropped(.blockedApp)
        }
        let now = clock.uptimeMs()
        let comparison = detector.compare(latest.thumbnail, to: baseline)
        switch scheduler.evaluate(changed: comparison.isSignificant, nowMs: now) {
        case .skip:
            stats.framesUnchanged += 1
            scheduleHeartbeat()
            return .unchanged
        case .wait(let until):
            return postpone(until: until)
        case .emit:
            return await emit(latest, configuration: configuration, changeRatio: comparison.changeRatio, now: now)
        }
    }

    private func emit(_ frame: Retained, configuration: FrameStreamConfiguration, changeRatio: Double, now: Double) async -> FrameOutcome {
        let maxPayload = min(ScreenFrame.maxPayloadBytes(maxFrameBytes: configuration.maxFrameBytes), bitrate.windowBudgetBytes)
        guard maxPayload > 0 else {
            stats.framesDropped += 1
            return .dropped(.tooLarge)
        }
        // Skip the encode when even a frame like the last one cannot go out yet.
        if let estimate = lastSentBytes.map({ min($0, maxPayload) }), !bitrate.canSend(bytes: estimate, atMs: now),
           let until = bitrate.earliestSendTime(bytes: estimate, atMs: now) {
            bitrate.noteThrottled(atMs: now)
            reportResolutionScale()
            return postpone(until: until)
        }

        var quality = bitrate.quality
        var encoded: Data?
        for _ in 0..<options.maxEncodeAttempts {
            let data: Data
            do {
                data = try encoder.encodeJPEG(frame.buffer, quality: quality)
            } catch {
                stats.framesDropped += 1
                return .dropped(.encodingFailed)
            }
            if !data.isEmpty, data.count <= maxPayload {
                encoded = data
                break
            }
            guard !data.isEmpty else { break }
            let next = max(options.minEncodeQuality, quality * Double(maxPayload) / Double(data.count) * 0.85)
            guard next < quality else { break }
            quality = next
        }
        guard let jpeg = encoded else {
            bitrate.noteOversizedFrame()
            reportResolutionScale()
            stats.framesDropped += 1
            return .dropped(.tooLarge)
        }
        guard bitrate.canSend(bytes: jpeg.count, atMs: now) else {
            bitrate.noteThrottled(atMs: now)
            reportResolutionScale()
            return postpone(until: bitrate.earliestSendTime(bytes: jpeg.count, atMs: now) ?? now + bitrate.configuration.windowMs)
        }

        let meta = FrameMeta(
            frameSeq: nextFrameSeq,
            capturedAt: frame.capturedAt,
            width: frame.buffer.width,
            height: frame.buffer.height,
            scale: CaptureOutputSize(
                width: frame.buffer.width,
                height: frame.buffer.height,
                scaleX: Double(frame.buffer.width) / frame.geometry.region.w,
                scaleY: Double(frame.buffer.height) / frame.geometry.region.h
            ).scale,
            displayId: frame.geometry.displayId,
            region: frame.geometry.region,
            app: app,
            maskedRegions: frame.maskedRegions,
            byteLength: jpeg.count,
            changeRatio: min(1, max(0, changeRatio)),
            requestId: configuration.requestId
        )
        nextFrameSeq = nextFrameSeq == Int(UInt32.max) ? 0 : nextFrameSeq + 1
        scheduler.didEmit(atMs: now)
        bitrate.record(frameBytes: jpeg.count, atMs: now, fpsCap: scheduler.fps)
        baseline = frame.thumbnail
        lastSentBytes = jpeg.count
        stats.framesSent += 1
        stats.bytesSent += jpeg.count
        stats.lastChangeRatio = meta.changeRatio
        reportResolutionScale()
        scheduleHeartbeat()
        await publish(meta, jpeg: jpeg)
        return .sent(meta)
    }

    /// Deliver to the sink strictly in emission order.
    private func publish(_ meta: FrameMeta, jpeg: Data) async {
        guard let sink else { return }
        let previous = publishTail
        let task = Task {
            await previous?.value
            await sink.publishFrame(meta, jpeg: jpeg)
        }
        publishTail = task
        await task.value
    }

    private func postpone(until: Double) -> FrameOutcome {
        stats.framesDeferred += 1
        scheduleFlush(at: until)
        return .deferred(untilMs: until)
    }

    private func reportResolutionScale() {
        let scale = bitrate.resolutionScale
        guard abs(scale - reportedResolutionScale) > 0.001 else { return }
        reportedResolutionScale = scale
        resolutionHandler?(scale)
    }

    // MARK: - Timers

    private func scheduleHeartbeat() {
        if let next = scheduler.nextHeartbeatMs { scheduleFlush(at: next) }
    }

    private func scheduleFlush(at deadline: Double) {
        if flushTask != nil, let current = flushDeadline, current <= deadline { return }
        flushTask?.cancel()
        flushToken += 1
        flushDeadline = deadline
        let delay = max(0, Int((deadline - clock.uptimeMs()).rounded(.up)))
        let token = flushToken
        let clock = self.clock
        flushTask = Task {
            do {
                try await clock.sleep(milliseconds: delay)
            } catch {
                return
            }
            await self.flush(token: token)
        }
    }

    private func flush(token: Int) async {
        // A newer flush, a restart or a stop supersedes this one.
        guard token == flushToken else { return }
        flushTask = nil
        flushDeadline = nil
        _ = await evaluate()
    }

    private func cancelFlush() {
        flushToken += 1
        flushTask?.cancel()
        flushTask = nil
        flushDeadline = nil
    }
}
