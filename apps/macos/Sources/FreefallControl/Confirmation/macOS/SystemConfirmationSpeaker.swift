#if os(macOS)
import AVFoundation
import FreefallCore

/// Local spoken-prompt hook using the system speech synthesizer.
///
/// Use only when the gateway's spoken prompt (`agent.say`) is unavailable, so
/// the prompt is not spoken twice. Speech is synthesized in memory and never
/// written to disk. `speak` returns once speech has started.
@MainActor
public final class SystemConfirmationSpeaker: ConfirmationSpeaker {
    private lazy var synthesizer = AVSpeechSynthesizer()
    private var currentUtteranceId: String?

    public nonisolated init() {}

    public func speak(_ text: String, language: Lang, utteranceId: String) async {
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: language == .tr ? "tr-TR" : "en-US")
        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        }
        currentUtteranceId = utteranceId
        synthesizer.speak(utterance)
    }

    public func stopSpeaking(utteranceId: String) async {
        guard currentUtteranceId == utteranceId else { return }
        currentUtteranceId = nil
        synthesizer.stopSpeaking(at: .immediate)
    }
}
#endif
