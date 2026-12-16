import Foundation
import XCTest
@testable import FreefallCore

/// Round-trips every canonical fixture generated from `@freefall/protocol`
/// through the Swift mirror and checks the re-encoded JSON is identical.
final class ProtocolCodecTests: XCTestCase {
    func testProtocolConstantsMatchTypeScriptContract() {
        XCTAssertEqual(FreefallCore.protocolVersion, "1.0")
        XCTAssertEqual(FreefallCore.binaryHeaderBytes, 20)
        XCTAssertEqual(FreefallCore.binaryVersion, 1)
        XCTAssertEqual(BinaryFraming.maxFrameBytes, 1_048_576)
        XCTAssertEqual(BridgeConstants.port, 47613)
        XCTAssertEqual(BridgeConstants.path, "/freefall-bridge")
    }

    func testClientMessagesRoundTrip() throws {
        let fixtures = try Fixtures.messages("client-messages.json")
        XCTAssertGreaterThan(fixtures.count, 20)
        var seen = Set<String>()
        for fixture in fixtures {
            let message = try XCTUnwrap(MessageCodec.decodeClientMessage(fixture.text).message, "failed to decode \(fixture.text.prefix(120))")
            XCTAssertEqual(message.type, fixture.value["type"]?.stringValue)
            seen.insert(message.type)
            try assertRoundTrip(message, equals: fixture.value)
        }
        XCTAssertEqual(seen, ClientBody.knownTypes, "every client message type must have a fixture")
    }

    func testServerMessagesRoundTrip() throws {
        let fixtures = try Fixtures.messages("server-messages.json")
        XCTAssertGreaterThan(fixtures.count, 50)
        var seen = Set<String>()
        var actionTypes = Set<String>()
        for fixture in fixtures {
            let message = try XCTUnwrap(MessageCodec.decodeServerMessage(fixture.text).message, "failed to decode \(fixture.text.prefix(160))")
            XCTAssertEqual(message.type, fixture.value["type"]?.stringValue)
            seen.insert(message.type)
            if case .actionRequest(let request) = message.body { actionTypes.insert(request.action.typeName) }
            try assertRoundTrip(message, equals: fixture.value)
        }
        XCTAssertEqual(seen, ServerBody.knownTypes, "every server message type must have a fixture")
        XCTAssertEqual(actionTypes, Set(Action.allTypeNames), "every action type must have a fixture")
    }

    func testBridgeMessagesRoundTrip() throws {
        let root = try Fixtures.json("bridge-messages.json")
        let inbound = try Fixtures.messages(in: root["extensionToClient"])
        let outbound = try Fixtures.messages(in: root["clientToExtension"])
        var seenIn = Set<String>()
        for fixture in inbound {
            let message = try XCTUnwrap(MessageCodec.decode(fixture.text, as: ExtensionToClientBody.self).message)
            seenIn.insert(message.type)
            try assertRoundTrip(message, equals: fixture.value)
        }
        var seenOut = Set<String>()
        for fixture in outbound {
            let message = try XCTUnwrap(MessageCodec.decode(fixture.text, as: ClientToExtensionBody.self).message)
            seenOut.insert(message.type)
            try assertRoundTrip(message, equals: fixture.value)
        }
        XCTAssertEqual(seenIn, ExtensionToClientBody.knownTypes)
        XCTAssertEqual(seenOut, ClientToExtensionBody.knownTypes)
    }

    func testTypedFieldsAreDecoded() throws {
        let fixtures = try Fixtures.messages("server-messages.json")
        let messages = fixtures.compactMap { MessageCodec.decodeServerMessage($0.text).message }
        let ready = try XCTUnwrap(messages.first)
        guard case .sessionReady(let payload) = ready.body else { return XCTFail("first fixture is session.ready") }
        XCTAssertEqual(payload.limits, SessionLimits.default)
        XCTAssertEqual(payload.policy.appBlocklist, ["com.1password.1password"])
        XCTAssertEqual(ready.seq, 1)

        let requests = messages.compactMap { m -> ActionRequestPayload? in
            if case .actionRequest(let r) = m.body { return r } else { return nil }
        }
        let a2 = try XCTUnwrap(requests.first { $0.actionId == "a2" })
        XCTAssertEqual(a2.action, .click(ClickAction(target: .refWithFallback(ref: "e5", fallbackPoint: ScreenPoint(x: 240, y: 134)), button: .right, clickCount: 2, modifiers: ["cmd", "shift"])))
        let a21 = try XCTUnwrap(requests.first { $0.actionId == "a21" })
        XCTAssertEqual(a21.confirmationMode, .explicit)
        XCTAssertEqual(a21.riskCategory, .delete)
        XCTAssertTrue(a21.riskCategory.requiresConfirmation)

        let last = try XCTUnwrap(messages.last)
        XCTAssertEqual(last.seq, 0)
        guard case .error(let error) = last.body else { return XCTFail("last fixture is a pre-session error") }
        XCTAssertEqual(error.code, .resumeFailed)
        XCTAssertTrue(error.fatal)
    }

    func testDefaultsAreAppliedWhenOmitted() throws {
        let say = #"{"type":"agent.say","seq":3,"ts":1,"payload":{"utteranceId":"s1","text":"Hi","lang":"en"}}"#
        guard case .agentSay(let payload)? = MessageCodec.decodeServerMessage(say).message?.body else { return XCTFail() }
        XCTAssertTrue(payload.interruptible)

        let request = #"{"type":"action.request","seq":4,"ts":1,"payload":{"actionId":"a1","action":{"type":"click","target":{"ref":"e1"}},"actionClass":"reversible","riskCategory":"none","requiresConfirmation":false,"confirmationSeconds":0,"description":"Click"}}"#
        guard case .actionRequest(let r)? = MessageCodec.decodeServerMessage(request).message?.body else { return XCTFail() }
        XCTAssertEqual(r.confirmationMode, .countdown)
        XCTAssertTrue(r.expectSettle)
        XCTAssertEqual(r.timeoutMs, 10_000)
        XCTAssertEqual(r.action, .click(ClickAction(target: .ref("e1"), button: .left, clickCount: 1)))

        let scroll = #"{"type":"scroll"}"#
        XCTAssertEqual(try JSONDecoder().decode(Action.self, from: Data(scroll.utf8)), .scroll(ScrollAction(dx: 0, dy: 0)))
    }

    func testDecodeFailuresMirrorTypeScriptReasons() {
        if case .failure(let reason, _, let header) = MessageCodec.decodeServerMessage("{not json") {
            XCTAssertEqual(reason, .invalidJSON)
            XCTAssertNil(header)
        } else { XCTFail("expected invalid_json") }

        if case .failure(let reason, _, let header) = MessageCodec.decodeServerMessage(#"{"type":"agent.dance","seq":9,"ts":1,"payload":{}}"#) {
            XCTAssertEqual(reason, .unknownType)
            XCTAssertEqual(header?.seq, 9)
        } else { XCTFail("expected unknown_type") }

        if case .failure(let reason, let error, let header) = MessageCodec.decodeServerMessage(#"{"type":"agent.state","seq":5,"ts":1,"payload":{"state":"dancing"}}"#) {
            XCTAssertEqual(reason, .invalid)
            XCTAssertEqual(header?.type, "agent.state")
            XCTAssertFalse(error.isEmpty)
        } else { XCTFail("expected invalid") }

        // A client message type is unknown to the server family.
        if case .failure(let reason, _, _) = MessageCodec.decodeServerMessage(#"{"type":"text.input","seq":1,"ts":1,"payload":{"utteranceId":"u","text":"x"}}"#) {
            XCTAssertEqual(reason, .unknownType)
        } else { XCTFail("expected unknown_type") }
    }

    func testTargetRejectsAmbiguousShapes() {
        let decoder = JSONDecoder()
        XCTAssertThrowsError(try decoder.decode(Target.self, from: Data(#"{"point":{"x":1,"y":2},"ref":"e1"}"#.utf8)))
        XCTAssertThrowsError(try decoder.decode(Target.self, from: Data(#"{}"#.utf8)))
        XCTAssertThrowsError(try decoder.decode(Target.self, from: Data(#"{"fallbackPoint":{"x":1,"y":2}}"#.utf8)))
        XCTAssertEqual(try decoder.decode(Target.self, from: Data(#"{"ref":"e1"}"#.utf8)), .ref("e1"))
    }

    func testRecipeRunRequiresIdOrName() {
        let missing = #"{"type":"recipe.run","seq":1,"ts":1,"payload":{"requestId":"r1"}}"#
        if case .failure(let reason, _, _) = MessageCodec.decodeClientMessage(missing) {
            XCTAssertEqual(reason, .invalid)
        } else { XCTFail("expected invalid") }
    }

    func testValidationHelpersMatchTypeScriptPatterns() {
        XCTAssertTrue(ProtocolValidation.isAxRef("e42"))
        XCTAssertFalse(ProtocolValidation.isAxRef("e"))
        XCTAssertFalse(ProtocolValidation.isAxRef("d4"))
        XCTAssertTrue(ProtocolValidation.isDomRef("d17"))
        XCTAssertTrue(ProtocolValidation.isBundleId("com.apple.mail"))
        XCTAssertFalse(ProtocolValidation.isBundleId("-deny-all-"))
        XCTAssertFalse(ProtocolValidation.isBundleId("com apple"))
        XCTAssertTrue(KeyNames.isValid("cmd"))
        XCTAssertTrue(KeyNames.isValid("f20"))
        XCTAssertTrue(KeyNames.isValid("ş"))
        XCTAssertFalse(KeyNames.isValid("ab"))
        XCTAssertFalse(KeyNames.isValid(" "))
        XCTAssertTrue(KeyNames.producesText("a"))
        XCTAssertFalse(KeyNames.producesText("return"))
    }

    func testSanitizingRedactsSecureValues() {
        let tree = sampleTree().sanitizedForUpload()
        let secure = tree.find(ref: "e6")
        XCTAssertNil(secure?.value)
        XCTAssertEqual(secure?.secure, true)

        let long = AXNode(ref: "e9", role: "AXTextArea", value: String(repeating: "x", count: 2500), frame: ScreenRect(x: 0, y: 0, w: 1, h: 1))
        let cut = long.sanitizedForUpload()
        XCTAssertEqual(cut.value?.count, ObservationLimits.maxValueChars)
        XCTAssertEqual(cut.valueTruncated, true)

        let dom = DomNode(ref: "d3", tag: "input", value: "secret", inputType: "Password", rect: ScreenRect(x: 0, y: 0, w: 1, h: 1))
        XCTAssertNil(dom.sanitizedForUpload().value)
        XCTAssertEqual(dom.sanitizedForUpload().redacted, true)
    }

    // MARK: - Helpers

    private func assertRoundTrip<Body: MessageBody>(_ message: Envelope<Body>, equals original: JSONValue, file: StaticString = #filePath, line: UInt = #line) throws {
        let encoded = try MessageCodec.encodeData(message)
        let reparsed = try JSONValue.parse(encoded)
        if reparsed != original {
            XCTFail("round trip of \(message.type) changed the JSON:\n\(String(decoding: encoded, as: UTF8.self))", file: file, line: line)
        }
        // Decoding the re-encoded form gives the same typed value.
        let again = try JSONDecoder().decode(Envelope<Body>.self, from: encoded)
        XCTAssertEqual(again, message, file: file, line: line)
    }
}
