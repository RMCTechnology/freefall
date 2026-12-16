import Foundation

// Mirror of `packages/protocol/src/common.ts`.
//
// Naming note: geometry types are called `ScreenPoint`/`ScreenRect` (not
// `Point`/`Rect`) because ApplicationServices exports QuickDraw `Point` and
// `Rect` structs on macOS, which would make the short names ambiguous in the
// targets that import both modules. Likewise `SessionLocale` avoids
// `Foundation.Locale`.

/// Unix epoch milliseconds (UTC).
public typealias Timestamp = Int64

/// Duration in milliseconds (non-negative, may be fractional).
public typealias DurationMs = Double

/// Per-direction message sequence number.
public typealias Seq = Int

/// Accessibility element reference, e.g. `e42`.
public typealias AxRef = String

/// DOM element reference, e.g. `d17`.
public typealias DomRef = String

/// macOS bundle identifier, e.g. `com.apple.mail`.
public typealias BundleId = String

/// Locale requested by the client; `auto` detects English vs. Turkish per utterance (FR-04).
public enum SessionLocale: String, Codable, Sendable, CaseIterable {
    case en, tr, auto
}

/// A concrete spoken/written language (never `auto`).
public enum Lang: String, Codable, Sendable, CaseIterable {
    case en, tr
}

/// Session mode: `act` operates the computer, `teach` only draws overlays (FR-15).
public enum SessionMode: String, Codable, Sendable, CaseIterable {
    case act, teach
}

/// A point in global display points (top-left origin, y down), or CSS pixels in DOM contexts.
public struct ScreenPoint: Codable, Sendable, Hashable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

/// An axis-aligned rectangle: top-left corner plus width and height.
public struct ScreenRect: Codable, Sendable, Hashable {
    public var x: Double
    public var y: Double
    public var w: Double
    public var h: Double

    public init(x: Double, y: Double, w: Double, h: Double) {
        self.x = x
        self.y = y
        self.w = w
        self.h = h
    }

    /// Centre of the rectangle.
    public var center: ScreenPoint { ScreenPoint(x: x + w / 2, y: y + h / 2) }

    /// True if `point` lies inside the rectangle (edges inclusive).
    public func contains(_ point: ScreenPoint) -> Bool {
        point.x >= x && point.x <= x + w && point.y >= y && point.y <= y + h
    }
}

/// Validation helpers matching the zod refinements in `common.ts`.
public enum ProtocolValidation {
    /// `AxRef` pattern `^e[0-9]+$`.
    public static func isAxRef(_ value: String) -> Bool { isRef(value, prefix: "e") }

    /// `DomRef` pattern `^d[0-9]+$`.
    public static func isDomRef(_ value: String) -> Bool { isRef(value, prefix: "d") }

    /// `BundleId` pattern `^[A-Za-z0-9][A-Za-z0-9.\-_]*$`, 1-255 characters.
    public static func isBundleId(_ value: String) -> Bool {
        guard !value.isEmpty, value.utf8.count <= 255, let first = value.unicodeScalars.first else { return false }
        func isAlnum(_ s: Unicode.Scalar) -> Bool {
            (s >= "a" && s <= "z") || (s >= "A" && s <= "Z") || (s >= "0" && s <= "9")
        }
        guard isAlnum(first) else { return false }
        return value.unicodeScalars.allSatisfy { isAlnum($0) || $0 == "." || $0 == "-" || $0 == "_" }
    }

    private static func isRef(_ value: String, prefix: Character) -> Bool {
        guard value.first == prefix, value.count > 1 else { return false }
        return value.dropFirst().allSatisfy { $0.isASCII && $0.isNumber }
    }
}
