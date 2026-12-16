import Foundation
import FreefallAX
import FreefallCapture
import FreefallCore

/// Rebuilds the current AX tree from the observation stream (snapshot, then
/// chained diffs) so other components can see it without reading the AX API
/// again. Keeps a few recent trees because diffs may be based on either the
/// last streamed observation or a snapshot requested by the controller.
public actor AXTreeTracker {
    private var trees: [String: AXNode] = [:]
    private var order: [String] = []
    private let capacity: Int

    /// The latest reconstructed tree.
    public private(set) var current: AXNode?
    /// App of the latest observation.
    public private(set) var currentApp: AppContext?

    public init(capacity: Int = 8) {
        self.capacity = max(2, capacity)
    }

    /// Ingest an observation. Returns the updated tree, or `nil` when a diff's
    /// base is unknown (the next snapshot resynchronises).
    @discardableResult
    public func ingest(_ observation: ObservationAxPayload) -> AXNode? {
        switch observation {
        case .snapshot(let snapshot, _):
            return ingest(snapshot)
        case .diff(let diff, _):
            guard let base = trees[diff.baseSnapshotId] else { return nil }
            let tree = AXTreeDiffer.apply(diff.changes, to: base)
            store(tree, id: diff.snapshotId)
            if let app = diff.app { currentApp = app }
            return tree
        }
    }

    /// Ingest a full snapshot.
    @discardableResult
    public func ingest(_ snapshot: AXSnapshot) -> AXNode {
        store(snapshot.root, id: snapshot.snapshotId)
        currentApp = snapshot.app
        return snapshot.root
    }

    /// Forget everything (new session).
    public func reset() {
        trees.removeAll()
        order.removeAll()
        current = nil
        currentApp = nil
    }

    private func store(_ tree: AXNode, id: String) {
        if trees[id] == nil { order.append(id) }
        trees[id] = tree
        current = tree
        while order.count > capacity {
            trees.removeValue(forKey: order.removeFirst())
        }
    }
}

/// `AccessibilityReader` decorator that reports every observed tree (snapshot
/// or reconstructed diff) to `onTree` before passing the observation on.
///
/// Used to push secure-field rectangles to the screen streamer on every AX
/// update (on-device redaction, NFR-07) without changing FreefallAX.
public final class ObservedAccessibilityReader: AccessibilityReader, @unchecked Sendable {
    private let base: any AccessibilityReader
    private let tracker: AXTreeTracker
    private let onTree: @Sendable (AXNode) async -> Void

    /// - Parameters:
    ///   - base: the real reader.
    ///   - tracker: tree reconstruction state.
    ///   - onTree: called with each new tree, before the observation is forwarded.
    public init(base: any AccessibilityReader, tracker: AXTreeTracker = AXTreeTracker(), onTree: @escaping @Sendable (AXNode) async -> Void) {
        self.base = base
        self.tracker = tracker
        self.onTree = onTree
    }

    public func frontmostApp() async -> AppContext? { await base.frontmostApp() }

    public func snapshot(_ request: AxSnapshotRequest) async throws -> AXSnapshot {
        let snapshot = try await base.snapshot(request)
        let tree = await tracker.ingest(snapshot)
        await onTree(tree)
        return snapshot
    }

    public func node(ref: AxRef) async -> AXNode? { await base.node(ref: ref) }

    public func focusedNode() async -> AXNode? { await base.focusedNode() }

    public func startObserving(sink: any ObservationSink) async {
        await base.startObserving(sink: TeeObservationSink(downstream: sink, tracker: tracker, onTree: onTree))
    }

    public func stopObserving() async {
        await base.stopObserving()
        await tracker.reset()
    }

    public func updatePolicy(_ policy: EffectivePolicy) async { await base.updatePolicy(policy) }
}

/// Forwards observations to `downstream` after updating the tracker.
struct TeeObservationSink: ObservationSink {
    let downstream: any ObservationSink
    let tracker: AXTreeTracker
    let onTree: @Sendable (AXNode) async -> Void

    func publishObservation(_ observation: ObservationAxPayload) async {
        if let tree = await tracker.ingest(observation) {
            await onTree(tree)
        }
        await downstream.publishObservation(observation)
    }
}

/// `SettleDetector` decorator that runs `onSettled` after every settle, e.g.
/// `RedactingScreenStreamer.requestFrame()` so the model gets a verification
/// frame of the settled screen when frame streaming is active.
public struct FrameRequestingSettleDetector: SettleDetector {
    private let base: any SettleDetector
    private let onSettled: @Sendable (SettleReport) async -> Void

    public init(base: any SettleDetector, onSettled: @escaping @Sendable (SettleReport) async -> Void) {
        self.base = base
        self.onSettled = onSettled
    }

    public func waitForSettle(actionId: String?, timeoutMs: Int) async -> SettleReport {
        let report = await base.waitForSettle(actionId: actionId, timeoutMs: timeoutMs)
        await onSettled(report)
        return report
    }
}

/// The sensitive regions to mask in screen frames for an AX tree: every
/// secure text field (on-device redaction, NFR-07).
public enum SensitiveRegionPolicy {
    public static func regions(for tree: AXNode) -> [SensitiveRegion] {
        SensitiveRegionCollector.secureFields(in: tree)
    }
}
