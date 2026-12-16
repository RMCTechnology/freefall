#if os(macOS)
import AppKit
import FreefallControl
import FreefallCore
import SwiftUI

/// Composition root of the macOS app: creates the long-lived services and
/// connects the app model, control center, session runtime and UI surfaces.
@MainActor
public final class AppServices {
    public let model: AppModel
    public let router: WindowRouter
    public let control: SessionControlCenter
    public let runtime: SessionRuntime
    public let permissions: SystemPermissionChecker
    public let pill: StatusPillController
    public let overlays: TeachingOverlayPresenter
    public let audioHost: AudioEngineHost
    private let disclosure: SystemDisclosureSpeaker

    public init() {
        let settingsStore = UserDefaultsSettingsStore()
        let tokenStore = ChainedTokenStore(primary: EnvironmentTokenStore(), fallback: KeychainTokenStore())
        let model = AppModel(settingsStore: settingsStore, tokenStore: tokenStore)
        let permissions = SystemPermissionChecker()
        let audioHost = AudioEngineHost()
        let overlays = TeachingOverlayPresenter(renderer: ScreenOverlayRenderer())
        let pill = StatusPillController(model: model)
        let controlReference = ControlCenterReference()

        let assembler = MacSessionAssembler(
            settings: { await model.effectiveSettings },
            startMuted: { await model.muted },
            tokenStore: tokenStore,
            permissions: permissions,
            audioHost: audioHost,
            overlays: overlays,
            pill: pill,
            control: controlReference
        )
        let runtime = SessionRuntime(assembler: assembler, preferredMode: model.mode) { [weak model] event in
            await model?.handle(event)
        }
        let control = SessionControlCenter(driver: runtime, hotkeys: CarbonHotkeyRegistrar.shared)
        controlReference.center = control
        let disclosure = SystemDisclosureSpeaker(host: audioHost)
        model.attach(control: control, runtime: runtime, disclosure: disclosure)

        self.model = model
        self.router = WindowRouter(model: model, permissions: permissions)
        self.control = control
        self.runtime = runtime
        self.permissions = permissions
        self.pill = pill
        self.overlays = overlays
        self.audioHost = audioHost
        self.disclosure = disclosure

        model.onSettingsApplied = { settings in
            Self.applyDockPolicy(showInDock: settings.showInDock)
        }
    }

    /// Finish launching: Dock policy, hotkey, onboarding on first run.
    public func launch() async {
        Self.applyDockPolicy(showInDock: model.settings.showInDock)
        await model.registerHotkey()
        if model.needsOnboarding {
            router.showOnboarding()
        }
    }

    /// Stop a running session before quitting.
    public func shutdown() async {
        await model.stopSession(from: .menuBar)
        await overlays.shutdown()
    }

    static func applyDockPolicy(showInDock: Bool) {
        // LSUIElement keeps the app out of the Dock by default (menu-bar app).
        _ = NSApp.setActivationPolicy(showInDock ? .regular : .accessory)
    }
}

/// Application delegate: launch, Dock icon (FR-01: start from the Dock),
/// Dock menu and orderly termination.
@MainActor
public final class FreefallAppDelegate: NSObject, NSApplicationDelegate {
    /// The app's services; created on first use (by the SwiftUI scenes or at
    /// launch, whichever comes first), always on the main actor.
    public private(set) lazy var services = AppServices()

    public func applicationDidFinishLaunching(_ notification: Notification) {
        Task { await services.launch() }
    }

    /// Clicking the Dock icon starts a session when none is running.
    public func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !services.model.isSessionActive {
            Task { await services.model.startSession(from: .dock) }
        }
        return true
    }

    public func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        let toggle = NSMenuItem(title: services.model.toggleTitle, action: #selector(toggleFromDock(_:)), keyEquivalent: "")
        toggle.target = self
        menu.addItem(toggle)
        let history = NSMenuItem(title: Strings.history(services.model.lang), action: #selector(openHistory(_:)), keyEquivalent: "")
        history.target = self
        menu.addItem(history)
        return menu
    }

    public func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard services.model.isSessionActive else { return .terminateNow }
        Task {
            await services.shutdown()
            NSApp.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    @objc private func toggleFromDock(_ sender: Any?) {
        Task { await services.model.toggleSession(from: .dock) }
    }

    @objc private func openHistory(_ sender: Any?) {
        services.router.showHistory()
    }
}

/// The SwiftUI app: a menu-bar extra (status icon + window with controls,
/// conversation and text input) and the standard Settings scene.
public struct FreefallMacApp: App {
    @NSApplicationDelegateAdaptor(FreefallAppDelegate.self) private var appDelegate

    public init() {}

    public var body: some Scene {
        MenuBarExtra {
            MenuBarContentView(model: appDelegate.services.model, router: appDelegate.services.router)
        } label: {
            MenuBarLabel(model: appDelegate.services.model)
        }
        .menuBarExtraStyle(.window)

        Settings {
            SettingsView(model: appDelegate.services.model)
        }
    }
}
#endif
