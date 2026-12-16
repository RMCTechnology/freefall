#if os(macOS)
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import FreefallCore
@preconcurrency import ScreenCaptureKit

/// The macOS screen streamer for the vision fallback (FR-07), built on
/// ScreenCaptureKit (macOS 14+).
///
/// Privacy (NFR-07, app policy):
/// - The content filter *includes* only apps that are not blocklisted and
///   are not Freefall itself, so blocklisted windows and our own overlays are
///   never captured. Apps launched after the filter was built are invisible
///   until the next refresh (fail closed), then added if allowed.
/// - As defence in depth, on-screen windows of blocklisted apps are also
///   blacked out in every frame, together with secure fields and marked
///   sensitive regions supplied via `setSensitiveRegions`.
/// - Pixels are copied out of the capture buffer, redacted, diffed and JPEG
///   encoded in memory; nothing is written to disk.
///
/// Capture is event-driven: ScreenCaptureKit only delivers complete frames
/// when the screen changes (capped at the requested 2-10 fps), and the
/// `FrameStreamEngine` further drops frames whose downscaled luma did not
/// change significantly, and keeps the stream within the bitrate cap.
public actor ScreenCaptureKitStreamer: RedactingScreenStreamer {
    /// Tuning for capture.
    public struct Options: Sendable {
        /// Longest output edge in pixels before bitrate-driven downscaling.
        public var maxLongEdgePixels: Int
        /// Upper bound on pixels per point (1 = no Retina upscaling).
        public var maxPixelsPerPoint: Double
        /// Whether the mouse cursor is drawn into frames.
        public var showsCursor: Bool
        /// ScreenCaptureKit surface queue depth (3...8).
        public var queueDepth: Int
        /// How often the window list is refreshed for policy masking.
        public var windowRefreshMs: Int
        /// Bundle ids that are always excluded in addition to the stream's
        /// masked list (e.g. companion helper apps).
        public var alwaysExcludedBundleIds: [BundleId]
        /// Pipeline options (change detection, bitrate, redaction padding).
        public var engine: FrameEngineOptions

        public init(
            maxLongEdgePixels: Int = 1440,
            maxPixelsPerPoint: Double = 1,
            showsCursor: Bool = false,
            queueDepth: Int = 3,
            windowRefreshMs: Int = 500,
            alwaysExcludedBundleIds: [BundleId] = [],
            engine: FrameEngineOptions = .init()
        ) {
            self.maxLongEdgePixels = maxLongEdgePixels
            self.maxPixelsPerPoint = maxPixelsPerPoint
            self.showsCursor = showsCursor
            self.queueDepth = min(max(queueDepth, 3), 8)
            self.windowRefreshMs = max(100, windowRefreshMs)
            self.alwaysExcludedBundleIds = alwaysExcludedBundleIds
            self.engine = engine
        }
    }

    /// State of one running capture.
    private final class CaptureSession {
        let stream: SCStream
        let output: StreamOutput
        let displayId: CGDirectDisplayID
        let region: ScreenRect
        let displayFrame: ScreenRect
        let nativeScale: Double
        let fps: Int
        let masked: Set<BundleId>
        var includedPids: Set<pid_t>
        var outputSize: CaptureOutputSize

        init(
            stream: SCStream,
            output: StreamOutput,
            displayId: CGDirectDisplayID,
            region: ScreenRect,
            displayFrame: ScreenRect,
            nativeScale: Double,
            fps: Int,
            masked: Set<BundleId>,
            includedPids: Set<pid_t>,
            outputSize: CaptureOutputSize
        ) {
            self.stream = stream
            self.output = output
            self.displayId = displayId
            self.region = region
            self.displayFrame = displayFrame
            self.nativeScale = nativeScale
            self.fps = fps
            self.masked = masked
            self.includedPids = includedPids
            self.outputSize = outputSize
        }
    }

    /// The platform-independent pipeline (redaction, change detection, bitrate, encoding).
    public nonisolated let engine: FrameStreamEngine

    private let options: Options
    private let clock: any FreefallClock
    private let frontmostApp: (@Sendable () async -> AppContext?)?
    private var session: CaptureSession?
    private var refreshTask: Task<Void, Never>?
    private var generation = 0

    /// - Parameters:
    ///   - frontmostApp: reports the frontmost app for `FrameMeta.app` and
    ///     blocklist checks (typically `AccessibilityReader.frontmostApp`).
    public init(
        options: Options = Options(),
        encoder: any JPEGEncoding = ImageIOJPEGEncoder(),
        clock: any FreefallClock = SystemClock(),
        frontmostApp: (@Sendable () async -> AppContext?)? = nil
    ) {
        self.options = options
        self.clock = clock
        self.frontmostApp = frontmostApp
        self.engine = FrameStreamEngine(encoder: encoder, clock: clock, options: options.engine)
    }

    /// Whether the user has granted Screen Recording permission.
    public static var hasPermission: Bool { CGPreflightScreenCaptureAccess() }

    /// Show the system prompt for Screen Recording permission (once per app).
    @discardableResult
    public static func requestPermission() -> Bool { CGRequestScreenCaptureAccess() }

    // MARK: - ScreenStreamer

    public func start(_ configuration: FrameStreamConfiguration, sink: any FrameSink) async throws {
        await stopCapture()
        guard CGPreflightScreenCaptureAccess() else { throw ScreenCaptureError.permissionDenied }

        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        } catch {
            throw ScreenCaptureError.captureFailed("shareable content unavailable")
        }

        let display = try Self.display(for: configuration.displayId, in: content)
        let displayFrame = ScreenRect(display.frame)
        guard let region = CaptureSizing.resolveRegion(requested: configuration.region, display: displayFrame) else {
            throw ScreenCaptureError.invalidRegion
        }
        let masked = Set(configuration.maskedBundleIds + options.alwaysExcludedBundleIds)
        let included = Self.includedApplications(in: content, masked: masked)
        let filter = SCContentFilter(display: display, including: included, exceptingWindows: [])
        let nativeScale = Double(SCShareableContent.info(for: filter).pointPixelScale)
        let fps = FrameScheduler.clamp(configuration.fps)

        await engine.start(configuration, sink: sink)
        let size = CaptureSizing.outputSize(
            region: region,
            nativeScale: nativeScale,
            maxPixelsPerPoint: options.maxPixelsPerPoint,
            maxLongEdgePixels: options.maxLongEdgePixels,
            resolutionScale: await engine.resolutionScale
        )
        let streamConfiguration = makeStreamConfiguration(
            size: size,
            sourceRect: CaptureSizing.displayRelative(region, display: displayFrame),
            fps: fps
        )

        generation += 1
        let currentGeneration = generation
        let geometry = CaptureGeometry(region: region, displayId: Int(display.displayID))
        let engine = self.engine
        let output = StreamOutput(geometry: geometry, clock: clock, consumer: { frame in
            await engine.ingest(frame)
        }, onStop: { [weak self] in
            Task { await self?.streamDidStop(generation: currentGeneration) }
        })
        let stream = SCStream(filter: filter, configuration: streamConfiguration, delegate: output)
        do {
            try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: output.queue)
            try await stream.startCapture()
        } catch {
            output.close()
            await engine.stop()
            throw ScreenCaptureError.captureFailed("stream did not start")
        }

        session = CaptureSession(
            stream: stream,
            output: output,
            displayId: display.displayID,
            region: region,
            displayFrame: displayFrame,
            nativeScale: nativeScale,
            fps: fps,
            masked: masked,
            includedPids: Set(included.map(\.processID)),
            outputSize: size
        )
        await engine.setBlockedWindowRegions(Self.blockedWindowFrames(in: content, masked: masked))
        if let frontmostApp { await engine.setApp(await frontmostApp()) }
        await engine.setResolutionScaleHandler { [weak self] scale in
            Task { await self?.applyResolutionScale(scale, generation: currentGeneration) }
        }
        startRefreshLoop(generation: currentGeneration)
    }

    public func stop() async {
        await stopCapture()
        await engine.stop()
    }

    // MARK: - RedactingScreenStreamer

    public func setSensitiveRegions(_ regions: [SensitiveRegion]) async {
        await engine.setSensitiveRegions(regions)
    }

    public func requestFrame() async {
        if let frontmostApp { await engine.setApp(await frontmostApp()) }
        await engine.requestFrame()
    }

    // MARK: - Internals

    private func stopCapture() async {
        refreshTask?.cancel()
        refreshTask = nil
        generation += 1
        guard let session else { return }
        self.session = nil
        session.output.close()
        try? await session.stream.stopCapture()
    }

    /// The stream stopped on its own (permission revoked, display removed).
    private func streamDidStop(generation: Int) async {
        guard generation == self.generation, let session else { return }
        refreshTask?.cancel()
        refreshTask = nil
        self.session = nil
        session.output.close()
        await engine.stop()
    }

    private func startRefreshLoop(generation: Int) {
        let interval = options.windowRefreshMs
        let clock = self.clock
        refreshTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await clock.sleep(milliseconds: interval)
                } catch {
                    return
                }
                guard let self else { return }
                await self.refresh(generation: generation)
            }
        }
    }

    /// Re-read the window list: update blocked-window masks, the frontmost
    /// app, and the content filter when the set of allowed apps changed.
    private func refresh(generation: Int) async {
        guard generation == self.generation, let session else { return }
        if let frontmostApp { await engine.setApp(await frontmostApp()) }
        guard let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true),
              generation == self.generation
        else { return }
        await engine.setBlockedWindowRegions(Self.blockedWindowFrames(in: content, masked: session.masked))
        let included = Self.includedApplications(in: content, masked: session.masked)
        let pids = Set(included.map(\.processID))
        guard pids != session.includedPids,
              let display = content.displays.first(where: { $0.displayID == session.displayId })
        else { return }
        let filter = SCContentFilter(display: display, including: included, exceptingWindows: [])
        do {
            try await session.stream.updateContentFilter(filter)
            session.includedPids = pids
        } catch {
            // Keep the previous (stricter or equal) filter; retry on the next refresh.
        }
    }

    private func applyResolutionScale(_ scale: Double, generation: Int) async {
        guard generation == self.generation, let session else { return }
        let size = CaptureSizing.outputSize(
            region: session.region,
            nativeScale: session.nativeScale,
            maxPixelsPerPoint: options.maxPixelsPerPoint,
            maxLongEdgePixels: options.maxLongEdgePixels,
            resolutionScale: scale
        )
        guard size.width != session.outputSize.width || size.height != session.outputSize.height else { return }
        let configuration = makeStreamConfiguration(
            size: size,
            sourceRect: CaptureSizing.displayRelative(session.region, display: session.displayFrame),
            fps: session.fps
        )
        do {
            try await session.stream.updateConfiguration(configuration)
            session.outputSize = size
        } catch {
            // Keep the current size; the encoder still enforces the byte limits.
        }
    }

    private func makeStreamConfiguration(size: CaptureOutputSize, sourceRect: ScreenRect, fps: Int) -> SCStreamConfiguration {
        let configuration = SCStreamConfiguration()
        configuration.width = size.width
        configuration.height = size.height
        configuration.sourceRect = CGRect(x: sourceRect.x, y: sourceRect.y, width: sourceRect.w, height: sourceRect.h)
        configuration.preservesAspectRatio = false
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.colorSpaceName = CGColorSpace.sRGB
        configuration.showsCursor = options.showsCursor
        configuration.queueDepth = options.queueDepth
        configuration.capturesAudio = false
        return configuration
    }

    private static func display(for displayId: Int?, in content: SCShareableContent) throws -> SCDisplay {
        if let displayId {
            guard let id = CGDirectDisplayID(exactly: displayId),
                  let display = content.displays.first(where: { $0.displayID == id })
            else { throw ScreenCaptureError.displayNotFound }
            return display
        }
        let main = CGMainDisplayID()
        guard let display = content.displays.first(where: { $0.displayID == main }) ?? content.displays.first else {
            throw ScreenCaptureError.displayNotFound
        }
        return display
    }

    /// Apps whose windows may be captured: everything except blocklisted
    /// bundle ids and Freefall itself (its overlays and confirmation UI).
    private static func includedApplications(in content: SCShareableContent, masked: Set<BundleId>) -> [SCRunningApplication] {
        let ownPid = ProcessInfo.processInfo.processIdentifier
        let ownBundleId = Bundle.main.bundleIdentifier
        return content.applications.filter { app in
            app.processID != ownPid
                && (ownBundleId == nil || app.bundleIdentifier != ownBundleId)
                && !masked.contains(app.bundleIdentifier)
        }
    }

    /// On-screen frames of blocklisted apps' windows (global points).
    private static func blockedWindowFrames(in content: SCShareableContent, masked: Set<BundleId>) -> [ScreenRect] {
        guard !masked.isEmpty else { return [] }
        return content.windows.compactMap { window in
            guard window.isOnScreen,
                  let owner = window.owningApplication,
                  masked.contains(owner.bundleIdentifier)
            else { return nil }
            return ScreenRect(window.frame)
        }
    }
}

/// Receives sample buffers from ScreenCaptureKit on its own queue, copies the
/// pixels out (so capture surfaces are recycled immediately) and hands the
/// newest frame to the engine.
private final class StreamOutput: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "ai.freefall.capture.screen", qos: .userInitiated)
    private let geometry: CaptureGeometry
    private let clock: any FreefallClock
    private let mailbox: LatestValueMailbox<CapturedFrame>
    private let onStop: @Sendable () -> Void

    init(
        geometry: CaptureGeometry,
        clock: any FreefallClock,
        consumer: @escaping @Sendable (CapturedFrame) async -> Void,
        onStop: @escaping @Sendable () -> Void
    ) {
        self.geometry = geometry
        self.clock = clock
        self.mailbox = LatestValueMailbox(consumer: consumer)
        self.onStop = onStop
    }

    func close() {
        mailbox.close()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen,
              CMSampleBufferIsValid(sampleBuffer),
              Self.isComplete(sampleBuffer),
              let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer),
              let buffer = Self.copyPixels(imageBuffer)
        else { return }
        mailbox.post(CapturedFrame(buffer: buffer, geometry: geometry, capturedAt: clock.now()))
    }

    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        mailbox.close()
        onStop()
    }

    /// Only `.complete` frames carry new content; `.idle` means nothing changed.
    private static func isComplete(_ sampleBuffer: CMSampleBuffer) -> Bool {
        guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              let raw = attachments.first?[SCStreamFrameInfo.status] as? Int,
              let status = SCFrameStatus(rawValue: raw)
        else { return false }
        return status == .complete
    }

    private static func copyPixels(_ pixelBuffer: CVPixelBuffer) -> PixelBufferBGRA? {
        guard CVPixelBufferGetPixelFormatType(pixelBuffer) == kCVPixelFormatType_32BGRA,
              !CVPixelBufferIsPlanar(pixelBuffer),
              CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly) == kCVReturnSuccess
        else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return nil }
        return PixelBufferBGRA.copying(
            from: UnsafeRawPointer(base),
            width: CVPixelBufferGetWidth(pixelBuffer),
            height: CVPixelBufferGetHeight(pixelBuffer),
            sourceBytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer)
        )
    }
}

extension ScreenRect {
    /// Convert a Core Graphics rect (global display points, top-left origin).
    init(_ rect: CGRect) {
        self.init(x: Double(rect.origin.x), y: Double(rect.origin.y), w: Double(rect.size.width), h: Double(rect.size.height))
    }
}
#endif
