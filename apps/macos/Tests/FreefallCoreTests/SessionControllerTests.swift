import Foundation
import XCTest
@testable import FreefallCore

/// Drives a `SessionController` against a scripted gateway and platform fakes.
final class ControllerHarness: @unchecked Sendable {
    let transport = MockTransportFactory()
    let ax = FakeAccessibility()
    let settle = FakeSettle()
    let executor = FakeExecutor()
    let input = FakeInputMonitor()
    let overlays = FakeOverlays()
    let confirmation = FakeConfirmation()
    let player = FakeAudioPlayer()
    let capture = FakeAudioCapture()
    let screen = FakeScreen()
    let controller: SessionController
    let recorder: EventRecorder
    private(set) var conn: MockConnection!
    private let serverSeq = Locked(1)

    init(appPolicy: AppPolicySnapshot = AppPolicySnapshot()) {
        let deps = SessionDependencies(
            accessibility: ax,
            settle: settle,
            executor: executor,
            input: input,
            overlays: overlays,
            confirmation: confirmation,
            screen: screen,
            audioCapture: capture,
            audioPlayer: player,
            transport: transport,
            clock: SystemClock(timeScale: 0.01)
        )
        controller = SessionController(
            // The test clock runs 100x faster: 200 s of clock time is 2 s real time.
            configuration: testConfiguration(
                appPolicy: appPolicy,
                reconnect: ReconnectPolicy(attemptTimeoutMs: 200_000),
                handshakeTimeoutMs: 200_000
            ),
            dependencies: deps,
            options: SessionControllerOptions(escapeTwiceWindowMs: 60_000, stopGraceMs: 2000)
        )
        recorder = EventRecorder(controller.events)
    }

    /// Start, answer the handshake and consume the initial AX snapshot.
    func start(policy: EffectivePolicy = EffectivePolicy(appBlocklist: ["com.1password.1password"])) async throws {
        async let started: Void = controller.start()
        conn = try await transport.connection(0)
        let hello = try await conn.nextClientMessage()
        XCTAssertEqual(hello.type, "session.start")
        conn.deliver(Gateway.message(1, Gateway.ready(policy: policy)))
        try await started
        _ = try await conn.nextClientMessage(ofType: "observation.ax")
    }

    func server(_ body: ServerBody) {
        let seq = serverSeq.update { s -> Int in
            s += 1
            return s
        }
        conn.deliver(Gateway.message(seq, body))
    }

    func next(_ type: String, file: StaticString = #filePath, line: UInt = #line) async throws -> ClientMessage {
        try await conn.nextClientMessage(ofType: type, file: file, line: line)
    }

    func result(_ type: String = "action.result", file: StaticString = #filePath, line: UInt = #line) async throws -> ActionResultBody {
        let message = try await next(type, file: file, line: line)
        guard case .actionResult(let result) = message.body else { throw MockNetworkError() }
        return result
    }

    var state: SessionState {
        get async { await controller.state }
    }
}

final class SessionControllerTests: XCTestCase {
    func testStartTransitionsAndRedactedInitialSnapshot() async throws {
        let h = ControllerHarness()
        async let started: Void = h.controller.start()
        let conn = try await h.transport.connection(0)
        _ = try await conn.nextClientMessage()
        conn.deliver(Gateway.message(1, Gateway.ready()))
        try await started
        let snapshot = try await conn.nextClientMessage(ofType: "observation.ax")
        guard case .observationAx(.snapshot(let snap, _)) = snapshot.body else { return XCTFail() }
        XCTAssertNil(snap.root.find(ref: "e6")?.value, "secure values never leave the device")
        XCTAssertEqual(snap.root.find(ref: "e6")?.secure, true)
        let state = await h.state
        XCTAssertEqual(state, .listening)
        XCTAssertEqual(h.recorder.states.prefix(2), [.connecting, .listening])
        XCTAssertTrue(h.input.started.get())
        XCTAssertTrue(h.capture.started.get())
        XCTAssertTrue(h.ax.observing.get())
        XCTAssertEqual(h.ax.policy.get()?.appBlocklist, ["com.1password.1password"])
    }

    func testStartFailureEndsSession() async throws {
        let h = ControllerHarness()
        async let started: Void = h.controller.start()
        let conn = try await h.transport.connection(0)
        _ = try await conn.nextClientMessage()
        conn.deliver(Gateway.message(0, .error(ErrorPayload(code: .quotaExhausted, message: "quota", retryable: false, fatal: true))))
        do {
            try await started
            XCTFail("expected failure")
        } catch {}
        let state = await h.state
        XCTAssertEqual(state, .ended)
    }

    /// Found by the live gateway test: `start()` and the client's event stream both
    /// report a failed start, and whichever ran first decided the end reason. A refused
    /// handshake must always carry the gateway's error, a connect failure must never
    /// look like the user pressing Stop.
    func testRefusedHandshakeAlwaysEndsWithTheGatewayError() async throws {
        let refusal = ErrorPayload(code: .unauthorized, message: "Invalid token.", retryable: false, fatal: true)
        for _ in 0..<25 {
            let h = ControllerHarness()
            async let started: Void = h.controller.start()
            let conn = try await h.transport.connection(0)
            _ = try await conn.nextClientMessage()
            conn.deliver(Gateway.message(0, .error(refusal)))
            do {
                try await started
                XCTFail("expected failure")
            } catch {
                XCTAssertEqual(error as? SessionClientError, .handshakeRejected(refusal))
            }
            await eventually { h.recorder.endInfo != nil }
            XCTAssertEqual(h.recorder.endInfo, .fatal(refusal))
        }
    }

    func testConnectFailureAlwaysEndsWithStartFailed() async throws {
        for _ in 0..<25 {
            let h = ControllerHarness()
            h.transport.refuseNext(1)
            do {
                try await h.controller.start()
                XCTFail("expected failure")
            } catch {}
            await eventually { h.recorder.endInfo != nil }
            guard case .startFailed? = h.recorder.endInfo else {
                return XCTFail("end info \(String(describing: h.recorder.endInfo))")
            }
        }
    }

    func testActionExecutesSettlesAndReportsOnce() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(.agentState(AgentStatePayload(state: .thinking)))
        await eventually { await h.state == .planning }
        h.server(Gateway.actionRequest("a1"))
        let settled = try await h.next("observation.settled")
        guard case .observationSettled(let s) = settled.body else { return XCTFail() }
        XCTAssertEqual(s.actionId, "a1")
        let result = try await h.result()
        XCTAssertEqual(result.actionId, "a1")
        XCTAssertEqual(result.status, .ok)
        XCTAssertEqual(result.resolvedBy, .ref)
        XCTAssertEqual(result.settledAt, 1_797_415_200_500)
        XCTAssertEqual(h.executor.executed.get(), [.click(ClickAction(target: .ref("e5")))])
        XCTAssertTrue(h.recorder.states.contains(.acting))
        // A duplicate request for a finished action gets no second result.
        h.server(Gateway.actionRequest("a1"))
        h.server(Gateway.actionRequest("a2", expectSettle: false))
        let second = try await h.result()
        XCTAssertEqual(second.actionId, "a2")
        XCTAssertEqual(h.executor.executed.get().count, 2)
        XCTAssertEqual(h.recorder.results.map(\.actionId), ["a1", "a2"])
    }

    func testActionsRunSequentiallyInArrivalOrder() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.executor.behaviours.set(["a1": .delay(milliseconds: 30)])
        h.server(Gateway.actionRequest("a1", expectSettle: false))
        h.server(Gateway.actionRequest("a2", .key(KeyAction(keys: ["cmd", "r"])), expectSettle: false))
        h.server(Gateway.actionRequest("a3", .wait(WaitAction(ms: 100)), expectSettle: false))
        let ids = [try await h.result().actionId, try await h.result().actionId, try await h.result().actionId]
        XCTAssertEqual(ids, ["a1", "a2", "a3"])
        // wait/settle never reach the executor.
        XCTAssertEqual(h.executor.executed.get().count, 2)
    }

    func testExecutorErrorsMapToStatuses() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.executor.behaviours.set([
            "a1": .fail(ActionError(code: .targetNotFound, message: "gone")),
            "a2": .fail(ActionError(code: .secureField, message: "secure")),
            "a3": .hang,
        ])
        h.server(Gateway.actionRequest("a1"))
        h.server(Gateway.actionRequest("a2"))
        h.server(Gateway.actionRequest("a3", timeoutMs: 1000))
        let r1 = try await h.result()
        let r2 = try await h.result()
        let r3 = try await h.result()
        XCTAssertEqual(r1.status, .failed)
        XCTAssertEqual(r1.error?.code, .targetNotFound)
        XCTAssertEqual(r2.status, .blocked)
        XCTAssertEqual(r3.status, .timeout)
    }

    // MARK: - Confirmation (FR-14)

    func testCountdownElapsesAndApproves() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(Gateway.actionRequest("a20", risk: .send, confirm: true, seconds: 3))
        await eventually { await h.state == .awaitingConfirmation }
        let response = try await h.next("confirmation.response")
        guard case .confirmationResponse(let c) = response.body else { return XCTFail() }
        XCTAssertEqual(c, ConfirmationResponsePayload(actionId: "a20", approved: true, via: .countdownElapsed))
        let result = try await h.result()
        XCTAssertEqual(result.status, .ok)
        XCTAssertEqual(h.confirmation.presented.get().first?.seconds, 3)
        XCTAssertEqual(h.confirmation.dismissed.get(), ["a20"])
        XCTAssertEqual(h.executor.executed.get().count, 1)
    }

    func testUserApprovesByClick() async throws {
        let h = ControllerHarness()
        h.confirmation.decision.set(.approve(via: .click))
        try await h.start()
        h.server(Gateway.actionRequest("a20", risk: .send, confirm: true, seconds: 30))
        guard case .confirmationResponse(let c) = try await h.next("confirmation.response").body else { return XCTFail() }
        XCTAssertEqual(c.via, .click)
        XCTAssertTrue(c.approved)
        let r = try await h.result()
        XCTAssertEqual(r.status, .ok)
    }

    func testUserDeniesConfirmation() async throws {
        let h = ControllerHarness()
        h.confirmation.decision.set(.deny(via: .click))
        try await h.start()
        h.server(Gateway.actionRequest("a20", risk: .send, confirm: true, seconds: 30))
        guard case .confirmationResponse(let c) = try await h.next("confirmation.response").body else { return XCTFail() }
        XCTAssertFalse(c.approved)
        let result = try await h.result()
        XCTAssertEqual(result.status, .cancelled)
        XCTAssertEqual(result.error?.code, .userDenied)
        XCTAssertTrue(h.executor.executed.get().isEmpty, "nothing reaches the screen after a denial")
    }

    func testVoiceResolutionFromServer() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(Gateway.actionRequest("a21", .key(KeyAction(keys: ["cmd", "delete"])), risk: .delete, confirm: true, seconds: 30, mode: .explicit))
        await eventually { await h.state == .awaitingConfirmation }
        h.server(.confirmationResolve(ConfirmationResolvePayload(actionId: "a21", approved: true)))
        let result = try await h.result()
        XCTAssertEqual(result.status, .ok)
        XCTAssertFalse(h.conn.sentMessages.contains { $0.type == "confirmation.response" }, "server-side decisions are not echoed")
    }

    func testVoiceDenialFromServer() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(Gateway.actionRequest("a21", risk: .delete, confirm: true, seconds: 30, mode: .explicit))
        await eventually { await h.state == .awaitingConfirmation }
        h.server(.confirmationResolve(ConfirmationResolvePayload(actionId: "a21", approved: false)))
        let result = try await h.result()
        XCTAssertEqual(result.status, .cancelled)
        XCTAssertEqual(result.error?.code, .userDenied)
        XCTAssertTrue(h.executor.executed.get().isEmpty)
    }

    func testExplicitConfirmationTimesOut() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(Gateway.actionRequest("a21", risk: .delete, confirm: true, seconds: 1, mode: .explicit, timeoutMs: 1000))
        let result = try await h.result()
        XCTAssertEqual(result.status, .timeout)
        XCTAssertEqual(result.error?.code, .userDenied)
        XCTAssertTrue(h.executor.executed.get().isEmpty)
    }

    func testConfirmationRiskAlwaysPausesEvenIfServerOmitsIt() async throws {
        let h = ControllerHarness()
        h.confirmation.decision.set(.approve(via: .key))
        try await h.start()
        h.server(Gateway.actionRequest("a30", risk: .publish, confirm: false))
        _ = try await h.next("confirmation.response")
        let r = try await h.result()
        XCTAssertEqual(r.status, .ok)
        XCTAssertEqual(h.confirmation.presented.get().first?.seconds, ActionLimits.defaultConfirmationSeconds)
    }

    func testEscapeDeniesPendingConfirmation() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(Gateway.actionRequest("a20", risk: .send, confirm: true, seconds: 30))
        await eventually { await h.state == .awaitingConfirmation }
        await h.controller.handleInput(.escapeKey(at: 1))
        guard case .confirmationResponse(let c) = try await h.next("confirmation.response").body else { return XCTFail() }
        XCTAssertEqual(c, ConfirmationResponsePayload(actionId: "a20", approved: false, via: .key))
        let r = try await h.result()
        XCTAssertEqual(r.error?.code, .userDenied)
    }

    // MARK: - Takeover (FR-13)

    func testTakeoverCancelsInFlightPausesAndResumes() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.executor.behaviours.set(["a12": .hang])
        h.server(Gateway.actionRequest("a12", .type(TypeTextAction(target: .ref("e3"), text: "hello"))))
        h.server(Gateway.actionRequest("a13"))
        await eventually { !h.executor.executed.get().isEmpty }
        await h.controller.handleInput(.physicalInput(source: .mouse, at: 1_797_415_200_900, haltLatencyMs: 9))

        // a13 may be queued (cancelled with a12) or arrive after the takeover
        // (rejected because paused); either way the in-flight result precedes user.takeover.
        await eventually {
            let types = h.conn.sentMessages.map(\.type)
            return types.filter { $0 == "action.result" }.count == 2 && types.contains("user.takeover")
        }
        let sent = h.conn.sentMessages
        let results = sent.compactMap { m -> ActionResultBody? in if case .actionResult(let r) = m.body { return r } else { return nil } }
        XCTAssertEqual(results.map(\.actionId), ["a12", "a13"])
        XCTAssertEqual(results.map { $0.error?.code }, [.userTakeover, .userTakeover])
        let takeoverIndex = try XCTUnwrap(sent.firstIndex { $0.type == "user.takeover" })
        let a12Index = try XCTUnwrap(sent.firstIndex { if case .actionResult(let r) = $0.body { return r.actionId == "a12" } else { return false } })
        XCTAssertLessThan(a12Index, takeoverIndex)
        guard case .userTakeover(let t) = sent[takeoverIndex].body else { return XCTFail() }
        XCTAssertEqual(t.source, .mouse)
        XCTAssertEqual(t.haltLatencyMs, 9)
        _ = try await h.next("user.takeover")
        await eventually { h.executor.cancelled.get() == ["a12"] }
        XCTAssertTrue(h.executor.halted.get())
        let paused = await h.state
        XCTAssertEqual(paused, .pausedByUser)

        // No new actions while paused.
        h.server(Gateway.actionRequest("a14"))
        let r3 = try await h.result()
        XCTAssertEqual(r3.actionId, "a14")
        XCTAssertEqual(r3.status, .cancelled)
        XCTAssertEqual(h.executor.executed.get().count, 1)

        await h.controller.resumeAfterTakeover()
        _ = try await h.next("user.resume")
        _ = try await h.next("observation.ax")
        XCTAssertFalse(h.executor.halted.get())
        let resumed = await h.state
        XCTAssertEqual(resumed, .listening)
        h.server(Gateway.actionRequest("a15", expectSettle: false))
        let r = try await h.result()
        XCTAssertEqual(r.status, .ok)
    }

    func testTakeoverDuringConfirmationDeniesIt() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(Gateway.actionRequest("a20", risk: .send, confirm: true, seconds: 30))
        await eventually { await h.state == .awaitingConfirmation }
        await h.controller.handleInput(.physicalInput(source: .keyboard, at: 5, haltLatencyMs: nil))
        guard case .confirmationResponse(let c) = try await h.next("confirmation.response").body else { return XCTFail() }
        XCTAssertEqual(c, ConfirmationResponsePayload(actionId: "a20", approved: false, via: .key))
        let r = try await h.result()
        XCTAssertEqual(r.error?.code, .userTakeover)
        _ = try await h.next("user.takeover")
        XCTAssertTrue(h.executor.executed.get().isEmpty)
    }

    func testPhysicalInputWhileListeningIsNotATakeover() async throws {
        let h = ControllerHarness()
        try await h.start()
        await h.controller.handleInput(.physicalInput(source: .mouse, at: 1, haltLatencyMs: 2))
        let state = await h.state
        XCTAssertEqual(state, .listening)
        XCTAssertFalse(h.conn.sentMessages.contains { $0.type == "user.takeover" })
    }

    // MARK: - Barge-in (FR-03), cancel

    func testBargeInStopsInterruptiblePlaybackLocally() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(.agentSay(AgentSayPayload(utteranceId: "s4", text: "Sending it now", lang: .en, audioStreamId: 4)))
        h.server(.agentSay(AgentSayPayload(utteranceId: "s5", text: "Safety prompt", lang: .en, audioStreamId: 5, interruptible: false)))
        h.conn.deliverBinary(try MediaFrame(kind: .audioOut, streamId: 4, seq: 0, timestamp: 1, payload: Data([1, 2])).encoded())
        h.conn.deliverBinary(try MediaFrame(kind: .audioOut, streamId: 5, seq: 0, timestamp: 1, payload: Data([1, 2])).encoded())
        await eventually { h.player.enqueued.get().count == 2 }

        await h.controller.handleAudioCapture(.speechStarted(streamId: 9, at: 77))
        guard case .audioControl(let control) = try await h.next("audio.control").body else { return XCTFail() }
        XCTAssertEqual(control.event, .vadStart)
        XCTAssertEqual(control.streamId, 9)
        XCTAssertEqual(control.at, 77)
        XCTAssertEqual(h.player.stopped.get(), [4], "only interruptible speech stops")

        // Late frames of the stopped stream are dropped.
        h.conn.deliverBinary(try MediaFrame(kind: .audioOut, streamId: 4, seq: 1, timestamp: 2, payload: Data([3])).encoded())
        h.conn.deliverBinary(try MediaFrame(kind: .audioOut, streamId: 5, seq: 1, timestamp: 2, payload: Data([3])).encoded())
        await eventually { h.player.enqueued.get().count == 3 }
        XCTAssertEqual(h.player.enqueued.get().map(\.streamId), [4, 5, 5])

        // Audio frames are forwarded; vad.end carries the same utterance id.
        await h.controller.handleAudioCapture(.frame(MediaFrame(kind: .audioIn, streamId: 9, seq: 0, timestamp: 78, payload: Data(count: 640))))
        await h.controller.handleAudioCapture(.speechEnded(streamId: 9, at: 90))
        guard case .audioControl(let end) = try await h.next("audio.control").body else { return XCTFail() }
        XCTAssertEqual(end.event, .vadEnd)
        XCTAssertEqual(end.utteranceId, control.utteranceId)
        await eventually { h.conn.sentFrames.contains { $0.kind == .audioIn && $0.streamId == 9 } }
    }

    func testAgentSayCancelAndActionCancel() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(.agentSay(AgentSayPayload(utteranceId: "s1", text: "Hi", lang: .en, audioStreamId: 1)))
        h.server(.agentSayCancel(AgentSayCancelPayload(utteranceId: "s1")))
        await eventually { h.player.stopped.get() == [1] }

        h.executor.behaviours.set(["a7": .hang])
        h.server(Gateway.actionRequest("a7"))
        h.server(Gateway.actionRequest("a8"))
        await eventually { !h.executor.executed.get().isEmpty }
        h.server(.actionCancel(ActionCancelPayload(actionId: "a8", reason: .replan)))
        h.server(.actionCancel(ActionCancelPayload(actionId: "a7", reason: .bargeIn)))
        let r1 = try await h.result()
        let r2 = try await h.result()
        XCTAssertEqual(r1.actionId, "a8")
        XCTAssertNil(r1.error)
        XCTAssertEqual(r2.actionId, "a7")
        XCTAssertEqual(r2.error?.code, .userDenied)
        await eventually { h.executor.cancelled.get() == ["a7"] }
        XCTAssertEqual(h.executor.executed.get().count, 1, "a cancelled queued action never runs")
    }

    // MARK: - Stop (FR-01)

    func testEscapeTwiceStopsTheSession() async throws {
        let h = ControllerHarness()
        try await h.start()
        let stopper = Task {
            await h.controller.handleInput(.escapeKey(at: 1))
            await h.controller.handleInput(.escapeKey(at: 2))
        }
        guard case .userStop(let stop) = try await h.next("user.stop").body else { return XCTFail() }
        XCTAssertEqual(stop.source, .escapeTwice)
        h.server(.sessionEnded(SessionEndedPayload(reason: .userStop, activeMinutes: 1, actionCount: 0)))
        await stopper.value
        let state = await h.state
        XCTAssertEqual(state, .ended)
        await eventually { h.recorder.endInfo != nil }
        XCTAssertEqual(h.recorder.endInfo, .userStopped(.escapeTwice))
        XCTAssertTrue(h.conn.isClosed)
        XCTAssertFalse(h.input.started.get())
        XCTAssertFalse(h.capture.started.get())
        XCTAssertFalse(h.ax.observing.get())
    }

    func testStopCancelsRunningActionFirst() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.executor.behaviours.set(["a1": .hang])
        h.server(Gateway.actionRequest("a1"))
        await eventually { !h.executor.executed.get().isEmpty }
        let stopper = Task { await h.controller.stop(source: .button) }
        let result = try await h.result()
        XCTAssertEqual(result.status, .cancelled)
        _ = try await h.next("user.stop")
        await stopper.value // grace period elapses without session.ended
        let state = await h.state
        XCTAssertEqual(state, .ended)
    }

    func testServerEndedSession() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(.sessionEnded(SessionEndedPayload(reason: .quotaExhausted, activeMinutes: 600, actionCount: 9)))
        await eventually { h.recorder.endInfo != nil }
        XCTAssertEqual(h.recorder.endInfo, .server(SessionEndedPayload(reason: .quotaExhausted, activeMinutes: 600, actionCount: 9)))
    }

    // MARK: - Mode, policy, perception

    func testTeachModeBlocksActionsAndDrivesOverlays() async throws {
        let h = ControllerHarness()
        try await h.start()
        await h.controller.setMode(.teach)
        guard case .modeSet(let set) = try await h.next("mode.set").body else { return XCTFail() }
        XCTAssertEqual(set.mode, .teach)
        h.server(Gateway.actionRequest("a1"))
        let result = try await h.result()
        XCTAssertEqual(result.status, .blocked)
        XCTAssertEqual(result.error?.code, .policyDenied)
        XCTAssertTrue(h.executor.executed.get().isEmpty)

        let overlay = OverlayShowPayload(overlayId: "o1", items: [.highlight(anchor: .ref("e12"), shape: .box, label: nil)])
        h.server(.overlayShow(overlay))
        await eventually { h.overlays.shown.get() == [overlay] }
        h.server(.overlayClear(OverlayClearPayload(overlayId: "o1")))
        await eventually { h.overlays.cleared.get() == ["o1"] }
        await h.controller.setMode(.act)
        await eventually { h.overlays.cleared.get() == ["o1", nil] }
    }

    /// Found by the live gateway test: switching mode while listening leaves the
    /// session state unchanged, but the activity indicator must still follow it.
    func testActivityIndicatorFollowsModeSwitchWhileListening() async throws {
        let h = ControllerHarness()
        try await h.start()
        await eventually { h.overlays.activities.get().last == .listening }
        await h.controller.setMode(.teach)
        await eventually { h.overlays.activities.get().last == .teaching }
        XCTAssertEqual(h.overlays.activities.get().last, .teaching)
        await h.controller.setMode(.act)
        await eventually { h.overlays.activities.get().last == .listening }
        XCTAssertEqual(h.overlays.activities.get().last, .listening)
        // No duplicate updates for an unchanged indicator.
        let activities = h.overlays.activities.get()
        XCTAssertFalse(zip(activities, activities.dropFirst()).contains { $0 == $1 })
    }

    func testClientPolicyBlocksBlocklistedAppAndSecureTyping() async throws {
        let h = ControllerHarness(appPolicy: AppPolicySnapshot(appBlocklist: ["com.apple.mail"]))
        try await h.start()
        h.server(Gateway.actionRequest("a1"))
        let blocked = try await h.result()
        XCTAssertEqual(blocked.status, .blocked)
        XCTAssertEqual(blocked.error?.code, .appBlocked)

        h.ax.app.set(AppContext(bundleId: "com.apple.Notes", name: "Notes", pid: 1))
        h.server(Gateway.actionRequest("a2", .type(TypeTextAction(target: .ref("e6"), text: "hunter2"))))
        let secure = try await h.result()
        XCTAssertEqual(secure.status, .blocked)
        XCTAssertEqual(secure.error?.code, .secureField)
        XCTAssertTrue(h.executor.executed.get().isEmpty)
    }

    func testBlocklistedAppIsNeverUploaded() async throws {
        let h = ControllerHarness(appPolicy: AppPolicySnapshot(appBlocklist: ["com.apple.mail"]))
        try await h.start()
        h.server(.perceptionRequest(.axSnapshot(AxSnapshotRequest(requestId: "q1"))))
        guard case .observationAx(.snapshot(let snap, let requestId)) = try await h.next("observation.ax").body else { return XCTFail() }
        XCTAssertEqual(requestId, "q1")
        XCTAssertEqual(snap.root.subtreeCount, 1)
        XCTAssertNil(snap.root.find(ref: "e3"))
    }

    func testPerceptionFramesAndPublishedObservations() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.server(.perceptionRequest(.framesStart(FramesStartRequest(requestId: "q2", fps: 10, reason: .canvasApp))))
        await eventually { !h.screen.configurations.get().isEmpty }
        let config = try XCTUnwrap(h.screen.configurations.get().first)
        XCTAssertEqual(config.fps, 10)
        XCTAssertEqual(config.maskedBundleIds, ["com.1password.1password"])
        XCTAssertEqual(config.maxVideoKbps, Limits.maxVideoKbps)

        let meta = FrameMeta(frameSeq: 3, capturedAt: 5, width: 4, height: 4, scale: 1, displayId: 1, region: ScreenRect(x: 0, y: 0, w: 4, h: 4), byteLength: 1, requestId: "q2")
        await h.controller.publishFrame(meta, jpeg: Data([0xFF, 0xD8, 0xFF, 0xD9]))
        guard case .observationFrameMeta(let sentMeta) = try await h.next("observation.frame.meta").body else { return XCTFail() }
        XCTAssertEqual(sentMeta.frame.byteLength, 4)
        await eventually { h.conn.sentFrames.contains { $0.kind == .videoJPEG && $0.seq == 3 } }

        h.server(.perceptionRequest(.framesStop(requestId: "q2")))
        await eventually { h.screen.stops.get() == 1 }

        let diff = AXDiff(snapshotId: "ax-2", baseSnapshotId: "ax-1", changes: [
            .update(ref: "e6", patch: AXNodePatch(value: "secret", secure: true)),
        ], capturedAt: 9)
        await h.controller.publishObservation(.diff(diff, requestId: nil))
        guard case .observationAx(.diff(let sent, _)) = try await h.next("observation.ax").body,
              case .update(_, let patch) = sent.changes.first else { return XCTFail() }
        XCTAssertNil(patch.value)
    }

    // MARK: - Reconnect (NFR-06)

    func testActionResultIsReplayedAfterReconnect() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.executor.behaviours.set(["a1": .delay(milliseconds: 60)])
        h.server(Gateway.actionRequest("a1", expectSettle: false))
        await eventually { !h.executor.executed.get().isEmpty }
        let lastBeforeDrop = h.conn.sentMessages.map(\.seq).max() ?? 0
        h.conn.drop()
        await eventually { await h.state == .reconnecting }
        await eventually { h.recorder.results.count == 1 }

        let conn2 = try await h.transport.connection(1)
        guard case .sessionResume(let resume) = try await conn2.nextClientMessage().body else { return XCTFail() }
        XCTAssertEqual(resume.lastSeq, 2)
        conn2.deliver(Gateway.message(3, Gateway.ready(resumed: true, lastClientSeq: lastBeforeDrop, token: "rt_2")))
        let replayed = try await conn2.nextClientMessage(ofType: "action.result")
        guard case .actionResult(let result) = replayed.body else { return XCTFail() }
        XCTAssertEqual(result.actionId, "a1")
        XCTAssertEqual(result.status, .ok)
        XCTAssertEqual(replayed.seq, lastBeforeDrop + 1)
        // Fresh state follows the resume.
        guard case .observationAx(.snapshot) = try await conn2.nextClientMessage(ofType: "observation.ax").body else { return XCTFail() }
        await eventually { await h.state == .listening }
        XCTAssertTrue(h.recorder.states.contains(.reconnecting))
    }

    func testObservationsAreNotQueuedWhileReconnectingAndTakeoverStillWorks() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.executor.behaviours.set(["a1": .hang])
        h.server(Gateway.actionRequest("a1"))
        await eventually { !h.executor.executed.get().isEmpty }
        h.conn.drop()
        await eventually { await h.state == .reconnecting }
        let tree = sampleTree()
        await h.controller.publishObservation(.snapshot(AXSnapshot(snapshotId: "ax-x", app: mailApp, root: tree, capturedAt: 1, truncated: false), requestId: nil))
        // Physical input during the reconnect still pauses the agent.
        await h.controller.handleInput(.physicalInput(source: .keyboard, at: 3, haltLatencyMs: 4))
        await eventually { h.executor.halted.get() }

        let conn2 = try await h.transport.connection(1)
        _ = try await conn2.nextClientMessage()
        conn2.deliver(Gateway.message(3, Gateway.ready(resumed: true, lastClientSeq: 1, token: "rt_2")))
        let result = try await conn2.nextClientMessage(ofType: "action.result")
        guard case .actionResult(let r) = result.body else { return XCTFail() }
        XCTAssertEqual(r.error?.code, .userTakeover)
        _ = try await conn2.nextClientMessage(ofType: "user.takeover")
        await eventually { await h.state == .pausedByUser }
        XCTAssertFalse(conn2.sentMessages.contains {
            if case .observationAx(.snapshot(let snap, _)) = $0.body { return snap.snapshotId == "ax-x" } else { return false }
        }, "observations published while disconnected are dropped, not replayed")
    }

    func testResumeFailureRestartsSessionWithoutResults() async throws {
        let h = ControllerHarness()
        try await h.start()
        h.executor.behaviours.set(["a1": .hang])
        h.server(Gateway.actionRequest("a1"))
        await eventually { !h.executor.executed.get().isEmpty }
        h.conn.drop()
        let conn2 = try await h.transport.connection(1)
        _ = try await conn2.nextClientMessage()
        conn2.deliver(Gateway.message(0, .error(ErrorPayload(code: .resumeFailed, message: "expired", retryable: false, fatal: true))))
        let conn3 = try await h.transport.connection(2)
        let hello = try await conn3.nextClientMessage()
        XCTAssertEqual(hello.type, "session.start")
        conn3.deliver(Gateway.message(1, Gateway.ready(token: "rt_fresh")))
        _ = try await conn3.nextClientMessage(ofType: "observation.ax")
        await eventually { await h.state == .listening }
        XCTAssertTrue(h.recorder.events.get().contains { if case .sessionRestarted = $0 { return true } else { return false } })
        XCTAssertFalse(conn3.sentMessages.contains { $0.type == "action.result" }, "results of the old session are not sent to the new one")
        XCTAssertEqual(h.input.startCount.get(), 1, "peripherals are started once")
        await eventually { h.executor.cancelled.get() == ["a1"] }
    }
}
