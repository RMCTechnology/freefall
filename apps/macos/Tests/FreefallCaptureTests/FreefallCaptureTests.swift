import XCTest
@testable import FreefallCapture

final class FreefallCaptureTests: XCTestCase {
    func testSupportMatchesPlatform() {
        #if os(macOS)
        XCTAssertTrue(FreefallCapture.isSupported)
        #else
        XCTAssertFalse(FreefallCapture.isSupported)
        #endif
    }
}
