import Foundation
import XCTest
@testable import FreefallAppKit

/// Keeps the packaging resources consistent with the code.
final class ResourceTests: XCTestCase {
    private var resources: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Resources")
    }

    private func plist(_ name: String) throws -> [String: Any] {
        let data = try Data(contentsOf: resources.appendingPathComponent(name))
        return try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
    }

    func testInfoPlist() throws {
        let info = try plist("Info.plist")
        XCTAssertEqual(info["CFBundleIdentifier"] as? String, AppInfo.bundleIdentifier)
        XCTAssertEqual(info["CFBundleShortVersionString"] as? String, AppInfo.fallbackVersion)
        XCTAssertEqual(info["LSMinimumSystemVersion"] as? String, "14.0")
        XCTAssertEqual(info["LSUIElement"] as? Bool, true, "menu-bar app; the Dock icon is optional at runtime")
        XCTAssertEqual(info["NSMicrophoneUsageDescription"] as? String, PermissionTexts.microphoneUsageDescription(.en))
        XCTAssertNotNil(info["NSAppleEventsUsageDescription"])
    }

    func testLocalizedUsageStrings() throws {
        let tr = try String(contentsOf: resources.appendingPathComponent("tr.lproj/InfoPlist.strings"), encoding: .utf8)
        XCTAssertTrue(tr.contains(PermissionTexts.microphoneUsageDescription(.tr)))
        let en = try String(contentsOf: resources.appendingPathComponent("en.lproj/InfoPlist.strings"), encoding: .utf8)
        XCTAssertTrue(en.contains(PermissionTexts.microphoneUsageDescription(.en)))
    }

    func testEntitlementsAreLeastPrivilege() throws {
        let entitlements = try plist("Freefall.entitlements")
        XCTAssertEqual(Set(entitlements.keys), [
            "com.apple.security.device.audio-input",
            "com.apple.security.automation.apple-events",
        ])
        XCTAssertNil(entitlements["com.apple.security.cs.disable-library-validation"])
        XCTAssertNil(entitlements["com.apple.security.cs.allow-jit"])
    }
}
