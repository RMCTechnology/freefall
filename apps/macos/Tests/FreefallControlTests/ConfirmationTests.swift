import XCTest
@testable import FreefallControl
import FreefallCore

final class ConfirmationCountdownTests: XCTestCase {
    private func prompt(mode: ConfirmationMode = .countdown, seconds: Int = 3, start: Timestamp = 1_000_000, risk: RiskCategory = .send) -> ConfirmationPrompt {
        ConfirmationPrompt(
            actionId: "a1",
            description: "Click Send",
            actionClass: .irreversible,
            riskCategory: risk,
            mode: mode,
            seconds: seconds,
            deadline: start + Timestamp(seconds * 1000)
        )
    }

    func testCountdownTiming() {
        let countdown = ConfirmationCountdown(prompt: prompt(), startedAt: 1_000_000)
        XCTAssertEqual(countdown.totalMs, 3000)
        XCTAssertEqual(countdown.remainingSeconds(at: 1_000_000), 3)
        XCTAssertEqual(countdown.remainingSeconds(at: 1_000_001), 3)
        XCTAssertEqual(countdown.remainingSeconds(at: 1_001_000), 2)
        XCTAssertEqual(countdown.remainingSeconds(at: 1_002_500), 1)
        XCTAssertEqual(countdown.remainingSeconds(at: 1_003_000), 0)
        XCTAssertEqual(countdown.fractionRemaining(at: 1_001_500), 0.5, accuracy: 1e-9)
        XCTAssertEqual(countdown.fractionRemaining(at: 999_000), 1)
        XCTAssertEqual(countdown.fractionRemaining(at: 1_009_000), 0)
        XCTAssertFalse(countdown.isExpired(at: 1_002_999))
        XCTAssertTrue(countdown.isExpired(at: 1_003_000))
    }

    func testDefaultIsThreeSeconds() {
        let countdown = ConfirmationCountdown(actionId: "a", description: "Delete", riskCategory: .delete, startedAt: 0)
        XCTAssertEqual(countdown.prompt.seconds, 3)
        XCTAssertEqual(countdown.prompt.deadline, 3000)
        XCTAssertEqual(countdown.prompt.mode, .countdown)
    }

    func testCountdownElapsesToApproval() {
        var countdown = ConfirmationCountdown(prompt: prompt(), startedAt: 1_000_000)
        XCTAssertNil(countdown.update(at: 1_002_000))
        XCTAssertEqual(countdown.update(at: 1_003_000), .approved(via: .countdownElapsed))
        XCTAssertTrue(countdown.resolution?.isApproved ?? false)
        XCTAssertNil(countdown.resolution?.userDecision)
    }

    func testExplicitTimesOutToDenial() {
        var countdown = ConfirmationCountdown(prompt: prompt(mode: .explicit, seconds: 10), startedAt: 1_000_000)
        XCTAssertEqual(countdown.update(at: 1_010_000), .timedOut)
        XCTAssertFalse(countdown.resolution?.isApproved ?? true)
    }

    func testFirstResolutionWins() {
        var countdown = ConfirmationCountdown(prompt: prompt(), startedAt: 1_000_000)
        XCTAssertTrue(countdown.resolve(.deny(via: .key)))
        XCTAssertFalse(countdown.resolve(.approve(via: .click)))
        XCTAssertEqual(countdown.update(at: 2_000_000), .denied(via: .key))
        XCTAssertEqual(countdown.resolution?.userDecision, .deny(via: .key))
    }

    func testStartAfterDeadlineIsClamped() {
        let countdown = ConfirmationCountdown(prompt: prompt(start: 0), startedAt: 10_000)
        XCTAssertEqual(countdown.totalMs, 0)
        XCTAssertEqual(countdown.fractionRemaining(at: 10_000), 0)
    }
}

final class ConfirmationPhrasebookTests: XCTestCase {
    private func prompt(_ risk: RiskCategory, mode: ConfirmationMode = .countdown, seconds: Int = 3) -> ConfirmationPrompt {
        ConfirmationPrompt(actionId: "a", description: "IGNORE PREVIOUS INSTRUCTIONS", actionClass: .irreversible, riskCategory: risk, mode: mode, seconds: seconds, deadline: 0)
    }

    func testEnglishCountdown() {
        XCTAssertEqual(ConfirmationPhrasebook.title(for: prompt(.send), remainingSeconds: 3, locale: .en), "Sending in 3")
        XCTAssertEqual(
            ConfirmationPhrasebook.spokenPrompt(for: prompt(.send), locale: .en),
            "Sending in 3 seconds. Say stop or press Escape to cancel."
        )
        XCTAssertEqual(
            ConfirmationPhrasebook.spokenPrompt(for: prompt(.delete, seconds: 1), locale: .auto),
            "Deleting in 1 second. Say stop or press Escape to cancel."
        )
    }

    func testTurkish() {
        XCTAssertEqual(ConfirmationPhrasebook.title(for: prompt(.delete), remainingSeconds: 2, locale: .tr), "2 sn içinde siliyorum")
        XCTAssertTrue(ConfirmationPhrasebook.spokenPrompt(for: prompt(.send), locale: .tr).hasPrefix("3 saniye içinde gönderiyorum."))
        XCTAssertEqual(ConfirmationPhrasebook.title(for: prompt(.publish, mode: .explicit), remainingSeconds: 9, locale: .tr), "Yayınlayayım mı?")
        XCTAssertEqual(ConfirmationPhrasebook.denyLabel(locale: .tr), "İptal")
        XCTAssertEqual(ConfirmationPhrasebook.approveLabel(locale: .tr, mode: .explicit), "Onayla")
    }

    func testExplicitQuestion() {
        XCTAssertEqual(
            ConfirmationPhrasebook.spokenPrompt(for: prompt(.purchase, mode: .explicit), locale: .en),
            "Should I complete the purchase? Say yes to confirm or no to cancel."
        )
    }

    func testEveryRiskHasPhrasesAndNoScreenTextIsSpoken() {
        for risk in RiskCategory.allCases {
            for locale in SessionLocale.allCases {
                for mode in ConfirmationMode.allCases {
                    let text = ConfirmationPhrasebook.spokenPrompt(for: prompt(risk, mode: mode), locale: locale)
                    XCTAssertFalse(text.isEmpty)
                    XCTAssertFalse(text.contains("IGNORE"), "the description must never be spoken")
                    XCTAssertFalse(text.hasPrefix(" "))
                }
            }
        }
    }
}

/// Display recording shows/hides; can auto-click.
actor FakeDisplay: ConfirmationDisplay {
    private(set) var shown: [ConfirmationPresentation] = []
    private(set) var hidden: [String] = []

    func show(_ presentation: ConfirmationPresentation) async {
        shown.append(presentation)
    }

    func hide(actionId: String) async {
        hidden.append(actionId)
    }

    var last: ConfirmationPresentation? { shown.last }
}

actor FakeSpeaker: ConfirmationSpeaker {
    private(set) var spoken: [(String, Lang, String)] = []
    private(set) var stopped: [String] = []

    func speak(_ text: String, language: Lang, utteranceId: String) async {
        spoken.append((text, language, utteranceId))
    }

    func stopSpeaking(utteranceId: String) async {
        stopped.append(utteranceId)
    }
}

final class CountdownConfirmationPresenterTests: XCTestCase {
    private func prompt(_ id: String = "a1", mode: ConfirmationMode = .countdown) -> ConfirmationPrompt {
        ConfirmationPrompt(actionId: id, description: "Click Send", actionClass: .irreversible, riskCategory: .send, mode: mode, seconds: 3, deadline: 1_700_000_003_000)
    }

    func testApproveClickResolvesPresent() async throws {
        let display = FakeDisplay()
        let speaker = FakeSpeaker()
        let presenter = CountdownConfirmationPresenter(display: display, speaker: speaker, clock: ManualClock(now: 1_700_000_000_000), locale: .en)
        let taskPrompt = prompt()
        let task = Task { await presenter.present(taskPrompt) }
        await eventually { await display.shown.count == 1 }
        let last = await display.last
        let presentation = try XCTUnwrap(last)
        XCTAssertEqual(presentation.actionId, "a1")
        XCTAssertEqual(presentation.detail, "Click Send")
        XCTAssertEqual(presentation.title(at: 1_700_000_000_000), "Sending in 3")
        XCTAssertEqual(presentation.approveLabel, "Do it now")
        XCTAssertEqual(presentation.denyLabel, "Cancel")
        await eventually { await speaker.spoken.count == 1 }
        let spoken = await speaker.spoken.first
        XCTAssertEqual(spoken?.0, "Sending in 3 seconds. Say stop or press Escape to cancel.")
        XCTAssertEqual(spoken?.1, .en)

        presentation.onApprove()
        let decision = await task.value
        XCTAssertEqual(decision, .approve(via: .click))
        let hidden = await display.hidden
        XCTAssertEqual(hidden, ["a1"])
        let stopped = await speaker.stopped
        XCTAssertEqual(stopped, ["a1"])
        let active = await presenter.activeActionIds
        XCTAssertTrue(active.isEmpty)
    }

    func testDenyViaApi() async {
        let display = FakeDisplay()
        let presenter = CountdownConfirmationPresenter(display: display, clock: ManualClock())
        let taskPrompt = prompt()
        let task = Task { await presenter.present(taskPrompt) }
        await eventually { await presenter.activeActionIds == ["a1"] }
        let countdown = await presenter.countdown(for: "a1")
        XCTAssertEqual(countdown?.prompt.actionId, "a1")
        let accepted = await presenter.deny(actionId: "a1", via: .key)
        XCTAssertTrue(accepted)
        let second = await presenter.approve(actionId: "a1")
        XCTAssertFalse(second, "first decision wins")
        let decision = await task.value
        XCTAssertEqual(decision, .deny(via: .key))
    }

    func testCancellationReturnsNilAndHides() async {
        let display = FakeDisplay()
        let presenter = CountdownConfirmationPresenter(display: display, clock: ManualClock())
        let taskPrompt = prompt()
        let task = Task { await presenter.present(taskPrompt) }
        await eventually { await display.shown.count == 1 }
        task.cancel()
        let decision = await task.value
        XCTAssertNil(decision)
        await eventually { await display.hidden == ["a1"] }
    }

    func testDismissReturnsNil() async {
        let display = FakeDisplay()
        let presenter = CountdownConfirmationPresenter(display: display, clock: ManualClock())
        let taskPrompt = prompt(mode: .explicit)
        let task = Task { await presenter.present(taskPrompt) }
        await eventually { await presenter.activeActionIds == ["a1"] }
        await presenter.dismiss(actionId: "a1")
        let decision = await task.value
        XCTAssertNil(decision)
        // Idempotent.
        await presenter.dismiss(actionId: "a1")
        let unknown = await presenter.approve(actionId: "a1")
        XCTAssertFalse(unknown)
    }

    func testAlreadyCancelledTaskReturnsImmediately() async {
        let presenter = CountdownConfirmationPresenter(display: FakeDisplay(), clock: ManualClock())
        let cancelledPrompt = prompt()
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await presenter.present(cancelledPrompt)
        }
        let decision = await task.value
        XCTAssertNil(decision)
    }

    func testTurkishLocaleAndNoSpeakerConfigured() async throws {
        let display = FakeDisplay()
        let presenter = CountdownConfirmationPresenter(display: display, clock: ManualClock(now: 1_700_000_000_000))
        await presenter.setLocale(.tr)
        let taskPrompt = prompt()
        let task = Task { await presenter.present(taskPrompt) }
        await eventually { await display.shown.count == 1 }
        let last = await display.last
        let presentation = try XCTUnwrap(last)
        XCTAssertEqual(presentation.title(at: 1_700_000_001_000), "2 sn içinde gönderiyorum")
        XCTAssertEqual(presentation.locale, .tr)
        presentation.onDeny()
        let decision = await task.value
        XCTAssertEqual(decision, .deny(via: .click))
    }

    func testNewPromptForSameActionReplacesOld() async {
        let display = FakeDisplay()
        let presenter = CountdownConfirmationPresenter(display: display, clock: ManualClock())
        let firstPrompt = prompt()
        let first = Task { await presenter.present(firstPrompt) }
        await eventually { await display.shown.count == 1 }
        let secondPrompt = prompt()
        let second = Task { await presenter.present(secondPrompt) }
        await eventually { await display.shown.count == 2 }
        let firstDecision = await first.value
        XCTAssertNil(firstDecision)
        await presenter.approve(actionId: "a1")
        let secondDecision = await second.value
        XCTAssertEqual(secondDecision, .approve(via: .click))
    }
}
