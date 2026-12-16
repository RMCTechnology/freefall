#if os(macOS)
import AppKit
import AVFoundation
import CoreGraphics
import FreefallAX
import FreefallCapture
import FreefallControl
import Foundation

/// `PermissionChecker` backed by the macOS TCC APIs:
/// - Microphone: `AVCaptureDevice.authorizationStatus(for: .audio)` / `requestAccess(for:)`.
/// - Accessibility: `AXIsProcessTrusted()` / `AXIsProcessTrustedWithOptions` (prompt).
/// - Input Monitoring: `CGPreflightListenEventAccess()` / `CGRequestListenEventAccess()`.
/// - Screen Recording: `CGPreflightScreenCaptureAccess()` / `CGRequestScreenCaptureAccess()`.
///
/// Only the microphone reports "not determined"; for the others macOS answers
/// granted or not, so a remembered "asked once" flag distinguishes
/// `notDetermined` from `denied`.
public final class SystemPermissionChecker: PermissionChecker, @unchecked Sendable {
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public func status(of kind: PermissionKind) async -> PermissionStatus {
        switch kind {
        case .microphone:
            switch AVCaptureDevice.authorizationStatus(for: .audio) {
            case .authorized: return .granted
            case .notDetermined: return .notDetermined
            case .denied, .restricted: return .denied
            @unknown default: return .denied
            }
        case .accessibility:
            return MacAXEngine.isTrusted ? .granted : notGranted(kind)
        case .inputMonitoring:
            return EventTapInputSource.hasPermission ? .granted : notGranted(kind)
        case .screenRecording:
            return ScreenCaptureKitStreamer.hasPermission ? .granted : notGranted(kind)
        }
    }

    public func request(_ kind: PermissionKind) async -> PermissionStatus {
        markAsked(kind)
        switch kind {
        case .microphone:
            if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
                _ = await AVCaptureDevice.requestAccess(for: .audio)
            }
        case .accessibility:
            _ = await MainActor.run { MacAXEngine.requestPermission(prompt: true) }
        case .inputMonitoring:
            _ = await MainActor.run { EventTapInputSource.requestPermissionPrompt() }
        case .screenRecording:
            _ = await MainActor.run { ScreenCaptureKitStreamer.requestPermission() }
        }
        return await status(of: kind)
    }

    public func openSettings(for kind: PermissionKind) async {
        let url = kind.settingsURL
        await MainActor.run {
            _ = NSWorkspace.shared.open(url)
        }
    }

    // MARK: - Private

    private func key(_ kind: PermissionKind) -> String { "freefall.permission.asked.\(kind.rawValue)" }

    private func markAsked(_ kind: PermissionKind) {
        defaults.set(true, forKey: key(kind))
    }

    private func notGranted(_ kind: PermissionKind) -> PermissionStatus {
        defaults.bool(forKey: key(kind)) ? .denied : .notDetermined
    }
}
#endif
