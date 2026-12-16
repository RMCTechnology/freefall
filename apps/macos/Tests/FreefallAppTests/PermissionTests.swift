import Foundation
import XCTest
@testable import FreefallAppKit
import FreefallCore

final class PermissionPlanTests: XCTestCase {
    func testRequestOrderFollowsCompliance() {
        XCTAssertEqual(PermissionPlan.steps(allowFrameStreaming: false), [.microphone, .accessibility, .inputMonitoring])
        XCTAssertEqual(PermissionPlan.steps(allowFrameStreaming: true), [.microphone, .accessibility, .inputMonitoring, .screenRecording])
        XCTAssertEqual(PermissionKind.accessibility.importance, .required)
        XCTAssertEqual(PermissionKind.screenRecording.importance, .optional)
    }

    func testCapabilitiesReflectGrants() {
        let statuses: [PermissionKind: PermissionStatus] = [.accessibility: .granted, .microphone: .denied, .screenRecording: .granted]
        let capabilities = PermissionPlan.capabilities(statuses: statuses, allowFrameStreaming: false, maxFps: 99)
        XCTAssertTrue(capabilities.accessibility)
        XCTAssertTrue(capabilities.scripts)
        XCTAssertFalse(capabilities.microphone)
        XCTAssertFalse(capabilities.screenRecording, "frames only when the workspace allows them")
        XCTAssertTrue(capabilities.overlays)
        XCTAssertEqual(capabilities.maxFps, Limits.maxFps)
        XCTAssertTrue(PermissionPlan.capabilities(statuses: statuses, allowFrameStreaming: true).screenRecording)
        XCTAssertFalse(PermissionPlan.capabilities(statuses: [:]).accessibility)
    }
}

@MainActor
final class PermissionOnboardingModelTests: XCTestCase {
    func testFullFlow() async {
        let checker = FakePermissionChecker()
        checker.grantsOnRequest.set([.microphone, .inputMonitoring])
        var finished: String?
        let model = PermissionOnboardingModel(checker: checker, allowFrameStreaming: false) { finished = $0 }
        XCTAssertEqual(model.page, .notice)
        XCTAssertEqual(model.pages.count, 5)
        XCTAssertNil(model.permissionStepNumber)

        model.advance()
        XCTAssertEqual(model.page, .permission(.microphone))
        XCTAssertEqual(model.permissionStepNumber, 1)
        await model.performPrimaryAction()
        XCTAssertEqual(model.status(of: .microphone), .granted)
        XCTAssertEqual(model.page, .permission(.accessibility), "advances once granted")

        // Accessibility cannot be granted by a prompt: System Settings opens, the page stays.
        await model.performPrimaryAction()
        XCTAssertEqual(checker.opened.get(), [.accessibility])
        XCTAssertEqual(model.page, .permission(.accessibility))
        XCTAssertFalse(model.requiredGranted)

        // The user switches it on in System Settings; the page's polling refresh sees it.
        checker.statuses.update { $0[.accessibility] = .granted }
        await model.refresh()
        XCTAssertTrue(model.requiredGranted)
        await model.performPrimaryAction()
        XCTAssertEqual(model.page, .permission(.inputMonitoring))
        XCTAssertEqual(checker.requested.get(), [.microphone, .accessibility], "no second prompt when already granted")

        await model.performPrimaryAction()
        XCTAssertEqual(model.page, .summary)
        model.advance()
        XCTAssertEqual(model.page, .summary, "cannot go past the end")
        model.goBack()
        XCTAssertEqual(model.page, .permission(.inputMonitoring))
        model.finish()
        XCTAssertEqual(finished, Strings.noticeVersion)
    }

    func testDeniedMicrophoneDoesNotOpenSettingsAutomatically() async {
        let checker = FakePermissionChecker()
        let model = PermissionOnboardingModel(checker: checker, allowFrameStreaming: true, startAtPermissions: true)
        XCTAssertEqual(model.page, .permission(.microphone))
        XCTAssertEqual(model.steps.last, .screenRecording)
        await model.performPrimaryAction()
        XCTAssertEqual(model.status(of: .microphone), .denied)
        XCTAssertTrue(checker.opened.get().isEmpty)
        await model.openSettings()
        XCTAssertEqual(checker.opened.get(), [.microphone])
        model.goBack()
        model.goBack()
        XCTAssertEqual(model.page, .notice)
        await model.performPrimaryAction()
        XCTAssertEqual(checker.requested.get(), [.microphone], "no action on the notice page")
    }
}
