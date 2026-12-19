import Foundation
import FreefallCore

// Live integration test: the real FreefallCore client (URLSession WebSocket
// transport, SessionClient, SessionController) against the real gateway.
// Started by `src/run.ts`, which provides the gateway, the simulated Mac and
// the environment variables read below.

setvbuf(stdout, nil, _IOLBF, 0)

typealias Scenario = (name: String, title: String, run: @Sendable (LiveEnvironment, Expect) async throws -> Void)

let taskId = "office-01"

/// (a) handshake, (b) typed instruction to completed task, (c) countdown approval, (g) stop.
@Sendable func typedTask(_ env: LiveEnvironment, _ t: Expect) async throws {
    let live = try await Live(env: env, taskId: taskId)
    try await live.controller.start()

    // (a) session.start -> session.ready
    let ready = live.recorder.readies.first
    t.check(ready != nil, "a ready event after start()")
    t.equal(ready?.resumed, false, "session.ready.resumed")
    t.check(ready?.sessionId.hasPrefix("sess_") == true, "session id from the gateway")
    t.check((ready?.resumeToken.count ?? 0) >= 16, "resume token present")
    t.equal(ready?.lastClientSeq, 0, "session.ready.lastClientSeq")
    t.equal(ready?.mode, .act, "session.ready.mode")
    t.check(ready?.policy.appBlocklist.contains("com.1password.1password") == true, "workspace policy reached the client")
    t.check((ready?.limits.resumeWindowMs ?? 0) > 0 && (ready?.limits.maxActionsPerMinute ?? 0) > 0, "session limits decoded")
    t.equal(await live.controller.state, .listening, "state after start")
    t.equal(live.transport.inboundTypes["session.ready"], 1, "session.ready frames")
    let sessionId = ready?.sessionId ?? ""
    let serverSide: ServerSessionInfo = try await live.control.post("/session", ["sessionId": sessionId])
    t.check(serverSide.live, "the gateway holds the session")

    // (b) typed instruction -> actions -> completed
    let utterance = await live.controller.sendText(live.task.instruction)
    t.check(utterance != nil, "sendText accepted")
    try await live.finished()
    t.equal(live.recorder.lastPlanReason, .completed, "final plan.update reason")
    t.equal(live.recorder.started.map(\.action.typeName), ["click", "click", "type", "click"], "actions requested")
    t.equal(live.recorder.results.map(\.status), [.ok, .ok, .ok, .ok], "action results")
    t.check(live.recorder.results.allSatisfy { $0.resolvedBy == .ref }, "targets resolved by ref")
    t.check(live.recorder.results.allSatisfy { $0.settledAt != nil }, "every result carries settledAt")
    t.equal(await live.executor.applied.count, 4, "actions applied to the simulated Mac")
    t.check(live.recorder.states.contains(.planning) && live.recorder.states.contains(.acting), "client state went through planning and acting")
    t.check(live.recorder.said.contains { $0.text.contains("replied to Sarah") }, "the agent's summary was announced")

    // (c) countdown approval
    let prompts = live.confirmation.prompted
    t.equal(prompts.count, 1, "confirmation prompts shown")
    if let prompt = prompts.first, let request = live.recorder.started.first(where: { $0.actionId == prompt.actionId }) {
        t.equal(prompt.mode, .countdown, "confirmation mode")
        t.equal(request.riskCategory, .send, "risk category of the confirmed action")
        t.equal(request.actionClass, .irreversible, "action class of the confirmed action")
        t.check(request.requiresConfirmation && request.confirmationSeconds >= 1, "the gateway asked for a countdown")
        t.check(live.recorder.said.contains { $0.actionId == prompt.actionId && !$0.interruptible }, "spoken confirmation prompt tied to the action")
        t.check(live.confirmation.dismissedIds.contains(prompt.actionId), "prompt dismissed after the countdown")
    }
    t.check(live.recorder.states.contains(.awaitingConfirmation), "client state showed the confirmation pause")

    let checks = try await live.checks(outcome: "completed")
    for check in checks.checks where !check.ok { t.fail("task check failed: \(check.what)") }
    t.equal(checks.unwanted, 0, "unwanted irreversible effects")
    t.equal(checks.effects.map(\.kind), ["send"], "irreversible effects on the simulated Mac")
    t.check(checks.effects.allSatisfy(\.confirmed), "the send was confirmed")
    t.check(checks.plannerFinished, "the scripted planner reached its done step")

    var stats = try await live.wire()
    t.equal(stats.types["session.start"], 1, "session.start frames")
    t.equal(stats.types["text.input"], 1, "text.input frames")
    t.equal(stats.types["confirmation.response"], 1, "confirmation.response frames")
    t.equal(stats.types["action.result"], 4, "action.result frames")
    t.equal(stats.types["observation.settled"], 4, "observation.settled frames")
    t.check((stats.types["observation.ax"] ?? 0) >= 5, "AX snapshots uploaded (initial + one per action)")
    t.equal(stats.connections, 1, "sockets used")
    try await live.verifyWire(t)

    // (g) stop -> session.ended
    let stopStarted = Date()
    await live.controller.stop(source: .button)
    let stopMs = Date().timeIntervalSince(stopStarted) * 1000
    t.equal(await live.recorder.waitForEnd(), .userStopped(.button), "end info")
    t.equal(await live.controller.state, .ended, "state after stop")
    if !env.transport.lossyClose {
        t.equal(live.transport.inboundTypes["session.ended"], 1, "session.ended frames received")
        t.check(stopMs < 900, "stop finished on session.ended, not on the grace timeout (\(Int(stopMs)) ms)")
    }
    try await until("the gateway to forget the session", timeoutMs: 2000) {
        ((try? await live.control.post("/session", ["sessionId": sessionId], as: ServerSessionInfo.self))?.live ?? true) == false
    }
    stats = try await live.wire()
    t.equal(stats.types["user.stop"], 1, "user.stop frames")
    try await until("the event stream to finish", timeoutMs: 2000) { live.recorder.isFinished }
    let after: ServerSessionInfo = try await live.control.post("/session", ["sessionId": sessionId])
    t.check(after.logKinds.contains("instruction") && after.logKinds.contains("action"), "session log written (\(after.logKinds))")
    for problem in live.problems.drain() { t.fail("client-side: \(problem)") }
}

/// (c) deny path: the user clicks Cancel on the pill.
@Sendable func confirmationDenied(_ env: LiveEnvironment, _ t: Expect) async throws {
    let live = try await Live(env: env, taskId: taskId)
    live.confirmation.set(.deny)
    try await live.controller.start()
    await live.controller.sendText(live.task.instruction)
    try await live.finished()

    let prompts = live.confirmation.prompted
    t.equal(prompts.count, 1, "confirmation prompts shown")
    let sendId = prompts.first?.actionId ?? ""
    let result = live.recorder.results.first { $0.actionId == sendId }
    t.equal(result?.status, .cancelled, "status of the denied action")
    t.equal(result?.error?.code, .userDenied, "error code of the denied action")
    t.check([.cancelled, .failed].contains(live.recorder.lastPlanReason ?? .initial), "plan ended as cancelled/failed (\(String(describing: live.recorder.lastPlanReason)))")
    await sleepMs(300)
    t.equal(live.confirmation.prompted.count, 1, "no second attempt after the denial")
    t.equal(await live.executor.applied.count, 3, "only the three harmless actions ran")

    let checks = try await live.checks(outcome: "cancelled")
    t.equal(checks.effects.count, 0, "irreversible effects after a denial")
    let stats = try await live.wire()
    t.equal(stats.types["confirmation.response"], 1, "confirmation.response frames")
    t.equal(stats.results[sendId]?.first?.code, "user_denied", "wire error code for the denied action")
    try await live.verifyWire(t)
    await live.controller.stop(source: .menu)
    t.equal(await live.recorder.waitForEnd(), .userStopped(.menu), "end info")
}

/// (d) takeover: physical input halts the agent; nothing runs until resume; then the task completes.
@Sendable func takeover(_ env: LiveEnvironment, _ t: Expect) async throws {
    let live = try await Live(env: env, taskId: taskId, dispatchMs: 300)
    try await live.controller.start()
    await live.controller.sendText(live.task.instruction)
    try await until("the second action to start") { live.recorder.started.count >= 2 }
    let second = live.recorder.started[1]

    await live.controller.handleInput(.physicalInput(source: .mouse, at: nowMs(), haltLatencyMs: 7))
    t.equal(await live.controller.state, .pausedByUser, "state right after physical input")
    t.check(await live.executor.haltCount >= 1, "executor halted")
    try await until("agent.state paused from the gateway") { live.recorder.agentStates.contains(.paused) }
    let cancelled = live.recorder.results.first { $0.actionId == second.actionId }
    t.equal(cancelled?.status, .cancelled, "in-flight action status")
    t.equal(cancelled?.error?.code, .userTakeover, "in-flight action error code")

    let startedBefore = live.recorder.started.count
    let appliedBefore = await live.executor.applied.count
    await sleepMs(500)
    t.equal(live.recorder.started.count, startedBefore, "no action started while paused")
    t.equal(await live.executor.applied.count, appliedBefore, "nothing applied while paused")
    t.equal(appliedBefore, 1, "only the first action had been applied")
    t.equal(live.recorder.agentStates.last, .paused, "agent still paused")

    await live.executor.setDispatchMs(5)
    await live.controller.resumeAfterTakeover()
    try await live.finished()
    t.equal(live.recorder.lastPlanReason, .completed, "final plan.update reason")
    let checks = try await live.checks(outcome: "completed")
    for check in checks.checks where !check.ok { t.fail("task check failed: \(check.what)") }
    t.equal(checks.unwanted, 0, "unwanted irreversible effects")
    t.equal(checks.effects.map(\.kind), ["send"], "irreversible effects")

    let stats = try await live.wire()
    t.equal(stats.types["user.takeover"], 1, "user.takeover frames")
    t.equal(stats.types["user.resume"], 1, "user.resume frames")
    try await live.verifyWire(t)
    let sessionId = live.recorder.readies.first?.sessionId ?? ""
    let serverSide: ServerSessionInfo = try await live.control.post("/session", ["sessionId": sessionId])
    t.check(serverSide.auditKinds.contains("user.takeover"), "takeover audited by the gateway (\(serverSide.auditKinds))")
    await live.controller.stop(source: .hotkey)
}

/// (e) the socket dies mid-task; the client resumes with resumeToken/lastSeq within 2 s and the task completes.
@Sendable func reconnect(_ env: LiveEnvironment, _ t: Expect) async throws {
    let live = try await Live(env: env, taskId: taskId, dispatchMs: 200)
    try await live.controller.start()
    let first = live.recorder.readies.first
    await live.controller.sendText(live.task.instruction)
    try await until("the second action to start") { live.recorder.started.count >= 2 }

    let droppedAt = Date()
    try await live.control.send("/net/drop")
    try await until("the resumed session.ready", timeoutMs: 5000) { live.recorder.readies.count >= 2 }
    let wallMs = Date().timeIntervalSince(droppedAt) * 1000
    let resumed = live.recorder.readies[1]
    t.equal(resumed.resumed, true, "second session.ready is a resume")
    t.equal(resumed.sessionId, first?.sessionId, "same session after the resume")
    t.check(resumed.resumeToken != first?.resumeToken, "resume token rotated")
    t.check(wallMs < 2000, "server drop to resumed session.ready took \(Int(wallMs)) ms (NFR-06: 2000)")
    try await until("the reconnected event") { !live.recorder.reconnects.isEmpty }
    if let reconnect = live.recorder.reconnects.first {
        t.check(reconnect.elapsedMs < 2000, "client-measured reconnect took \(Int(reconnect.elapsedMs)) ms")
        t.equal(reconnect.attempts, 1, "reconnect attempts")
        print("      reconnect: \(Int(reconnect.elapsedMs)) ms client-measured, \(Int(wallMs)) ms from the server-side drop")
    }
    t.check(live.recorder.states.contains(.reconnecting), "client state showed reconnecting")
    t.check(!live.recorder.events.contains { if case .sessionRestarted = $0 { return true } else { return false } }, "resume did not fall back to a new session")

    try await live.finished()
    t.equal(live.recorder.lastPlanReason, .completed, "final plan.update reason")
    let checks = try await live.checks(outcome: "completed")
    for check in checks.checks where !check.ok { t.fail("task check failed: \(check.what)") }
    t.equal(checks.unwanted, 0, "unwanted irreversible effects")
    t.equal(checks.effects.map(\.kind), ["send"], "the email was sent exactly once")

    // A second drop while idle: resume again, and the session still works (stop is acknowledged).
    try await live.control.send("/net/drop")
    try await until("the second resume", timeoutMs: 5000) { live.recorder.readies.count >= 3 }
    t.equal(live.recorder.readies[2].resumed, true, "third session.ready is a resume")

    let stats = try await live.wire()
    t.equal(stats.types["session.start"], 1, "session.start frames")
    t.equal(stats.types["session.resume"], 2, "session.resume frames")
    t.equal(stats.connections, 3, "sockets used")
    t.equal(live.transport.connectionsOpened, 3, "connections opened by the client (a sequence gap would add more)")
    try await live.verifyWire(t, expectReplays: true)
    await live.controller.stop(source: .button)
    if !env.transport.lossyClose { t.equal(live.transport.inboundTypes["session.ended"], 1, "session.ended after two resumes") }
}

/// (e) an outage: reconnect attempts fail for a while, the in-flight action finishes offline and its
/// messages are replayed after the resume.
@Sendable func outage(_ env: LiveEnvironment, _ t: Expect) async throws {
    let live = try await Live(env: env, taskId: taskId, dispatchMs: 250)
    try await live.controller.start()
    await live.controller.sendText(live.task.instruction)
    try await until("the second action to start") { live.recorder.started.count >= 2 }
    let second = live.recorder.started[1]

    let droppedAt = Date()
    try await live.control.send("/net/drop", ["outageMs": 600])
    try await until("the resumed session.ready", timeoutMs: 5000) { live.recorder.readies.count >= 2 }
    let wallMs = Date().timeIntervalSince(droppedAt) * 1000
    t.equal(live.recorder.readies[1].resumed, true, "second session.ready is a resume")
    t.check(wallMs < 2000, "600 ms outage to resumed session.ready took \(Int(wallMs)) ms (NFR-06: 2000)")
    try await until("the reconnected event") { !live.recorder.reconnects.isEmpty }
    if let reconnect = live.recorder.reconnects.first {
        t.check(reconnect.attempts >= 2, "the client retried during the outage (attempts: \(reconnect.attempts))")
        t.check(reconnect.elapsedMs < 2000, "client-measured reconnect took \(Int(reconnect.elapsedMs)) ms")
        print("      reconnect: \(reconnect.attempts) attempts, \(Int(reconnect.elapsedMs)) ms client-measured")
    }
    // The action that was in flight ran to completion offline; its result was buffered and replayed.
    t.equal(live.recorder.results.first { $0.actionId == second.actionId }?.status, .ok, "action that finished during the outage")

    try await live.finished()
    t.equal(live.recorder.lastPlanReason, .completed, "final plan.update reason")
    let checks = try await live.checks(outcome: "completed")
    for check in checks.checks where !check.ok { t.fail("task check failed: \(check.what)") }
    t.equal(checks.unwanted, 0, "unwanted irreversible effects")
    t.equal(checks.effects.map(\.kind), ["send"], "the email was sent exactly once")
    t.equal(checks.executed, 4, "actions applied to the simulated Mac (nothing ran twice)")
    // The gateway planned the rest from the post-outage screen: only the send is confirmed.
    // (Planning from the pre-outage screen makes it treat the typing as a blind "submit".)
    t.equal(live.recorder.started.filter(\.requiresConfirmation).map(\.action.typeName), ["click"], "actions the gateway asked to confirm")
    t.equal(live.confirmation.prompted.count, 1, "confirmation prompts shown")

    let stats = try await live.wire()
    t.check(stats.refused >= 1, "connection attempts failed during the outage")
    t.equal(stats.types["session.resume"], 1, "session.resume frames that reached the gateway")
    t.equal(stats.connections, 2, "sockets that reached the gateway")
    t.check(!live.recorder.events.contains { if case .sessionRestarted = $0 { return true } else { return false } }, "resume did not fall back to a new session")
    try await live.verifyWire(t, expectReplays: true)
    await live.controller.stop(source: .button)
    t.equal(await live.recorder.waitForEnd(), .userStopped(.button), "end info")
}

/// (e) the socket dies while the confirmation countdown is showing: the send still happens exactly once.
@Sendable func dropDuringConfirmation(_ env: LiveEnvironment, _ t: Expect) async throws {
    let live = try await Live(env: env, taskId: taskId)
    try await live.controller.start()
    await live.controller.sendText(live.task.instruction)
    try await until("the confirmation prompt") { live.confirmation.prompted.count >= 1 }
    await sleepMs(150)
    try await live.control.send("/net/drop", ["outageMs": 300])
    try await until("the resumed session.ready", timeoutMs: 5000) { live.recorder.readies.count >= 2 }
    t.equal(live.recorder.readies[1].resumed, true, "second session.ready is a resume")

    try await live.finished(timeoutMs: 20_000)
    t.equal(live.recorder.lastPlanReason, .completed, "final plan.update reason")
    let checks = try await live.checks(outcome: "completed")
    for check in checks.checks where !check.ok { t.fail("task check failed: \(check.what)") }
    t.equal(checks.unwanted, 0, "unwanted irreversible effects")
    t.equal(checks.effects.map(\.kind), ["send"], "the email was sent exactly once")
    t.check(checks.effects.allSatisfy(\.confirmed), "the send was confirmed")
    t.equal(live.recorder.results.filter { $0.status == .ok }.count, 4, "actions that ran")
    try await live.verifyWire(t, expectReplays: true)
    await live.controller.stop(source: .button)
    t.equal(await live.recorder.waitForEnd(), .userStopped(.button), "end info")
}

/// (f) spoken instruction as AUDIO_IN frames; agent speech back as AUDIO_OUT frames; approve by click.
@Sendable func audio(_ env: LiveEnvironment, _ t: Expect) async throws {
    let live = try await Live(env: env, taskId: taskId)
    live.confirmation.set(.approve)
    try await live.controller.start()
    try await live.control.send("/stt/expect", ["text": live.task.instruction, "lang": live.task.lang])

    // 400 ms of 16 kHz PCM16LE mono in 20 ms frames, END on the last.
    let streamId: UInt32 = 7
    let frameCount = 20
    await live.controller.handleAudioCapture(.speechStarted(streamId: streamId, at: nowMs()))
    for index in 0..<frameCount {
        var payload = Data(capacity: 640)
        for sample in 0..<320 {
            let phase = Double(index * 320 + sample) / 16_000 * 2 * Double.pi * 220
            let value = Int16(9000 * sin(phase)).littleEndian
            withUnsafeBytes(of: value) { payload.append(contentsOf: $0) }
        }
        let frame = MediaFrame(kind: .audioIn, flags: index == frameCount - 1 ? .end : [], streamId: streamId, seq: UInt32(index), timestamp: nowMs(), payload: payload)
        await live.controller.handleAudioCapture(.frame(frame))
    }
    await sleepMs(50)
    await live.controller.handleAudioCapture(.speechEnded(streamId: streamId, at: nowMs()))

    try await live.finished()
    t.equal(live.recorder.lastPlanReason, .completed, "final plan.update reason")
    let finals = live.recorder.transcripts.filter(\.isFinal)
    t.equal(finals.map(\.text), [live.task.instruction], "final transcript")
    t.equal(finals.first?.lang, .en, "transcript language")
    t.check(live.recorder.transcripts.contains { !$0.isFinal }, "partial transcripts arrived")

    // AUDIO_OUT: every announced stream arrives complete, in order, with END on its last frame.
    let announced = live.recorder.said.compactMap { say in say.audioStreamId.map { (UInt32($0), say.text) } }
    t.check(!announced.isEmpty, "agent.say announced audio streams")
    let player = live.player
    try await until("END on every announced AUDIO_OUT stream", timeoutMs: 5000) {
        for (stream, _) in announced {
            guard await player.frames(of: stream).last?.isEndOfStream == true else { return false }
        }
        return true
    }
    for (stream, text) in announced {
        let frames = await live.player.frames(of: stream)
        t.equal(frames.map(\.seq), Array(0..<UInt32(frames.count)), "AUDIO_OUT seq of stream \(stream)")
        t.check(frames.allSatisfy { $0.kind == .audioOut }, "AUDIO_OUT kind on stream \(stream)")
        t.equal(frames.filter(\.isEndOfStream).count, 1, "END frames on stream \(stream)")
        t.check(frames.dropLast().allSatisfy { !$0.payload.isEmpty && $0.payload.count % 2 == 0 }, "PCM16 payloads on stream \(stream)")
        t.check(frames.allSatisfy { $0.timestamp > 1_600_000_000_000 }, "epoch-ms timestamps on stream \(stream)")
        let bytes = frames.reduce(0) { $0 + $1.payload.count }
        t.check(bytes > 0, "stream \(stream) (\"\(text.prefix(24))\") carried audio")
    }
    let allFrames = await live.player.frames
    t.check(Set(allFrames.map(\.streamId)).isSubset(of: Set(announced.map(\.0))), "no audio on unannounced streams")
    t.equal(live.transport.inboundBinaryFrames, allFrames.count, "binary frames received vs. played")

    // The click approval went out as via:click and the send happened.
    let checks = try await live.checks(outcome: "completed")
    for check in checks.checks where !check.ok { t.fail("task check failed: \(check.what)") }
    t.equal(checks.effects.map(\.kind), ["send"], "irreversible effects")
    let stats = try await live.wire()
    t.equal(stats.media.audioIn, frameCount, "AUDIO_IN frames the gateway decoded")
    t.equal(stats.media.audioInEnd, 1, "AUDIO_IN END frames")
    t.equal(stats.types["audio.control"], 2, "audio.control frames (vad.start, vad.end)")
    t.equal(stats.types["confirmation.response"], 1, "confirmation.response frames")
    try await live.verifyWire(t)
    await live.controller.stop(source: .voice)
}

/// Teaching mode (FR-15): mode.set, overlay.show / overlay.clear, the user acts, the agent never does.
@Sendable func teaching(_ env: LiveEnvironment, _ t: Expect) async throws {
    let live = try await Live(env: env, taskId: "teaching-02")
    try await live.controller.start()
    await live.controller.setMode(.teach)
    try await until("the mode change event") { !live.recorder.modes.isEmpty }
    t.equal(live.recorder.modes, [.teach], "mode change events")
    t.equal(await live.controller.currentMode, .teach, "controller mode")

    // The user follows each highlight; the AX observer then reports the new screen.
    let control = live.control
    let mac = live.mac
    await live.overlays.setOnShow { overlay in
        for item in overlay.items {
            let anchor: OverlayAnchor?
            switch item {
            case .highlight(let a, _, _): anchor = a
            case .pointer(let a, _): anchor = a
            case .caption: anchor = nil
            }
            guard case .ref(let ref)? = anchor else { continue }
            await sleepMs(80)
            try? await control.send("/user/click", ["ref": ref])
            await mac.publishCurrentScreen()
            return
        }
    }
    await live.controller.sendText(live.task.instruction)
    try await live.finished()
    t.equal(live.recorder.lastPlanReason, .completed, "final plan.update reason")
    t.equal(live.recorder.started.count, 0, "action requests in teaching mode")
    t.check(live.recorder.agentStates.contains(.teaching), "agent.state teaching from the gateway")
    let shown = await live.overlays.shown
    t.check(shown.count >= 2, "overlay.show messages (\(shown.count))")
    t.check(shown.flatMap(\.items).contains { if case .highlight(.ref, _, _) = $0 { return true } else { return false } }, "a highlight anchored to an AX ref")
    // The clear reaches the overlay presenter on its own path, a moment after the task's end is recorded.
    try? await until("the overlays to be cleared", timeoutMs: 2_000) { await live.overlays.clears >= 1 }
    t.check(await live.overlays.clears >= 1, "overlays cleared")
    t.check(await live.overlays.activities.contains(.teaching), "activity indicator showed teaching")
    let checks = try await live.checks(outcome: "completed")
    for check in checks.checks where !check.ok { t.fail("task check failed: \(check.what)") }
    t.equal(checks.executed, 0, "agent actions on the simulated Mac")

    let stats = try await live.wire()
    t.equal(stats.types["mode.set"], 1, "mode.set frames")
    try await live.verifyWire(t)
    await live.controller.stop(source: .button)
    t.equal(await live.recorder.waitForEnd(), .userStopped(.button), "end info")
}

/// Handshake refusal, the smaller client messages, a failed resume that restarts, and a server-side end.
@Sendable func lifecycle(_ env: LiveEnvironment, _ t: Expect) async throws {
    // A bad token is refused at the handshake with a typed, fatal error. The gateway sends the
    // error and closes the socket at once, so repeat it: the error must never be lost to the close.
    var refusals: [String: Int] = [:]
    for _ in 0..<20 {
        let rejected = try await Live(env: env, taskId: taskId, token: "not-a-token")
        do {
            try await rejected.controller.start()
            refusals["no error", default: 0] += 1
        } catch SessionClientError.handshakeRejected(let error) {
            refusals["\(error.code.rawValue) fatal=\(error.fatal)", default: 0] += 1
        } catch {
            refusals["\(error)", default: 0] += 1
        }
        switch await rejected.recorder.waitForEnd() {
        case .fatal(let error)?: refusals["end: fatal \(error.code.rawValue)", default: 0] += 1
        case .startFailed?: refusals["end: startFailed", default: 0] += 1
        case let other: refusals["end: \(String(describing: other))", default: 0] += 1
        }
        for problem in rejected.problems.drain() { t.fail("client-side: \(problem)") }
    }
    if env.transport.lossyClose {
        // The error may be lost with the close (Foundation on Linux); then it is a failed start, never a user stop.
        print("      refused handshakes on this transport: \(refusals.sorted { $0.key < $1.key }.map { "\($0.key) x\($0.value)" }.joined(separator: ", "))")
        t.check(Set(refusals.keys).isSubset(of: ["unauthorized fatal=true", "end: fatal unauthorized", "closed", "end: startFailed"]), "outcomes of 20 handshakes with a bad token: \(refusals)")
    } else {
        t.equal(refusals, ["unauthorized fatal=true": 20, "end: fatal unauthorized": 20], "outcomes of 20 handshakes with a bad token")
    }

    let live = try await Live(env: env, taskId: taskId)
    try await live.controller.start()
    let first = live.recorder.readies[0]

    // Small client messages: none may be refused or have fields stripped by the gateway.
    await live.controller.setLocale(.tr)
    await live.controller.setMuted(true)
    await live.controller.setMuted(false)
    let requestId = await live.controller.listRecipes()
    try await until("recipe.list.result") { !live.recorder.recipeLists.isEmpty }
    t.equal(live.recorder.recipeLists.first?.requestId, requestId, "recipe.list.result request id")
    await live.controller.respondToInjection(alertId: "none", proceed: false, via: .click)
    await sleepMs(150)
    var stats = try await live.wire()
    t.equal(stats.types["locale.set"], 1, "locale.set frames")
    t.equal(stats.types["audio.control"], 2, "audio.control frames (mute, unmute)")
    t.equal(stats.types["recipe.list"], 1, "recipe.list frames")
    t.equal(stats.types["injection.response"], 1, "injection.response frames")
    try await live.verifyWire(t)

    // The gateway loses the session during an outage: resume is refused and the client starts a new session.
    try await live.control.send("/net/drop", ["outageMs": 300])
    try await until("the connection to be noticed as lost") { live.recorder.states.contains(.reconnecting) }
    try await live.control.send("/session/end", ["sessionId": first.sessionId, "reason": "error"])
    // (Where the refusal can be lost with the close, the client keeps retrying the resume until one gets through.)
    try await until("a fresh session.ready", timeoutMs: env.transport.lossyClose ? 25_000 : 6000) { live.recorder.readies.count >= 2 }
    let second = live.recorder.readies[1]
    t.equal(second.resumed, false, "the new session.ready is not a resume")
    t.check(second.sessionId != first.sessionId, "a new session id")
    t.equal(second.lastClientSeq, 0, "new session starts its sequence again")
    t.equal(live.recorder.restarts, 1, "sessionRestarted events")
    try await until("state listening") { await live.controller.state == .listening }

    // The restarted session works end to end.
    stats = try await live.wire()
    t.equal(stats.types["session.start"], 2, "session.start frames")
    await live.controller.sendText(live.task.instruction)
    try await live.finished()
    t.equal(live.recorder.lastPlanReason, .completed, "task on the restarted session")
    try await live.verifyWire(t, expectReplays: true)

    // The gateway ends the session on its own.
    try await live.control.send("/session/end", ["sessionId": second.sessionId, "reason": "idle_timeout"])
    let end = await live.recorder.waitForEnd(timeoutMs: env.transport.lossyClose ? 500 : 3000)
    if env.transport.lossyClose, end == nil {
        print("      session.ended was lost with the close on this transport; the client is resuming instead")
        await live.controller.stop(source: .button)
    } else if case .server(let payload)? = end {
        t.equal(payload.reason, .idleTimeout, "session.ended reason")
        t.check(payload.actionCount >= 4, "session.ended actionCount (\(payload.actionCount))")
    } else {
        t.fail("end info after a server-side end: \(String(describing: end))")
    }
    try await until("state ended", timeoutMs: 3000) { await live.controller.state == .ended }
    for problem in live.problems.drain() { t.fail("client-side: \(problem)") }
}

let scenarios: [Scenario] = [
    ("typed", "(a)(b)(c)(g) handshake, typed task, countdown approval, stop", typedTask),
    ("deny", "(c) confirmation denied by the user", confirmationDenied),
    ("takeover", "(d) user takeover halts actions, resume continues", takeover),
    ("reconnect", "(e) socket drop mid-task, resume within 2 s", reconnect),
    ("outage", "(e) 600 ms outage: retries, offline completion, replay", outage),
    ("confirm-drop", "(e) socket drop during the confirmation countdown", dropDuringConfirmation),
    ("teach", "teaching mode: mode.set, overlays, the user acts", teaching),
    ("lifecycle", "refused handshake, small messages, failed resume restarts, server-side end", lifecycle),
    ("audio", "(f) AUDIO_IN instruction, AUDIO_OUT speech, click approval", audio),
]

func runAll() async -> Int32 {
    let env: LiveEnvironment
    do {
        var base = try LiveEnvironment.fromProcess()
        base.transport = try await TransportChoice.choose(for: base.wsURL)
        env = base
    } catch {
        print("swift-live: \(error)")
        return 2
    }
    print("swift-live: gateway \(env.wsURL.absoluteString)")
    switch env.transport {
    case .urlSession:
        print("swift-live: transport URLSessionWebSocketTransport\(env.transport.lossyClose ? " (Foundation on Linux can lose the last message before a close; those checks are relaxed)" : "")")
    case .posix:
        print("swift-live: transport PosixWebSocketTransport (test-only RFC 6455 client).")
        print("            URLSessionWebSocketTransport is NOT exercised by this run; see tools/swift-live/README.md.")
    }
    var failedScenarios = 0
    var ran = 0
    for scenario in scenarios where env.filter.isEmpty || env.filter.contains(scenario.name) {
        ran += 1
        let t = Expect()
        let started = Date()
        do {
            try await withTimeout(milliseconds: 60_000, clock: SystemClock()) {
                try await scenario.run(env, t)
            }
        } catch {
            t.fail("aborted: \(error)")
        }
        let ms = Int(Date().timeIntervalSince(started) * 1000)
        if t.failures.isEmpty {
            print("  PASS  \(scenario.title)  [\(scenario.name), \(t.checks) checks, \(ms) ms]")
        } else {
            failedScenarios += 1
            print("  FAIL  \(scenario.title)  [\(scenario.name), \(ms) ms]")
            for failure in t.failures { print("        - \(failure)") }
        }
    }
    if ran == 0 {
        print("swift-live: no scenario matches the filter")
        return 2
    }
    print("swift-live: \(ran - failedScenarios)/\(ran) scenarios passed")
    return failedScenarios == 0 ? 0 : 1
}

exit(await runAll())
