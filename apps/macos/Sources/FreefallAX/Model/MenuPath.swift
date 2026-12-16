import Foundation

/// Matches menu titles from an action's `path` against live menu item titles.
public enum MenuPathMatcher {
    /// Canonical form used for tolerant comparison: trimmed, without a trailing
    /// ellipsis ("…" or "..."), whitespace collapsed, case-folded without
    /// locale rules (so Turkish dotted/dotless i are not conflated by the
    /// user's locale).
    public static func normalize(_ title: String) -> String {
        var text = title.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("…") || text.hasSuffix("...") {
            text = String(text.dropLast(text.hasSuffix("…") ? 1 : 3)).trimmingCharacters(in: .whitespaces)
        }
        let collapsed = text.split(whereSeparator: { $0 == " " || $0 == "\u{00A0}" || $0 == "\t" }).joined(separator: " ")
        return collapsed.lowercased()
    }

    /// Index of the candidate matching `wanted`: an exact match wins, then a
    /// unique normalized match. Ambiguous normalized matches resolve to the
    /// first candidate. Empty candidates (separators) never match.
    public static func bestMatch(for wanted: String, in candidates: [String]) -> Int? {
        if let exact = candidates.firstIndex(where: { !$0.isEmpty && $0 == wanted }) { return exact }
        let target = normalize(wanted)
        guard !target.isEmpty else { return nil }
        return candidates.firstIndex { !$0.isEmpty && normalize($0) == target }
    }

    /// Whether a path is acceptable: 1...8 non-empty components.
    public static func isValid(path: [String]) -> Bool {
        (1...8).contains(path.count) && path.allSatisfy { !normalize($0).isEmpty }
    }
}
