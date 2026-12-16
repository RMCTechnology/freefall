#if os(macOS)
import AVFoundation
import FreefallCore
import Foundation

/// Speaks the AI disclosure at the start of each new session (EU AI Act
/// Art. 50(1); text from `Strings.spokenDisclosure`) with the system voice for
/// the session language. While it speaks, the shared audio host reports
/// playback so the VAD does not take the disclosure for the user.
@MainActor
public final class SystemDisclosureSpeaker: NSObject, DisclosureSpeaking, AVSpeechSynthesizerDelegate {
    private let synthesizer = AVSpeechSynthesizer()
    private let host: AudioEngineHost?

    public nonisolated init(host: AudioEngineHost?) {
        self.host = host
        super.init()
    }

    public func speak(_ text: String, lang: Lang) async {
        synthesizer.delegate = self
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: LanguageResolver.speechLanguageCode(lang))
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate
        host?.setPlaybackActive(true)
        synthesizer.speak(utterance)
    }

    public func stopSpeaking() async {
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        host?.setPlaybackActive(false)
    }

    public nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.host?.setPlaybackActive(false) }
    }

    public nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.host?.setPlaybackActive(false) }
    }
}
#endif
