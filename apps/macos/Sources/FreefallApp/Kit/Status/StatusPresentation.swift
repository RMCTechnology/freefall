import Foundation
import FreefallCore

/// Semantic colour role of a status indicator; the macOS layer maps it to colours.
/// Every indicator also carries text, so state is never conveyed by colour only.
public enum StatusTone: String, Sendable, Hashable {
    /// No session.
    case off
    /// Connecting / reconnecting.
    case pending
    /// Live, waiting for the user.
    case listening
    /// Planning or acting.
    case working
    /// Waiting for the user's decision (confirmation).
    case attention
    /// The user took over.
    case paused
    /// Teaching mode.
    case teaching
}

/// What the visible screen-edge border shows (transparency: the user always
/// sees when the agent watches or acts).
public enum BorderStyle: String, Sendable, Hashable {
    /// No border (no session).
    case hidden
    /// The agent is watching (live session, listening or thinking).
    case watching
    /// The agent is operating the computer.
    case acting
    /// A confirmation pause is running.
    case awaitingConfirmation
    /// The user took over; the agent does nothing.
    case paused
    /// Teaching overlays only, no acting.
    case teaching

    /// Border for the activity reported through `OverlayPresenter.setActivity`.
    public init(activity: AgentActivity) {
        switch activity {
        case .inactive: self = .hidden
        case .listening, .planning: self = .watching
        case .acting: self = .acting
        case .awaitingConfirmation: self = .awaitingConfirmation
        case .pausedByUser: self = .paused
        case .teaching: self = .teaching
        }
    }

    /// The border pulses gently while the agent acts (disabled with Reduce Motion).
    public var pulses: Bool { self == .acting }

    /// Stroke width in points.
    public var lineWidth: Double {
        switch self {
        case .hidden: return 0
        case .watching, .paused, .teaching: return 3
        case .acting, .awaitingConfirmation: return 5
        }
    }

    /// Paused borders are dashed so the difference is visible without colour.
    public var isDashed: Bool { self == .paused }
}

/// Everything the status pill and menu-bar icon need, derived from the session state.
public struct StatusPresentation: Sendable, Hashable {
    /// Visible label, e.g. "Freefall AI - Listening" (compliance wording).
    public var label: String
    /// SF Symbol name for the menu-bar icon and pill.
    public var symbolName: String
    public var tone: StatusTone
    /// The floating status pill is shown (always during a session).
    public var showsPill: Bool
    /// VoiceOver label (label plus microphone state).
    public var accessibilityLabel: String

    /// Compute the presentation.
    ///
    /// - Parameters:
    ///   - state: controller state.
    ///   - mode: session mode (teach shows "Teaching" while listening).
    ///   - muted: microphone muted.
    ///   - lang: UI language.
    public static func make(state: SessionState, mode: SessionMode, muted: Bool, lang: Lang) -> StatusPresentation {
        let label: LocalizedText
        let symbol: String
        let tone: StatusTone
        switch state {
        case .idle, .ended:
            label = Strings.pillOff
            symbol = "waveform.circle"
            tone = .off
        case .connecting:
            label = Strings.pillConnecting
            symbol = "antenna.radiowaves.left.and.right"
            tone = .pending
        case .reconnecting:
            label = Strings.pillReconnecting
            symbol = "antenna.radiowaves.left.and.right.slash"
            tone = .pending
        case .listening:
            if mode == .teach {
                label = Strings.pillTeaching
                symbol = "graduationcap.fill"
                tone = .teaching
            } else {
                label = Strings.pillListening
                symbol = muted ? "mic.slash.fill" : "waveform"
                tone = .listening
            }
        case .planning, .acting:
            label = Strings.pillWorking
            symbol = "cursorarrow.motionlines"
            tone = .working
        case .awaitingConfirmation:
            label = Strings.pillWaiting
            symbol = "hand.raised.fill"
            tone = .attention
        case .pausedByUser:
            label = Strings.pillPaused
            symbol = "pause.circle.fill"
            tone = .paused
        }
        let live = state != .idle && state != .ended
        let text = label(lang)
        let accessibility = live && muted ? "\(text), \(Strings.pillMutedSuffix(lang))" : text
        return StatusPresentation(label: text, symbolName: symbol, tone: tone, showsPill: live, accessibilityLabel: accessibility)
    }
}
