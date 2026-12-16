import FreefallCore
import FreefallAX

/// User-control layer: takeover detection (FR-13, NFR-04: agent input halted
/// within 50 ms of physical input), stop controls (FR-01: Esc twice, global
/// hotkey, menu-bar/Dock entry points) and the confirmation countdown
/// (FR-14). macOS-only code lives under `#if os(macOS)`.
///
/// Layout:
/// - `Takeover/`        `TakeoverDetector` (pure classification: movement
///                      threshold, double Esc, sensitivity), `TakeoverEngine`
///                      (synchronous halt, latency, ordered delivery) and
///                      `TakeoverMonitor` (`InputMonitor`); `macOS/` holds the
///                      listen-only CGEvent tap.
/// - `Hotkey/`          `HotkeyChord` parsing/formatting and the Carbon
///                      `RegisterEventHotKey` registrar (`macOS/`).
/// - `SessionControl/`  `SessionControlCenter`, the one start/stop API shared
///                      by hotkey, menu bar, Dock, stop button and Esc twice.
/// - `Confirmation/`    `ConfirmationCountdown` model, phrasebook,
///                      `CountdownConfirmationPresenter` (`ConfirmationPresenter`)
///                      and, on macOS, the SwiftUI pill and speech hook.
public enum FreefallControl {
    /// Whether input injection exists on this platform.
    public static var isSupported: Bool {
        #if os(macOS)
        return true
        #else
        return false
        #endif
    }
}
