#if os(macOS)
import FreefallCore
import SwiftUI

/// First-run flow: the AI notice, then each permission with its plain
/// explanation before the system prompt (NFR-09), then a summary.
struct OnboardingView: View {
    let model: PermissionOnboardingModel
    let lang: Lang

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            switch model.page {
            case .notice:
                noticePage
            case .permission(let kind):
                permissionPage(kind)
            case .summary:
                summaryPage
            }
        }
        .padding(28)
        .frame(width: 560)
        // Re-check while a page is shown: permissions are usually granted in
        // System Settings while this window is in the background.
        .task(id: model.page) {
            while !Task.isCancelled {
                await model.refresh()
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    private var noticePage: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(Strings.welcomeTitle(lang))
                .font(.largeTitle.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text(Strings.welcomeLine(lang))
                .font(.title3)
                .fixedSize(horizontal: false, vertical: true)
            Text(Strings.firstRunNotice(lang))
                .fixedSize(horizontal: false, vertical: true)
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 8).fill(Color.secondary.opacity(0.1)))
            HStack {
                Spacer()
                Button(Strings.understand(lang)) { model.advance() }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
            }
        }
    }

    private func permissionPage(_ kind: PermissionKind) -> some View {
        let text = PermissionTexts.explanation(for: kind, lang: lang)
        let status = model.status(of: kind)
        return VStack(alignment: .leading, spacing: 12) {
            if let step = model.permissionStepNumber {
                Text(Strings.stepOf.format(lang, ["current": String(step), "total": String(model.steps.count)]))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack(alignment: .firstTextBaseline) {
                Image(systemName: Self.symbol(for: kind))
                    .font(.title)
                    .accessibilityHidden(true)
                Text(text.title)
                    .font(.title2.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
            }
            Text(importanceText(kind.importance))
                .font(.caption.weight(.semibold))
                .foregroundStyle(kind.importance == .required ? .orange : .secondary)
            Text(text.body).fixedSize(horizontal: false, vertical: true)
            Label(text.reassurance, systemImage: "lock.shield")
                .fixedSize(horizontal: false, vertical: true)
            if let steps = text.steps {
                Text(steps)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            statusLine(status, deniedText: text.deniedText)
            if kind == .screenRecording || kind == .inputMonitoring {
                Text(Strings.restartHint(lang))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack {
                Button(Strings.back(lang)) { model.goBack() }
                Spacer()
                Button(text.secondaryButton) { model.advance() }
                if status == .granted {
                    Button(Strings.continueButton(lang)) { model.advance() }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.defaultAction)
                } else {
                    Button(text.primaryButton) {
                        Task { await model.performPrimaryAction() }
                    }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(model.isBusy)
                }
            }
        }
    }

    private var summaryPage: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(Strings.permissions(lang).replacingOccurrences(of: "…", with: ""))
                .font(.title2.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            ForEach(model.steps) { kind in
                let text = PermissionTexts.explanation(for: kind, lang: lang)
                HStack {
                    Image(systemName: Self.symbol(for: kind)).accessibilityHidden(true)
                    Text(text.title)
                    Spacer()
                    Text(statusText(model.status(of: kind)))
                        .foregroundStyle(model.status(of: kind) == .granted ? .green : .secondary)
                }
                .accessibilityElement(children: .combine)
            }
            HStack {
                Button(Strings.checkAgain(lang)) { Task { await model.refresh() } }
                Spacer()
                Button(Strings.done(lang)) { model.finish() }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
            }
        }
    }

    private func statusLine(_ status: PermissionStatus, deniedText: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: status == .granted ? "checkmark.circle.fill" : "circle.dashed")
                .foregroundStyle(status == .granted ? .green : .secondary)
                .accessibilityHidden(true)
            Text(status == .denied ? "\(statusText(status)). \(deniedText)" : statusText(status))
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private func statusText(_ status: PermissionStatus) -> String {
        switch status {
        case .granted: return Strings.granted(lang)
        case .denied: return Strings.notGranted(lang)
        case .notDetermined: return Strings.notAskedYet(lang)
        }
    }

    private func importanceText(_ importance: PermissionImportance) -> String {
        switch importance {
        case .required: return Strings.required(lang)
        case .recommended: return Strings.recommended(lang)
        case .optional: return Strings.optional(lang)
        }
    }

    static func symbol(for kind: PermissionKind) -> String {
        switch kind {
        case .microphone: return "mic.fill"
        case .accessibility: return "accessibility"
        case .inputMonitoring: return "keyboard"
        case .screenRecording: return "rectangle.dashed.badge.record"
        }
    }
}
#endif
