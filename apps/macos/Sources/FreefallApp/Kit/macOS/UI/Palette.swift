#if os(macOS)
import AppKit
import FreefallCore
import SwiftUI

/// Colours for status tones and borders. Every coloured indicator is paired
/// with text or a symbol, so meaning never depends on colour alone (WCAG 2.2 AA).
enum Palette {
    static func color(for tone: StatusTone) -> Color {
        switch tone {
        case .off: return Color(nsColor: .systemGray)
        case .pending: return Color(nsColor: .systemYellow)
        case .listening: return Color(nsColor: .systemBlue)
        case .working: return Color(nsColor: .systemOrange)
        case .attention: return Color(nsColor: .systemRed)
        case .paused: return Color(nsColor: .systemGray)
        case .teaching: return Color(nsColor: .systemPurple)
        }
    }

    static func color(for border: BorderStyle) -> Color {
        switch border {
        case .hidden: return .clear
        case .watching: return Color(nsColor: .systemBlue).opacity(0.75)
        case .acting: return Color(nsColor: .systemOrange)
        case .awaitingConfirmation: return Color(nsColor: .systemRed)
        case .paused: return Color(nsColor: .systemGray)
        case .teaching: return Color(nsColor: .systemPurple)
        }
    }

    /// Teaching highlight colour.
    static let highlight = Color(nsColor: .systemPurple)
    /// Caption bubble background (high contrast against white text).
    static let captionBackground = Color.black.opacity(0.85)
}

/// Global top-left coordinates for AppKit screens.
enum ScreenGeometry {
    /// Height of the primary display (the origin of global coordinates).
    @MainActor
    static var primaryHeight: Double {
        Double(NSScreen.screens.first?.frame.height ?? 0)
    }

    /// `screen.frame` in global top-left points.
    @MainActor
    static func topLeftFrame(of screen: NSScreen) -> ScreenRect {
        let f = screen.frame
        return CoordinateGeometry.flip(ScreenRect(x: Double(f.origin.x), y: Double(f.origin.y), w: Double(f.width), h: Double(f.height)), primaryHeight: primaryHeight)
    }

    /// An AppKit rect (bottom-left origin) in global top-left points.
    @MainActor
    static func topLeft(_ rect: NSRect) -> ScreenRect {
        CoordinateGeometry.flip(ScreenRect(x: Double(rect.origin.x), y: Double(rect.origin.y), w: Double(rect.width), h: Double(rect.height)), primaryHeight: primaryHeight)
    }

    /// The `CGDirectDisplayID` of `screen`.
    @MainActor
    static func displayId(of screen: NSScreen) -> UInt32 {
        (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
    }
}
#endif
