import Foundation
import FreefallCore

/// An application resolved on disk (for launch and policy checks).
public struct ResolvedApplication: Sendable, Hashable {
    public var bundleId: BundleId?
    public var name: String
    public var url: URL

    public init(bundleId: BundleId?, name: String, url: URL) {
        self.bundleId = bundleId
        self.name = name
        self.url = url
    }
}

/// A script ready to run; already validated by `ScriptSupport`.
public enum ScriptRequest: Sendable, Hashable {
    case appleScript(source: String)
    case javaScript(source: String)
    case shortcut(name: String, input: String?)
    case openURL(URL)
}

/// Platform input and automation primitives used by `AXActionExecutor`.
///
/// Contract for implementations:
/// - Check the shared `HaltFlag` before **every** injected event and throw
///   `ActionError(code: .userTakeover, …)` when it is set.
/// - Stamp every injected `CGEvent` with `SyntheticEventMarker.userData`.
/// - Throw `ActionError` for failures and `CancellationError` on cancellation.
/// - Never read the value of a secure field.
public protocol ActionBackend: Sendable {
    /// Whether the Accessibility permission is granted.
    func hasAccessibilityPermission() async -> Bool
    func frontmostApp() async -> AppContext?
    /// A running application by bundle id.
    func runningApplication(bundleId: BundleId) async -> AppContext?
    func displayLayout() async -> DisplayLayout
    func keyboardLayout() async -> KeyboardLayoutMap
    /// Current pointer position in global top-left points.
    func cursorLocation() async -> ScreenPoint

    // Element access
    // Lookups check the owning app with `allowing` before reading anything.
    func liveNode(ref: AxRef, allowing: @escaping AppFilter) async -> AXLookup
    func focusedNode(allowing: @escaping AppFilter) async -> AXLookup
    /// The element under `point` (any application except Freefall itself),
    /// for policy and secure-field checks.
    func node(at point: ScreenPoint, allowing: @escaping AppFilter) async -> AXLookup
    /// Pid of the app owning the topmost element at `point` (Freefall's own
    /// windows excluded). Reads no element content.
    func ownerPid(at point: ScreenPoint) async -> Int?
    /// Perform a named AX action (`AXPress`, `AXShowMenu`, …). False if it failed.
    func performAction(_ name: String, ref: AxRef) async -> Bool
    /// Give the element keyboard focus through AX. False if it did not take focus.
    func focus(ref: AxRef) async -> Bool
    /// Insert text through AX without key events: replace the whole value
    /// (`replaceAll`) or insert at the selection. Returns false when the
    /// element does not support it or the change could not be verified, in
    /// which case the caller types with key events instead. Implementations
    /// decline for web content, where setting `AXValue` bypasses page scripts.
    func setText(ref: AxRef, text: String, replaceAll: Bool) async -> Bool

    // Synthetic input (posted at the HID event tap)
    func click(at point: ScreenPoint, button: MouseButton, clickCount: Int, modifiers: KeyModifiers) async throws
    /// Press at `from`, move through `path` (ending at the drop point), release.
    func drag(from: ScreenPoint, path: [ScreenPoint], stepDelayMs: Int) async throws
    func scroll(at point: ScreenPoint, steps: [ScrollStep]) async throws
    func press(_ stroke: KeyStroke) async throws
    func type(_ steps: [TypingStep]) async throws

    // Menus, apps, scripts
    /// Select a menu-bar item of process `pid` by title path. Throws `menu_not_found`.
    func selectMenu(path: [String], pid: Int) async throws
    /// Locate an application by bundle id and/or display name without launching it.
    func resolveApplication(bundleId: BundleId?, name: String?) async -> ResolvedApplication?
    /// The application that would open `url`.
    func handlerApplication(for url: URL) async -> ResolvedApplication?
    /// Launch (or activate) an application.
    func launch(_ application: ResolvedApplication) async throws
    func runScript(_ request: ScriptRequest) async throws
}
