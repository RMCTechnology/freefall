import FreefallCore

/// Capture layer: ScreenCaptureKit frames (event-driven, 2-10 fps, JPEG, with
/// blocklisted windows and secure regions masked before encoding) and microphone
/// audio (PCM16 16 kHz mono) with voice-activity detection. Frames and audio are
/// kept in memory only. macOS-only code lives under `#if os(macOS)`.
public enum FreefallCapture {
    /// Whether ScreenCaptureKit / AVFoundation capture exists on this platform.
    public static var isSupported: Bool {
        #if os(macOS)
        return true
        #else
        return false
        #endif
    }
}
