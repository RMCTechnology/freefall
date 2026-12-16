import Foundation
import FreefallCore

/// Tuning for `AccessibilityService`.
public struct AccessibilityServiceOptions: Sendable, Hashable {
    /// Quiet time after a change notification before a diff is captured.
    public var debounceMs: Int
    /// Budget for one tree capture.
    public var captureTimeoutMs: Int
    /// A diff carrying more nodes than this is replaced by a snapshot.
    public var maxDiffWeight: Int
    /// Scope of the continuously observed tree.
    public var observedScope: AxSnapshotScope

    public init(debounceMs: Int = 50, captureTimeoutMs: Int = 400, maxDiffWeight: Int = 400, observedScope: AxSnapshotScope = .focusedWindow) {
        self.debounceMs = max(0, debounceMs)
        self.captureTimeoutMs = max(50, captureTimeoutMs)
        self.maxDiffWeight = max(1, maxDiffWeight)
        self.observedScope = observedScope
    }
}

/// `AccessibilityReader` built on an `AXBackend` (FR-06).
///
/// - Snapshots: on request, and on app changes while observing.
/// - Diffs: change notifications are debounced, the observed tree is captured
///   again and compared with the last published tree; the diff chains to it by
///   `baseSnapshotId`.
/// - Privacy: apps not permitted by the effective policy are never read. A
///   placeholder snapshot without content is produced for them instead.
///
/// All captures and publications run strictly one after another, so the
/// snapshot/diff chain the server sees is always consistent.
public actor AccessibilityService: AccessibilityReader {
    /// Activity record fed by change notifications; shared with `AXSettleDetector`.
    public nonisolated let activity: SettleActivity

    private struct Baseline {
        var snapshotId: String
        var app: AppContext
        var root: AXNode
        var focusedRef: AxRef?
    }

    private let backend: any AXBackend
    private let clock: any FreefallClock
    private let options: AccessibilityServiceOptions
    private var policy: EffectivePolicy
    private var sink: (any ObservationSink)?
    private var baseline: Baseline?
    /// Pid for which a "content hidden" snapshot was already published.
    private var maskedPid: Int?
    private var observedPid: Int?
    private var needsSnapshot = false
    private var debounceTask: Task<Void, Never>?
    private var tail: Task<Void, Never>?

    public init(
        backend: any AXBackend,
        clock: any FreefallClock = SystemClock(),
        policy: EffectivePolicy = EffectivePolicy(),
        options: AccessibilityServiceOptions = AccessibilityServiceOptions()
    ) {
        self.backend = backend
        self.clock = clock
        self.policy = policy
        self.options = options
        self.activity = SettleActivity()
    }

    // MARK: - AccessibilityReader

    public func frontmostApp() async -> AppContext? {
        await backend.frontmostApp()
    }

    public func snapshot(_ request: AxSnapshotRequest) async throws -> AXSnapshot {
        let result: Result<AXSnapshot, Error> = await serialized { await self.captureSnapshot(request) }
        return try result.get()
    }

    public func node(ref: AxRef) async -> AXNode? {
        await backend.liveNode(ref: ref, allowing: appFilter).live?.node
    }

    public func focusedNode() async -> AXNode? {
        await backend.focusedNode(allowing: appFilter).live?.node
    }

    public func startObserving(sink: any ObservationSink) async {
        self.sink = sink
        let activity = self.activity
        let clock = self.clock
        await backend.startNotifications { [weak self] event in
            // Timestamp synchronously so settle timing is not skewed by actor hops.
            activity.note(at: clock.uptimeMs())
            guard let self else { return }
            Task { await self.handle(event) }
        }
        await retargetObservation()
    }

    public func stopObserving() async {
        debounceTask?.cancel()
        debounceTask = nil
        sink = nil
        observedPid = nil
        await backend.stopNotifications()
    }

    public func updatePolicy(_ policy: EffectivePolicy) async {
        guard policy != self.policy else { return }
        self.policy = policy
        if let app = baseline?.app, !isAllowed(app.bundleId) { baseline = nil }
        maskedPid = nil
        if sink != nil {
            await retargetObservation()
            needsSnapshot = true
            scheduleRefresh()
        }
    }

    // MARK: - Settle support

    /// Record UI activity from another signal (frames, DOM mutations).
    public nonisolated func noteActivity() {
        activity.note(at: clock.uptimeMs())
    }

    /// Capture the observed tree now and publish what changed since the last
    /// publication. Returns the id of the snapshot/diff describing the current
    /// state (`nil` if nothing has been published). Awaits the sink. While not
    /// observing, nothing is captured and the last known id is returned.
    @discardableResult
    public func flush() async -> String? {
        debounceTask?.cancel()
        debounceTask = nil
        return await serialized { await self.refresh() }
    }

    // MARK: - Notifications

    private func handle(_ event: AXChangeEvent) async {
        guard sink != nil else { return }
        if event.kind.invalidatesTree {
            needsSnapshot = true
            await retargetObservation()
        }
        scheduleRefresh()
    }

    private func scheduleRefresh() {
        guard debounceTask == nil, sink != nil else { return }
        let delay = options.debounceMs
        let clock = self.clock
        debounceTask = Task { [weak self] in
            do { try await clock.sleep(milliseconds: delay) } catch { return }
            await self?.debounceElapsed()
        }
    }

    private func debounceElapsed() async {
        debounceTask = nil
        guard sink != nil else { return }
        _ = await serialized { await self.refresh() }
    }

    /// Point element notifications at the frontmost app, unless it is not permitted.
    private func retargetObservation() async {
        let app = await backend.frontmostApp()
        let pid = app.flatMap { isAllowed($0.bundleId) ? $0.pid : nil }
        guard pid != observedPid else { return }
        observedPid = pid
        await backend.observeApplication(pid: pid)
    }

    // MARK: - Capture and publication (serialized)

    private func captureSnapshot(_ request: AxSnapshotRequest) async -> Result<AXSnapshot, Error> {
        guard let app = await backend.frontmostApp() else { return .failure(AXReaderError.noFrontmostApp) }
        guard isAllowed(app.bundleId) else {
            baseline = nil
            return .success(Self.maskedSnapshot(app: app, capturedAt: clock.now()))
        }
        let capture = AXCaptureRequest(
            app: app,
            scope: request.scope,
            options: AXWalkOptions(maxDepth: request.maxDepth, maxNodes: request.maxNodes),
            timeoutMs: options.captureTimeoutMs
        )
        do {
            let captured = try await backend.capture(capture)
            let snapshot = makeSnapshot(captured)
            if request.scope == options.observedScope {
                // The caller uploads this snapshot, so later diffs chain to it.
                rebase(on: snapshot)
            }
            return .success(snapshot)
        } catch {
            return .failure(error)
        }
    }

    /// Capture the observed scope and publish a snapshot or diff if anything changed.
    private func refresh() async -> String? {
        // Without a sink nothing can be published, and moving the baseline
        // would break the chain the server holds.
        guard sink != nil else { return baseline?.snapshotId }
        guard let app = await backend.frontmostApp() else { return baseline?.snapshotId }
        guard isAllowed(app.bundleId) else {
            baseline = nil
            needsSnapshot = false
            if maskedPid != app.pid, let sink {
                maskedPid = app.pid
                let masked = Self.maskedSnapshot(app: app, capturedAt: clock.now())
                await sink.publishObservation(.snapshot(masked, requestId: nil))
                return masked.snapshotId
            }
            return nil
        }
        let request = AXCaptureRequest(app: app, scope: options.observedScope, timeoutMs: options.captureTimeoutMs)
        guard let captured = try? await backend.capture(request) else { return baseline?.snapshotId }
        // The policy may have changed while the capture was in flight.
        guard isAllowed(captured.app.bundleId) else { return nil }

        let forceSnapshot = needsSnapshot
        needsSnapshot = false
        guard let base = baseline, !forceSnapshot,
              base.app.pid == captured.app.pid, base.app.bundleId == captured.app.bundleId,
              case .changes(let changes) = AXTreeDiffer.diff(old: base.root, new: captured.tree.root),
              AXTreeDiffer.weight(of: changes) <= options.maxDiffWeight
        else {
            let snapshot = makeSnapshot(captured)
            rebase(on: snapshot)
            await sink?.publishObservation(.snapshot(snapshot, requestId: nil))
            return snapshot.snapshotId
        }

        let focusChanged = base.focusedRef != captured.tree.focusedRef
        let titleChanged = base.app.windowTitle != captured.app.windowTitle
        guard !changes.isEmpty || focusChanged || titleChanged else { return base.snapshotId }

        let diff = AXDiff(
            snapshotId: makeClientId(prefix: "ax"),
            baseSnapshotId: base.snapshotId,
            app: captured.app,
            focusedRef: captured.tree.focusedRef,
            changes: changes,
            capturedAt: clock.now()
        )
        baseline = Baseline(snapshotId: diff.snapshotId, app: captured.app, root: captured.tree.root, focusedRef: captured.tree.focusedRef)
        await sink?.publishObservation(.diff(diff, requestId: nil))
        return diff.snapshotId
    }

    private func makeSnapshot(_ captured: AXCapturedTree) -> AXSnapshot {
        AXSnapshot(
            snapshotId: makeClientId(prefix: "ax"),
            app: captured.app,
            focusedRef: captured.tree.focusedRef,
            root: captured.tree.root,
            capturedAt: clock.now(),
            truncated: captured.tree.truncated,
            nodeCount: captured.tree.nodeCount
        )
    }

    private func rebase(on snapshot: AXSnapshot) {
        baseline = Baseline(snapshotId: snapshot.snapshotId, app: snapshot.app, root: snapshot.root, focusedRef: snapshot.focusedRef)
        maskedPid = nil
        needsSnapshot = false
    }

    /// Placeholder for an app that policy forbids reading. Carries no screen content.
    static func maskedSnapshot(app: AppContext, capturedAt: Timestamp) -> AXSnapshot {
        var hidden = app
        hidden.windowTitle = nil
        return AXSnapshot(
            snapshotId: makeClientId(prefix: "ax"),
            app: hidden,
            focusedRef: nil,
            root: AXNode(
                ref: "e0",
                role: AXRoleName.application,
                label: "Content hidden: this app is blocked by policy",
                frame: ScreenRect(x: 0, y: 0, w: 0, h: 0),
                enabled: false
            ),
            capturedAt: capturedAt,
            truncated: true,
            nodeCount: 1
        )
    }

    private func isAllowed(_ bundleId: BundleId?) -> Bool {
        Self.isAllowed(bundleId, policy: policy)
    }

    /// Filter capturing the current policy, for backend lookups.
    private var appFilter: AppFilter {
        let policy = self.policy
        return { Self.isAllowed($0, policy: policy) }
    }

    /// App policy check shared with the executor. An unknown owner is only
    /// acceptable when no allowlist or blocklist is in force.
    public static func isAllowed(_ bundleId: BundleId?, policy: EffectivePolicy) -> Bool {
        guard let bundleId, !bundleId.isEmpty else {
            return policy.appAllowlist.isEmpty && policy.appBlocklist.isEmpty
        }
        return ClientPolicy.isAppAllowed(bundleId, policy: policy)
    }

    /// Run `operation` after every previously submitted operation has finished.
    private func serialized<T: Sendable>(_ operation: @escaping @Sendable () async -> T) async -> T {
        let previous = tail
        let task = Task { () -> T in
            await previous?.value
            return await operation()
        }
        tail = Task { _ = await task.value }
        return await task.value
    }
}
