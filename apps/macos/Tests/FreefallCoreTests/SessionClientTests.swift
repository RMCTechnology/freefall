import Foundation
import XCTest
@testable import FreefallCore

final class SessionClientTests: XCTestCase {
    private let clock = SystemClock(timeScale: 0.01)

    private func makeClient(_ transport: MockTransportFactory, replayCapacity: Int = 512) -> SessionClient {
        // The test clock runs 100x faster; keep real-time timeouts around 2 s.
        SessionClient(
            configuration: testConfiguration(
                reconnect: ReconnectPolicy(attemptTimeoutMs: 200_000),
                replayCapacity: replayCapacity,
                handshakeTimeoutMs: 200_000
            ),
            transport: transport,
            clock: clock
        )
    }

    /// Start a session: answer session.start with session.ready (seq 1).
    private func startSession(_ client: SessionClient, _ transport: MockTransportFactory) async throws -> MockConnection {
        async let started = client.start()
        let conn = try await transport.connection(0)
        let hello = try await conn.nextClientMessage()
        guard case .sessionStart(let payload) = hello.body else { throw MockNetworkError() }
        XCTAssertEqual(hello.seq, 0)
        XCTAssertEqual(payload.authToken, "dev.test-token")
        XCTAssertEqual(payload.protocolVersion, "1.0")
        conn.deliver(Gateway.message(1, Gateway.ready()))
        _ = try await started
        return conn
    }

    func testHandshakeAndSequencing() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        let conn = try await startSession(client, transport)
        let sessionId = await client.sessionId
        XCTAssertEqual(sessionId, Gateway.sessionId)

        await client.send(.textInput(TextInputPayload(utteranceId: "u1", text: "hello")))
        conn.deliver(Gateway.message(2, .agentState(AgentStatePayload(state: .thinking)), ack: 1))
        await eventually { await client.lastServerSeq == 2 }
        await client.send(.textInput(TextInputPayload(utteranceId: "u2", text: "again")))

        let first = try await conn.nextClientMessage()
        let second = try await conn.nextClientMessage()
        XCTAssertEqual(first.seq, 1)
        XCTAssertEqual(first.sessionId, Gateway.sessionId)
        XCTAssertEqual(first.ack, 1)
        XCTAssertEqual(second.seq, 2)
        XCTAssertEqual(second.ack, 2)
        // The gateway acked seq 1, so only seq 2 is kept for replay.
        let pending = await client.pendingReplayCount
        XCTAssertEqual(pending, 1)
        await client.close()
        XCTAssertTrue(conn.isClosed)
    }

    func testEventsDeliveredInOrderAndDuplicatesDropped() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        let recorded = Locked<[String]>([])
        let consumer = Task {
            for await event in client.events {
                switch event {
                case .ready: recorded.update { $0.append("ready") }
                case .message(let m): recorded.update { $0.append("\(m.type)#\(m.seq)") }
                case .media(let f): recorded.update { $0.append("media#\(f.seq)") }
                default: break
                }
            }
        }
        let conn = try await startSession(client, transport)
        conn.deliver(Gateway.message(2, .agentState(AgentStatePayload(state: .listening))))
        conn.deliver(Gateway.message(2, .agentState(AgentStatePayload(state: .listening))))
        conn.deliverRaw(#"{"type":"future.thing","seq":3,"ts":1,"payload":{}}"#)
        conn.deliverBinary(try MediaFrame(kind: .audioOut, streamId: 1, seq: 0, timestamp: 1, payload: Data([1, 2])).encoded())
        conn.deliver(Gateway.message(4, .transcriptPartial(TranscriptPartialPayload(utteranceId: "u1", text: "he"))))
        await eventually { recorded.get().count == 4 }
        XCTAssertEqual(recorded.get(), ["ready", "agent.state#2", "media#0", "transcript.partial#4"])
        await client.close()
        consumer.cancel()
    }

    func testHandshakeRejectionThrows() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        async let started = client.start()
        let conn = try await transport.connection(0)
        _ = try await conn.nextClientMessage()
        conn.deliver(Gateway.message(0, .error(ErrorPayload(code: .unauthorized, message: "bad token", retryable: false, fatal: true))))
        do {
            _ = try await started
            XCTFail("expected rejection")
        } catch SessionClientError.handshakeRejected(let error) {
            XCTAssertEqual(error.code, .unauthorized)
        }
        let open = await client.isOpen
        XCTAssertFalse(open)
    }

    /// CONTRACTS 12.5: replay both directions after a drop; reconnect within 2 s.
    func testReconnectResumesAndReplaysBothDirections() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        let events = Locked<[String]>([])
        let consumer = Task {
            for await event in client.events {
                switch event {
                case .ready(let r): events.update { $0.append("ready(resumed:\(r.resumed))") }
                case .message(let m): events.update { $0.append("\(m.type)#\(m.seq)") }
                case .connectionLost: events.update { $0.append("lost") }
                case .reconnected: events.update { $0.append("reconnected") }
                default: break
                }
            }
        }
        let conn = try await startSession(client, transport)
        conn.deliver(Gateway.message(2, .agentState(AgentStatePayload(state: .thinking))))
        await eventually { await client.lastServerSeq == 2 }
        await client.send(.textInput(TextInputPayload(utteranceId: "u1", text: "one")))
        await client.send(.textInput(TextInputPayload(utteranceId: "u2", text: "two")))
        _ = try await conn.nextClientMessage()
        _ = try await conn.nextClientMessage()

        let droppedAt = Date()
        conn.drop()
        // Sent while disconnected: queued for replay.
        await eventually { events.get().contains("lost") }
        await client.send(.textInput(TextInputPayload(utteranceId: "u3", text: "three")))

        let conn2 = try await transport.connection(1)
        let resume = try await conn2.nextClientMessage()
        guard case .sessionResume(let payload) = resume.body else { return XCTFail("expected session.resume, got \(resume.type)") }
        XCTAssertEqual(resume.seq, 0)
        XCTAssertEqual(payload.resumeToken, "rt_1")
        XCTAssertEqual(payload.lastSeq, 2)

        // Gateway replays seq 3 (missed), then ready with lastClientSeq 1.
        conn2.deliver(Gateway.message(3, .agentState(AgentStatePayload(state: .acting))))
        conn2.deliver(Gateway.message(4, Gateway.ready(resumed: true, lastClientSeq: 1, token: "rt_2")))

        let replayed1 = try await conn2.nextClientMessage()
        let replayed2 = try await conn2.nextClientMessage()
        XCTAssertEqual([replayed1.seq, replayed2.seq], [2, 3])
        if case .textInput(let t) = replayed1.body { XCTAssertEqual(t.text, "two") } else { XCTFail() }
        await client.send(.textInput(TextInputPayload(utteranceId: "u4", text: "four")))
        let next = try await conn2.nextClientMessage()
        XCTAssertEqual(next.seq, 4)
        XCTAssertLessThan(Date().timeIntervalSince(droppedAt), 2.0, "reconnect must complete within 2 s (NFR-06)")

        await eventually { events.get().contains("reconnected") }
        XCTAssertEqual(events.get(), ["ready(resumed:false)", "agent.state#2", "lost", "agent.state#3", "ready(resumed:true)", "reconnected"])

        // The rotated token is used for the next resume.
        conn2.drop()
        let conn3 = try await transport.connection(2)
        guard case .sessionResume(let again) = try await conn3.nextClientMessage().body else { return XCTFail() }
        XCTAssertEqual(again.resumeToken, "rt_2")
        XCTAssertEqual(again.lastSeq, 4)
        await client.close()
        consumer.cancel()
    }

    func testReconnectRetriesWithBackoffWhenRefused() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        let conn = try await startSession(client, transport)
        transport.refuseNext(2)
        conn.drop()
        let conn2 = try await transport.connection(1)
        let resume = try await conn2.nextClientMessage()
        XCTAssertEqual(resume.type, "session.resume")
        conn2.deliver(Gateway.message(2, Gateway.ready(resumed: true, lastClientSeq: 0)))
        await eventually { await client.isOpen }
        await client.close()
    }

    func testResumeFailedStartsFreshSession() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        let restarted = Locked(false)
        let consumer = Task {
            for await event in client.events { if case .restarted = event { restarted.set(true) } }
        }
        let conn = try await startSession(client, transport)
        await client.send(.textInput(TextInputPayload(utteranceId: "u1", text: "one")))
        _ = try await conn.nextClientMessage()
        conn.drop()

        let conn2 = try await transport.connection(1)
        _ = try await conn2.nextClientMessage()
        conn2.deliver(Gateway.message(0, .error(ErrorPayload(code: .resumeFailed, message: "expired", retryable: false, fatal: true))))

        let conn3 = try await transport.connection(2)
        let hello = try await conn3.nextClientMessage()
        XCTAssertEqual(hello.type, "session.start")
        conn3.deliver(Gateway.message(1, Gateway.ready(token: "rt_new")))
        await eventually { await client.isOpen }
        XCTAssertTrue(restarted.get())
        // Numbering restarts for the new session; nothing from the old one is replayed.
        await client.send(.textInput(TextInputPayload(utteranceId: "u9", text: "new")))
        let first = try await conn3.nextClientMessage()
        XCTAssertEqual(first.seq, 1)
        if case .textInput(let t) = first.body { XCTAssertEqual(t.text, "new") } else { XCTFail() }
        await client.close()
        consumer.cancel()
    }

    func testSequenceGapForcesResume() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        let conn = try await startSession(client, transport)
        conn.deliver(Gateway.message(5, .agentState(AgentStatePayload(state: .thinking))))
        await eventually { conn.isClosed }
        XCTAssertEqual(conn.closeCode, .protocolError)
        let conn2 = try await transport.connection(1)
        guard case .sessionResume(let resume) = try await conn2.nextClientMessage().body else { return XCTFail() }
        XCTAssertEqual(resume.lastSeq, 1)
        await client.close()
    }

    func testServerEndedFinishesEvents() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        let ended = Locked<SessionClientEndReason?>(nil)
        let consumer = Task {
            for await event in client.events { if case .ended(let r) = event { ended.set(r) } }
        }
        let conn = try await startSession(client, transport)
        conn.deliver(Gateway.message(2, .sessionEnded(SessionEndedPayload(reason: .idleTimeout, activeMinutes: 1, actionCount: 0))))
        await eventually { ended.get() != nil }
        XCTAssertEqual(ended.get(), .serverEnded(SessionEndedPayload(reason: .idleTimeout, activeMinutes: 1, actionCount: 0)))
        await consumer.value
        let seq = await client.send(.textInput(TextInputPayload(utteranceId: "u", text: "x")))
        XCTAssertNil(seq)
    }

    func testFrameMetaPrecedesJpegAndMediaDropsWhileDisconnected() async throws {
        let transport = MockTransportFactory()
        let client = makeClient(transport)
        let conn = try await startSession(client, transport)
        let meta = FrameMeta(frameSeq: 7, capturedAt: 10, width: 2, height: 2, scale: 1, displayId: 1, region: ScreenRect(x: 0, y: 0, w: 2, h: 2), byteLength: 1)
        let before = conn.sent.count
        let queued = await client.sendFrame(meta, jpeg: Data([0xFF, 0xD8, 0xFF, 0xD9]))
        XCTAssertTrue(queued)
        await eventually { conn.sent.count == before + 2 }
        guard case .text(let text) = conn.sent[before], case .binary(let data) = conn.sent[before + 1] else { return XCTFail("meta must precede the frame") }
        guard case .observationFrameMeta(let payload)? = MessageCodec.decodeClientMessage(text).message?.body else { return XCTFail() }
        XCTAssertEqual(payload.frame.byteLength, 4)
        let frame = try MediaFrame.decode(data)
        XCTAssertEqual(frame.kind, .videoJPEG)
        XCTAssertEqual(frame.seq, 7)

        conn.drop()
        await eventually { await !client.isOpen }
        let sent = await client.sendMedia(MediaFrame(kind: .audioIn, streamId: 1, seq: 0, timestamp: 1, payload: Data([0, 0])))
        XCTAssertFalse(sent)
        await client.close()
    }
}
