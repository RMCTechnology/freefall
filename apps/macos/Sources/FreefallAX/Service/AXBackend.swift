import Foundation
import FreefallCore

/// One tree capture request for a specific application.
public struct AXCaptureRequest: Sendable, Hashable {
    /// Application to read. The backend must read this process only.
    public var app: AppContext
    public var scope: AxSnapshotScope
    public var options: AXWalkOptions
    /// Wall-clock budget for the whole capture; on expiry the tree is returned truncated.
    public var timeoutMs: Int

    public init(app: AppContext, scope: AxSnapshotScope, options: AXWalkOptions = AXWalkOptions(), timeoutMs: Int = 400) {
        self.app = app
        self.scope = scope
        self.options = options
        self.timeoutMs = timeoutMs
    }
}

/// A captured tree together with the app context it belongs to.
public struct AXCapturedTree: Sendable, Hashable {
    /// The app, with `windowTitle` filled from the focused window.
    public var app: AppContext
    public var tree: AXTreeCapture

    public init(app: AppContext, tree: AXTreeCapture) {
        self.app = app
        self.tree = tree
    }
}

/// A single element read live, with its owning process.
public struct AXLiveNode: Sendable, Hashable {
    /// The node without children.
    public var node: AXNode
    public var pid: Int
    /// Bundle id of the owning app, when it could be determined.
    public var bundleId: BundleId?

    public init(node: AXNode, pid: Int, bundleId: BundleId?) {
        self.node = node
        self.pid = pid
        self.bundleId = bundleId
    }
}

/// Decides whether an app (by bundle id; `nil` = unknown owner) may be read
/// or acted on under the current policy.
public typealias AppFilter = @Sendable (BundleId?) -> Bool

/// Result of looking up a single element.
public enum AXLookup: Sendable, Hashable {
    /// The element exists and its app passed the filter.
    case found(AXLiveNode)
    /// The element belongs to an app the filter rejected; nothing was read from it.
    case blocked(bundleId: BundleId?)
    /// No such element (anymore).
    case missing

    /// The node when found.
    public var live: AXLiveNode? {
        if case .found(let live) = self { return live }
        return nil
    }
}

/// Why the accessibility layer could not read.
public enum AXReaderError: Error, Sendable, Hashable {
    /// The Accessibility permission has not been granted to this process.
    case permissionDenied
    /// No frontmost application could be determined.
    case noFrontmostApp
    /// The application did not answer (quit, hung, or exposes no tree).
    case appUnavailable
    /// Accessibility APIs do not exist on this platform.
    case unsupportedPlatform
}

/// Platform access used by `AccessibilityService`.
///
/// The macOS implementation is `MacAXEngine`; tests use in-memory fakes.
/// Implementations own the ref table, so refs are stable across calls.
public protocol AXBackend: Sendable {
    /// The frontmost application other than Freefall itself.
    func frontmostApp() async -> AppContext?
    /// Capture the tree of `request.app`. Secure field values are never read.
    func capture(_ request: AXCaptureRequest) async throws -> AXCapturedTree
    /// Read the element behind `ref` live. The owning app is checked with
    /// `allowing` **before** any attribute is read.
    func liveNode(ref: AxRef, allowing: @escaping AppFilter) async -> AXLookup
    /// The focused element of the frontmost application (same filter rule).
    func focusedNode(allowing: @escaping AppFilter) async -> AXLookup
    /// Begin delivering change events: `appActivated` for app switches (always)
    /// and element notifications for the app chosen with `observeApplication`.
    /// The handler may be called on any thread and must return quickly.
    func startNotifications(_ handler: @escaping @Sendable (AXChangeEvent) -> Void) async
    /// Choose the application whose element notifications are observed;
    /// `nil` observes none (used while a blocklisted app is frontmost).
    func observeApplication(pid: Int?) async
    /// Stop all notifications.
    func stopNotifications() async
}

/// Time of the most recent UI activity, shared between the notification path
/// and the settle detector.
public final class SettleActivity: @unchecked Sendable {
    private let lock = NSLock()
    private var last: Double = -.infinity
    private var events: UInt64 = 0

    public init() {}

    /// Record activity at `uptimeMs` (`FreefallClock.uptimeMs()`).
    public func note(at uptimeMs: Double) {
        lock.lock()
        if uptimeMs > last { last = uptimeMs }
        events &+= 1
        lock.unlock()
    }

    /// Uptime of the latest activity, or `-infinity` if none was seen.
    public var lastActivityUptimeMs: Double {
        lock.lock()
        defer { lock.unlock() }
        return last
    }

    /// Number of activity events recorded so far.
    public var eventCount: UInt64 {
        lock.lock()
        defer { lock.unlock() }
        return events
    }
}
