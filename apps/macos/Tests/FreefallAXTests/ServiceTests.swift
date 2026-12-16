import XCTest
@testable import FreefallAX
import FreefallCore

final class AccessibilityServiceTests: XCTestCase {
    private func makeService(
        backend: FakeAXBackend = FakeAXBackend(),
        policy: EffectivePolicy = EffectivePolicy(),
        options: AccessibilityServiceOptions = AccessibilityServiceOptions()
    ) -> (AccessibilityService, FakeAXBackend, RecordingSink, ManualClock) {
        let clock = ManualClock()
        return (AccessibilityService(backend: backend, clock: clock, policy: policy, options: options), backend, RecordingSink(), clock)
    }

    func testSnapshotCarriesBudgetsAppAndTree() async throws {
        let (service, backend, _, _) = makeService()
        backend.focusedRef.set("e2")
        let snapshot = try await service.snapshot(AxSnapshotRequest(requestId: "r1", scope: .focusedApp, maxDepth: 3, maxNodes: 50))
        XCTAssertEqual(snapshot.app.bundleId, "com.apple.mail")
        XCTAssertEqual(snapshot.app.windowTitle, "Inbox")
        XCTAssertEqual(snapshot.root.ref, "e1")
        XCTAssertEqual(snapshot.focusedRef, "e2")
        XCTAssertEqual(snapshot.nodeCount, 2)
        XCTAssertFalse(snapshot.truncated)
        XCTAssertTrue(snapshot.snapshotId.hasPrefix("ax_"))

        let request = try XCTUnwrap(backend.captures.get().first)
        XCTAssertEqual(request.scope, .focusedApp)
        XCTAssertEqual(request.options.maxDepth, 3)
        XCTAssertEqual(request.options.maxNodes, 50)
        XCTAssertEqual(request.app.pid, 100)
    }

    func testBlocklistedAppIsNeverRead() async throws {
        let policy = EffectivePolicy(appBlocklist: ["com.agilebits.onepassword7"])
        let (service, backend, _, _) = makeService(policy: policy)
        backend.front.set(vaultApp)
        backend.focusedRef.set("e2")

        let snapshot = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))
        XCTAssertEqual(snapshot.root.ref, "e0")
        XCTAssertTrue(snapshot.root.children.isEmpty)
        XCTAssertNil(snapshot.focusedRef)
        XCTAssertNil(snapshot.app.windowTitle)
        XCTAssertTrue(snapshot.truncated)
        XCTAssertTrue(backend.captures.get().isEmpty, "the backend must not be asked to read a blocked app")

        let found = await service.node(ref: "e2")
        XCTAssertNil(found)
        let focused = await service.focusedNode()
        XCTAssertNil(focused)
        XCTAssertEqual(backend.lookupReads.get(), 0, "no element of a blocked app is read")
        let front = await service.frontmostApp()
        XCTAssertEqual(front?.bundleId, vaultApp.bundleId, "the app identity is still reported for policy checks")
    }

    func testAllowlistAndPolicyUpdates() async throws {
        let (service, backend, _, _) = makeService(policy: EffectivePolicy(appAllowlist: ["com.apple.Notes"]))
        let masked = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))
        XCTAssertEqual(masked.root.ref, "e0")

        await service.updatePolicy(EffectivePolicy(appAllowlist: ["COM.APPLE.MAIL"]))
        let open = try await service.snapshot(AxSnapshotRequest(requestId: "r2"))
        XCTAssertEqual(open.root.ref, "e1")
        let found = await service.node(ref: "e2")
        XCTAssertEqual(found?.role, "AXWindow")

        // An element owned by another (not allowed) app does not resolve.
        backend.owners.set(["e2": "com.other.app"])
        let foreign = await service.node(ref: "e2")
        XCTAssertNil(foreign)
    }

    func testSnapshotErrorsPropagate() async {
        let (service, backend, _, _) = makeService()
        backend.captureError.set(.permissionDenied)
        do {
            _ = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? AXReaderError, .permissionDenied)
        }
        backend.front.set(nil)
        do {
            _ = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? AXReaderError, .noFrontmostApp)
        }
    }

    func testNotificationsProduceChainedDiffs() async throws {
        let (service, backend, sink, _) = makeService()
        await service.startObserving(sink: sink)
        XCTAssertEqual(backend.observed.get(), [100])
        let base = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))

        backend.tree.set(node("e1", "AXApplication", children: [node("e2", "AXWindow", children: [node("e3", "AXButton", label: "Send")])]))
        backend.emit(.layoutChanged)
        backend.emit(.valueChanged) // coalesced into the same debounce window
        await waitUntil("first diff") { sink.diffs.count == 1 }
        let first = sink.diffs[0]
        XCTAssertEqual(first.baseSnapshotId, base.snapshotId)
        XCTAssertEqual(first.changes, [.add(parentRef: "e2", index: 0, node: node("e3", "AXButton", label: "Send"))])
        XCTAssertEqual(first.app?.windowTitle, "Inbox")

        backend.tree.set(node("e1", "AXApplication", children: [node("e2", "AXWindow", children: [node("e3", "AXButton", label: "Sent")])]))
        backend.focusedRef.set("e3")
        backend.emit(.titleChanged)
        await waitUntil("second diff") { sink.diffs.count == 2 }
        let second = sink.diffs[1]
        XCTAssertEqual(second.baseSnapshotId, first.snapshotId, "diffs chain to the previous publication")
        XCTAssertEqual(second.focusedRef, "e3")
        XCTAssertEqual(second.changes, [.update(ref: "e3", patch: AXNodePatch(label: "Sent"))])
        XCTAssertTrue(sink.snapshots.isEmpty)
        XCTAssertGreaterThan(service.activity.eventCount, 0)
    }

    func testUnchangedTreePublishesNothing() async throws {
        let (service, backend, sink, _) = makeService()
        await service.startObserving(sink: sink)
        let base = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))
        backend.emit(.valueChanged)
        await waitUntil("capture after notification") { backend.captures.get().count >= 2 }
        let id = await service.flush()
        XCTAssertEqual(id, base.snapshotId)
        XCTAssertTrue(sink.observations.get().isEmpty)
    }

    func testAppSwitchPublishesSnapshotAndRetargetsObserver() async throws {
        let (service, backend, sink, _) = makeService(policy: EffectivePolicy(appBlocklist: [vaultApp.bundleId]))
        await service.startObserving(sink: sink)
        _ = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))

        let notes = AppContext(bundleId: "com.apple.Notes", name: "Notes", pid: 300)
        backend.front.set(notes)
        backend.tree.set(node("e10", "AXApplication"))
        backend.emit(.appActivated, pid: 300)
        await waitUntil("snapshot for the new app") { sink.snapshots.count == 1 }
        XCTAssertEqual(sink.snapshots[0].app.bundleId, "com.apple.Notes")
        XCTAssertEqual(sink.snapshots[0].root.ref, "e10")
        XCTAssertEqual(backend.observed.get(), [100, 300])

        // Switching to a blocked app: observation stops, one placeholder snapshot is sent, nothing is read.
        let capturesBefore = backend.captures.get().count
        backend.front.set(vaultApp)
        backend.emit(.appActivated, pid: 200)
        await waitUntil("placeholder snapshot") { sink.snapshots.count == 2 }
        XCTAssertEqual(sink.snapshots[1].root.ref, "e0")
        XCTAssertEqual(backend.observed.get(), [100, 300, nil])
        backend.emit(.valueChanged, pid: 200)
        _ = await service.flush()
        XCTAssertEqual(sink.snapshots.count, 2, "the placeholder is sent once")
        XCTAssertEqual(backend.captures.get().count, capturesBefore)
    }

    func testLargeChangeFallsBackToSnapshot() async throws {
        let (service, backend, sink, _) = makeService(options: AccessibilityServiceOptions(maxDiffWeight: 3))
        await service.startObserving(sink: sink)
        _ = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))
        backend.tree.set(node("e1", "AXApplication", children: (10..<20).map { node("e\($0)") }))
        _ = await service.flush()
        XCTAssertEqual(sink.snapshots.count, 1)
        XCTAssertTrue(sink.diffs.isEmpty)

        // A different root ref can never be a diff.
        backend.tree.set(node("e99", "AXApplication"))
        _ = await service.flush()
        XCTAssertEqual(sink.snapshots.count, 2)
    }

    func testStopObservingStopsPublishing() async throws {
        let (service, backend, sink, _) = makeService()
        await service.startObserving(sink: sink)
        _ = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))
        await service.stopObserving()
        XCTAssertNil(backend.handler.get())
        backend.tree.set(node("e1", "AXApplication"))
        let captures = backend.captures.get().count
        _ = await service.flush()
        XCTAssertTrue(sink.observations.get().isEmpty)
        XCTAssertEqual(backend.captures.get().count, captures, "nothing is read while not observing")
    }

    func testOtherScopesDoNotRebaseTheObservedChain() async throws {
        let (service, backend, sink, _) = makeService()
        await service.startObserving(sink: sink)
        let base = try await service.snapshot(AxSnapshotRequest(requestId: "r1", scope: .focusedWindow))
        _ = try await service.snapshot(AxSnapshotRequest(requestId: "r2", scope: .menuBar))
        backend.tree.set(node("e1", "AXApplication", children: [node("e2", "AXWindow", label: "Renamed")]))
        _ = await service.flush()
        XCTAssertEqual(sink.diffs.first?.baseSnapshotId, base.snapshotId)
    }
}

final class AXSettleDetectorTests: XCTestCase {
    private func makeDetector() -> (AXSettleDetector, AccessibilityService, FakeAXBackend, RecordingSink, ManualClock) {
        let backend = FakeAXBackend()
        let clock = ManualClock()
        let service = AccessibilityService(backend: backend, clock: clock)
        return (AXSettleDetector(service: service, clock: clock, quietMs: 120), service, backend, RecordingSink(), clock)
    }

    func testSettlesAfterQuietWindowWithoutActivity() async {
        let (detector, _, _, _, clock) = makeDetector()
        let start = clock.uptimeMs()
        let report = await detector.waitForSettle(actionId: "a1", timeoutMs: 3000)
        XCTAssertEqual(report.signal, .ax)
        XCTAssertEqual(report.durationMs, 120, accuracy: 0.5)
        XCTAssertEqual(clock.uptimeMs() - start, 120, accuracy: 0.5)
    }

    func testActivityExtendsTheWaitAndSettledDiffIsPublishedFirst() async throws {
        let (detector, service, backend, sink, clock) = makeDetector()
        await service.startObserving(sink: sink)
        let base = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))

        // UI activity 100 ms and 180 ms into the wait; the tree changes with it.
        let start = clock.uptimeMs()
        let sleeps = Locked(0)
        clock.onSleep.set { uptime, _ in
            let call = sleeps.update { value -> Int in
                value += 1
                return value
            }
            if call == 1 {
                service.activity.note(at: start + 100)
                service.activity.note(at: start + 180)
                backend.tree.set(node("e1", "AXApplication", children: [node("e2", "AXWindow", label: "Sent")]))
            }
            _ = uptime
        }
        let report = await detector.waitForSettle(actionId: "a1", timeoutMs: 3000)
        clock.onSleep.set(nil)

        XCTAssertEqual(report.signal, .ax)
        XCTAssertEqual(report.durationMs, 300, accuracy: 1, "quiet window restarts at the last activity (180 + 120)")
        let diff = try XCTUnwrap(sink.diffs.first, "the settled diff is published before the report returns")
        XCTAssertEqual(diff.baseSnapshotId, base.snapshotId)
        XCTAssertEqual(report.snapshotId, diff.snapshotId)
        XCTAssertGreaterThanOrEqual(report.settledAt, clock.now() - 1000)
    }

    func testTimesOutWhileTheScreenKeepsChanging() async {
        let (detector, service, _, _, clock) = makeDetector()
        clock.onSleep.set { uptime, ms in
            // Something changes just before every wake-up.
            service.activity.note(at: uptime + Double(ms) - 1)
        }
        let report = await detector.waitForSettle(actionId: nil, timeoutMs: 500)
        clock.onSleep.set(nil)
        XCTAssertEqual(report.signal, .timeout)
        XCTAssertGreaterThanOrEqual(report.durationMs, 500)
        XCTAssertLessThan(report.durationMs, 700)
    }

    func testReportsCurrentSnapshotIdWhenNothingChanged() async throws {
        let (detector, service, _, sink, _) = makeDetector()
        await service.startObserving(sink: sink)
        let base = try await service.snapshot(AxSnapshotRequest(requestId: "r1"))
        let report = await detector.waitForSettle(actionId: "a1", timeoutMs: 1000)
        XCTAssertEqual(report.snapshotId, base.snapshotId)
        XCTAssertTrue(sink.observations.get().isEmpty)
    }

    func testCancellationReturnsPromptlyWithoutCapturing() async {
        let (detector, _, backend, _, _) = makeDetector()
        let task = Task { () -> SettleReport in
            // Cancel from inside so the wait always starts in a cancelled task.
            withUnsafeCurrentTask { $0?.cancel() }
            return await detector.waitForSettle(actionId: "a1", timeoutMs: 3000)
        }
        let report = await task.value
        XCTAssertEqual(report.signal, .timeout)
        XCTAssertTrue(backend.captures.get().isEmpty)
    }

    func testOldActivityDoesNotShortenTheWindow() async {
        let (detector, service, _, _, clock) = makeDetector()
        service.activity.note(at: clock.uptimeMs() - 5000)
        let report = await detector.waitForSettle(actionId: "a1", timeoutMs: 3000)
        XCTAssertEqual(report.durationMs, 120, accuracy: 0.5)
        service.noteActivity()
        XCTAssertEqual(service.activity.lastActivityUptimeMs, clock.uptimeMs())
    }
}
