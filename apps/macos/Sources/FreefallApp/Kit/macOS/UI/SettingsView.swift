#if os(macOS)
import AppKit
import FreefallCore
import SwiftUI

/// Settings: language (EN/TR/auto), hotkey, gateway, access token, blocklist,
/// Dock presence and speech options. Edits a draft and saves explicitly.
struct SettingsView: View {
    let model: AppModel
    @State private var draft = AppSettings()
    @State private var tokenInput = ""
    @State private var newBundleId = ""
    @State private var issues: [SettingsIssue] = []
    @State private var savedNotice = false
    @State private var loaded = false

    var body: some View {
        let lang = model.lang
        Form {
            Section(Strings.general(lang)) {
                Picker(Strings.language(lang), selection: $draft.language) {
                    Text(Strings.languageAuto(lang)).tag(SessionLocale.auto)
                    Text(Strings.languageEnglish(lang)).tag(SessionLocale.en)
                    Text(Strings.languageTurkish(lang)).tag(SessionLocale.tr)
                }
                TextField(Strings.hotkey(lang), text: $draft.hotkey, prompt: Text("⌥Space"))
                    .accessibilityHint(Strings.hotkeyHelp(lang))
                Text(Strings.hotkeyHelp(lang))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Toggle(Strings.showInDock(lang), isOn: $draft.showInDock)
                Toggle(Strings.startInTeachMode(lang), isOn: Binding(
                    get: { draft.defaultMode == .teach },
                    set: { draft.defaultMode = $0 ? .teach : .act }
                ))
                Toggle(Strings.startMuted(lang), isOn: $draft.startMuted)
                Toggle(Strings.speakDisclosure(lang), isOn: $draft.speakDisclosure)
                Toggle(Strings.speakConfirmations(lang), isOn: $draft.speakConfirmationsLocally)
            }

            Section(Strings.connection(lang)) {
                TextField(Strings.gatewayURL(lang), text: $draft.gatewayURL, prompt: Text("https://gateway.example.com"))
                    .textContentType(.URL)
                TextField(Strings.workspace(lang), text: $draft.workspaceId)
                HStack {
                    SecureField(Strings.accessToken(lang), text: $tokenInput)
                        .textContentType(.password)
                    Button(Strings.saveToken(lang)) {
                        if model.saveToken(tokenInput) { tokenInput = "" }
                    }
                    .disabled(tokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Button(Strings.removeToken(lang), role: .destructive) {
                        model.deleteToken()
                    }
                    .disabled(!model.hasToken)
                }
                Text("\(model.hasToken ? Strings.tokenStored(lang) : Strings.tokenMissing(lang)) \(Strings.accessTokenHelp(lang))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section(Strings.privacy(lang)) {
                Text(Strings.blockedAppsHelp(lang))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                ForEach(draft.appBlocklist, id: \.self) { bundleId in
                    HStack {
                        Text(verbatim: Self.displayName(for: bundleId))
                        Spacer()
                        Button(Strings.remove(lang)) {
                            draft.appBlocklist.removeAll { $0 == bundleId }
                        }
                        .accessibilityLabel("\(Strings.remove(lang)) \(Self.displayName(for: bundleId))")
                    }
                }
                HStack {
                    TextField(Strings.blockedApps(lang), text: $newBundleId, prompt: Text(Strings.bundleIdPlaceholder(lang)))
                        .onSubmit(addBundleId)
                    Button(Strings.addBlockedApp(lang), action: addBundleId)
                        .disabled(newBundleId.trimmingCharacters(in: .whitespaces).isEmpty)
                    Menu(Strings.addRunningApp(lang)) {
                        ForEach(Self.runningApps(), id: \.bundleId) { app in
                            Button(app.name) {
                                draft.appBlocklist = AppSettings.normalizedBundleIds(draft.appBlocklist + [app.bundleId])
                            }
                        }
                    }
                    .fixedSize()
                }
            }

            if !issues.isEmpty {
                Section {
                    ForEach(Array(issues.enumerated()), id: \.offset) { _, issue in
                        Label(model.text(for: issue), systemImage: "exclamationmark.circle")
                            .foregroundStyle(.red)
                    }
                }
            }

            HStack {
                if savedNotice {
                    Text(Strings.saved(lang)).foregroundStyle(.secondary)
                }
                Spacer()
                Button(Strings.save(lang)) {
                    Task {
                        issues = await model.saveSettings(draft)
                        savedNotice = issues.allSatisfy { $0 == .gatewayMissing || $0 == .workspaceMissing }
                        draft = model.settings
                    }
                }
                .keyboardShortcut("s", modifiers: [.command])
                .buttonStyle(.borderedProminent)
            }
        }
        .formStyle(.grouped)
        .frame(minWidth: 520, minHeight: 560)
        .onAppear {
            guard !loaded else { return }
            loaded = true
            draft = model.settings
        }
        .onChange(of: draft) { _, _ in savedNotice = false }
    }

    private func addBundleId() {
        let id = newBundleId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else { return }
        draft.appBlocklist = AppSettings.normalizedBundleIds(draft.appBlocklist + [id])
        newBundleId = ""
    }

    private struct RunningApp {
        let bundleId: String
        let name: String
    }

    private static func runningApps() -> [RunningApp] {
        let own = Bundle.main.bundleIdentifier
        let apps = NSWorkspace.shared.runningApplications.compactMap { app -> RunningApp? in
            guard app.activationPolicy == .regular, let id = app.bundleIdentifier, id != own else { return nil }
            return RunningApp(bundleId: id, name: app.localizedName ?? id)
        }
        var seen = Set<String>()
        return apps.filter { seen.insert($0.bundleId).inserted }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    private static func displayName(for bundleId: String) -> String {
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) {
            let name = FileManager.default.displayName(atPath: url.path)
            return "\(name.replacingOccurrences(of: ".app", with: "")) (\(bundleId))"
        }
        return bundleId
    }
}
#endif
