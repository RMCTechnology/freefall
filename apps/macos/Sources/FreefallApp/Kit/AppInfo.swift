import Foundation
import FreefallCore

/// Static facts about the Freefall client build.
///
/// `FreefallAppKit` is the app layer of the macOS client:
/// - `Settings/`      persisted preferences, validation, gateway endpoints, auth-token storage.
/// - `Localization/`  English/Turkish UI strings and the compliance texts.
/// - `Status/`        status-pill and border presentation derived from session state.
/// - `Conversation/`  live transcript / spoken-reply log and client-side voice commands.
/// - `History/`       session-history HTTP client (FR-17) and its view model.
/// - `Permissions/`   permission onboarding (NFR-09).
/// - `Audio/`         microphone pipeline (16 kHz PCM16 framing + VAD) and playback scheduling.
/// - `Overlay/`       teaching-overlay model and layout (FR-15).
/// - `Session/`       session runtime, wiring decorators and the app view model.
/// - `macOS/`         SwiftUI/AppKit/AVFoundation implementation (`#if os(macOS)`).
public enum AppInfo {
    /// Product name shown in the UI (placeholder brand).
    public static let productName = "Freefall"
    /// Bundle identifier of the packaged app (must match `Resources/Info.plist`).
    public static let bundleIdentifier = "com.rmctechnology.freefall"
    /// Marketing version used when the bundle does not provide one (e.g. `swift run`).
    public static let fallbackVersion = "0.1.0"
    /// Keychain service used for the gateway access token.
    public static let keychainService = "com.rmctechnology.freefall.gateway"

    /// The running app's marketing version.
    public static var version: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? fallbackVersion
    }

    /// The OS version as `major.minor.patch`.
    public static var osVersion: String {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        return "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"
    }

    /// Protocol version spoken by this client.
    public static var protocolVersion: String { FreefallCore.protocolVersion }
}
