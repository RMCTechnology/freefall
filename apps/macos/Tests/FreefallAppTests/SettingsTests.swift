import Foundation
import XCTest
@testable import FreefallAppKit
import FreefallControl
import FreefallCore

final class SettingsTests: XCTestCase {
    func testDefaults() {
        let settings = AppSettings()
        XCTAssertEqual(settings.language, .auto)
        XCTAssertEqual(settings.hotkey, ControlDefaults.toggleHotkey)
        XCTAssertNotNil(settings.hotkeyChord)
        XCTAssertTrue(settings.speakDisclosure)
        XCTAssertFalse(settings.showInDock)
        XCTAssertFalse(settings.frameStreamingAllowedByPolicy)
        XCTAssertEqual(settings.defaultMode, .act)
    }

    func testDecodingIsLenientAndRoundTrips() throws {
        let json = #"{"language":"tr","hotkey":"⌃⌥F","gatewayURL":"https://gw.example","defaultMode":"bogus","appBlocklist":["com.a.b"],"futureKey":1}"#
        let decoded = try JSONDecoder().decode(AppSettings.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.language, .tr)
        XCTAssertEqual(decoded.hotkey, "⌃⌥F")
        XCTAssertEqual(decoded.defaultMode, .act, "unknown values fall back to the default")
        XCTAssertEqual(decoded.appBlocklist, ["com.a.b"])
        XCTAssertTrue(decoded.speakDisclosure)

        let encoded = try JSONEncoder().encode(decoded)
        XCTAssertEqual(try JSONDecoder().decode(AppSettings.self, from: encoded), decoded)
    }

    func testEnvironmentOverridesOnlyNonSecretValues() {
        let base = AppSettings(gatewayURL: "https://saved.example", workspaceId: "ws_saved")
        let applied = base.applyingEnvironment([
            "FREEFALL_GATEWAY_URL": " http://localhost:8080 ",
            "FREEFALL_WORKSPACE_ID": "ws_env",
            "FREEFALL_AUTH_TOKEN": "secret",
        ])
        XCTAssertEqual(applied.gatewayURL, "http://localhost:8080")
        XCTAssertEqual(applied.workspaceId, "ws_env")
        XCTAssertEqual(base.applyingEnvironment(["FREEFALL_GATEWAY_URL": "  "]).gatewayURL, "https://saved.example")
    }

    func testNormalizationDeduplicatesBundleIds() {
        let settings = AppSettings(gatewayURL: "  https://gw.example \n", appBlocklist: [" com.A.b", "com.a.B", "", "org.x.y"])
        let normalized = settings.normalized()
        XCTAssertEqual(normalized.gatewayURL, "https://gw.example")
        XCTAssertEqual(normalized.appBlocklist, ["com.A.b", "org.x.y"])
        XCTAssertEqual(normalized.appPolicy.appBlocklist, ["com.A.b", "org.x.y"])
    }

    func testValidatorReportsProblems() {
        XCTAssertEqual(SettingsValidator.validate(AppSettings(hotkey: "")), [.gatewayMissing, .workspaceMissing])
        XCTAssertFalse(SettingsValidator.canStartSession(AppSettings()))

        let insecure = AppSettings(gatewayURL: "http://gateway.example.com", workspaceId: "ws")
        XCTAssertEqual(SettingsValidator.validate(insecure), [.gatewayInsecure])

        let invalid = AppSettings(gatewayURL: "ftp://x", workspaceId: "ws")
        XCTAssertEqual(SettingsValidator.validate(invalid), [.gatewayInvalid])

        let conflicting = configuredSettings {
            $0.appBlocklist = ["com.apple.mail"]
            $0.appAllowlist = ["com.apple.Mail", "not a bundle id"]
        }
        let issues = SettingsValidator.validate(conflicting)
        XCTAssertTrue(issues.contains(.conflictingBundleId("com.apple.Mail")))
        XCTAssertTrue(issues.contains(.invalidBundleId("not a bundle id")))
        XCTAssertTrue(SettingsValidator.canStartSession(conflicting), "list problems do not block starting")

        let badHotkey = configuredSettings { $0.hotkey = "nonsense+key" }
        XCTAssertTrue(SettingsValidator.validate(badHotkey).contains { if case .hotkeyInvalid = $0 { return true } else { return false } })
        XCTAssertNil(badHotkey.hotkeyChord)

        XCTAssertEqual(SettingsValidator.validate(configuredSettings()), [])
        XCTAssertTrue(SettingsValidator.canStartSession(configuredSettings()))
    }

    func testGatewayEndpointParsing() throws {
        let bare = try GatewayEndpoints.parse("gateway.example.com").get()
        XCTAssertEqual(bare.httpBaseURL.absoluteString, "https://gateway.example.com")
        XCTAssertEqual(bare.sessionURL.absoluteString, "wss://gateway.example.com/v1/session")

        let withPath = try GatewayEndpoints.parse("wss://gw.example:8443/base/v1/session/").get()
        XCTAssertEqual(withPath.httpBaseURL.absoluteString, "https://gw.example:8443/base")
        XCTAssertEqual(withPath.sessionURL.absoluteString, "wss://gw.example:8443/base/v1/session")

        let local = try GatewayEndpoints.parse("http://localhost:8080").get()
        XCTAssertEqual(local.sessionURL.absoluteString, "ws://localhost:8080/v1/session")
        XCTAssertEqual(local.httpBaseURL.absoluteString, "http://localhost:8080")

        XCTAssertEqual(GatewayEndpoints.parse("ws://10.0.0.5"), .failure(.insecure))
        XCTAssertEqual(GatewayEndpoints.parse(""), .failure(.invalid))
        XCTAssertEqual(GatewayEndpoints.parse("https://user:pw@gw.example"), .failure(.invalid))
        XCTAssertEqual(GatewayEndpoints.parse("https://gw.example?x=1"), .failure(.invalid))

        let url = bare.httpURL(path: "/v1/me/sessions", query: [URLQueryItem(name: "limit", value: "30")])
        XCTAssertEqual(url?.absoluteString, "https://gateway.example.com/v1/me/sessions?limit=30")
    }

    func testUserDefaultsStoreRoundTrip() throws {
        let suite = "freefall.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = UserDefaultsSettingsStore(defaults: defaults)
        XCTAssertEqual(store.load(), AppSettings())
        let settings = configuredSettings { $0.language = .tr; $0.showInDock = true }
        store.save(settings)
        XCTAssertEqual(UserDefaultsSettingsStore(defaults: defaults).load(), settings)
    }

    func testTokenStores() async throws {
        let env = EnvironmentTokenStore(environment: [EnvironmentTokenStore.variable: " dev.token \n"])
        XCTAssertEqual(try env.token(), "dev.token")
        XCTAssertThrowsError(try env.setToken("x")) { XCTAssertEqual($0 as? AuthTokenStoreError, .readOnly) }
        XCTAssertNil(try EnvironmentTokenStore(environment: [:]).token())

        let memory = InMemoryTokenStore()
        let chained = ChainedTokenStore(primary: EnvironmentTokenStore(environment: [:]), fallback: memory)
        XCTAssertNil(try chained.token())
        try chained.setToken("stored")
        XCTAssertEqual(try memory.token(), "stored")
        XCTAssertEqual(try chained.token(), "stored")

        let overriding = ChainedTokenStore(primary: env, fallback: memory)
        XCTAssertEqual(try overriding.token(), "dev.token", "the environment wins for development")

        let provider = chained.tokenProvider()
        let token = try await provider()
        XCTAssertEqual(token, "stored")
        try chained.deleteToken()
        do {
            _ = try await provider()
            XCTFail("expected missing token")
        } catch {
            XCTAssertEqual(error as? AuthTokenError, .missing)
        }
    }
}

final class LocalizationTests: XCTestCase {
    func testLanguageResolution() {
        XCTAssertEqual(LanguageResolver.resolve(.en, preferredLanguages: ["tr-TR"]), .en)
        XCTAssertEqual(LanguageResolver.resolve(.tr, preferredLanguages: ["en-US"]), .tr)
        XCTAssertEqual(LanguageResolver.resolve(.auto, preferredLanguages: ["tr-TR", "en"]), .tr)
        XCTAssertEqual(LanguageResolver.resolve(.auto, preferredLanguages: ["tr"]), .tr)
        XCTAssertEqual(LanguageResolver.resolve(.auto, preferredLanguages: ["en-GB", "tr"]), .en)
        XCTAssertEqual(LanguageResolver.resolve(.auto, preferredLanguages: []), .en)
        XCTAssertEqual(LanguageResolver.speechLanguageCode(.tr), "tr-TR")
        XCTAssertEqual(LanguageResolver.speechLanguageCode(.en), "en-US")
    }

    func testFormatting() {
        let text = LocalizedText(en: "Hello {name}, {name}!", tr: "Merhaba {name}")
        XCTAssertEqual(text.format(.en, ["name": "Ada"]), "Hello Ada, Ada!")
        XCTAssertEqual(text.format(.tr, ["name": "Ada"]), "Merhaba Ada")
        XCTAssertEqual(text(.tr), "Merhaba {name}")
    }

    func testComplianceTextsAreVerbatim() {
        XCTAssertEqual(Strings.pillListening(.en), "Freefall AI - Listening")
        XCTAssertEqual(Strings.pillWorking(.en), "Freefall AI - Working")
        XCTAssertEqual(Strings.pillWaiting(.en), "Freefall AI - Waiting for you")
        XCTAssertEqual(Strings.pillPaused(.en), "Freefall AI - Paused (you took over)")
        XCTAssertTrue(Strings.spokenDisclosure(.en).contains("AI assistant, not a person"))
        XCTAssertTrue(Strings.spokenDisclosure(.tr).contains("yapay zeka asistanıyım, insan değilim"))
    }

    func testEveryPermissionHasBothLanguages() {
        for kind in PermissionKind.allCases {
            for lang in Lang.allCases {
                let explanation = PermissionTexts.explanation(for: kind, lang: lang)
                XCTAssertFalse(explanation.title.isEmpty)
                XCTAssertFalse(explanation.body.isEmpty)
                XCTAssertFalse(explanation.primaryButton.isEmpty)
                XCTAssertFalse(explanation.deniedText.isEmpty)
            }
            XCTAssertTrue(kind.settingsURL.absoluteString.hasPrefix("x-apple.systempreferences:com.apple.preference.security?Privacy_"))
        }
        XCTAssertFalse(PermissionTexts.microphoneUsageDescription(.en).isEmpty)
    }
}

final class StatusPresentationTests: XCTestCase {
    func testPillLabelsPerState() {
        let listening = StatusPresentation.make(state: .listening, mode: .act, muted: false, lang: .en)
        XCTAssertEqual(listening.label, "Freefall AI - Listening")
        XCTAssertEqual(listening.tone, .listening)
        XCTAssertTrue(listening.showsPill)

        XCTAssertEqual(StatusPresentation.make(state: .acting, mode: .act, muted: false, lang: .en).label, "Freefall AI - Working")
        XCTAssertEqual(StatusPresentation.make(state: .planning, mode: .act, muted: false, lang: .en).tone, .working)
        XCTAssertEqual(StatusPresentation.make(state: .awaitingConfirmation, mode: .act, muted: false, lang: .en).tone, .attention)
        XCTAssertEqual(StatusPresentation.make(state: .pausedByUser, mode: .act, muted: false, lang: .tr).label, "Freefall AI - Duraklatıldı (kontrol sizde)")
        XCTAssertEqual(StatusPresentation.make(state: .listening, mode: .teach, muted: false, lang: .en).tone, .teaching)

        let idle = StatusPresentation.make(state: .idle, mode: .act, muted: true, lang: .en)
        XCTAssertFalse(idle.showsPill)
        XCTAssertEqual(idle.accessibilityLabel, idle.label, "muted suffix only while live")

        let muted = StatusPresentation.make(state: .listening, mode: .act, muted: true, lang: .en)
        XCTAssertEqual(muted.accessibilityLabel, "Freefall AI - Listening, microphone off")
        XCTAssertEqual(muted.symbolName, "mic.slash.fill")
    }

    func testBorderStyles() {
        XCTAssertEqual(BorderStyle(activity: .inactive), .hidden)
        XCTAssertEqual(BorderStyle(activity: .listening), .watching)
        XCTAssertEqual(BorderStyle(activity: .acting), .acting)
        XCTAssertEqual(BorderStyle(activity: .pausedByUser), .paused)
        XCTAssertTrue(BorderStyle.acting.pulses)
        XCTAssertFalse(BorderStyle.watching.pulses)
        XCTAssertTrue(BorderStyle.paused.isDashed)
        XCTAssertEqual(BorderStyle.hidden.lineWidth, 0)
        XCTAssertGreaterThan(BorderStyle.awaitingConfirmation.lineWidth, BorderStyle.watching.lineWidth)
    }
}
