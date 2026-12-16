import Foundation
import XCTest
@testable import FreefallAX
import FreefallCore

/// Lock-protected box for test state shared across tasks.
final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ value: Value) { self.value = value }

    func get() -> Value {
        lock.lock()
        defer { lock.unlock() }
        return value
    }

    func set(_ newValue: Value) {
        lock.lock()
        value = newValue
        lock.unlock()
    }

    @discardableResult
    func update<T>(_ body: (inout Value) -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body(&value)
    }
}

/// Virtual clock: `sleep` advances time instantly and never blocks.
final class ManualClock: FreefallClock, @unchecked Sendable {
    private let time = Locked<Double>(1000)
    /// Called at the start of every sleep with (uptime, requested ms).
    let onSleep = Locked<(@Sendable (Double, Int) -> Void)?>(nil)

    func now() -> Timestamp { 1_800_000_000_000 + Timestamp(time.get()) }

    func uptimeMs() -> Double { time.get() }

    func advance(_ ms: Double) { time.update { $0 += ms } }

    func sleep(milliseconds: Int) async throws {
        try Task.checkCancellation()
        onSleep.get()?(time.get(), milliseconds)
        time.update { $0 += Double(max(0, milliseconds)) }
        await Task.yield()
    }
}

/// Poll until `condition` holds (real time), failing the test on timeout.
func waitUntil(
    _ description: String = "condition",
    timeoutMs: Int = 3000,
    file: StaticString = #filePath,
    line: UInt = #line,
    _ condition: @escaping () async -> Bool
) async {
    let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
    while Date() < deadline {
        if await condition() { return }
        try? await Task.sleep(nanoseconds: 2_000_000)
    }
    XCTFail("Timed out waiting for \(description)", file: file, line: line)
}

func rect(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> ScreenRect { ScreenRect(x: x, y: y, w: w, h: h) }

func node(_ ref: String, _ role: String = "AXGroup", label: String? = nil, value: String? = nil, children: [AXNode] = []) -> AXNode {
    AXNode(ref: ref, role: role, label: label, value: value, frame: rect(0, 0, 10, 10), children: children)
}

let mailApp = AppContext(bundleId: "com.apple.mail", name: "Mail", pid: 100)
let vaultApp = AppContext(bundleId: "com.agilebits.onepassword7", name: "1Password", pid: 200)

/// In-memory element tree for `AXTreeWalker`.
final class FakeSource: AXElementSource {
    typealias Element = String
    var nodes: [String: RawAXAttributes<String>] = [:]
    private(set) var reads: [String] = []
    private(set) var childRequests: [String: Bool] = [:]

    func add(_ id: String, role: String = "AXGroup", children: [String] = [], configure: (inout RawAXAttributes<String>) -> Void = { _ in }) {
        var raw = RawAXAttributes<String>(role: role, children: children)
        configure(&raw)
        nodes[id] = raw
    }

    func attributes(of element: String, wantChildren: Bool) -> RawAXAttributes<String>? {
        reads.append(element)
        childRequests[element] = wantChildren
        guard var raw = nodes[element] else { return nil }
        if !wantChildren { raw.children = [] }
        return raw
    }
}

/// Collects published observations.
final class RecordingSink: ObservationSink, @unchecked Sendable {
    let observations = Locked<[ObservationAxPayload]>([])

    func publishObservation(_ observation: ObservationAxPayload) async {
        observations.update { $0.append(observation) }
    }

    var snapshots: [AXSnapshot] {
        observations.get().compactMap { if case .snapshot(let s, _) = $0 { return s } else { return nil } }
    }

    var diffs: [AXDiff] {
        observations.get().compactMap { if case .diff(let d, _) = $0 { return d } else { return nil } }
    }
}

/// Scriptable `AXBackend`.
final class FakeAXBackend: AXBackend, @unchecked Sendable {
    let front = Locked<AppContext?>(mailApp)
    let tree = Locked<AXNode>(node("e1", "AXApplication", children: [node("e2", "AXWindow")]))
    let focusedRef = Locked<AxRef?>(nil)
    let captures = Locked<[AXCaptureRequest]>([])
    let handler = Locked<(@Sendable (AXChangeEvent) -> Void)?>(nil)
    let observed = Locked<[Int?]>([])
    let captureError = Locked<AXReaderError?>(nil)
    /// Owners of individual refs for lookup tests.
    let owners = Locked<[AxRef: BundleId]>([:])
    let lookupReads = Locked(0)

    func frontmostApp() async -> AppContext? { front.get() }

    func capture(_ request: AXCaptureRequest) async throws -> AXCapturedTree {
        captures.update { $0.append(request) }
        if let error = captureError.get() { throw error }
        var app = request.app
        app.windowTitle = "Inbox"
        let root = tree.get()
        return AXCapturedTree(app: app, tree: AXTreeCapture(root: root, focusedRef: focusedRef.get(), nodeCount: root.subtreeCount, truncated: false))
    }

    func liveNode(ref: AxRef, allowing: @escaping AppFilter) async -> AXLookup {
        guard let found = tree.get().find(ref: ref) else { return .missing }
        let owner = owners.get()[ref] ?? front.get()?.bundleId
        guard allowing(owner) else { return .blocked(bundleId: owner) }
        lookupReads.update { $0 += 1 }
        var copy = found
        copy.children = []
        return .found(AXLiveNode(node: copy, pid: 100, bundleId: owner))
    }

    func focusedNode(allowing: @escaping AppFilter) async -> AXLookup {
        guard let ref = focusedRef.get() else { return .missing }
        return await liveNode(ref: ref, allowing: allowing)
    }

    func startNotifications(_ handler: @escaping @Sendable (AXChangeEvent) -> Void) async { self.handler.set(handler) }

    func observeApplication(pid: Int?) async { observed.update { $0.append(pid) } }

    func stopNotifications() async { handler.set(nil) }

    func emit(_ kind: AXChangeKind, pid: Int = 100) { handler.get()?(AXChangeEvent(kind: kind, pid: pid)) }
}
