import Foundation
import FreefallControl
import FreefallCore

/// User preferences of the Freefall client.
///
/// Persisted as JSON (see `SettingsStore`). Unknown or missing keys fall back
/// to defaults so older and newer builds can share one stored value. Secrets
/// (the gateway access token) are never part of this struct; they live in an
/// `AuthTokenStore` (Keychain on macOS).
public struct AppSettings: Codable, Sendable, Hashable {
    /// Session and UI language; `auto` detects English vs. Turkish (FR-04).
    public var language: SessionLocale
    /// Start/stop hotkey in parseable form (e.g. `"⌥Space"` or `"alt+space"`); empty disables it.
    public var hotkey: String
    /// Gateway base URL, e.g. `https://eu.gateway.example.com` or `wss://…/v1/session`.
    public var gatewayURL: String
    /// Workspace the user signs in to.
    public var workspaceId: String
    /// Apps Freefall must never read or control (bundle identifiers).
    public var appBlocklist: [BundleId]
    /// When non-empty, the only apps Freefall may read or control.
    public var appAllowlist: [BundleId]
    /// Show a Dock icon in addition to the menu-bar icon.
    public var showInDock: Bool
    /// Mode a new session starts in.
    public var defaultMode: SessionMode
    /// Start sessions with the microphone muted (typing only).
    public var startMuted: Bool
    /// Speak confirmation prompts locally (only when server speech is unavailable).
    public var speakConfirmationsLocally: Bool
    /// Speak the AI disclosure locally at the start of each new session (EU AI Act Art. 50).
    public var speakDisclosure: Bool
    /// The permission onboarding was completed (or skipped) once.
    public var onboardingCompleted: Bool
    /// Version of the first-run AI notice the user acknowledged, if any.
    public var acknowledgedNoticeVersion: String?
    /// Last workspace policy seen for the screen-frame fallback
    /// (`allowFrameStreaming`); Screen Recording is only requested when true.
    public var frameStreamingAllowedByPolicy: Bool

    public init(
        language: SessionLocale = .auto,
        hotkey: String = ControlDefaults.toggleHotkey,
        gatewayURL: String = "",
        workspaceId: String = "",
        appBlocklist: [BundleId] = [],
        appAllowlist: [BundleId] = [],
        showInDock: Bool = false,
        defaultMode: SessionMode = .act,
        startMuted: Bool = false,
        speakConfirmationsLocally: Bool = false,
        speakDisclosure: Bool = true,
        onboardingCompleted: Bool = false,
        acknowledgedNoticeVersion: String? = nil,
        frameStreamingAllowedByPolicy: Bool = false
    ) {
        self.language = language
        self.hotkey = hotkey
        self.gatewayURL = gatewayURL
        self.workspaceId = workspaceId
        self.appBlocklist = appBlocklist
        self.appAllowlist = appAllowlist
        self.showInDock = showInDock
        self.defaultMode = defaultMode
        self.startMuted = startMuted
        self.speakConfirmationsLocally = speakConfirmationsLocally
        self.speakDisclosure = speakDisclosure
        self.onboardingCompleted = onboardingCompleted
        self.acknowledgedNoticeVersion = acknowledgedNoticeVersion
        self.frameStreamingAllowedByPolicy = frameStreamingAllowedByPolicy
    }

    private enum CodingKeys: String, CodingKey {
        case language, hotkey, gatewayURL, workspaceId, appBlocklist, appAllowlist, showInDock, defaultMode
        case startMuted, speakConfirmationsLocally, speakDisclosure, onboardingCompleted, acknowledgedNoticeVersion
        case frameStreamingAllowedByPolicy
    }

    public init(from decoder: Decoder) throws {
        let defaults = AppSettings()
        let c = try decoder.container(keyedBy: CodingKeys.self)
        language = (try? c.decodeIfPresent(SessionLocale.self, forKey: .language)) ?? defaults.language
        hotkey = (try? c.decodeIfPresent(String.self, forKey: .hotkey)) ?? defaults.hotkey
        gatewayURL = (try? c.decodeIfPresent(String.self, forKey: .gatewayURL)) ?? defaults.gatewayURL
        workspaceId = (try? c.decodeIfPresent(String.self, forKey: .workspaceId)) ?? defaults.workspaceId
        appBlocklist = (try? c.decodeIfPresent([BundleId].self, forKey: .appBlocklist)) ?? defaults.appBlocklist
        appAllowlist = (try? c.decodeIfPresent([BundleId].self, forKey: .appAllowlist)) ?? defaults.appAllowlist
        showInDock = (try? c.decodeIfPresent(Bool.self, forKey: .showInDock)) ?? defaults.showInDock
        defaultMode = (try? c.decodeIfPresent(SessionMode.self, forKey: .defaultMode)) ?? defaults.defaultMode
        startMuted = (try? c.decodeIfPresent(Bool.self, forKey: .startMuted)) ?? defaults.startMuted
        speakConfirmationsLocally = (try? c.decodeIfPresent(Bool.self, forKey: .speakConfirmationsLocally)) ?? defaults.speakConfirmationsLocally
        speakDisclosure = (try? c.decodeIfPresent(Bool.self, forKey: .speakDisclosure)) ?? defaults.speakDisclosure
        onboardingCompleted = (try? c.decodeIfPresent(Bool.self, forKey: .onboardingCompleted)) ?? defaults.onboardingCompleted
        acknowledgedNoticeVersion = try? c.decodeIfPresent(String.self, forKey: .acknowledgedNoticeVersion)
        frameStreamingAllowedByPolicy = (try? c.decodeIfPresent(Bool.self, forKey: .frameStreamingAllowedByPolicy)) ?? defaults.frameStreamingAllowedByPolicy
    }

    /// The local app policy sent in `session.start` (merged server-side; stricter wins).
    public var appPolicy: AppPolicySnapshot {
        AppPolicySnapshot(appAllowlist: appAllowlist, appBlocklist: appBlocklist)
    }

    /// The parsed hotkey, or `nil` when disabled or invalid.
    public var hotkeyChord: HotkeyChord? {
        let trimmed = hotkey.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return nil }
        return try? HotkeyChord.parse(trimmed).get()
    }

    /// Development overrides from the process environment. Only non-secret
    /// values are read here; the token is read by `EnvironmentTokenStore`.
    ///
    /// - `FREEFALL_GATEWAY_URL`: gateway base URL.
    /// - `FREEFALL_WORKSPACE_ID`: workspace id.
    public func applyingEnvironment(_ environment: [String: String]) -> AppSettings {
        var copy = self
        if let url = environment["FREEFALL_GATEWAY_URL"]?.trimmingCharacters(in: .whitespaces), !url.isEmpty {
            copy.gatewayURL = url
        }
        if let workspace = environment["FREEFALL_WORKSPACE_ID"]?.trimmingCharacters(in: .whitespaces), !workspace.isEmpty {
            copy.workspaceId = workspace
        }
        return copy
    }

    /// A copy with whitespace trimmed and bundle-id lists de-duplicated
    /// (case-insensitively, keeping the first spelling).
    public func normalized() -> AppSettings {
        var copy = self
        copy.hotkey = hotkey.trimmingCharacters(in: .whitespaces)
        copy.gatewayURL = gatewayURL.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.workspaceId = workspaceId.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.appBlocklist = Self.normalizedBundleIds(appBlocklist)
        copy.appAllowlist = Self.normalizedBundleIds(appAllowlist)
        return copy
    }

    /// Trim, drop empties and de-duplicate bundle ids case-insensitively.
    public static func normalizedBundleIds(_ ids: [BundleId]) -> [BundleId] {
        var seen = Set<String>()
        var result: [BundleId] = []
        for raw in ids {
            let id = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !id.isEmpty, seen.insert(id.lowercased()).inserted else { continue }
            result.append(id)
        }
        return result
    }
}

/// A problem found by `SettingsValidator`.
public enum SettingsIssue: Sendable, Hashable {
    /// No gateway URL configured.
    case gatewayMissing
    /// The gateway URL does not parse or has no host.
    case gatewayInvalid
    /// Plain `http`/`ws` is only allowed for loopback hosts (NFR-09: TLS in production).
    case gatewayInsecure
    /// No workspace configured.
    case workspaceMissing
    /// The hotkey does not parse or is reserved.
    case hotkeyInvalid(HotkeyParseError)
    /// The hotkey parses but could not be registered (used by another app).
    case hotkeyUnavailable
    /// A blocklist/allowlist entry is not a valid bundle identifier.
    case invalidBundleId(BundleId)
    /// The same bundle id is both allowed and blocked.
    case conflictingBundleId(BundleId)
}

/// Validates `AppSettings` before they are saved or used to start a session.
public enum SettingsValidator {
    /// All problems in `settings` (empty when valid).
    public static func validate(_ settings: AppSettings) -> [SettingsIssue] {
        var issues: [SettingsIssue] = []
        let s = settings.normalized()
        if s.gatewayURL.isEmpty {
            issues.append(.gatewayMissing)
        } else {
            switch GatewayEndpoints.parse(s.gatewayURL) {
            case .success: break
            case .failure(let error): issues.append(error == .insecure ? .gatewayInsecure : .gatewayInvalid)
            }
        }
        if s.workspaceId.isEmpty { issues.append(.workspaceMissing) }
        if !s.hotkey.isEmpty, case .failure(let error) = HotkeyChord.parse(s.hotkey) {
            issues.append(.hotkeyInvalid(error))
        }
        for id in s.appBlocklist + s.appAllowlist where !ProtocolValidation.isBundleId(id) {
            issues.append(.invalidBundleId(id))
        }
        let blocked = Set(s.appBlocklist.map { $0.lowercased() })
        for id in s.appAllowlist where blocked.contains(id.lowercased()) {
            issues.append(.conflictingBundleId(id))
        }
        return issues
    }

    /// True when a session can be started with `settings`.
    public static func canStartSession(_ settings: AppSettings) -> Bool {
        !validate(settings).contains { issue in
            switch issue {
            case .gatewayMissing, .gatewayInvalid, .gatewayInsecure, .workspaceMissing: return true
            default: return false
            }
        }
    }
}

/// Session WebSocket URL and HTTP API base derived from the configured gateway URL.
public struct GatewayEndpoints: Sendable, Hashable {
    /// `wss://host[:port][/base]/v1/session`.
    public var sessionURL: URL
    /// `https://host[:port][/base]` for the HTTP API (`/v1/me/...`).
    public var httpBaseURL: URL

    /// Why a gateway URL was rejected.
    public enum ParseError: Error, Sendable, Hashable {
        case invalid
        case insecure
    }

    /// Hosts that may use plain `http`/`ws` (local development gateway).
    public static let loopbackHosts: Set<String> = ["localhost", "127.0.0.1", "::1", "[::1]"]

    /// Parse a user-entered gateway URL. Accepts `https`, `wss`, and for
    /// loopback hosts only `http` and `ws`. A bare host is treated as `https`.
    /// A trailing `/v1/session` path is stripped from the base.
    public static func parse(_ raw: String) -> Result<GatewayEndpoints, ParseError> {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .failure(.invalid) }
        if !text.contains("://") { text = "https://" + text }
        guard var components = URLComponents(string: text),
              let scheme = components.scheme?.lowercased(),
              let host = components.host, !host.isEmpty,
              components.query == nil, components.fragment == nil,
              components.user == nil, components.password == nil
        else { return .failure(.invalid) }
        let secure: Bool
        switch scheme {
        case "https", "wss": secure = true
        case "http", "ws": secure = false
        default: return .failure(.invalid)
        }
        if !secure, !loopbackHosts.contains(host.lowercased()) { return .failure(.insecure) }
        var path = components.path
        while path.hasSuffix("/") { path.removeLast() }
        if path.hasSuffix(TransportEndpoint.sessionPath) { path.removeLast(TransportEndpoint.sessionPath.count) }
        while path.hasSuffix("/") { path.removeLast() }
        components.path = path
        components.scheme = secure ? "https" : "http"
        guard let httpBase = components.url else { return .failure(.invalid) }
        components.scheme = secure ? "wss" : "ws"
        components.path = path + TransportEndpoint.sessionPath
        guard let session = components.url else { return .failure(.invalid) }
        return .success(GatewayEndpoints(sessionURL: session, httpBaseURL: httpBase))
    }

    /// The HTTP URL for an API path such as `/v1/me/sessions`, with optional query items.
    public func httpURL(path: String, query: [URLQueryItem] = []) -> URL? {
        guard var components = URLComponents(url: httpBaseURL, resolvingAgainstBaseURL: false) else { return nil }
        components.percentEncodedPath = components.percentEncodedPath + path
        components.queryItems = query.isEmpty ? nil : query
        return components.url
    }
}
