import Foundation
import XCTest
@testable import FreefallCore

final class SequencingTests: XCTestCase {
    func testSeqCounter() {
        var counter = SeqCounter()
        XCTAssertEqual(counter.next(), 1)
        XCTAssertEqual(counter.next(), 2)
        counter.restore(64)
        XCTAssertEqual(counter.next(), 65)
        XCTAssertEqual(counter.last, 65)
    }

    func testReplayBufferAckAndSince() {
        var buffer = ReplayBuffer<String>(capacity: 4)
        for seq in 1...4 { buffer.push(seq: seq, "m\(seq)") }
        XCTAssertEqual(buffer.since(2), ["m3", "m4"])
        buffer.ack(2)
        XCTAssertEqual(buffer.count, 2)
        XCTAssertEqual(buffer.since(2), ["m3", "m4"])
        XCTAssertEqual(buffer.since(4), [])
        // Overflow drops the oldest; a gap makes resume impossible.
        for seq in 5...7 { buffer.push(seq: seq, "m\(seq)") }
        XCTAssertEqual(buffer.count, 4)
        XCTAssertNil(buffer.since(2))
        XCTAssertEqual(buffer.since(3), ["m4", "m5", "m6", "m7"])
    }

    func testInboundSequencer() {
        var sequencer = InboundSequencer()
        XCTAssertEqual(sequencer.accept(0), .outOfBand)
        XCTAssertEqual(sequencer.accept(1), .process)
        XCTAssertEqual(sequencer.accept(1), .duplicate)
        XCTAssertEqual(sequencer.accept(3), .gap(expected: 2, got: 3))
        XCTAssertEqual(sequencer.lastProcessed, 1)
        XCTAssertEqual(sequencer.accept(2), .process)
        sequencer.reset()
        XCTAssertEqual(sequencer.accept(1), .process)
    }

    func testReconnectScheduleFitsTheTwoSecondTarget() {
        let policy = ReconnectPolicy()
        XCTAssertEqual((0..<6).map(policy.delayMs(forAttempt:)), [0, 250, 500, 1000, 1000, 1000])
        // Four attempts start within NFR-06's 2 s budget.
        XCTAssertLessThanOrEqual(policy.cumulativeDelayMs(attempts: 4), Limits.reconnectTargetMs)
        XCTAssertEqual(ReconnectPolicy(baseDelayMs: 100, maxDelayMs: 300).delayMs(forAttempt: 50), 300)
    }

    func testOneShotFirstResolutionWins() async throws {
        let shot = OneShot<Int>()
        XCTAssertTrue(shot.succeed(1))
        XCTAssertFalse(shot.succeed(2))
        let value = try await shot.value
        XCTAssertEqual(value, 1)
    }

    func testWithTimeout() async {
        let clock = SystemClock()
        do {
            _ = try await withTimeout(milliseconds: 20, clock: clock) {
                try await Task.sleep(nanoseconds: 5_000_000_000)
                return 1
            }
            XCTFail("expected timeout")
        } catch {
            XCTAssertEqual(error as? TransportError, .timedOut)
        }
        let fast = try? await withTimeout(milliseconds: 1000, clock: clock) { 7 }
        XCTAssertEqual(fast, 7)
    }
}
