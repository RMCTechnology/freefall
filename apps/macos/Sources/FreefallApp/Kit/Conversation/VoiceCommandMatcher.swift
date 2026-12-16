import Foundation
import FreefallCore

/// A command the client handles itself when the user says it (NFR-11: the app
/// is fully operable by voice; FR-01: voice is a stop entry point).
public enum VoiceCommand: String, Sendable, Hashable {
    /// End the session.
    case stopSession
    /// Hand control back after a takeover.
    case resume
    /// Mute the microphone (the user can unmute by voice only via typing or the menu).
    case muteMicrophone
}

/// Matches final transcripts against a small set of explicit client commands.
///
/// Only whole utterances match (after normalisation), so instructions such as
/// "stop the music in Spotify" are never mistaken for a command, and a bare
/// "stop"/"dur" is left to the server, where it cancels the current task
/// (barge-in) without ending the session.
public enum VoiceCommandMatcher {
    /// Phrases per command (English and Turkish), normalised with `normalize`.
    static let phrases: [VoiceCommand: Set<String>] = {
        let raw: [VoiceCommand: [String]] = [
            .stopSession: [
                "stop session", "stop the session", "end session", "end the session", "freefall stop", "stop freefall",
                "oturumu durdur", "oturumu bitir", "oturumu kapat", "freefall dur", "freefall durdur",
            ],
            .resume: [
                "continue", "resume", "go on", "you can continue", "take over again",
                "devam et", "devam", "devam edebilirsin", "kontrolü al", "kontrol sende",
            ],
            .muteMicrophone: [
                "mute microphone", "mute the microphone", "stop listening",
                "mikrofonu kapat", "dinlemeyi bırak",
            ],
        ]
        return raw.mapValues { Set($0.map(normalize)) }
    }()

    /// The command matching `transcript`, if any.
    ///
    /// - Parameters:
    ///   - transcript: final recognised text.
    ///   - state: current session state; `resume` only matches while paused by the user.
    public static func match(_ transcript: String, state: SessionState) -> VoiceCommand? {
        let normalized = normalize(transcript)
        guard !normalized.isEmpty, normalized.count <= 40 else { return nil }
        for (command, list) in phrases where list.contains(normalized) {
            if command == .resume, state != .pausedByUser { return nil }
            return command
        }
        return nil
    }

    /// Lower-case, fold the Turkish dotted/dotless i to `i` (recognisers mix
    /// them), turn punctuation into spaces, drop polite fillers at either end
    /// and collapse whitespace.
    public static func normalize(_ text: String) -> String {
        var folded = ""
        for character in text {
            switch character {
            case "I", "İ", "ı": folded.append("i")
            default: folded.append(contentsOf: String(character).lowercased())
            }
        }
        let cleaned = String(String.UnicodeScalarView(folded.unicodeScalars.map { scalar in
            CharacterSet.punctuationCharacters.contains(scalar) || CharacterSet.symbols.contains(scalar) ? " " : scalar
        }))
        var words = cleaned.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        let fillers: Set<String> = ["please", "lütfen", "hey", "ok", "okay", "tamam"]
        while let first = words.first, fillers.contains(first) { words.removeFirst() }
        while let last = words.last, fillers.contains(last) { words.removeLast() }
        return words.joined(separator: " ")
    }
}
