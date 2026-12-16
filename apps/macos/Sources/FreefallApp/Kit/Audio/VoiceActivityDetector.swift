import Foundation

/// Tunables of `VoiceActivityDetector`.
public struct VADConfiguration: Sendable, Hashable {
    /// Frame length the detector is fed with.
    public var frameMs: Int
    /// A frame is speech-like when it is this far above the noise floor.
    public var startMarginDb: Double
    /// While speaking, a frame continues the utterance at this margin.
    public var continueMarginDb: Double
    /// Frames quieter than this are never speech.
    public var absoluteFloorDb: Double
    /// Speech-like audio must last this long before `started` (rejects clicks).
    public var minSpeechMs: Int
    /// Quiet time after speech before `ended` (ARCHITECTURE: ~150 ms hangover).
    public var hangoverMs: Int
    /// Extra margin while agent speech plays, so residual echo is not taken
    /// for the user (echo cancellation removes most of it).
    public var playbackBiasDb: Double
    /// Noise floor before adaptation.
    public var initialNoiseDb: Double
    /// Noise floor adaptation per frame when the level is above / below it.
    public var noiseRiseRate: Double
    public var noiseFallRate: Double
    /// Bounds of the noise floor estimate.
    public var minNoiseDb: Double
    public var maxNoiseDb: Double

    public init(
        frameMs: Int = 20,
        startMarginDb: Double = 10,
        continueMarginDb: Double = 6,
        absoluteFloorDb: Double = -52,
        minSpeechMs: Int = 60,
        hangoverMs: Int = 150,
        playbackBiasDb: Double = 8,
        initialNoiseDb: Double = -65,
        noiseRiseRate: Double = 0.02,
        noiseFallRate: Double = 0.3,
        minNoiseDb: Double = -90,
        maxNoiseDb: Double = -25
    ) {
        self.frameMs = max(1, frameMs)
        self.startMarginDb = startMarginDb
        self.continueMarginDb = continueMarginDb
        self.absoluteFloorDb = absoluteFloorDb
        self.minSpeechMs = max(0, minSpeechMs)
        self.hangoverMs = max(0, hangoverMs)
        self.playbackBiasDb = playbackBiasDb
        self.initialNoiseDb = initialNoiseDb
        self.noiseRiseRate = noiseRiseRate
        self.noiseFallRate = noiseFallRate
        self.minNoiseDb = minNoiseDb
        self.maxNoiseDb = maxNoiseDb
    }

    var minSpeechFrames: Int { max(1, Int((Double(minSpeechMs) / Double(frameMs)).rounded(.up))) }
    var hangoverFrames: Int { max(1, Int((Double(hangoverMs) / Double(frameMs)).rounded(.up))) }
}

/// Transition reported by the detector.
public enum VADTransition: Sendable, Hashable {
    case started
    case ended
}

/// Energy-based voice-activity detector with an adaptive noise floor.
///
/// Fed one level (dBFS) per fixed-length frame. Speech starts after
/// `minSpeechMs` of frames above `noise + startMargin` and ends after
/// `hangoverMs` below `noise + continueMargin`. The noise floor follows quiet
/// frames quickly downwards and slowly upwards, and is frozen during speech.
public struct VoiceActivityDetector: Sendable {
    public let configuration: VADConfiguration
    /// Currently inside an utterance.
    public private(set) var isSpeaking = false
    /// Current noise-floor estimate (dBFS).
    public private(set) var noiseFloorDb: Double

    private var speechRun = 0
    private var silenceRun = 0
    private var playbackActive = false

    public init(configuration: VADConfiguration = VADConfiguration()) {
        self.configuration = configuration
        self.noiseFloorDb = configuration.initialNoiseDb
    }

    /// Agent speech is (not) playing; raises the thresholds while it plays.
    public mutating func setPlaybackActive(_ active: Bool) {
        playbackActive = active
    }

    /// Forget the current utterance and counters (the noise floor is kept).
    public mutating func reset() {
        isSpeaking = false
        speechRun = 0
        silenceRun = 0
    }

    /// Process one frame's level. Returns a transition when speech starts or ends.
    public mutating func process(levelDb: Double) -> VADTransition? {
        let c = configuration
        let bias = playbackActive ? c.playbackBiasDb : 0
        if isSpeaking {
            let threshold = max(noiseFloorDb + c.continueMarginDb + bias, c.absoluteFloorDb - 3)
            if levelDb >= threshold {
                silenceRun = 0
            } else {
                silenceRun += 1
                if silenceRun >= c.hangoverFrames {
                    reset()
                    return .ended
                }
            }
            return nil
        }
        let threshold = max(noiseFloorDb + c.startMarginDb + bias, c.absoluteFloorDb)
        if levelDb >= threshold {
            speechRun += 1
            if speechRun >= c.minSpeechFrames {
                isSpeaking = true
                speechRun = 0
                silenceRun = 0
                return .started
            }
        } else {
            speechRun = 0
            adaptNoise(levelDb)
        }
        return nil
    }

    private mutating func adaptNoise(_ levelDb: Double) {
        let c = configuration
        let rate = levelDb < noiseFloorDb ? c.noiseFallRate : c.noiseRiseRate
        noiseFloorDb += (levelDb - noiseFloorDb) * rate
        noiseFloorDb = max(c.minNoiseDb, min(c.maxNoiseDb, noiseFloorDb))
    }
}
