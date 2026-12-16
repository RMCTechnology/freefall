#if os(macOS)
import AVFoundation
import FreefallCore
import Foundation

/// `AudioCapture` on `AVAudioEngine` (FR-02): microphone buffers are converted
/// to 16 kHz mono PCM16 with `AVAudioConverter` (downmix + resample), framed
/// into 20 ms `AUDIO_IN` frames and run through the local VAD
/// (`MicrophonePipeline`). Audio stays in memory; nothing is written to disk.
public final class MicrophoneCapture: AudioCapture, @unchecked Sendable {
    private let host: AudioEngineHost
    private let clock: any FreefallClock
    private let configuration: MicrophonePipeline.Configuration
    private let targetFormat: AVAudioFormat

    private let lock = NSLock()
    private var pipeline: MicrophonePipeline
    private var continuation: AsyncStream<AudioCaptureEvent>.Continuation?
    private var consumer: Task<Void, Never>?
    private var running = false
    private var muted: Bool

    /// Optional level meter callback (dBFS of the latest frame), on an audio thread.
    public var onLevel: (@Sendable (Double) -> Void)?

    /// - Parameters:
    ///   - host: shared engine (echo cancellation with playback).
    ///   - clock: wall clock for frame timestamps.
    ///   - configuration: framing and VAD tunables.
    ///   - startMuted: begin muted.
    public init(host: AudioEngineHost, clock: any FreefallClock = SystemClock(), configuration: MicrophonePipeline.Configuration = .init(), startMuted: Bool = false) {
        self.host = host
        self.clock = clock
        self.configuration = configuration
        self.pipeline = MicrophonePipeline(configuration: configuration)
        self.muted = startMuted
        // Interleaved mono Int16 at 16 kHz; valid constant format.
        self.targetFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(configuration.sampleRate), channels: 1, interleaved: true)!
    }

    public func start(sink: any AudioCaptureSink) async throws {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            throw AudioCaptureError.permissionDenied
        }
        let stream: AsyncStream<AudioCaptureEvent> = lock.withLock {
            var newContinuation: AsyncStream<AudioCaptureEvent>.Continuation!
            let stream = AsyncStream<AudioCaptureEvent>(bufferingPolicy: .bufferingNewest(500)) { newContinuation = $0 }
            continuation = newContinuation
            pipeline = MicrophonePipeline(configuration: configuration)
            if muted { _ = pipeline.setMuted(true, at: clock.now()) }
            running = true
            return stream
        }
        consumer = Task {
            for await event in stream {
                await sink.handleAudioCapture(event)
            }
        }
        do {
            try host.startCapture { [weak self] format in
                self?.makeTap(for: format) ?? { _, _ in }
            }
        } catch {
            await stop()
            throw error
        }
    }

    public func stop() async {
        let finishing: (AsyncStream<AudioCaptureEvent>.Continuation?, [AudioCaptureEvent]) = lock.withLock {
            guard running else { return (nil, []) }
            running = false
            let events = pipeline.flush(at: clock.now())
            let current = continuation
            continuation = nil
            return (current, events)
        }
        host.stopCapture()
        guard let continuation = finishing.0 else { return }
        for event in finishing.1 { continuation.yield(event) }
        continuation.finish()
        await consumer?.value
        consumer = nil
    }

    public func setMuted(_ muted: Bool) async {
        lock.withLock {
            self.muted = muted
            guard running else { return }
            let events = pipeline.setMuted(muted, at: clock.now())
            for event in events { continuation?.yield(event) }
        }
    }

    // MARK: - Tap

    private func makeTap(for inputFormat: AVAudioFormat) -> AVAudioNodeTapBlock {
        guard let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
            return { _, _ in }
        }
        converter.downmix = true
        converter.sampleRateConverterQuality = AVAudioQuality.high.rawValue
        let target = targetFormat
        return { [weak self] buffer, _ in
            guard let self else { return }
            let samples = Self.convert(buffer, with: converter, to: target)
            guard !samples.isEmpty else { return }
            let durationMs = Double(buffer.frameLength) / inputFormat.sampleRate * 1000
            let startedAt = self.clock.now() - Timestamp(durationMs.rounded())
            self.ingest(samples, at: startedAt)
        }
    }

    private func ingest(_ samples: [Int16], at timestamp: Timestamp) {
        let playback = host.isPlaybackActive
        let level: Double = lock.withLock {
            guard running else { return -96 }
            pipeline.setPlaybackActive(playback)
            let events = pipeline.ingest(samples, at: timestamp)
            for event in events { continuation?.yield(event) }
            return pipeline.lastLevelDb
        }
        onLevel?(level)
    }

    /// Convert one input buffer to 16 kHz mono Int16. The converter keeps its
    /// resampler state between calls, so consecutive buffers join seamlessly.
    private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to target: AVAudioFormat) -> [Int16] {
        let ratio = target.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 32
        guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return [] }
        var supplied = false
        var conversionError: NSError?
        let status = converter.convert(to: output, error: &conversionError) { _, inputStatus in
            if supplied {
                inputStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, conversionError == nil, let channels = output.int16ChannelData else { return [] }
        return Array(UnsafeBufferPointer(start: channels[0], count: Int(output.frameLength)))
    }
}
#endif
