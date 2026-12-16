import XCTest
@testable import FreefallAX

final class FreefallAXTests: XCTestCase {
    func testSupportMatchesPlatform() {
        #if os(macOS)
        XCTAssertTrue(FreefallAX.isSupported)
        #else
        XCTAssertFalse(FreefallAX.isSupported)
        #endif
    }
}
