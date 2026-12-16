import Foundation
import FreefallCore

/// Who a conversation line belongs to.
public enum ConversationRole: String, Sendable, Hashable {
    /// The user (spoken transcript or typed text).
    case user
    /// The agent's spoken reply (captions).
    case agent
    /// Status notes from the client (actions, takeover, connection, warnings).
    case system
}

/// One line of the live conversation shown in the menu-bar window.
///
/// Kept in memory only and cleared when a new session starts; the durable,
/// user-reviewable log (FR-17) lives on the gateway (`SessionHistoryClient`).
public struct ConversationEntry: Sendable, Hashable, Identifiable {
    public var id: String
    public var role: ConversationRole
    public var text: String
    public var lang: Lang?
    /// Interim speech recognition result (`transcript.partial`).
    public var isPartial: Bool
    /// The user typed this line (FR-05).
    public var isTyped: Bool
    /// Agent speech that was cut off (barge-in or cancel).
    public var isInterrupted: Bool
    /// Action this line describes, if any.
    public var actionId: String?
    /// Final action status; `nil` while running or for non-action lines.
    public var actionStatus: ActionStatus?
    /// Untrusted on-screen text that triggered an injection alert. Display-only data.
    public var untrustedExcerpt: String?
    public var at: Timestamp

    public init(
        id: String,
        role: ConversationRole,
        text: String,
        lang: Lang? = nil,
        isPartial: Bool = false,
        isTyped: Bool = false,
        isInterrupted: Bool = false,
        actionId: String? = nil,
        actionStatus: ActionStatus? = nil,
        untrustedExcerpt: String? = nil,
        at: Timestamp
    ) {
        self.id = id
        self.role = role
        self.text = text
        self.lang = lang
        self.isPartial = isPartial
        self.isTyped = isTyped
        self.isInterrupted = isInterrupted
        self.actionId = actionId
        self.actionStatus = actionStatus
        self.untrustedExcerpt = untrustedExcerpt
        self.at = at
    }

    /// Whether this line is an action that has not finished yet.
    public var isRunningAction: Bool { actionId != nil && actionStatus == nil }
}

/// The live transcript, spoken replies and status notes of the current session.
public struct ConversationLog: Sendable, Hashable {
    /// Lines in arrival order (oldest first), at most `capacity`.
    public private(set) var entries: [ConversationEntry] = []
    /// The latest plan (`plan.update` is a full replacement).
    public private(set) var plan: PlanUpdatePayload?
    /// An injection alert waiting for the user's answer.
    public private(set) var pendingAlert: InjectionAlertPayload?
    /// Maximum number of lines kept.
    public let capacity: Int

    private var noteCounter = 0

    public init(capacity: Int = 300) {
        self.capacity = max(10, capacity)
    }

    /// Remove everything (new session).
    public mutating func reset() {
        entries.removeAll()
        plan = nil
        pendingAlert = nil
    }

    /// The most recent agent reply (shown as the spoken-reply caption).
    public var lastAgentReply: ConversationEntry? {
        entries.last { $0.role == .agent }
    }

    /// The most recent user line (live caption of what was heard).
    public var lastUserLine: ConversationEntry? {
        entries.last { $0.role == .user }
    }

    /// Record a typed instruction (FR-05).
    public mutating func addTyped(_ text: String, utteranceId: String, at: Timestamp) {
        upsert(ConversationEntry(id: "u:\(utteranceId)", role: .user, text: text, isTyped: true, at: at))
    }

    /// Add a client note.
    public mutating func addNote(_ text: String, at: Timestamp) {
        noteCounter += 1
        append(ConversationEntry(id: "n:\(noteCounter)", role: .system, text: text, at: at))
    }

    /// Add the AI disclosure as the first agent line of a new session.
    public mutating func addDisclosure(_ text: String, lang: Lang, at: Timestamp) {
        append(ConversationEntry(id: "disclosure:\(at)", role: .agent, text: text, lang: lang, at: at))
    }

    /// Mark the pending injection alert answered.
    public mutating func resolveAlert(alertId: String) {
        if pendingAlert?.alertId == alertId { pendingAlert = nil }
    }

    /// Apply a session event. Returns `true` when something visible changed.
    ///
    /// - Parameters:
    ///   - event: the controller event.
    ///   - lang: UI language for client notes.
    ///   - now: timestamp for client notes.
    @discardableResult
    public mutating func apply(_ event: SessionEvent, lang: Lang, now: Timestamp) -> Bool {
        switch event {
        case let .transcript(utteranceId, text, textLang, isFinal):
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return false }
            upsert(ConversationEntry(id: "u:\(utteranceId)", role: .user, text: trimmed, lang: textLang, isPartial: !isFinal, at: now))
        case .agentSaid(let say):
            upsert(ConversationEntry(id: "a:\(say.utteranceId)", role: .agent, text: say.text, lang: say.lang, at: now))
        case .agentSpeechCancelled(let utteranceId):
            guard let index = entries.firstIndex(where: { $0.id == "a:\(utteranceId)" }) else { return false }
            entries[index].isInterrupted = true
        case .planUpdated(let update):
            if let current = plan, current.planId == update.planId, current.revision > update.revision { return false }
            plan = update
        case .actionStarted(let request):
            upsert(ConversationEntry(id: "x:\(request.actionId)", role: .system, text: request.description, actionId: request.actionId, at: now))
        case .actionFinished(let result):
            guard let index = entries.firstIndex(where: { $0.id == "x:\(result.actionId)" }) else { return false }
            entries[index].actionStatus = result.status
        case .takeover:
            addNote(Strings.noteTakeover(lang), at: now)
        case .resumedByUser:
            addNote(Strings.noteResumed(lang), at: now)
        case .modeChanged(let mode):
            addNote((mode == .teach ? Strings.noteModeTeach : Strings.noteModeAct)(lang), at: now)
        case .guardVeto(let veto):
            let template = veto.handoff ? Strings.noteHandoff : Strings.noteVeto
            addNote(template.format(lang, ["reason": String(veto.reason.prefix(300))]), at: now)
        case .injectionAlert(let alert):
            pendingAlert = alert.awaitingUser ? alert : pendingAlert
            noteCounter += 1
            append(ConversationEntry(
                id: "i:\(alert.alertId)",
                role: .system,
                text: Strings.injectionTitle(lang),
                untrustedExcerpt: String(alert.excerpt.prefix(300)),
                at: now
            ))
        case .usageWarning(let usage):
            addNote(Strings.noteUsage.format(lang, [
                "percent": String(usage.threshold.rawValue),
                "used": Self.formatMinutes(usage.minutesUsed),
                "included": Self.formatMinutes(usage.minutesIncluded),
            ]), at: now)
        case .serverError(let error):
            guard !error.fatal else { return false }
            addNote(Strings.noteServerError.format(lang, ["code": error.code.rawValue]), at: now)
        case .connectionLost:
            addNote(Strings.noteConnectionLost(lang), at: now)
        case .reconnected:
            addNote(Strings.noteReconnected(lang), at: now)
        case .sessionRestarted:
            addNote(Strings.noteRestarted(lang), at: now)
        case .warning(let detail):
            addNote(Strings.noteWarning.format(lang, ["detail": detail]), at: now)
        case .recipeSaved(let saved):
            addNote(Strings.noteRecipeSaved.format(lang, ["name": saved.recipe.name]), at: now)
        case .ended(let info):
            addNote(Self.endText(info, lang: lang), at: now)
            pendingAlert = nil
        case .stateChanged, .ready, .agentState, .recipeList, .recipeDeleted:
            return false
        }
        return true
    }

    /// User-facing text for how a session ended.
    public static func endText(_ info: SessionEndInfo, lang: Lang) -> String {
        switch info {
        case .userStopped:
            return Strings.endedByUser(lang)
        case .server(let payload):
            return payload.reason == .userStop ? Strings.endedByUser(lang) : Strings.endedByServer.format(lang, ["reason": payload.reason.rawValue])
        case .fatal(let error):
            return Strings.endedFatal.format(lang, ["code": error.code.rawValue])
        case .connectionLost:
            return Strings.endedConnectionLost(lang)
        case .startFailed(let detail):
            return Strings.startFailed.format(lang, ["detail": detail])
        }
    }

    /// Localised action status label.
    public static func statusText(_ status: ActionStatus?, lang: Lang) -> String {
        switch status {
        case nil: return Strings.actionRunning(lang)
        case .ok?: return Strings.actionOk(lang)
        case .failed?: return Strings.actionFailed(lang)
        case .blocked?: return Strings.actionBlocked(lang)
        case .cancelled?: return Strings.actionCancelled(lang)
        case .timeout?: return Strings.actionTimeout(lang)
        }
    }

    static func formatMinutes(_ minutes: Double) -> String {
        minutes.rounded() == minutes ? String(Int(minutes)) : String(format: "%.1f", minutes)
    }

    private mutating func upsert(_ entry: ConversationEntry) {
        if let index = entries.lastIndex(where: { $0.id == entry.id }) {
            var updated = entry
            // Keep the original position's timestamp and flags set by later events.
            updated.at = entries[index].at
            updated.isInterrupted = entries[index].isInterrupted || entry.isInterrupted
            updated.actionStatus = entry.actionStatus ?? entries[index].actionStatus
            entries[index] = updated
        } else {
            append(entry)
        }
    }

    private mutating func append(_ entry: ConversationEntry) {
        entries.append(entry)
        if entries.count > capacity {
            entries.removeFirst(entries.count - capacity)
        }
    }
}
