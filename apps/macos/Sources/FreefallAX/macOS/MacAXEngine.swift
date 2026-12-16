#if os(macOS)
import AppKit
import ApplicationServices
import Foundation
import FreefallCore

/// Tuning for `MacAXEngine`.
public struct MacAXEngineOptions: Sendable {
    /// How scripts are executed.
    public enum ScriptRunner: Sendable {
        /// `/usr/bin/osascript` child process: isolated from the app's main
        /// thread and terminated on cancellation or timeout. Default.
        case process
        /// `NSAppleScript` / `OSAScript` inside the app, on the main thread.
        /// Cannot be interrupted once started.
        case inProcess
    }

    /// AX messaging timeout in seconds, applied process-wide and per app.
    public var messagingTimeoutSeconds: Float
    /// Write text through `AXValue`/`AXSelectedText` when the element allows it.
    public var preferAXValueTyping: Bool
    /// Pause between injected keyboard events, in microseconds.
    public var keyEventIntervalMicros: UInt32
    public var scriptRunner: ScriptRunner

    public init(
        messagingTimeoutSeconds: Float = 0.6,
        preferAXValueTyping: Bool = true,
        keyEventIntervalMicros: UInt32 = 1500,
        scriptRunner: ScriptRunner = .process
    ) {
        self.messagingTimeoutSeconds = messagingTimeoutSeconds
        self.preferAXValueTyping = preferAXValueTyping
        self.keyEventIntervalMicros = keyEventIntervalMicros
        self.scriptRunner = scriptRunner
    }
}

/// macOS implementation of `AXBackend` (perception) and `ActionBackend`
/// (input, menus, launch, scripts).
///
/// Threading:
/// - Accessibility IPC is blocking, so every AX call runs on a private serial
///   queue (`axQueue`), which also confines the ref table.
/// - Synthetic input is posted from a second serial queue (`inputQueue`) so a
///   long drag or typing run never delays tree reads.
/// - `AXObserver` and `NSWorkspace` notifications are delivered on the main
///   run loop; observer state is confined to the main thread.
///
/// Privacy: the owning app of an element is checked against the caller's
/// filter before any attribute is read, secure field values are never
/// requested, and nothing read here is logged or persisted.
public final class MacAXEngine: @unchecked Sendable {
    /// Stop switch checked before every injected event.
    public let haltFlag: HaltFlag

    let options: MacAXEngineOptions
    let clock: any FreefallClock
    let ownPid = ProcessInfo.processInfo.processIdentifier
    let axQueue = DispatchQueue(label: "com.rmctechnology.freefall.ax", qos: .userInteractive)
    let inputQueue = DispatchQueue(label: "com.rmctechnology.freefall.input", qos: .userInteractive)
    let systemWide = AXUIElementCreateSystemWide()
    /// Event source for injected input; `nil` only if Quartz refuses to create one.
    let eventSource: CGEventSource?

    // Confined to `axQueue`.
    var refs = RefTable<AXElementKey>()
    var preparedPids = Set<pid_t>()

    // Guarded by `stateLock`.
    let stateLock = NSLock()
    private var lastExternalApp: AppContext?
    private var cachedLayout: (map: KeyboardLayoutMap, at: Double)?

    // Confined to the main thread.
    var observer: AXObserver?
    var observerBox: ObserverBox?
    var observedPid: pid_t?
    var notificationHandler: (@Sendable (AXChangeEvent) -> Void)?
    var workspaceTokens: [NSObjectProtocol] = []

    public init(
        haltFlag: HaltFlag = HaltFlag(),
        clock: any FreefallClock = SystemClock(),
        options: MacAXEngineOptions = MacAXEngineOptions()
    ) {
        self.haltFlag = haltFlag
        self.clock = clock
        self.options = options
        // A private source state keeps physically held modifier keys out of
        // injected events and injected state out of the user's keyboard.
        let source = CGEventSource(stateID: .privateState)
        // Every event created from this source carries the Freefall marker.
        source?.userData = SyntheticEventMarker.userData
        // By default Quartz suppresses hardware input for a moment after a
        // synthetic event; that would hide the user's takeover from us.
        source?.localEventsSuppressionInterval = 0
        self.eventSource = source
        _ = AXUIElementSetMessagingTimeout(systemWide, options.messagingTimeoutSeconds)
    }

    // MARK: - Permission

    /// Whether this process holds the Accessibility permission.
    public static var isTrusted: Bool { AXIsProcessTrusted() }

    /// Check the Accessibility permission, optionally showing the system
    /// prompt that sends the user to System Settings.
    @discardableResult
    public static func requestPermission(prompt: Bool) -> Bool {
        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        return AXIsProcessTrustedWithOptions([key: prompt] as CFDictionary)
    }

    // MARK: - Queue helpers

    func onAXQueue<T>(_ body: @escaping () -> T) async -> T {
        await withCheckedContinuation { (continuation: CheckedContinuation<T, Never>) in
            axQueue.async { continuation.resume(returning: body()) }
        }
    }

    func onMain<T>(_ body: @escaping () -> T) async -> T {
        await withCheckedContinuation { (continuation: CheckedContinuation<T, Never>) in
            DispatchQueue.main.async { continuation.resume(returning: body()) }
        }
    }

    // MARK: - Applications

    /// The frontmost application, ignoring Freefall itself (its menu-bar and
    /// overlay windows can be frontmost while the user works elsewhere).
    /// Carries no window title: that is only read during a permitted capture.
    func currentFrontmostApp() -> AppContext? {
        if let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != ownPid, !app.isTerminated {
            let context = Self.context(for: app)
            stateLock.lock()
            lastExternalApp = context
            stateLock.unlock()
            return context
        }
        stateLock.lock()
        let remembered = lastExternalApp
        stateLock.unlock()
        guard let remembered, let running = NSRunningApplication(processIdentifier: pid_t(remembered.pid)),
              !running.isTerminated
        else { return nil }
        return remembered
    }

    func rememberExternalApp(_ app: NSRunningApplication) {
        guard app.processIdentifier != ownPid else { return }
        let context = Self.context(for: app)
        stateLock.lock()
        lastExternalApp = context
        stateLock.unlock()
    }

    static func context(for app: NSRunningApplication) -> AppContext {
        AppContext(
            bundleId: bundleId(of: app) ?? unidentifiedBundleId,
            name: app.localizedName ?? app.bundleURL?.deletingPathExtension().lastPathComponent ?? "Unknown",
            pid: Int(app.processIdentifier)
        )
    }

    /// Placeholder for processes without a bundle identifier. It matches no
    /// allowlist entry, so such processes are only usable without an allowlist.
    static let unidentifiedBundleId = "unidentified.app"

    static func bundleId(of app: NSRunningApplication) -> BundleId? {
        guard let id = app.bundleIdentifier, !id.isEmpty else { return nil }
        return id
    }

    /// Bundle id of the process `pid`, or `nil` when unknown.
    func bundleId(ofPid pid: pid_t) -> BundleId? {
        NSRunningApplication(processIdentifier: pid).flatMap(Self.bundleId(of:))
    }

    /// The application element for `pid`, prepared for reading. Must run on `axQueue`.
    func applicationElement(pid: pid_t) -> AXUIElement {
        let app = AXUIElementCreateApplication(pid)
        if preparedPids.insert(pid).inserted {
            _ = AXUIElementSetMessagingTimeout(app, options.messagingTimeoutSeconds)
            // Electron/Chromium apps build their accessibility tree only when
            // asked. Other apps report the attribute as unsupported, which is harmless.
            _ = AXUIElementSetAttributeValue(app, AXAttributeName.manualAccessibility as CFString, kCFBooleanTrue)
        }
        return app
    }

    /// Forget everything about a process that quit. Must run on `axQueue`.
    func forgetProcess(_ pid: pid_t) {
        preparedPids.remove(pid)
        refs.removeAll { $0.pid == pid }
    }

    // MARK: - Keyboard layout cache

    func cachedKeyboardLayout(now: Double) -> KeyboardLayoutMap? {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard let cached = cachedLayout, now - cached.at < 1000 else { return nil }
        return cached.map
    }

    func storeKeyboardLayout(_ map: KeyboardLayoutMap, now: Double) {
        stateLock.lock()
        cachedLayout = (map, now)
        stateLock.unlock()
    }
}

/// Carries the notification handler into the C `AXObserver` callback.
final class ObserverBox {
    let handler: (String, AXUIElement) -> Void

    init(handler: @escaping (String, AXUIElement) -> Void) {
        self.handler = handler
    }
}
#endif
