import XCTest
import FreefallCore
@testable import FreefallCapture

final class LumaChangeDetectorTests: XCTestCase {
    private func image(_ width: Int, _ height: Int, _ value: UInt8 = 100) -> [UInt8] {
        [UInt8](repeating: value, count: width * height)
    }

    func testNoBaselineOrSizeChangeIsFullChange() {
        let detector = LumaChangeDetector()
        let a = LumaImage(width: 4, height: 4, pixels: image(4, 4))!
        XCTAssertEqual(detector.compare(a, to: nil).changeRatio, 1)
        XCTAssertTrue(detector.compare(a, to: nil).isSignificant)
        let b = LumaImage(width: 2, height: 8, pixels: image(2, 8))!
        XCTAssertTrue(detector.compare(a, to: b).isSignificant)
    }

    func testIdenticalAndNoisyFramesAreNotSignificant() {
        let detector = LumaChangeDetector()
        let base = LumaImage(width: 100, height: 100, pixels: image(100, 100))!
        XCTAssertFalse(detector.compare(base, to: base).isSignificant)
        // Every pixel moves by a little (below the threshold).
        let noisy = LumaImage(width: 100, height: 100, pixels: image(100, 100, 110))!
        let result = detector.compare(noisy, to: base)
        XCTAssertEqual(result.changedPixels, 0)
        XCTAssertFalse(result.isSignificant)
    }

    func testSmallBlinkIgnoredButRealChangeDetected() {
        let detector = LumaChangeDetector(configuration: .init(pixelThreshold: 16, minChangeRatio: 0.01, minChangedPixels: 4))
        let base = LumaImage(width: 100, height: 100, pixels: image(100, 100))!
        var caret = image(100, 100)
        caret[0] = 255
        caret[100] = 255
        let blink = detector.compare(LumaImage(width: 100, height: 100, pixels: caret)!, to: base)
        XCTAssertEqual(blink.changedPixels, 2)
        XCTAssertFalse(blink.isSignificant)

        var typed = image(100, 100)
        for i in 0..<5 { typed[i] = 0 }
        let word = detector.compare(LumaImage(width: 100, height: 100, pixels: typed)!, to: base)
        XCTAssertTrue(word.isSignificant)
        XCTAssertEqual(word.changeRatio, 0.0005, accuracy: 1e-9)

        var big = image(100, 100)
        for i in 0..<2000 { big[i] = 0 }
        let large = detector.compare(LumaImage(width: 100, height: 100, pixels: big)!, to: base)
        XCTAssertEqual(large.changeRatio, 0.2, accuracy: 1e-9)
        XCTAssertTrue(large.isSignificant)
    }
}

final class BitrateControllerTests: XCTestCase {
    func testWindowBudgetMatchesTwoMbps() {
        let controller = BitrateController()
        XCTAssertEqual(controller.configuration.maxKbps, 2000)
        XCTAssertEqual(controller.windowBudgetBytes, 250_000)
    }

    func testHardCapOverSlidingWindow() {
        var controller = BitrateController(configuration: .init(maxKbps: 800)) // 100_000 bytes / s
        XCTAssertTrue(controller.canSend(bytes: 60_000, atMs: 0))
        controller.record(frameBytes: 60_000, atMs: 0, fpsCap: 10)
        XCTAssertTrue(controller.canSend(bytes: 40_000, atMs: 100))
        XCTAssertFalse(controller.canSend(bytes: 40_001, atMs: 100))
        controller.record(frameBytes: 30_000, atMs: 500, fpsCap: 10)
        XCTAssertEqual(controller.bytesInWindow(atMs: 900), 90_000)
        XCTAssertEqual(controller.observedKbps(atMs: 900), 720, accuracy: 1e-9)
        // Needs the first frame to leave the window.
        XCTAssertFalse(controller.canSend(bytes: 50_000, atMs: 900))
        let at = controller.earliestSendTime(bytes: 50_000, atMs: 900)!
        XCTAssertEqual(at, 1001)
        XCTAssertTrue(controller.canSend(bytes: 50_000, atMs: at))
        // Needs both frames gone.
        XCTAssertEqual(controller.earliestSendTime(bytes: 90_000, atMs: 900), 1501)
        // Never fits.
        XCTAssertNil(controller.earliestSendTime(bytes: 100_001, atMs: 900))
        XCTAssertFalse(controller.canSend(bytes: 100_001, atMs: 10_000))
        XCTAssertEqual(controller.earliestSendTime(bytes: 10, atMs: 900), 900)
    }

    func testSustainedMaxRateNeverExceedsCap() {
        var controller = BitrateController()
        var sent: [(Double, Int)] = []
        var t = 0.0
        // Encoder output shrinks with quality: 400 kB at quality 1.
        while t < 20_000 {
            let size = Int(400_000 * controller.quality * controller.resolutionScale * controller.resolutionScale)
            if controller.canSend(bytes: size, atMs: t) {
                controller.record(frameBytes: size, atMs: t, fpsCap: 10)
                sent.append((t, size))
            } else {
                controller.noteThrottled(atMs: t)
            }
            t += 100
        }
        for (start, _) in sent {
            let inWindow = sent.filter { $0.0 >= start && $0.0 < start + 1000 }.reduce(0) { $0 + $1.1 }
            XCTAssertLessThanOrEqual(inWindow, 250_000)
        }
        XCTAssertGreaterThan(sent.count, 50)
        XCTAssertLessThan(controller.resolutionScale, 1)
    }

    func testThrottlingAdjustsAtMostOncePerQuarterWindow() {
        var controller = BitrateController(configuration: .init(initialQuality: 0.6, minQuality: 0.3, qualityStep: 0.05))
        controller.noteThrottled(atMs: 0)
        controller.noteThrottled(atMs: 100)
        XCTAssertEqual(controller.quality, 0.55, accuracy: 1e-9)
        controller.noteThrottled(atMs: 250)
        XCTAssertEqual(controller.quality, 0.5, accuracy: 1e-9)
        var t = 500.0
        while controller.quality > 0.3 + 1e-9 { controller.noteThrottled(atMs: t); t += 250 }
        controller.noteThrottled(atMs: t)
        XCTAssertEqual(controller.resolutionScale, 0.85, accuracy: 1e-9)
    }

    func testQualityDropsOnLargeFramesThenResolution() {
        var controller = BitrateController(configuration: .init(maxKbps: 2000, initialQuality: 0.6, minQuality: 0.3))
        // Target at 10 fps recent rate is ~25 kB; send 10 big frames in one second.
        var t = 0.0
        for _ in 0..<10 {
            controller.record(frameBytes: 80_000, atMs: t, fpsCap: 10)
            t += 100
        }
        XCTAssertEqual(controller.quality, 0.3, accuracy: 1e-9)
        XCTAssertLessThan(controller.resolutionScale, 1)
        XCTAssertGreaterThanOrEqual(controller.resolutionScale, 0.5)
    }

    func testRecoversWhenFramesAreSmall() {
        var controller = BitrateController(configuration: .init(initialQuality: 0.3, minQuality: 0.3, maxQuality: 0.8))
        controller.noteOversizedFrame()
        let reduced = controller.resolutionScale
        XCTAssertLessThan(reduced, 1)
        var t = 0.0
        for _ in 0..<40 {
            controller.record(frameBytes: 1_000, atMs: t, fpsCap: 2)
            t += 500
        }
        XCTAssertEqual(controller.resolutionScale, 1, accuracy: 1e-9)
        XCTAssertEqual(controller.quality, 0.8, accuracy: 1e-9)
    }

    func testTargetFrameBytesUsesRecentRateWithinBounds() {
        var controller = BitrateController()
        // No history: assume the minimum rate (2 fps) -> 125 kB.
        XCTAssertEqual(controller.targetFrameBytes(fpsCap: 10, atMs: 0), 125_000)
        for i in 0..<10 { controller.record(frameBytes: 10_000, atMs: Double(i) * 100, fpsCap: 10) }
        XCTAssertEqual(controller.targetFrameBytes(fpsCap: 10, atMs: 950), 25_000)
        XCTAssertEqual(controller.targetFrameBytes(fpsCap: 5, atMs: 950), 50_000)
    }
}

final class FrameSchedulerTests: XCTestCase {
    func testClampsFps() {
        XCTAssertEqual(FrameScheduler(fps: 0).fps, 2)
        XCTAssertEqual(FrameScheduler(fps: 60).fps, 10)
        XCTAssertEqual(FrameScheduler(fps: 5).minIntervalMs, 200)
    }

    func testFirstFrameAlwaysDueThenOnlyOnChange() {
        var scheduler = FrameScheduler(fps: 5)
        XCTAssertEqual(scheduler.evaluate(changed: false, nowMs: 0), .emit)
        scheduler.didEmit(atMs: 0)
        XCTAssertEqual(scheduler.evaluate(changed: false, nowMs: 1000), .skip)
        XCTAssertEqual(scheduler.evaluate(changed: true, nowMs: 100), .wait(untilMs: 200))
        XCTAssertEqual(scheduler.evaluate(changed: true, nowMs: 200), .emit)
    }

    func testRequestBypassesChangeDetectionButNotRate() {
        var scheduler = FrameScheduler(fps: 10)
        scheduler.didEmit(atMs: 0)
        scheduler.requestFrame()
        XCTAssertEqual(scheduler.evaluate(changed: false, nowMs: 50), .wait(untilMs: 100))
        XCTAssertEqual(scheduler.evaluate(changed: false, nowMs: 120), .emit)
        scheduler.didEmit(atMs: 120)
        XCTAssertFalse(scheduler.requestPending)
        XCTAssertEqual(scheduler.evaluate(changed: false, nowMs: 500), .skip)
    }

    func testHeartbeat() {
        var scheduler = FrameScheduler(fps: 2, heartbeatMs: 3000)
        XCTAssertNil(scheduler.nextHeartbeatMs)
        scheduler.didEmit(atMs: 1000)
        XCTAssertEqual(scheduler.nextHeartbeatMs, 4000)
        XCTAssertEqual(scheduler.evaluate(changed: false, nowMs: 3999), .skip)
        XCTAssertEqual(scheduler.evaluate(changed: false, nowMs: 4000), .emit)
        XCTAssertNil(FrameScheduler(fps: 2, heartbeatMs: 0).heartbeatMs)
    }

    func testResetMakesNextFrameDue() {
        var scheduler = FrameScheduler(fps: 2)
        scheduler.didEmit(atMs: 0)
        scheduler.reset()
        XCTAssertEqual(scheduler.evaluate(changed: false, nowMs: 1), .emit)
        scheduler.setFps(4)
        XCTAssertEqual(scheduler.fps, 4)
    }
}

final class ScreenFrameTests: XCTestCase {
    func testMediaFrameUsesSharedHeader() throws {
        let meta = FrameMeta(
            frameSeq: 7, capturedAt: 1_700_000_000_123, width: 2, height: 2, scale: 1, displayId: 1,
            region: ScreenRect(x: 0, y: 0, w: 2, h: 2), byteLength: 0
        )
        let frame = ScreenFrame(meta: meta, jpeg: Data([0xFF, 0xD8, 0xFF, 0xD9]))
        XCTAssertEqual(frame.meta.byteLength, 4)
        let encoded = try frame.mediaFrame.encoded()
        XCTAssertEqual(encoded.count, BinaryFraming.headerBytes + 4)
        let decoded = try MediaFrame.decode(encoded)
        XCTAssertEqual(decoded.kind, .videoJPEG)
        XCTAssertEqual(decoded.seq, 7)
        XCTAssertEqual(decoded.streamId, ScreenFrame.videoStreamId)
        XCTAssertEqual(decoded.timestamp, 1_700_000_000_123)
        XCTAssertEqual(decoded.payload, Data([0xFF, 0xD8, 0xFF, 0xD9]))
        XCTAssertEqual(ScreenFrame.maxPayloadBytes(maxFrameBytes: 100), 80)
        XCTAssertEqual(ScreenFrame.maxPayloadBytes(maxFrameBytes: 10), 0)
    }
}
