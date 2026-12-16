import Foundation
import XCTest
@testable import FreefallCore

/// Binary media framing must be byte-identical to `encodeMediaFrame` in TypeScript.
final class BinaryFrameTests: XCTestCase {
    func testValidVectorsMatchTypeScriptEncoding() throws {
        let root = try Fixtures.json("binary-frames.json")
        let vectors = try XCTUnwrap(root["valid"]?.arrayValue)
        XCTAssertGreaterThanOrEqual(vectors.count, 5)
        for vector in vectors {
            let kind = try XCTUnwrap(MediaKind(rawValue: UInt8(try XCTUnwrap(vector["kind"]?.numberValue))))
            let frame = MediaFrame(
                kind: kind,
                flags: MediaFlags(rawValue: UInt16(try XCTUnwrap(vector["flags"]?.numberValue))),
                streamId: UInt32(try XCTUnwrap(vector["streamId"]?.numberValue)),
                seq: UInt32(try XCTUnwrap(vector["seq"]?.numberValue)),
                timestamp: Timestamp(try XCTUnwrap(vector["timestamp"]?.numberValue)),
                payload: try XCTUnwrap(Data(hex: try XCTUnwrap(vector["payloadHex"]?.stringValue)))
            )
            let expected = try XCTUnwrap(vector["frameHex"]?.stringValue)
            XCTAssertEqual(try frame.encoded().hex, expected)
            let decoded = try MediaFrame.decode(try XCTUnwrap(Data(hex: expected)))
            XCTAssertEqual(decoded, frame)
            XCTAssertEqual(decoded.isEndOfStream, frame.flags.contains(.end))
        }
    }

    func testInvalidVectorsAreRejected() throws {
        let root = try Fixtures.json("binary-frames.json")
        let vectors = try XCTUnwrap(root["invalid"]?.arrayValue)
        XCTAssertGreaterThanOrEqual(vectors.count, 5)
        for vector in vectors {
            let name = vector["name"]?.stringValue ?? "?"
            let data = try XCTUnwrap(Data(hex: try XCTUnwrap(vector["frameHex"]?.stringValue)))
            XCTAssertThrowsError(try MediaFrame.decode(data), "expected \(name) to be rejected")
        }
    }

    func testHeaderLayoutIsBigEndian() throws {
        let frame = MediaFrame(kind: .audioIn, flags: .end, streamId: 0x0102_0304, seq: 0x0A0B_0C0D, timestamp: 0x0000_0102_0304_0506, payload: Data([0xAA]))
        let bytes = [UInt8](try frame.encoded())
        XCTAssertEqual(bytes.count, 21)
        XCTAssertEqual(Array(bytes[0..<4]), [1, 1, 0, 1])
        XCTAssertEqual(Array(bytes[4..<8]), [1, 2, 3, 4])
        XCTAssertEqual(Array(bytes[8..<12]), [0x0A, 0x0B, 0x0C, 0x0D])
        XCTAssertEqual(Array(bytes[12..<20]), [0, 0, 1, 2, 3, 4, 5, 6])
        XCTAssertEqual(bytes[20], 0xAA)
    }

    func testSizeAndTimestampLimits() {
        let big = MediaFrame(kind: .videoJPEG, streamId: 0, seq: 0, timestamp: 0, payload: Data(count: BinaryFraming.maxFrameBytes))
        XCTAssertThrowsError(try big.encoded()) { error in
            XCTAssertEqual(error as? BinaryFrameError, .tooLarge(BinaryFraming.maxFrameBytes + 20, max: BinaryFraming.maxFrameBytes))
        }
        XCTAssertThrowsError(try MediaFrame(kind: .audioIn, streamId: 0, seq: 0, timestamp: -1, payload: Data()).encoded())
        XCTAssertThrowsError(try MediaFrame.decode(Data(count: 30), maxBytes: 25))
        XCTAssertEqual(MediaFrame.pcm16DurationMs(byteLength: 640, sampleRate: 16_000), 20)
    }

    func testSlicedDataDecodes() throws {
        let frame = MediaFrame(kind: .audioOut, streamId: 4, seq: 2, timestamp: 99, payload: Data([1, 2, 3]))
        var padded = Data([0xFF, 0xFF])
        padded.append(try frame.encoded())
        let slice = padded.dropFirst(2)
        XCTAssertEqual(try MediaFrame.decode(slice), frame)
    }
}
