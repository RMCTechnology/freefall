import Foundation
import XCTest
@testable import FreefallCore

final class ClientPolicyTests: XCTestCase {
    private func request(_ action: Action, risk: RiskCategory = .none) -> ActionRequestPayload {
        ActionRequestPayload(actionId: "a1", action: action, actionClass: .reversible, riskCategory: risk, requiresConfirmation: false, confirmationSeconds: 0, description: "x")
    }

    private func context(app: AppContext? = mailApp, focused: AXNode? = nil, targets: [AXNode] = [], dom: DomNode? = nil, mode: SessionMode = .act) -> PolicyContext {
        PolicyContext(mode: mode, frontmostApp: app, targetNodes: Dictionary(uniqueKeysWithValues: targets.map { ($0.ref, $0) }), focusedNode: focused, domNode: dom)
    }

    private let secureField = AXNode(ref: "e6", role: "AXTextField", subrole: "AXSecureTextField", frame: ScreenRect(x: 0, y: 0, w: 1, h: 1), secure: true)
    private let plainField = AXNode(ref: "e3", role: "AXTextField", frame: ScreenRect(x: 0, y: 0, w: 1, h: 1))

    func testMergeStricterWins() {
        let merged = ClientPolicy.merge(
            local: AppPolicySnapshot(appAllowlist: ["com.apple.mail", "com.apple.Safari"], appBlocklist: ["com.apple.Terminal"]),
            server: EffectivePolicy(appAllowlist: ["com.apple.mail", "com.apple.Numbers"], appBlocklist: ["com.1password.1password"], allowScripts: false, allowFrameStreaming: true)
        )
        XCTAssertEqual(merged.appAllowlist, ["com.apple.mail"])
        XCTAssertEqual(Set(merged.appBlocklist), ["com.apple.Terminal", "com.1password.1password"])
        XCTAssertFalse(merged.allowScripts)

        let onlyServer = ClientPolicy.merge(local: AppPolicySnapshot(), server: EffectivePolicy(appAllowlist: ["com.apple.mail"]))
        XCTAssertEqual(onlyServer.appAllowlist, ["com.apple.mail"])

        let disjoint = ClientPolicy(local: AppPolicySnapshot(appAllowlist: ["a.b"]), server: EffectivePolicy(appAllowlist: ["c.d"]))
        XCTAssertFalse(disjoint.isAppAllowed("a.b"))
        XCTAssertFalse(disjoint.isAppAllowed("c.d"))
    }

    func testBlocklistAndAllowlist() {
        var policy = ClientPolicy(local: AppPolicySnapshot(appBlocklist: ["com.apple.mail"]))
        XCTAssertEqual(policy.check(request(.click(ClickAction(target: .ref("e5")))), context: context())?.code, .appBlocked)
        XCTAssertTrue(policy.isAppAllowed("com.apple.Notes"))
        XCTAssertFalse(policy.isAppAllowed("COM.APPLE.MAIL"))

        policy = ClientPolicy(local: AppPolicySnapshot(appAllowlist: ["com.apple.Notes"]))
        XCTAssertEqual(policy.check(request(.key(KeyAction(keys: ["cmd", "s"]))), context: context())?.code, .appBlocked)
        XCTAssertEqual(policy.check(request(.key(KeyAction(keys: ["cmd", "s"]))), context: context(app: nil))?.code, .appBlocked, "unknown frontmost app fails closed under an allowlist")
        XCTAssertEqual(policy.check(request(.launch(LaunchAction(appName: "Mail"))), context: context())?.code, .appBlocked)
        XCTAssertNil(policy.check(request(.launch(LaunchAction(bundleId: "com.apple.Notes"))), context: context()))
        XCTAssertEqual(policy.check(request(.menu(MenuAction(path: ["File"], bundleId: "com.apple.mail"))), context: context())?.code, .appBlocked)
        // Passive actions and browser actions are not tied to the frontmost app.
        XCTAssertNil(policy.check(request(.wait(WaitAction(ms: 10))), context: context()))
        XCTAssertNil(policy.check(request(.browserClick(BrowserClickAction(ref: "d4"))), context: context()))
    }

    func testScriptsTeachModeAndHardBlocks() {
        let policy = ClientPolicy(local: AppPolicySnapshot(), server: EffectivePolicy(allowScripts: false))
        XCTAssertEqual(policy.check(request(.script(ScriptAction(language: .applescript, source: "beep"))), context: context())?.code, .policyDenied)
        XCTAssertEqual(policy.check(request(.click(ClickAction(target: .ref("e5")))), context: context(mode: .teach))?.code, .policyDenied)
        XCTAssertEqual(policy.check(request(.click(ClickAction(target: .ref("e5"))), risk: .payment), context: context())?.code, .policyDenied)
        XCTAssertEqual(policy.check(request(.click(ClickAction(target: .ref("e5"))), risk: .credential), context: context())?.code, .policyDenied)
        XCTAssertNil(policy.check(request(.click(ClickAction(target: .ref("e5"))), risk: .send), context: context()))
    }

    func testSecureFieldHardBlock() {
        let policy = ClientPolicy(local: AppPolicySnapshot())
        // Typing into a secure target.
        XCTAssertEqual(policy.check(request(.type(TypeTextAction(target: .ref("e6"), text: "pw"))), context: context(targets: [secureField]))?.code, .secureField)
        // Typing into the focused secure field.
        XCTAssertEqual(policy.check(request(.type(TypeTextAction(text: "pw"))), context: context(focused: secureField))?.code, .secureField)
        XCTAssertNil(policy.check(request(.type(TypeTextAction(text: "hi"))), context: context(focused: plainField)))
        // A secure subrole counts even without the flag.
        var unflagged = secureField
        unflagged.secure = false
        XCTAssertEqual(policy.check(request(.type(TypeTextAction(target: .ref("e6"), text: "pw"))), context: context(targets: [unflagged]))?.code, .secureField)
        // Key presses that produce text in a focused secure field; shortcuts are fine.
        XCTAssertEqual(policy.check(request(.key(KeyAction(keys: ["a"]))), context: context(focused: secureField))?.code, .secureField)
        XCTAssertNil(policy.check(request(.key(KeyAction(keys: ["cmd", "a"]))), context: context(focused: secureField)))
        XCTAssertNil(policy.check(request(.key(KeyAction(keys: ["tab"]))), context: context(focused: secureField)))
        // Clicking a secure field is allowed (the user may need focus there).
        XCTAssertNil(policy.check(request(.click(ClickAction(target: .ref("e6")))), context: context(targets: [secureField])))
        // Filling a password input via the extension.
        let password = DomNode(ref: "d3", tag: "input", inputType: "password", rect: ScreenRect(x: 0, y: 0, w: 1, h: 1), redacted: true)
        XCTAssertEqual(policy.check(request(.browserFill(BrowserFillAction(ref: "d3", value: "pw"))), context: context(dom: password))?.code, .secureField)
    }

    func testRateLimiter() {
        var limiter = ActionRateLimiter(maxPerMinute: 3)
        for t in [0.0, 10, 20] {
            XCTAssertEqual(limiter.delayBeforeNext(nowMs: t), 0)
            limiter.record(nowMs: t)
        }
        XCTAssertEqual(limiter.delayBeforeNext(nowMs: 30), 59_970)
        XCTAssertEqual(limiter.delayBeforeNext(nowMs: 60_001), 0)
    }
}
