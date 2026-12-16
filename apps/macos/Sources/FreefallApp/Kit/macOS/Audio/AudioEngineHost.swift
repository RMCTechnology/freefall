#if os(macOS)
import AVFoundation
import Foundation

/// Errors from the audio layer.
public enum AudioCaptureError: Error, Sendable, Hashable {
    /// Microphone permission not granted.
    case permissionDenied
    /// No usable input device / format.
    case noInputDevice
    /// The audio engine failed to start (OSStatus-style code, content-free).
    case engineFailed(Int)
}

/// One `AVAudioEngine` shared by microphone capture and speech playback.
///
/// Sharing the engine lets voice-processing I/O (`setVoiceProcessingEnabled`)
/// cancel the agent's own voice from the microphone signal (echo
/// cancellation), so barge-in reacts to the user, not to the speakers.
/// All engine mutations run on one serial queue.
public final class AudioEngineHost: @unchecked Sendable {
    /// Agent speech format (`AUDIO_OUT`: 24 kHz mono), as float for the player node.
    public let playbackFormat: AVAudioFormat
    /// The player node for agent speech.
    public let player = AVAudioPlayerNode()

    private let engine = AVAudioEngine()
    private let queue = DispatchQueue(label: "freefall.audio.engine")
    private let stateLock = NSLock()
    private var playerAttached = false
    private var voiceProcessing = false
    private var capturing = false
    private var playbackActive = false
    private var configurationObserver: NSObjectProtocol?
    private var tapFactory: ((AVAudioFormat) -> AVAudioNodeTapBlock)?

    /// Called (on an arbitrary thread) when the audio route changed and the
    /// engine was restarted with a possibly different input format.
    public var onRouteChange: (@Sendable () -> Void)?

    public init() {
        // Standard (float, non-interleaved) mono format; cannot fail for these values.
        playbackFormat = AVAudioFormat(standardFormatWithSampleRate: Double(PCM16.outputSampleRate), channels: 1)!
        configurationObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: engine,
            queue: nil
        ) { [weak self] _ in
            self?.handleConfigurationChange()
        }
    }

    deinit {
        if let configurationObserver { NotificationCenter.default.removeObserver(configurationObserver) }
    }

    /// Agent speech is scheduled or playing (lowers VAD sensitivity).
    public var isPlaybackActive: Bool {
        stateLock.withLock { playbackActive }
    }

    /// Set by the player when speech starts/stops.
    public func setPlaybackActive(_ active: Bool) {
        stateLock.withLock { playbackActive = active }
    }

    /// Start microphone capture with echo cancellation. `makeTap` builds the
    /// tap block for the input node's format (called again after route changes).
    ///
    /// - Returns: the input format.
    @discardableResult
    public func startCapture(makeTap: @escaping (AVAudioFormat) -> AVAudioNodeTapBlock) throws -> AVAudioFormat {
        try queue.sync {
            tapFactory = makeTap
            if engine.isRunning { engine.stop() }
            if !voiceProcessing {
                do {
                    try engine.inputNode.setVoiceProcessingEnabled(true)
                    voiceProcessing = true
                } catch {
                    // Continue without echo cancellation; VAD then relies on its playback bias.
                    voiceProcessing = false
                }
            }
            attachPlayerIfNeeded()
            let format = try installTap()
            capturing = true
            try startEngine()
            return format
        }
    }

    /// Stop microphone capture and release the input (the system microphone
    /// indicator turns off). Playback stops too; sessions end both together.
    public func stopCapture() {
        queue.sync {
            guard capturing else { return }
            capturing = false
            tapFactory = nil
            engine.inputNode.removeTap(onBus: 0)
            player.stop()
            engine.stop()
            if voiceProcessing {
                try? engine.inputNode.setVoiceProcessingEnabled(false)
                voiceProcessing = false
            }
        }
        setPlaybackActive(false)
    }

    /// Make sure the engine runs so the player can play.
    public func ensurePlaybackRunning() {
        queue.sync {
            attachPlayerIfNeeded()
            if !engine.isRunning { try? startEngine() }
        }
    }

    // MARK: - Private (on `queue`)

    private func attachPlayerIfNeeded() {
        guard !playerAttached else { return }
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: playbackFormat)
        playerAttached = true
    }

    private func installTap() throws -> AVAudioFormat {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, let tapFactory else {
            throw AudioCaptureError.noInputDevice
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format, block: tapFactory(format))
        return format
    }

    private func startEngine() throws {
        engine.prepare()
        do {
            try engine.start()
        } catch {
            throw AudioCaptureError.engineFailed((error as NSError).code)
        }
    }

    private func handleConfigurationChange() {
        queue.async { [weak self] in
            guard let self else { return }
            // The engine stopped itself; reconnect with the new device format.
            if self.playerAttached {
                self.engine.connect(self.player, to: self.engine.mainMixerNode, format: self.playbackFormat)
            }
            if self.capturing {
                _ = try? self.installTap()
            }
            if self.capturing || self.isPlaybackActive {
                try? self.startEngine()
            }
            self.onRouteChange?()
        }
    }
}
#endif
