import Foundation
import FreefallCore

/// An application named by a script.
public enum ScriptAppReference: Sendable, Hashable {
    case name(String)
    case bundleId(BundleId)
}

/// Static checks applied to script actions before they run (FR-10).
///
/// These checks are defence in depth behind the server guard and workspace
/// policy (`allowScripts`); pattern checks on script source are best effort
/// and are not a sandbox.
public enum ScriptSupport {
    /// URL schemes that must never be opened on behalf of the agent: they run
    /// code or expose local files rather than hand a task to an app.
    public static let deniedURLSchemes: Set<String> = ["file", "javascript", "data", "vbscript", "blob", "about"]

    /// Script constructs that escape app automation into arbitrary code
    /// execution. Matched case-insensitively with flexible whitespace.
    static let deniedPatterns: [(pattern: String, reason: String)] = [
        (#"do\s+shell\s+script"#, "shell commands"),
        (#"doShellScript"#, "shell commands"),
        (#"run\s+script"#, "dynamic script evaluation"),
        (#"load\s+script"#, "dynamic script loading"),
        (#"ObjC\s*\.\s*import"#, "the Objective-C bridge"),
        (#"\$\s*\.\s*NSTask"#, "process launching"),
        (#"\$\s*\.\s*system\b"#, "shell commands"),
        (#"\beval\s*\("#, "dynamic script evaluation"),
        (#"use\s+framework"#, "the Objective-C bridge"),
    ]

    /// Validate a `url` script: it must be an absolute URL whose scheme is not denied.
    public static func validateURL(_ source: String) -> Result<URL, ActionError> {
        let trimmed = source.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 4096, !trimmed.contains(where: { $0.isNewline }) else {
            return .failure(ActionError(code: .invalidAction, message: "URL is empty or malformed"))
        }
        guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(), !scheme.isEmpty else {
            return .failure(ActionError(code: .invalidAction, message: "URL has no scheme"))
        }
        guard !deniedURLSchemes.contains(scheme) else {
            return .failure(ActionError(code: .policyDenied, message: "URL scheme \(scheme) is not permitted"))
        }
        return .success(url)
    }

    /// Validate a Shortcut name before it is passed to `shortcuts run`.
    /// A leading "-" is rejected so the name can never be parsed as an option.
    public static func validateShortcutName(_ source: String) -> Result<String, ActionError> {
        let name = source.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.count <= 200, !name.hasPrefix("-"),
              !name.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) })
        else {
            return .failure(ActionError(code: .invalidAction, message: "Shortcut name is not valid"))
        }
        return .success(name)
    }

    /// Arguments for `/usr/bin/shortcuts` to run the named Shortcut. Input, if
    /// any, is supplied on standard input (never through a temporary file).
    public static func shortcutArguments(name: String) -> [String] { ["run", name] }

    /// Reject AppleScript/JXA sources that use code-execution escapes.
    public static func checkSource(_ source: String, language: ScriptLanguage) -> ActionError? {
        guard language == .applescript || language == .jxa else { return nil }
        for (pattern, reason) in deniedPatterns
        where source.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil {
            return ActionError(code: .policyDenied, message: "Scripts may not use \(reason)")
        }
        return nil
    }

    /// Applications a script addresses (`tell application "Mail"`,
    /// `application id "com.apple.mail"`, `Application("Mail")`), so the
    /// executor can apply the app allowlist/blocklist to them.
    public static func referencedApplications(in source: String, language: ScriptLanguage) -> [ScriptAppReference] {
        var references: [ScriptAppReference] = []
        func add(_ reference: ScriptAppReference) {
            if !references.contains(reference) { references.append(reference) }
        }
        switch language {
        case .applescript:
            for id in captures(#"application\s+id\s+"([^"]+)""#, in: source) { add(.bundleId(id)) }
            for name in captures(#"application\s+"([^"]+)""#, in: source) { add(classify(name)) }
            // UI scripting through System Events addresses apps as processes.
            for name in captures(#"process\s+"([^"]+)""#, in: source) { add(.name(name)) }
        case .jxa:
            for name in captures(#"Application\s*\(\s*["']([^"']+)["']\s*\)"#, in: source) { add(classify(name)) }
            for name in captures(#"(?:processes|applicationProcesses)\s*(?:\[|\.byName\s*\()\s*["']([^"']+)["']"#, in: source) { add(.name(name)) }
        case .shortcut, .url:
            break
        }
        return references
    }

    /// JXA's `Application()` and AppleScript's `application` accept names,
    /// bundle ids and paths; treat reverse-DNS strings as bundle ids.
    private static func classify(_ text: String) -> ScriptAppReference {
        let looksLikeBundleId = text.contains(".") && !text.contains(" ") && !text.contains("/")
            && !text.lowercased().hasSuffix(".app") && ProtocolValidation.isBundleId(text)
        if looksLikeBundleId { return .bundleId(text) }
        var name = text
        if let last = text.split(separator: "/").last { name = String(last) }
        if name.lowercased().hasSuffix(".app") { name = String(name.dropLast(4)) }
        return .name(name)
    }

    private static func captures(_ pattern: String, in source: String) -> [String] {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return [] }
        let range = NSRange(source.startIndex..<source.endIndex, in: source)
        return regex.matches(in: source, options: [], range: range).compactMap { match in
            guard match.numberOfRanges > 1, let captured = Range(match.range(at: 1), in: source) else { return nil }
            return String(source[captured])
        }
    }
}
