#if os(macOS)
import AVFoundation
import FreefallCore
import Foundation

/// `AudioPlayer` for agent speech (`AUDIO_OUT`, 24 kHz PCM16 mono) on an
/// `AVAudioPlayerNode` in the shared engine. Stopping a stream (barge-in,
/// FR-03) calls `AVAudioPlayerNode.stop()`, which discards every scheduled
/// buffer immediately. Decisions come from `PlaybackScheduler`; node calls run
/// in order on one serial queue and never under the lock (the node calls
/// completion handlers synchronously from `stop()`).
public final class SpeechPlayer: AudioPlayer, @unchecked Sendable {
    private let host: AudioEngineHost
    private let lock = NSLock()
    private var scheduler = PlaybackScheduler()
    private let queue = DispatchQueue(label: "freefall.audio.player", qos: .userInteractive)

    public init(host: AudioEngineHost) {
        self.host = host
    }

    public func enqueue(_ frame: MediaFrame) async {
        submit { $0.enqueue(frame) }
    }

    public func stop(streamId: UInt32) async {
        submit { $0.stop(streamId: streamId) }
    }

    public func stopAll() async {
        submit { $0.stopAll() }
    }

    // MARK: - Private

    private func submit(_ decide: (inout PlaybackScheduler) -> [PlaybackScheduler.Command]) {
        lock.withLock {
            let commands = decide(&scheduler)
            let active = scheduler.isPlaying
            host.setPlaybackActive(active)
            guard !commands.isEmpty else { return }
            // Dispatching under the lock keeps command batches in decision order.
            queue.async { [weak self] in self?.execute(commands) }
        }
    }

    private func execute(_ commands: [PlaybackScheduler.Command]) {
        let player = host.player
        for command in commands {
            switch command {
            case let .schedule(token, _, payload):
                guard let buffer = makeBuffer(payload) else {
                    submit { $0.bufferFinished(token: token) }
                    continue
                }
                player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
                    self?.submit { $0.bufferFinished(token: token) }
                }
            case .play:
                host.ensurePlaybackRunning()
                if !player.isPlaying { player.play() }
            case .stopPlayer:
                player.stop()
            }
        }
    }

    private func makeBuffer(_ payload: Data) -> AVAudioPCMBuffer? {
        let samples = PCM16.floats(fromLittleEndian: payload)
        guard !samples.isEmpty,
              let buffer = AVAudioPCMBuffer(pcmFormat: host.playbackFormat, frameCapacity: AVAudioFrameCount(samples.count)),
              let channel = buffer.floatChannelData?[0]
        else { return nil }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { source in
            guard let base = source.baseAddress else { return }
            channel.update(from: base, count: samples.count)
        }
        return buffer
    }
}
#endif
