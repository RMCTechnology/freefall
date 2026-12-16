import XCTest
import FreefallCore
@testable import FreefallCapture

final class FrameStreamEngineTests: XCTestCase {
    /// 100x50 points captured at Retina 2x into 200x100 pixels.
    private let geometry = CaptureGeometry(region: ScreenRect(x: 100, y: 200, w: 100, h: 50), displayId: 1)

    private func frame(_ value: UInt8 = 200, capturedAt: Timestamp? = nil) -> CapturedFrame {
        CapturedFrame(buffer: PixelBufferBGRA(width: 200, height: 100, blue: value, green: value, red: value), geometry: geometry, capturedAt: capturedAt)
    }

    private func makeEngine(
        encoder: FakeEncoder = FakeEncoder(),
        clock: ManualClock = ManualClock(),
        options: FrameEngineOptions = FrameEngineOptions(redactionPaddingPoints: 0)
    ) -> FrameStreamEngine {
        FrameStreamEngine(encoder: encoder, clock: clock, options: options)
    }

    func testInactiveUntilStarted() async {
        let engine = makeEngine()
        let outcome = await engine.ingest(frame())
        XCTAssertEqual(outcome, .inactive)
        let requested = await engine.requestFrame()
        XCTAssertEqual(requested, .inactive)
    }

    func testFirstFrameSentWithMetadata() async throws {
        let clock = ManualClock()
        let encoder = FakeEncoder()
        let engine = makeEngine(encoder: encoder, clock: clock)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(), sink: sink)
        await engine.setApp(AppContext(bundleId: "com.example.paint", name: "Paint", pid: 42))

        let outcome = await engine.ingest(frame(capturedAt: 1_700_000_000_000))
        guard case .sent(let meta) = outcome else { return XCTFail("expected sent, got \(outcome)") }
        XCTAssertEqual(meta.frameSeq, 0)
        XCTAssertEqual(meta.capturedAt, 1_700_000_000_000)
        XCTAssertEqual(meta.width, 200)
        XCTAssertEqual(meta.height, 100)
        XCTAssertEqual(meta.scale, 2, accuracy: 1e-9)
        XCTAssertEqual(meta.displayId, 1)
        XCTAssertEqual(meta.region, geometry.region)
        XCTAssertEqual(meta.app?.bundleId, "com.example.paint")
        XCTAssertEqual(meta.requestId, "req-1")
        XCTAssertEqual(meta.changeRatio, 1)
        XCTAssertEqual(meta.maskedRegions, [])
        XCTAssertEqual(meta.byteLength, 6000) // 10_000 * initial quality 0.6
        XCTAssertEqual(sink.count, 1)
        XCTAssertEqual(sink.frames.value[0].jpeg.count, meta.byteLength)
        XCTAssertEqual(encoder.calls.value.first?.quality ?? 0, 0.6, accuracy: 1e-9)
        let stats = await engine.stats
        XCTAssertEqual(stats.framesSent, 1)
        XCTAssertEqual(stats.bytesSent, 6000)
    }

    func testUnchangedFramesAreNotSent() async {
        let clock = ManualClock()
        let encoder = FakeEncoder()
        let engine = makeEngine(encoder: encoder, clock: clock)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(), sink: sink)
        _ = await engine.ingest(frame())
        clock.advance(by: 500)
        let outcome = await engine.ingest(frame())
        XCTAssertEqual(outcome, .unchanged)
        XCTAssertEqual(sink.count, 1)
        XCTAssertEqual(encoder.calls.value.count, 1, "unchanged frames must not be encoded")
    }

    func testChangeWithinIntervalIsDeferredThenFlushed() async {
        let clock = ManualClock()
        let engine = makeEngine(clock: clock)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(fps: 5), sink: sink)
        _ = await engine.ingest(frame(200))
        clock.advance(by: 50)
        let outcome = await engine.ingest(frame(20))
        XCTAssertEqual(outcome, .deferred(untilMs: 10_200))
        XCTAssertEqual(sink.count, 1)
        let sleeping = await eventually { clock.pendingSleepers == 1 }
        XCTAssertTrue(sleeping)
        clock.advance(by: 150)
        let flushed = await eventually { sink.count == 2 }
        XCTAssertTrue(flushed)
        XCTAssertEqual(sink.frames.value.last?.meta.frameSeq, 1)
        XCTAssertEqual(sink.frames.value.last?.meta.changeRatio, 1)
    }

    func testRequestSendsUnchangedFrame() async {
        let clock = ManualClock()
        let engine = makeEngine(clock: clock)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(fps: 10), sink: sink)
        let early = await engine.requestFrame()
        XCTAssertEqual(early, .awaitingCapture)
        _ = await engine.ingest(frame())
        clock.advance(by: 1000)
        let outcome = await engine.requestFrame()
        guard case .sent(let meta) = outcome else { return XCTFail("expected sent, got \(outcome)") }
        XCTAssertEqual(meta.changeRatio, 0)
        XCTAssertEqual(meta.frameSeq, 1)
        XCTAssertEqual(sink.count, 2)
    }

    func testSensitiveRegionsAreBlackedOutBeforeEncoding() async {
        let encoder = FakeEncoder()
        let engine = makeEngine(encoder: encoder)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(), sink: sink)
        // Password field at global (110, 210) 20x10 points -> pixels (20, 20) 40x20.
        await engine.setSensitiveRegions([SensitiveRegion(rect: ScreenRect(x: 110, y: 210, w: 20, h: 10), kind: .secureField)])
        await engine.setBlockedWindowRegions([ScreenRect(x: 180, y: 200, w: 500, h: 500)])
        let outcome = await engine.ingest(frame(200))
        guard case .sent(let meta) = outcome else { return XCTFail("expected sent") }

        let encoded = encoder.calls.value[0].buffer
        XCTAssertEqual(encoded.pixel(x: 20, y: 20).red, 0)
        XCTAssertEqual(encoded.pixel(x: 59, y: 39).red, 0)
        XCTAssertEqual(encoded.pixel(x: 60, y: 40).red, 200)
        XCTAssertEqual(encoded.pixel(x: 19, y: 20).red, 200)
        // Blocked window covers x >= 180 points -> pixels >= 160.
        XCTAssertEqual(encoded.pixel(x: 160, y: 0).red, 0)
        XCTAssertEqual(encoded.pixel(x: 199, y: 99).red, 0)
        XCTAssertEqual(encoded.pixel(x: 159, y: 99).red, 200)
        XCTAssertEqual(meta.maskedRegions, [
            ScreenRect(x: 110, y: 210, w: 20, h: 10),
            ScreenRect(x: 180, y: 200, w: 20, h: 50),
        ])
    }

    func testRegionsAddedLaterAreAppliedToRetainedFrame() async {
        let clock = ManualClock()
        let encoder = FakeEncoder()
        let engine = makeEngine(encoder: encoder, clock: clock)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(), sink: sink)
        _ = await engine.ingest(frame(200))
        await engine.setSensitiveRegions([SensitiveRegion(rect: ScreenRect(x: 100, y: 200, w: 10, h: 10), kind: .markedSensitive)])
        clock.advance(by: 1000)
        // The newly masked area is a significant change on its own.
        let outcome = await engine.requestFrame()
        guard case .sent(let meta) = outcome else { return XCTFail("expected sent, got \(outcome)") }
        XCTAssertEqual(encoder.calls.value.last?.buffer.pixel(x: 5, y: 5).red, 0)
        XCTAssertEqual(meta.maskedRegions, [ScreenRect(x: 100, y: 200, w: 10, h: 10)])
    }

    func testChangesInsideMaskedAreaDoNotTriggerFrames() async {
        let clock = ManualClock()
        let engine = makeEngine(clock: clock)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(), sink: sink)
        await engine.setSensitiveRegions([SensitiveRegion(rect: geometry.region, kind: .secureField)])
        _ = await engine.ingest(frame(200))
        clock.advance(by: 1000)
        let outcome = await engine.ingest(frame(10))
        XCTAssertEqual(outcome, .unchanged)
    }

    func testFailsClosedOnUnknownSecureFieldPosition() async {
        let encoder = FakeEncoder()
        let engine = makeEngine(encoder: encoder)
        await engine.start(makeStreamConfiguration(), sink: RecordingSink())
        await engine.setSensitiveRegions([SensitiveRegion(rect: ScreenRect(x: .nan, y: 0, w: 10, h: 10), kind: .secureField)])
        _ = await engine.ingest(frame(200))
        let buffer = encoder.calls.value[0].buffer
        XCTAssertTrue(buffer.bytes.enumerated().allSatisfy { $0.offset % 4 == 3 || $0.element == 0 })
    }

    func testBlocklistedFrontmostAppDropsFrames() async {
        let encoder = FakeEncoder()
        let engine = makeEngine(encoder: encoder)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(masked: ["com.bank.app"]), sink: sink)
        await engine.setApp(AppContext(bundleId: "com.bank.app", name: "Bank", pid: 9))
        let outcome = await engine.ingest(frame())
        XCTAssertEqual(outcome, .dropped(.blockedApp))
        XCTAssertEqual(sink.count, 0)
        XCTAssertTrue(encoder.calls.value.isEmpty)
        await engine.setApp(AppContext(bundleId: "com.example.ok", name: "Ok", pid: 10))
        let next = await engine.ingest(frame())
        if case .sent = next {} else { XCTFail("expected sent, got \(next)") }
    }

    func testOversizedFrameIsReencodedSmaller() async {
        // 300_000 bytes at quality 1: quality 0.6 gives 180_000 > the 100_000 limit.
        let encoder = FakeEncoder(bytesPerQuality: 300_000)
        let engine = makeEngine(encoder: encoder)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(maxFrameBytes: 100_020), sink: sink)
        let outcome = await engine.ingest(frame())
        guard case .sent(let meta) = outcome else { return XCTFail("expected sent, got \(outcome)") }
        XCTAssertLessThanOrEqual(meta.byteLength, 100_000)
        XCTAssertEqual(encoder.calls.value.count, 2)
        XCTAssertLessThan(encoder.calls.value[1].quality, encoder.calls.value[0].quality)
    }

    func testFrameThatCannotShrinkIsDroppedAndResolutionReduced() async {
        let encoder = FakeEncoder(size: { _ in 500_000 })
        let engine = makeEngine(encoder: encoder)
        let scales = Box<[Double]>([])
        await engine.setResolutionScaleHandler { scale in scales.update { $0.append(scale) } }
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(), sink: sink)
        let outcome = await engine.ingest(frame())
        XCTAssertEqual(outcome, .dropped(.tooLarge))
        XCTAssertEqual(sink.count, 0)
        XCTAssertEqual(scales.value.count, 1)
        XCTAssertLessThan(scales.value.first ?? 1, 1)
        let scale = await engine.resolutionScale
        XCTAssertLessThan(scale, 1)
    }

    func testEncodingFailureDropsFrame() async {
        let encoder = FakeEncoder()
        encoder.failure.set(true)
        let engine = makeEngine(encoder: encoder)
        await engine.start(makeStreamConfiguration(), sink: RecordingSink())
        let outcome = await engine.ingest(frame())
        XCTAssertEqual(outcome, .dropped(.encodingFailed))
    }

    func testBitrateCapDefersFrames() async {
        let clock = ManualClock()
        // 60_000 bytes per frame at quality 0.6; cap 800 kbps = 100_000 bytes / s.
        let encoder = FakeEncoder(bytesPerQuality: 100_000)
        let engine = makeEngine(encoder: encoder, clock: clock)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(fps: 10, maxVideoKbps: 800), sink: sink)
        _ = await engine.ingest(frame(200))
        clock.advance(by: 200)
        let outcome = await engine.ingest(frame(10))
        guard case .deferred(let until) = outcome else { return XCTFail("expected deferred, got \(outcome)") }
        XCTAssertGreaterThan(until, clock.uptimeMs())
        XCTAssertEqual(sink.count, 1)
        let sleeping = await eventually { clock.pendingSleepers == 1 }
        XCTAssertTrue(sleeping)
        clock.advance(by: until - clock.uptimeMs())
        let flushed = await eventually { sink.count == 2 }
        XCTAssertTrue(flushed)
        let total = sink.frames.value.reduce(0) { $0 + $1.jpeg.count }
        XCTAssertGreaterThan(total, 0)
    }

    func testRestartResetsStateAndStopReleasesFrame() async {
        let clock = ManualClock()
        let engine = makeEngine(clock: clock)
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(), sink: sink)
        _ = await engine.ingest(frame())
        await engine.start(makeStreamConfiguration(fps: 2), sink: sink)
        // First frame after a restart is always sent, even if identical.
        let outcome = await engine.ingest(frame())
        guard case .sent(let meta) = outcome else { return XCTFail("expected sent") }
        XCTAssertEqual(meta.frameSeq, 1, "frame sequence keeps increasing across restarts")
        await engine.stop()
        let active = await engine.isActive
        XCTAssertFalse(active)
        let afterStop = await engine.requestFrame()
        XCTAssertEqual(afterStop, .inactive)
    }

    func testInvalidGeometryDropped() async {
        let engine = makeEngine()
        await engine.start(makeStreamConfiguration(), sink: RecordingSink())
        let bad = CapturedFrame(
            buffer: PixelBufferBGRA(width: 4, height: 4),
            geometry: CaptureGeometry(region: ScreenRect(x: 0, y: 0, w: 0, h: 10), displayId: 1)
        )
        let outcome = await engine.ingest(bad)
        XCTAssertEqual(outcome, .dropped(.invalidFrame))
    }

    func testHeartbeatResendsWithoutChanges() async {
        let clock = ManualClock()
        let engine = makeEngine(clock: clock, options: FrameEngineOptions(redactionPaddingPoints: 0, heartbeatMs: 2000))
        let sink = RecordingSink()
        await engine.start(makeStreamConfiguration(), sink: sink)
        _ = await engine.ingest(frame())
        let sleeping = await eventually { clock.pendingSleepers == 1 }
        XCTAssertTrue(sleeping)
        clock.advance(by: 2000)
        let resent = await eventually { sink.count == 2 }
        XCTAssertTrue(resent)
    }

    func testCapturedAtDefaultsToClock() async {
        let clock = ManualClock()
        let engine = makeEngine(clock: clock)
        await engine.start(makeStreamConfiguration(), sink: RecordingSink())
        let outcome = await engine.ingest(frame())
        guard case .sent(let meta) = outcome else { return XCTFail("expected sent") }
        XCTAssertEqual(meta.capturedAt, clock.now())
    }
}

final class LatestValueMailboxTests: XCTestCase {
    func testDeliversLatestAndDropsIntermediate() async {
        let received = Box<[Int]>([])
        let gate = Box<Bool>(false)
        let mailbox = LatestValueMailbox<Int> { value in
            received.update { $0.append(value) }
            // Block the first delivery until the test releases it.
            while value == 1 && !gate.value { try? await Task.sleep(nanoseconds: 1_000_000) }
        }
        mailbox.post(1)
        let firstDelivered = await eventually { received.value == [1] }
        XCTAssertTrue(firstDelivered)
        mailbox.post(2)
        mailbox.post(3)
        mailbox.post(4)
        gate.set(true)
        let drained = await eventually { received.value == [1, 4] }
        XCTAssertTrue(drained, "got \(received.value)")
        XCTAssertEqual(mailbox.droppedCount, 2)
        mailbox.post(5)
        let fifth = await eventually { received.value == [1, 4, 5] }
        XCTAssertTrue(fifth)
    }

    func testClosedMailboxIgnoresValues() async {
        let received = Box<[Int]>([])
        let mailbox = LatestValueMailbox<Int> { value in received.update { $0.append(value) } }
        mailbox.close()
        mailbox.post(1)
        try? await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertEqual(received.value, [])
    }
}

final class ScreenStreamerFactoryTests: XCTestCase {
    func testUnsupportedStreamerThrows() async {
        let streamer = UnsupportedScreenStreamer()
        do {
            try await streamer.start(makeStreamConfiguration(), sink: RecordingSink())
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? ScreenCaptureError, .unsupportedPlatform)
        }
        await streamer.stop()
    }

    func testFactoryMatchesPlatform() {
        let streamer = ScreenCapture.makeStreamer()
        #if os(macOS)
        XCTAssertTrue(streamer is ScreenCaptureKitStreamer)
        #else
        XCTAssertTrue(streamer is UnsupportedScreenStreamer)
        #endif
    }

    func testErrorsAreContentFree() {
        XCTAssertEqual(ScreenCaptureError.permissionDenied.description, "screen recording permission not granted")
    }
}
