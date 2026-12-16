import XCTest
@testable import FreefallControl

final class LatencyRecorderTests: XCTestCase {
    func testEmptySummary() {
        let summary = LatencyRecorder(budgetMs: 50).summary
        XCTAssertEqual(summary.count, 0)
        XCTAssertNil(summary.p50Ms)
        XCTAssertTrue(summary.isWithinBudget)
    }

    func testPercentilesAndBudget() {
        var recorder = LatencyRecorder(capacity: 100, budgetMs: 50)
        for value in 1...100 { recorder.record(Double(value)) }
        let summary = recorder.summary
        XCTAssertEqual(summary.count, 100)
        XCTAssertEqual(summary.p50Ms, 50)
        XCTAssertEqual(summary.p95Ms, 95)
        XCTAssertEqual(summary.maxMs, 100)
        XCTAssertEqual(summary.lastMs, 100)
        XCTAssertEqual(summary.overBudgetCount, 50)
        XCTAssertFalse(summary.isWithinBudget)
    }

    func testWindowKeepsMostRecentSamples() {
        var recorder = LatencyRecorder(capacity: 3, budgetMs: 50)
        [100, 1, 2, 3].forEach { recorder.record(Double($0)) }
        let summary = recorder.summary
        XCTAssertEqual(summary.count, 4)
        XCTAssertEqual(summary.maxMs, 3, "100 left the window")
        XCTAssertEqual(summary.overBudgetCount, 1, "over-budget count covers all samples")
    }

    func testNegativeClampedAndNonFiniteIgnored() {
        var recorder = LatencyRecorder(budgetMs: 50)
        recorder.record(-5)
        recorder.record(.nan)
        XCTAssertEqual(recorder.summary.count, 1)
        XCTAssertEqual(recorder.summary.lastMs, 0)
    }
}

final class EventTimestampConverterTests: XCTestCase {
    func testNanosecondTimestampOnIntel() {
        // Timebase 1/1: raw values are nanoseconds.
        let now: UInt64 = 5_000_000_000_000
        let age = EventTimestampConverter.ageMs(rawTimestamp: now - 2_500_000, nowNanoseconds: now, timebaseNumer: 1, timebaseDenom: 1)
        XCTAssertEqual(age ?? -1, 2.5, accuracy: 0.0001)
    }

    func testMachTicksOnAppleSilicon() {
        // 125/3 ns per tick; the event is 4 ms old.
        let nowNs: UInt64 = 3_600_000_000_000
        let eventNs = nowNs - 4_000_000
        let ticks = eventNs * 3 / 125
        let age = EventTimestampConverter.ageMs(rawTimestamp: ticks, nowNanoseconds: nowNs, timebaseNumer: 125, timebaseDenom: 3)
        XCTAssertEqual(age ?? -1, 4, accuracy: 0.01)
    }

    func testNanosecondsEvenWithTickTimebase() {
        // Some systems report nanoseconds despite a non-unit timebase.
        let nowNs: UInt64 = 3_600_000_000_000
        let age = EventTimestampConverter.ageMs(rawTimestamp: nowNs - 1_000_000, nowNanoseconds: nowNs, timebaseNumer: 125, timebaseDenom: 3)
        XCTAssertEqual(age ?? -1, 1, accuracy: 0.0001)
    }

    func testImplausibleValues() {
        XCTAssertNil(EventTimestampConverter.ageMs(rawTimestamp: 0, nowNanoseconds: 1_000, timebaseNumer: 1, timebaseDenom: 1))
        // In the future.
        XCTAssertNil(EventTimestampConverter.ageMs(rawTimestamp: 10_000_000_000, nowNanoseconds: 1_000_000_000, timebaseNumer: 1, timebaseDenom: 1))
        // Ten seconds old.
        XCTAssertNil(EventTimestampConverter.ageMs(rawTimestamp: 1_000_000_000, nowNanoseconds: 11_000_000_000, timebaseNumer: 1, timebaseDenom: 1))
    }

    func testSmallClockSkewClampsToZero() {
        let age = EventTimestampConverter.ageMs(rawTimestamp: 1_000_500_000, nowNanoseconds: 1_000_000_000, timebaseNumer: 1, timebaseDenom: 1)
        XCTAssertEqual(age, 0)
    }
}
