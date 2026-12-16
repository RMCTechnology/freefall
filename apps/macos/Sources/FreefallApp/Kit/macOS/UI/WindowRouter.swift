#if os(macOS)
import AppKit
import FreefallCore
import SwiftUI

/// Opens the app's regular windows (Settings, History, Onboarding) from any
/// entry point: the menu-bar window, the Dock menu, or at launch. A menu-bar
/// app is not active by default, so each open also activates the app.
@MainActor
public final class WindowRouter {
    private let model: AppModel
    private let permissions: any PermissionChecker
    private var settingsWindow: NSWindow?
    private var historyWindow: NSWindow?
    private var onboardingWindow: NSWindow?
    private var historyModel: HistoryViewModel?

    public init(model: AppModel, permissions: any PermissionChecker) {
        self.model = model
        self.permissions = permissions
    }

    /// Show the settings window.
    public func showSettings() {
        let window = settingsWindow ?? makeWindow(
            title: Strings.settingsTitle(model.lang),
            content: SettingsView(model: model),
            size: NSSize(width: 560, height: 640)
        )
        settingsWindow = window
        present(window)
    }

    /// Show the session history window (FR-17).
    public func showHistory() {
        let viewModel = historyModel ?? HistoryViewModel(lang: model.lang) { [weak model] in
            model?.makeHistoryClient()
        }
        viewModel.lang = model.lang
        historyModel = viewModel
        let window = historyWindow ?? makeWindow(
            title: Strings.historyTitle(model.lang),
            content: HistoryView(viewModel: viewModel),
            size: NSSize(width: 820, height: 520)
        )
        historyWindow = window
        present(window)
    }

    /// Show the onboarding (AI notice + permissions).
    public func showOnboarding(startAtPermissions: Bool = false) {
        onboardingWindow?.close()
        let model = self.model
        let onboarding = PermissionOnboardingModel(
            checker: permissions,
            allowFrameStreaming: model.settings.frameStreamingAllowedByPolicy,
            startAtPermissions: startAtPermissions
        ) { [weak self] version in
            model.completeOnboarding(acknowledgedNoticeVersion: version)
            self?.onboardingWindow?.close()
            self?.onboardingWindow = nil
        }
        let window = makeWindow(
            title: Strings.welcomeTitle(model.lang),
            content: OnboardingView(model: onboarding, lang: model.lang),
            size: NSSize(width: 560, height: 480)
        )
        onboardingWindow = window
        present(window)
    }

    // MARK: - Private

    private func makeWindow<Content: View>(title: String, content: Content, size: NSSize) -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = title
        window.isReleasedWhenClosed = false
        window.contentViewController = NSHostingController(rootView: content)
        window.setContentSize(size)
        window.center()
        return window
    }

    private func present(_ window: NSWindow) {
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
    }
}
#endif
