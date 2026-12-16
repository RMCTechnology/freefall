#if os(macOS)
import AppKit
import FreefallControl
import FreefallCore
import SwiftUI

/// The menu-bar icon: the status symbol, labelled for VoiceOver.
struct MenuBarLabel: View {
    let model: AppModel

    var body: some View {
        let status = model.status
        Image(systemName: status.symbolName)
            .accessibilityLabel(status.accessibilityLabel)
    }
}

/// The menu-bar window: status, controls, live conversation and the text
/// field (FR-05), all reachable by keyboard and labelled for VoiceOver (NFR-11).
struct MenuBarContentView: View {
    @Bindable var model: AppModel
    let router: WindowRouter
    @FocusState private var inputFocused: Bool

    var body: some View {
        let lang = model.lang
        VStack(alignment: .leading, spacing: 10) {
            header(lang)
            if let banner = model.banner {
                BannerView(text: banner, dismissLabel: Strings.dismiss(lang)) { model.dismissBanner() }
            }
            if let alert = model.conversation.pendingAlert {
                InjectionAlertView(alert: alert, lang: lang) { proceed in
                    Task { await model.respondToInjection(proceed: proceed) }
                }
            }
            if let plan = model.conversation.plan, !plan.steps.isEmpty {
                PlanView(plan: plan, lang: lang)
            }
            ConversationView(log: model.conversation, lang: lang)
                .frame(minHeight: 180, maxHeight: 320)
            inputRow(lang)
            controls(lang)
            Divider()
            footer(lang)
        }
        .padding(14)
        .frame(width: 400)
        .onAppear { inputFocused = model.isLive }
    }

    // MARK: - Sections

    private func header(_ lang: Lang) -> some View {
        let status = model.status
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: status.symbolName)
                .foregroundStyle(Palette.color(for: status.tone))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(status.label)
                    .font(.headline)
                Text(model.isSessionActive ? model.stopHint : Strings.conversationEmpty(lang))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func inputRow(_ lang: Lang) -> some View {
        HStack(spacing: 8) {
            TextField(Strings.typePlaceholder(lang), text: $model.draft, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(1...4)
                .focused($inputFocused)
                .disabled(!model.isLive)
                .onSubmit { Task { await model.submitDraft() } }
                .accessibilityLabel(Strings.typePlaceholder(lang))
            Button(Strings.send(lang)) {
                Task { await model.submitDraft() }
            }
            .disabled(!model.canSendText)
            .keyboardShortcut(.return, modifiers: [.command])
        }
    }

    private func controls(_ lang: Lang) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Button {
                    Task { await model.toggleSession(from: .menuBar) }
                } label: {
                    Label(model.toggleTitle, systemImage: model.isSessionActive ? "stop.fill" : "play.fill")
                }
                .buttonStyle(.borderedProminent)
                .tint(model.isSessionActive ? .red : .accentColor)
                .keyboardShortcut(".", modifiers: [.command])
                .accessibilityHint(model.isSessionActive ? model.stopHint : "")

                Button {
                    Task { await model.toggleMute() }
                } label: {
                    Label(model.muted ? Strings.unmute(lang) : Strings.mute(lang), systemImage: model.muted ? "mic.slash.fill" : "mic.fill")
                }
                .keyboardShortcut("m", modifiers: [.command, .shift])

                if model.isPausedByUser {
                    Button(Strings.resume(lang)) {
                        Task { await model.resume() }
                    }
                    .keyboardShortcut("r", modifiers: [.command, .shift])
                    .accessibilityHint(Strings.resumeHint(lang))
                }
            }
            Toggle(Strings.teachMode(lang), isOn: Binding(
                get: { model.mode == .teach },
                set: { teaching in Task { await model.setTeachingMode(teaching) } }
            ))
            .toggleStyle(.switch)
            .controlSize(.small)
        }
    }

    private func footer(_ lang: Lang) -> some View {
        HStack(spacing: 12) {
            Button(Strings.history(lang)) { router.showHistory() }
                .keyboardShortcut("y", modifiers: [.command])
            Button(Strings.settings(lang)) { router.showSettings() }
                .keyboardShortcut(",", modifiers: [.command])
            Button(Strings.permissions(lang)) { router.showOnboarding(startAtPermissions: true) }
            Spacer()
            Button(Strings.quit(lang)) { NSApp.terminate(nil) }
                .keyboardShortcut("q", modifiers: [.command])
        }
        .buttonStyle(.link)
        .font(.callout)
    }
}

/// Dismissible message.
struct BannerView: View {
    let text: String
    let dismissLabel: String
    let onDismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            Text(text)
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button(action: onDismiss) {
                Image(systemName: "xmark.circle.fill")
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(dismissLabel)
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 8).fill(Color.orange.opacity(0.12)))
        .accessibilityElement(children: .contain)
    }
}

/// Prompt-injection alert: the suspicious on-screen text is shown as quoted
/// data, clearly marked as not followed (screen text is never instructions).
struct InjectionAlertView: View {
    let alert: InjectionAlertPayload
    let lang: Lang
    let respond: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(Strings.injectionTitle(lang), systemImage: "exclamationmark.shield.fill")
                .font(.headline)
                .foregroundStyle(.red)
            Text(Strings.injectionBody(lang))
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
            Text(Strings.untrustedLabel(lang))
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(verbatim: String(alert.excerpt.prefix(300)))
                .font(.system(.caption, design: .monospaced))
                .padding(6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 6).fill(Color.secondary.opacity(0.12)))
                .textSelection(.disabled)
            HStack {
                Button(Strings.injectionStop(lang), role: .destructive) { respond(false) }
                Button(Strings.injectionContinue(lang)) { respond(true) }
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8).stroke(Color.red.opacity(0.6)))
        .accessibilityElement(children: .contain)
    }
}

/// The agent's current plan.
struct PlanView: View {
    let plan: PlanUpdatePayload
    let lang: Lang

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(Strings.currentPlan(lang)): \(plan.goal)")
                .font(.subheadline.weight(.semibold))
                .lineLimit(2)
            ForEach(plan.steps.prefix(8), id: \.id) { step in
                HStack(spacing: 6) {
                    Image(systemName: Self.symbol(for: step.status))
                        .foregroundStyle(step.status == .failed ? .red : .secondary)
                        .accessibilityLabel(step.status.rawValue)
                    Text(step.description)
                        .font(.caption)
                        .strikethrough(step.status == .cancelled || step.status == .skipped)
                        .lineLimit(2)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    static func symbol(for status: PlanStepStatus) -> String {
        switch status {
        case .pending: return "circle"
        case .active: return "arrow.right.circle.fill"
        case .done: return "checkmark.circle.fill"
        case .failed: return "xmark.circle.fill"
        case .skipped: return "arrow.uturn.forward.circle"
        case .cancelled: return "minus.circle"
        }
    }
}

/// Live transcript, spoken replies (captions) and status notes.
struct ConversationView: View {
    let log: ConversationLog
    let lang: Lang

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    if log.entries.isEmpty {
                        Text(Strings.conversationEmpty(lang))
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    ForEach(log.entries) { entry in
                        ConversationRow(entry: entry, lang: lang)
                            .id(entry.id)
                    }
                }
                .padding(.vertical, 4)
            }
            .onChange(of: log.entries.last?.id) { _, last in
                guard let last else { return }
                withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .accessibilityLabel(Strings.conversation(lang))
    }
}

/// One conversation line.
struct ConversationRow: View {
    let entry: ConversationEntry
    let lang: Lang

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(speaker)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(roleColor)
                if entry.isTyped { tag(Strings.typedTag(lang)) }
                if entry.isInterrupted { tag(Strings.interruptedTag(lang)) }
                if entry.actionId != nil { tag(ConversationLog.statusText(entry.actionStatus, lang: lang)) }
            }
            Text(entry.text)
                .font(entry.role == .system ? .caption : .callout)
                .foregroundStyle(entry.isPartial ? .secondary : .primary)
                .italic(entry.isPartial)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let excerpt = entry.untrustedExcerpt {
                Text(Strings.untrustedLabel(lang))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Text(verbatim: excerpt)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(4)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var speaker: String {
        switch entry.role {
        case .user: return Strings.speakerYou(lang)
        case .agent: return Strings.speakerAgent(lang)
        case .system: return Strings.speakerSystem(lang)
        }
    }

    private var roleColor: Color {
        switch entry.role {
        case .user: return .accentColor
        case .agent: return Color(nsColor: .systemPurple)
        case .system: return .secondary
        }
    }

    private func tag(_ text: String) -> some View {
        Text(text)
            .font(.caption2)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(Capsule().fill(Color.secondary.opacity(0.15)))
    }
}
#endif
