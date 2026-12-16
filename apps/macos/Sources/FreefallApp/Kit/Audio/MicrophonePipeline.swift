import Foundation
import FreefallCore

/// Turns 16 kHz mono PCM16 samples into `AUDIO_IN` frames and VAD events
/// (FR-02). Platform-independent: the macOS capture resamples microphone
/// buffers to 16 kHz and feeds them here.
///
/// Framing: audio is streamed continuously while the session is live (the
/// gateway's speech recogniser needs the onset that precedes VAD), in 20 ms
/// frames (640 bytes). Every utterance gets a fresh `streamId`: on speech
/// start the stream id advances and `speechStarted` is emitted before the first
/// frame of the utterance; the last frame of an utterance carries `END`, is
/// followed by `speechEnded`, and later (silence) frames use the next id.
public struct MicrophonePipeline: Sendable {
    /// Tunables.
    public struct Configuration: Sendable, Hashable {
        /// Input sample rate (must be 16 kHz for `AUDIO_IN`).
        public var sampleRate: Int
        /// Frame length (`AUDIO_IN_FRAME_MS`).
        public var frameMs: Int
        /// Stream audio between utterances too (recommended); `false` sends only speech.
        public var streamsSilence: Bool
        public var vad: VADConfiguration

        public init(sampleRate: Int = PCM16.inputSampleRate, frameMs: Int = BinaryFraming.audioInFrameMs, streamsSilence: Bool = true, vad: VADConfiguration = VADConfiguration()) {
            self.sampleRate = sampleRate
            self.frameMs = frameMs
            self.streamsSilence = streamsSilence
            self.vad = vad
        }

        /// Samples per frame.
        public var samplesPerFrame: Int { max(1, sampleRate * frameMs / 1000) }
    }

    public let configuration: Configuration
    /// Current stream id (utterance id on the wire).
    public private(set) var streamId: UInt32 = 1
    /// Level of the most recent frame (dBFS), for a microphone meter.
    public private(set) var lastLevelDb: Double = -96
    /// Muted pipelines emit nothing.
    public private(set) var isMuted = false

    private var vad: VoiceActivityDetector
    private var pending: [Int16] = []
    private var pendingStart: Double = 0
    private var seq: UInt32 = 0

    public init(configuration: Configuration = Configuration()) {
        self.configuration = configuration
        var vadConfiguration = configuration.vad
        vadConfiguration.frameMs = configuration.frameMs
        vad = VoiceActivityDetector(configuration: vadConfiguration)
    }

    /// Inside an utterance.
    public var isSpeaking: Bool { vad.isSpeaking }

    /// Agent speech is (not) playing; makes the VAD less sensitive meanwhile.
    public mutating func setPlaybackActive(_ active: Bool) {
        vad.setPlaybackActive(active)
    }

    /// Mute or unmute. Muting ends an utterance in progress (`speechEnded`
    /// with an empty END frame) and drops buffered samples.
    public mutating func setMuted(_ muted: Bool, at timestamp: Timestamp) -> [AudioCaptureEvent] {
        guard muted != isMuted else { return [] }
        var events: [AudioCaptureEvent] = []
        if muted { events = endUtterance(at: timestamp) }
        isMuted = muted
        pending.removeAll(keepingCapacity: true)
        return events
    }

    /// Ingest samples whose first sample was captured at `timestamp` (epoch ms).
    public mutating func ingest(_ samples: [Int16], at timestamp: Timestamp) -> [AudioCaptureEvent] {
        guard !isMuted, !samples.isEmpty else { return [] }
        if pending.isEmpty { pendingStart = Double(timestamp) }
        pending.append(contentsOf: samples)
        let frameSize = configuration.samplesPerFrame
        var events: [AudioCaptureEvent] = []
        var offset = 0
        while pending.count - offset >= frameSize {
            let frame = pending[offset..<(offset + frameSize)]
            offset += frameSize
            events.append(contentsOf: process(frame, at: Timestamp(pendingStart.rounded())))
            pendingStart += Double(configuration.frameMs)
        }
        if offset > 0 { pending.removeFirst(offset) }
        return events
    }

    /// Capture is stopping: end an utterance in progress and drop buffered samples.
    public mutating func flush(at timestamp: Timestamp) -> [AudioCaptureEvent] {
        let events = endUtterance(at: timestamp)
        pending.removeAll(keepingCapacity: true)
        return events
    }

    // MARK: - Private

    private mutating func process(_ samples: ArraySlice<Int16>, at timestamp: Timestamp) -> [AudioCaptureEvent] {
        let level = PCM16.rmsDBFS(samples)
        lastLevelDb = level
        var events: [AudioCaptureEvent] = []
        let transition = vad.process(levelDb: level)
        if transition == .started {
            advanceStream()
            events.append(.speechStarted(streamId: streamId, at: timestamp))
        }
        let speaking = vad.isSpeaking || transition == .ended
        guard speaking || configuration.streamsSilence else { return events }
        let isEnd = transition == .ended
        events.append(.frame(makeFrame(PCM16.encode(samples), end: isEnd, at: timestamp)))
        if isEnd {
            events.append(.speechEnded(streamId: streamId, at: timestamp))
            advanceStream()
        }
        return events
    }

    private mutating func endUtterance(at timestamp: Timestamp) -> [AudioCaptureEvent] {
        guard vad.isSpeaking else { return [] }
        vad.reset()
        let events: [AudioCaptureEvent] = [
            .frame(makeFrame(Data(), end: true, at: timestamp)),
            .speechEnded(streamId: streamId, at: timestamp),
        ]
        advanceStream()
        return events
    }

    private mutating func makeFrame(_ payload: Data, end: Bool, at timestamp: Timestamp) -> MediaFrame {
        let frame = MediaFrame(kind: .audioIn, flags: end ? .end : [], streamId: streamId, seq: seq, timestamp: timestamp, payload: payload)
        seq &+= 1
        return frame
    }

    private mutating func advanceStream() {
        streamId = streamId == UInt32.max ? 1 : streamId + 1
        seq = 0
    }
}
