import XCTest
@testable import FreefallControl
import FreefallAX
import FreefallCore

final class MovementThresholdFilterTests: XCTestCase {
    func testJitterBelowThresholdIsIgnored() {
        var filter = MovementThresholdFilter(thresholdPoints: 4, windowMs: 250)
        // A resting hand: +-1 pt wobble, net displacement ~0.
        for i in 0..<50 {
            let d: Double = i.isMultiple(of: 2) ? 1 : -1
            XCTAssertFalse(filter.register(dx: d, dy: -d, at: Double(i * 8)))
        }
        XCTAssertLessThan(filter.accumulatedDistance, 4)
    }

    func testDeliberateMoveTriggersAndResets() {
        var filter = MovementThresholdFilter(thresholdPoints: 4, windowMs: 250)
        XCTAssertFalse(filter.register(dx: 1.5, dy: 0, at: 0))
        XCTAssertFalse(filter.register(dx: 1.5, dy: 0, at: 8))
        XCTAssertTrue(filter.register(dx: 0, dy: 3, at: 16)) // sqrt(9 + 9) > 4
        XCTAssertEqual(filter.accumulatedDistance, 0)
    }

    func testSingleLargeDeltaTriggersImmediately() {
        var filter = MovementThresholdFilter(thresholdPoints: 4)
        XCTAssertTrue(filter.register(dx: -12, dy: 0, at: 0))
    }

    func testPauseLongerThanWindowRestartsMeasurement() {
        var filter = MovementThresholdFilter(thresholdPoints: 4, windowMs: 100)
        XCTAssertFalse(filter.register(dx: 3, dy: 0, at: 0))
        XCTAssertFalse(filter.register(dx: 3, dy: 0, at: 500)) // previous 3 pt forgotten
        XCTAssertTrue(filter.register(dx: 3, dy: 0, at: 550))
    }

    func testNonFiniteDeltasIgnored() {
        var filter = MovementThresholdFilter(thresholdPoints: 1)
        XCTAssertFalse(filter.register(dx: .nan, dy: 0, at: 0))
        XCTAssertFalse(filter.register(dx: .infinity, dy: 0, at: 1))
    }
}

final class DoubleEscapeDetectorTests: XCTestCase {
    func testTwoPressesWithinWindow() {
        var detector = DoubleEscapeDetector(windowMs: 400)
        XCTAssertFalse(detector.registerPress(at: 1000))
        XCTAssertTrue(detector.isArmed(at: 1200))
        XCTAssertTrue(detector.registerPress(at: 1399))
        XCTAssertFalse(detector.isArmed(at: 1400))
    }

    func testExactlyAtWindowCounts() {
        var detector = DoubleEscapeDetector(windowMs: 400)
        _ = detector.registerPress(at: 0)
        XCTAssertTrue(detector.registerPress(at: 400))
    }

    func testTooSlowStartsNewSequence() {
        var detector = DoubleEscapeDetector(windowMs: 400)
        XCTAssertFalse(detector.registerPress(at: 0))
        XCTAssertFalse(detector.registerPress(at: 401))
        XCTAssertTrue(detector.registerPress(at: 700))
    }

    func testAutoRepeatNeverCounts() {
        var detector = DoubleEscapeDetector(windowMs: 400)
        XCTAssertFalse(detector.registerPress(at: 0))
        XCTAssertFalse(detector.registerPress(at: 30, isRepeat: true))
        XCTAssertFalse(detector.registerPress(at: 60, isRepeat: true))
        XCTAssertTrue(detector.registerPress(at: 200))
    }

    func testThirdPressAfterDoubleStartsOver() {
        var detector = DoubleEscapeDetector(windowMs: 400)
        _ = detector.registerPress(at: 0)
        XCTAssertTrue(detector.registerPress(at: 100))
        XCTAssertFalse(detector.registerPress(at: 200))
    }

    func testDefaultWindowIs400ms() {
        XCTAssertEqual(DoubleEscapeDetector().windowMs, 400)
        XCTAssertEqual(ControlDefaults.doubleEscapeWindowMs, 400)
    }

    func testClockGoingBackwardsDoesNotCount() {
        var detector = DoubleEscapeDetector(windowMs: 400)
        _ = detector.registerPress(at: 1000)
        XCTAssertFalse(detector.registerPress(at: 900))
    }
}

final class TakeoverDetectorTests: XCTestCase {
    func testSensitivityFromSessionState() {
        XCTAssertEqual(TakeoverSensitivity(sessionState: .idle), .off)
        XCTAssertEqual(TakeoverSensitivity(sessionState: .ended), .off)
        XCTAssertEqual(TakeoverSensitivity(sessionState: .connecting), .observing)
        XCTAssertEqual(TakeoverSensitivity(sessionState: .listening), .observing)
        XCTAssertEqual(TakeoverSensitivity(sessionState: .pausedByUser), .observing)
        XCTAssertEqual(TakeoverSensitivity(sessionState: .reconnecting), .observing)
        XCTAssertEqual(TakeoverSensitivity(sessionState: .planning), .acting)
        XCTAssertEqual(TakeoverSensitivity(sessionState: .acting), .acting)
        XCTAssertEqual(TakeoverSensitivity(sessionState: .awaitingConfirmation), .confirming)
    }

    func testSyntheticEventsAreAlwaysIgnored() {
        var detector = TakeoverDetector(sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(.move(50, at: 0, synthetic: true)), .ignore)
        XCTAssertEqual(detector.evaluate(.click(at: 1, synthetic: true)), .ignore)
        XCTAssertEqual(detector.evaluate(.key(0, at: 2, synthetic: true)), .ignore)
        var esc = InputSample.escape(at: 3)
        esc.isSynthetic = true
        XCTAssertEqual(detector.evaluate(esc), .ignore)
    }

    func testActingHaltsOnClickKeyMoveAndScroll() {
        var detector = TakeoverDetector(configuration: TakeoverConfiguration(reportCooldownMs: 0), sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(.click(at: 0)), .takeover(.mouse, haltNow: true))
        XCTAssertEqual(detector.evaluate(.key(0, at: 10)), .takeover(.keyboard, haltNow: true))
        XCTAssertEqual(detector.evaluate(.move(10, at: 20)), .takeover(.mouse, haltNow: true))
        XCTAssertEqual(detector.evaluate(.scroll(5, at: 30)), .takeover(.mouse, haltNow: true))
    }

    func testObservingReportsWithoutHalting() {
        var detector = TakeoverDetector(sensitivity: .observing)
        XCTAssertEqual(detector.evaluate(.click(at: 0)), .takeover(.mouse, haltNow: false))
    }

    func testJitterDoesNotTakeOver() {
        var detector = TakeoverDetector(sensitivity: .acting)
        for i in 0..<20 {
            let d: Double = i.isMultiple(of: 2) ? 1.5 : -1.5
            XCTAssertEqual(detector.evaluate(.move(d, at: Double(i * 8))), .ignore)
        }
    }

    func testMomentumScrollIsIgnored() {
        var detector = TakeoverDetector(sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(.scroll(40, at: 0, momentum: true)), .ignore)
        XCTAssertEqual(detector.evaluate(.scroll(40, at: 1, momentum: false)), .takeover(.mouse, haltNow: true))
    }

    func testKeyUpAndMouseUpAreIgnored() {
        var detector = TakeoverDetector(sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(InputSample(kind: .keyUp(keyCode: 0), uptimeMs: 0)), .ignore)
        XCTAssertEqual(detector.evaluate(InputSample(kind: .mouseUp(.left), uptimeMs: 0)), .ignore)
    }

    func testModifierOnlyChangesIgnoredByDefault() {
        var detector = TakeoverDetector(sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(InputSample(kind: .modifiersChanged(.option), uptimeMs: 0)), .ignore)
        var counting = TakeoverDetector(configuration: TakeoverConfiguration(countsModifierOnlyChanges: true), sensitivity: .acting)
        XCTAssertEqual(counting.evaluate(InputSample(kind: .modifiersChanged(.shift), uptimeMs: 0)), .takeover(.keyboard, haltNow: true))
    }

    func testOwnHotkeyIsNotATakeover() {
        let chord = HotkeyChord.defaultToggle
        var detector = TakeoverDetector(configuration: TakeoverConfiguration(ignoredChords: [chord]), sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(.key(KeyCodeTable.space, [.option, .function], at: 0)), .ignore)
        // Space alone or with another modifier is input.
        XCTAssertEqual(detector.evaluate(.key(KeyCodeTable.space, [.option, .shift], at: 1)), .takeover(.keyboard, haltNow: true))
    }

    func testCooldownCoalescesAGesture() {
        var detector = TakeoverDetector(configuration: TakeoverConfiguration(reportCooldownMs: 150), sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(.move(10, at: 0)), .takeover(.mouse, haltNow: true))
        XCTAssertEqual(detector.evaluate(.move(10, at: 50)), .ignore)
        XCTAssertEqual(detector.evaluate(.click(at: 100)), .ignore)
        XCTAssertEqual(detector.evaluate(.click(at: 160)), .takeover(.mouse, haltNow: true))
        detector.resetCooldown()
        XCTAssertEqual(detector.evaluate(.click(at: 170)), .takeover(.mouse, haltNow: true))
    }

    func testSensitivityChangeClearsCooldown() {
        var detector = TakeoverDetector(configuration: TakeoverConfiguration(reportCooldownMs: 1000), sensitivity: .observing)
        XCTAssertEqual(detector.evaluate(.click(at: 0)), .takeover(.mouse, haltNow: false))
        detector.setSensitivity(.acting)
        XCTAssertEqual(detector.evaluate(.click(at: 10)), .takeover(.mouse, haltNow: true))
    }

    func testConfirmingIgnoresMovementAndScrollButNotClicksOrKeys() {
        var detector = TakeoverDetector(configuration: TakeoverConfiguration(reportCooldownMs: 0), sensitivity: .confirming)
        XCTAssertEqual(detector.evaluate(.move(100, at: 0)), .ignore)
        XCTAssertEqual(detector.evaluate(.scroll(50, at: 1)), .ignore)
        XCTAssertEqual(detector.evaluate(.click(at: 2)), .takeover(.mouse, haltNow: false))
        XCTAssertEqual(detector.evaluate(.key(0, at: 3)), .takeover(.keyboard, haltNow: false))
    }

    func testClicksInsideExcludedZoneAreIgnored() {
        var detector = TakeoverDetector(sensitivity: .confirming)
        XCTAssertEqual(detector.evaluate(.click(at: 0), insideExcludedZone: true), .ignore)
        var acting = TakeoverDetector(sensitivity: .acting)
        XCTAssertEqual(acting.evaluate(.move(30, at: 0), insideExcludedZone: true), .ignore)
    }

    func testOffOnlyTracksEscape() {
        var detector = TakeoverDetector(sensitivity: .off)
        XCTAssertEqual(detector.evaluate(.click(at: 0)), .ignore)
        XCTAssertEqual(detector.evaluate(.key(0, at: 1)), .ignore)
        XCTAssertEqual(detector.evaluate(.move(100, at: 2)), .ignore)
        XCTAssertEqual(detector.evaluate(.escape(at: 3)), .escape(haltNow: false, completesDoubleEscape: false))
        XCTAssertEqual(detector.evaluate(.escape(at: 100)), .escape(haltNow: false, completesDoubleEscape: true))
    }

    func testEscapeHaltsOnlyWhileActingAndIgnoresAutoRepeat() {
        var detector = TakeoverDetector(sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(.escape(at: 0)), .escape(haltNow: true, completesDoubleEscape: false))
        XCTAssertEqual(detector.evaluate(.escape(at: 40, repeat: true)), .ignore)
        XCTAssertEqual(detector.evaluate(.escape(at: 300)), .escape(haltNow: true, completesDoubleEscape: true))
        detector.setSensitivity(.confirming)
        XCTAssertEqual(detector.evaluate(.escape(at: 2000)), .escape(haltNow: false, completesDoubleEscape: false))
    }

    func testEscapeIsNotThrottledByCooldown() {
        var detector = TakeoverDetector(configuration: TakeoverConfiguration(reportCooldownMs: 1000), sensitivity: .acting)
        XCTAssertEqual(detector.evaluate(.click(at: 0)), .takeover(.mouse, haltNow: true))
        XCTAssertEqual(detector.evaluate(.escape(at: 10)), .escape(haltNow: true, completesDoubleEscape: false))
        XCTAssertEqual(detector.evaluate(.escape(at: 20)), .escape(haltNow: true, completesDoubleEscape: true))
    }

    func testSupportMatchesPlatform() {
        #if os(macOS)
        XCTAssertTrue(FreefallControl.isSupported)
        #else
        XCTAssertFalse(FreefallControl.isSupported)
        #endif
    }
}
