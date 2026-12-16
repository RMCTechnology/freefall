import Foundation
import XCTest
@testable import FreefallAppKit
import FreefallControl
import FreefallCore

final class AXTreeTrackerTests: XCTestCase {
    func testSnapshotThenDiffs() async {
        let tracker = AXTreeTracker(capacity: 2)
        let snapshot = AXSnapshot(snapshotId: "s1", app: mailApp, root: sampleTree(), capturedAt: 1, truncated: false)
        await tracker.ingest(snapshot)
        let diff = AXDiff(snapshotId: "s2", baseSnapshotId: "s1", changes: [.update(ref: "e5", patch: AXNodePatch(label: "Send now"))], capturedAt: 2)
        let tree = await tracker.ingest(.diff(diff, requestId: nil))
        XCTAssertEqual(tree?.find(ref: "e5")?.label, "Send now")
        let current = await tracker.current
        XCTAssertEqual(current?.find(ref: "e5")?.label, "Send now")
        let app = await tracker.currentApp
        XCTAssertEqual(app, mailApp)

        let unknownBase = AXDiff(snapshotId: "s9", baseSnapshotId: "nope", changes: [], capturedAt: 3)
        let missing = await tracker.ingest(.diff(unknownBase, requestId: nil))
        XCTAssertNil(missing)

        // Capacity 2: s1 is evicted after s3.
        let s3 = AXDiff(snapshotId: "s3", baseSnapshotId: "s2", changes: [.remove(ref: "e6")], capturedAt: 4)
        let third = await tracker.ingest(.diff(s3, requestId: nil))
        XCTAssertNil(third?.find(ref: "e6"))
        let fromEvicted = await tracker.ingest(.diff(AXDiff(snapshotId: "s4", baseSnapshotId: "s1", changes: [], capturedAt: 5), requestId: nil))
        XCTAssertNil(fromEvicted)

        await tracker.reset()
        let afterReset = await tracker.current
        XCTAssertNil(afterReset)
    }

    func testObservedReaderReportsTreesAndForwards() async throws {
        let base = FakeAccessibility()
        let trees = Locked<[AXNode]>([])
        let reader = ObservedAccessibilityReader(base: base) { tree in trees.update { $0.append(tree) } }

        let snapshot = try await reader.snapshot(AxSnapshotRequest(requestId: "r1"))
        XCTAssertEqual(snapshot.snapshotId, "ax-1")
        XCTAssertEqual(trees.get().count, 1)

        let downstream = RecordingObservationSink()
        await reader.startObserving(sink: downstream)
        let sink = try XCTUnwrap(base.sink.get())
        let diff = AXDiff(snapshotId: "ax-2", baseSnapshotId: "ax-1", changes: [.remove(ref: "e6")], capturedAt: 2)
        await sink.publishObservation(.diff(diff, requestId: nil))
        XCTAssertEqual(downstream.received.get().count, 1, "observations are forwarded unchanged")
        XCTAssertEqual(trees.get().count, 2)
        XCTAssertNil(trees.get().last?.find(ref: "e6"))

        // Regions to redact follow the tree: the secure field disappears with it.
        XCTAssertEqual(SensitiveRegionPolicy.regions(for: trees.get()[0]).count, 1)
        XCTAssertEqual(SensitiveRegionPolicy.regions(for: trees.get()[0]).first?.kind, .secureField)
        XCTAssertTrue(SensitiveRegionPolicy.regions(for: trees.get()[1]).isEmpty)

        let node = await reader.node(ref: "e5")
        XCTAssertEqual(node?.label, "Send")
        await reader.stopObserving()
        XCTAssertEqual(base.stops.get(), 1)
    }

    func testFrameRequestingSettleDetector() async {
        let base = FakeSettle()
        let reports = Locked<[SettleReport]>([])
        let detector = FrameRequestingSettleDetector(base: base) { report in reports.update { $0.append(report) } }
        let report = await detector.waitForSettle(actionId: "a1", timeoutMs: 1000)
        XCTAssertEqual(report.snapshotId, "ax-settled")
        XCTAssertEqual(base.calls.get(), 1)
        XCTAssertEqual(reports.get(), [report])
    }
}

final class SessionConfigurationFactoryTests: XCTestCase {
    private let client = ClientInfo(appVersion: "0.1.0", osVersion: "14.6")
    private let capabilities = ClientCapabilities(accessibility: true, screenRecording: false, microphone: true)

    func testBuildsConfiguration() async throws {
        let settings = configuredSettings {
            $0.language = .tr
            $0.gatewayURL = "gw.example.com"
            $0.appBlocklist = ["com.1password.1password"]
        }
        let configuration = try SessionConfigurationFactory.make(settings: settings, tokenStore: InMemoryTokenStore(token: "tok"), mode: .teach, client: client, capabilities: capabilities)
        XCTAssertEqual(configuration.endpoint.url.absoluteString, "wss://gw.example.com/v1/session")
        XCTAssertEqual(configuration.workspaceId, "ws_demo")
        XCTAssertEqual(configuration.locale, .tr)
        XCTAssertEqual(configuration.mode, .teach)
        XCTAssertEqual(configuration.appPolicy.appBlocklist, ["com.1password.1password"])
        let token = try await configuration.authTokenProvider()
        XCTAssertEqual(token, "tok")
        XCTAssertEqual(SessionConfigurationFactory.controllerOptions().escapeTwiceWindowMs, ControlDefaults.doubleEscapeWindowMs)
    }

    func testFailures() {
        XCTAssertThrowsError(try SessionConfigurationFactory.make(settings: AppSettings(), tokenStore: InMemoryTokenStore(token: "t"), mode: .act, client: client, capabilities: capabilities)) {
            XCTAssertEqual($0 as? SessionStartFailure, .notConfigured)
        }
        XCTAssertThrowsError(try SessionConfigurationFactory.make(settings: configuredSettings(), tokenStore: InMemoryTokenStore(), mode: .act, client: client, capabilities: capabilities)) {
            XCTAssertEqual($0 as? SessionStartFailure, .missingToken)
        }
    }

    func testContentFreeErrorDescription() {
        XCTAssertEqual(ErrorDescription.contentFree(SessionStartFailure.connectFailed("secret screen text")), "SessionStartFailure.connectFailed")
        XCTAssertEqual(ErrorDescription.contentFree(SessionStartFailure.missingToken), "SessionStartFailure.missingToken")
        XCTAssertEqual(ErrorDescription.contentFree(MockNetworkError()), "MockNetworkError")
    }
}
