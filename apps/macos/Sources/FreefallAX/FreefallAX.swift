import FreefallCore

/// Accessibility layer: reads the focused app's AX tree into `AXSnapshot`/`AXDiff`
/// values, allocates stable `e<n>` refs, redacts secure text fields on device and
/// performs actions (element first, coordinates second).
///
/// Layout:
/// - `Model/`   platform-independent logic (ref table, tree walker, differ, key
///              tables, coordinate conversion, menu matching, script checks).
/// - `Service/` `AccessibilityService` (`AccessibilityReader`) and
///              `AXSettleDetector` (`SettleDetector`) on top of `AXBackend`.
/// - `Action/`  `AXActionExecutor` (`ActionExecutor`) on top of `ActionBackend`.
/// - `macOS/`   `MacAXEngine`, the ApplicationServices/AppKit/CoreGraphics
///              implementation of both backends (`#if os(macOS)` only).
public enum FreefallAX {
    /// Whether the Accessibility APIs exist on this platform.
    public static var isSupported: Bool {
        #if os(macOS)
        return true
        #else
        return false
        #endif
    }
}
