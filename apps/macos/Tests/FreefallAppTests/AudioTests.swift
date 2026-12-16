import Foundation
import XCTest
@testable import FreefallAppKit
import FreefallCore

final class PCM16Tests: XCTestCase {
    func testLittleEndianRoundTrip() {
        let samples: [Int16] = [0, 1, -1, 32767, -32768, 0x1234]
        let data = PCM16.encode(samples)
        XCTAssertEqual(data.count, 12)
        XCTAssertEqual(Array(data.suffix(2)), [0x34, 0x12], "little endian")
        XCTAssertEqual(PCM16.decode(data), samples)
        XCTAssertEqual(PCM16.decode(Data([0x01, 0x00, 0xFF])), [1], "a trailing odd byte is ignored")
    }

    func testFloatConversion() {
        XCTAssertEqual(PCM16.int16(1.5), 32767)
        XCTAssertEqual(PCM16.int16(-2), -32767)
        XCTAssertEqual(PCM16.int16(.nan), 0)
        XCTAssertEqual(PCM16.float(-32768), -1)
        XCTAssertEqual(PCM16.floats(fromLittleEndian: PCM16.encode([16384])), [0.5])
    }

    func testRMSLevel() {
        XCTAssertEqual(PCM16.rmsDBFS([Int16](repeating: 0, count: 320)), -96)
        XCTAssertEqual(PCM16.rmsDBFS([Int16]()), -96)
        let full = PCM16.rmsDBFS([Int16](repeating: 32767, count: 320))
        XCTAssertEqual(full, 0, accuracy: 0.01)
        let sine = (0..<320).map { Int16((sin(Double($0) / 320 * 2 * .pi * 10) * 32767).rounded()) }
        XCTAssertEqual(PCM16.rmsDBFS(sine), -3.01, accuracy: 0.1)
    }
}

/// 20 ms of a tone at `amplitude` (0...1) at 16 kHz.
func tone(_ amplitude: Double, samples: Int = 320) -> [Int16] {
    (0..<samples).map { Int16((sin(Double($0) / 16 * 2 * .pi) * amplitude * 32767).rounded()) }
}

final class VoiceActivityDetectorTests: XCTestCase {
    func testStartsAfterMinimumSpeechAndEndsAfterHangover() {
        var vad = VoiceActivityDetector()
        for _ in 0..<20 { XCTAssertNil(vad.process(levelDb: -70)) }
        XCTAssertNil(vad.process(levelDb: -20))
        XCTAssertNil(vad.process(levelDb: -20))
        XCTAssertEqual(vad.process(levelDb: -20), .started, "60 ms at 20 ms frames")
        XCTAssertTrue(vad.isSpeaking)
        // Short dips inside speech do not end it.
        for _ in 0..<5 { XCTAssertNil(vad.process(levelDb: -80)) }
        XCTAssertNil(vad.process(levelDb: -20))
        var ended = false
        for _ in 0..<8 where !ended { ended = vad.process(levelDb: -80) == .ended }
        XCTAssertTrue(ended)
        XCTAssertFalse(vad.isSpeaking)
    }

    func testNoiseFloorAdaptsAndPlaybackRaisesThreshold() {
        var vad = VoiceActivityDetector()
        for _ in 0..<300 { XCTAssertNil(vad.process(levelDb: -58)) }
        XCTAssertGreaterThan(vad.noiseFloorDb, -60, "the floor rises slowly towards steady noise")
        XCTAssertFalse(vad.isSpeaking, "steady noise alone does not start speech")
        // Speech must now clear the raised floor by the start margin.
        for _ in 0..<5 { XCTAssertNil(vad.process(levelDb: -50)) }
        XCTAssertFalse(vad.isSpeaking)
        for _ in 0..<500 { _ = vad.process(levelDb: -96) }
        XCTAssertEqual(vad.noiseFloorDb, -90, accuracy: 0.5, "the floor falls fast and is bounded")

        var quiet = VoiceActivityDetector()
        quiet.setPlaybackActive(true)
        for _ in 0..<5 { XCTAssertNil(quiet.process(levelDb: -50)) }
        XCTAssertFalse(quiet.isSpeaking, "echo-level input is ignored while the agent speaks")
        quiet.setPlaybackActive(false)
        _ = quiet.process(levelDb: -30)
        _ = quiet.process(levelDb: -30)
        XCTAssertEqual(quiet.process(levelDb: -30), .started)
        quiet.reset()
        XCTAssertFalse(quiet.isSpeaking)
    }
}

final class MicrophonePipelineTests: XCTestCase {
    private func frames(_ events: [AudioCaptureEvent]) -> [MediaFrame] {
        events.compactMap { if case .frame(let f) = $0 { return f } else { return nil } }
    }

    func testFramesAre20msAudioIn() {
        var pipeline = MicrophonePipeline()
        XCTAssertEqual(pipeline.configuration.samplesPerFrame, 320)
        // 1.5 frames: one frame out, half a frame buffered.
        var events = pipeline.ingest([Int16](repeating: 0, count: 480), at: 1_000)
        XCTAssertEqual(frames(events).count, 1)
        events = pipeline.ingest([Int16](repeating: 0, count: 160), at: 1_030)
        let out = frames(events)
        XCTAssertEqual(out.count, 1)
        XCTAssertEqual(out[0].kind, .audioIn)
        XCTAssertEqual(out[0].payload.count, 640)
        XCTAssertEqual(out[0].timestamp, 1_020, "timestamps follow the sample clock")
        XCTAssertEqual(out[0].seq, 1)
    }

    func testUtteranceGetsOwnStreamWithEndFlag() {
        var pipeline = MicrophonePipeline()
        var all: [AudioCaptureEvent] = []
        var t: Timestamp = 0
        for _ in 0..<10 { all += pipeline.ingest(tone(0), at: t); t += 20 }
        let silenceStream = pipeline.streamId
        for _ in 0..<10 { all += pipeline.ingest(tone(0.5), at: t); t += 20 }
        for _ in 0..<15 { all += pipeline.ingest(tone(0), at: t); t += 20 }

        guard let startIndex = all.firstIndex(where: { if case .speechStarted = $0 { return true } else { return false } }),
              case .speechStarted(let speechStream, _) = all[startIndex],
              let endIndex = all.firstIndex(where: { if case .speechEnded = $0 { return true } else { return false } })
        else { return XCTFail("expected a full utterance: \(all.count) events") }

        XCTAssertNotEqual(speechStream, silenceStream)
        XCTAssertGreaterThan(endIndex, startIndex)
        guard case .frame(let endFrame) = all[endIndex - 1] else { return XCTFail("END frame precedes speechEnded") }
        XCTAssertTrue(endFrame.isEndOfStream)
        XCTAssertEqual(endFrame.streamId, speechStream)
        let speechFrames = frames(Array(all[startIndex..<endIndex]))
        XCTAssertTrue(speechFrames.allSatisfy { $0.streamId == speechStream })
        XCTAssertEqual(speechFrames.first?.seq, 0, "seq restarts per stream")
        XCTAssertNotEqual(pipeline.streamId, speechStream, "later silence uses a new stream")
        XCTAssertGreaterThan(pipeline.lastLevelDb, -97)
    }

    func testMuteEndsUtteranceAndSilencesOutput() {
        var pipeline = MicrophonePipeline()
        var t: Timestamp = 0
        for _ in 0..<5 { _ = pipeline.ingest(tone(0.5), at: t); t += 20 }
        XCTAssertTrue(pipeline.isSpeaking)
        let stream = pipeline.streamId
        let events = pipeline.setMuted(true, at: t)
        XCTAssertEqual(events.count, 2)
        if case .frame(let frame) = events[0] {
            XCTAssertTrue(frame.isEndOfStream)
            XCTAssertTrue(frame.payload.isEmpty)
            XCTAssertEqual(frame.streamId, stream)
        } else {
            XCTFail("expected an END frame")
        }
        XCTAssertEqual(events[1], .speechEnded(streamId: stream, at: t))
        XCTAssertTrue(pipeline.ingest(tone(0.5), at: t).isEmpty)
        XCTAssertTrue(pipeline.setMuted(true, at: t).isEmpty)
        XCTAssertTrue(pipeline.setMuted(false, at: t).isEmpty)
        XCTAssertFalse(pipeline.ingest(tone(0), at: t).isEmpty)
        XCTAssertTrue(pipeline.flush(at: t).isEmpty, "nothing to end while silent")
    }

    func testSpeechOnlyMode() {
        var pipeline = MicrophonePipeline(configuration: .init(streamsSilence: false))
        XCTAssertTrue(pipeline.ingest(tone(0), at: 0).isEmpty)
    }
}

final class PlaybackSchedulerTests: XCTestCase {
    private func out(_ stream: UInt32, _ seq: UInt32, end: Bool = false, bytes: Int = 480) -> MediaFrame {
        MediaFrame(kind: .audioOut, flags: end ? .end : [], streamId: stream, seq: seq, timestamp: 0, payload: Data(repeating: 1, count: bytes))
    }

    private func tokens(_ commands: [PlaybackScheduler.Command]) -> [UInt64] {
        commands.compactMap { if case .schedule(let token, _, _) = $0 { return token } else { return nil } }
    }

    func testStreamsPlayInOrder() {
        var scheduler = PlaybackScheduler()
        let first = scheduler.enqueue(out(1, 0))
        XCTAssertEqual(first.count, 2)
        XCTAssertEqual(first.last, .play)
        XCTAssertEqual(scheduler.activeStreamId, 1)

        XCTAssertTrue(scheduler.enqueue(out(2, 0)).isEmpty, "stream 2 waits")
        XCTAssertTrue(scheduler.enqueue(out(2, 1, end: true)).isEmpty)
        let endOfFirst = scheduler.enqueue(out(1, 1, end: true, bytes: 0))
        XCTAssertTrue(endOfFirst.isEmpty, "the END frame without audio schedules nothing")

        // When stream 1's buffer finishes, stream 2 starts with both chunks.
        let next = scheduler.bufferFinished(token: tokens(first)[0])
        XCTAssertEqual(tokens(next).count, 2)
        XCTAssertEqual(scheduler.activeStreamId, 2)
        var commands: [PlaybackScheduler.Command] = []
        for token in tokens(next) { commands += scheduler.bufferFinished(token: token) }
        XCTAssertTrue(commands.isEmpty)
        XCTAssertFalse(scheduler.isPlaying)
        XCTAssertTrue(scheduler.bufferFinished(token: 999).isEmpty, "unknown tokens are ignored")
    }

    func testBargeInStopsInstantlyAndIgnoresLateFrames() {
        var scheduler = PlaybackScheduler()
        let scheduled = scheduler.enqueue(out(7, 0))
        _ = scheduler.enqueue(out(8, 0, end: true))
        let stop = scheduler.stop(streamId: 7)
        XCTAssertEqual(stop.first, .stopPlayer)
        XCTAssertEqual(scheduler.activeStreamId, 8, "the next utterance starts")
        XCTAssertTrue(scheduler.isStopped(7))
        XCTAssertTrue(scheduler.enqueue(out(7, 1)).isEmpty, "late frames of a stopped stream are dropped")
        XCTAssertTrue(scheduler.bufferFinished(token: tokens(scheduled)[0]).isEmpty, "discarded buffers do not advance")

        XCTAssertEqual(scheduler.stopAll(), [.stopPlayer])
        XCTAssertFalse(scheduler.isPlaying)
        XCTAssertTrue(scheduler.stopAll().isEmpty)
        XCTAssertTrue(scheduler.isStopped(8))
    }

    func testStoppingPendingStreamDropsIt() {
        var scheduler = PlaybackScheduler()
        _ = scheduler.enqueue(out(1, 0))
        _ = scheduler.enqueue(out(2, 0))
        XCTAssertTrue(scheduler.stop(streamId: 2).isEmpty)
        XCTAssertTrue(scheduler.enqueue(out(2, 1)).isEmpty)
        XCTAssertEqual(scheduler.activeStreamId, 1)
        XCTAssertTrue(scheduler.enqueue(MediaFrame(kind: .audioIn, flags: [], streamId: 3, seq: 0, timestamp: 0, payload: Data([1, 2]))).isEmpty, "only AUDIO_OUT plays")
    }
}
