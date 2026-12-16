#if os(macOS)
import AppKit
import Foundation
import FreefallCore
import OSAKit

// MARK: - ActionBackend: applications

extension MacAXEngine {
    public func resolveApplication(bundleId: BundleId?, name: String?) async -> ResolvedApplication? {
        if let bundleId, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) {
            return Self.resolved(at: url)
        }
        guard let name = name?.trimmingCharacters(in: .whitespacesAndNewlines), Self.isPlainAppName(name) else { return nil }
        let wanted = name.lowercased().hasSuffix(".app") ? String(name.dropLast(4)) : name

        // A running app with that display name.
        if let running = NSWorkspace.shared.runningApplications.first(where: {
            !$0.isTerminated && $0.activationPolicy == .regular
                && $0.localizedName?.caseInsensitiveCompare(wanted) == .orderedSame
        }), let url = running.bundleURL {
            return Self.resolved(at: url)
        }
        // An installed app in the standard locations (not a recursive disk search).
        for directory in Self.applicationDirectories() {
            guard let entries = try? FileManager.default.contentsOfDirectory(
                at: directory, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]
            ) else { continue }
            if let match = entries.first(where: {
                $0.pathExtension.lowercased() == "app"
                    && $0.deletingPathExtension().lastPathComponent.caseInsensitiveCompare(wanted) == .orderedSame
            }) {
                return Self.resolved(at: match)
            }
        }
        return nil
    }

    public func handlerApplication(for url: URL) async -> ResolvedApplication? {
        NSWorkspace.shared.urlForApplication(toOpen: url).map(Self.resolved(at:))
    }

    public func launch(_ application: ResolvedApplication) async throws {
        guard !haltFlag.isHalted else { throw ActionError(code: .userTakeover, message: "The user has taken over") }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        let launched: Bool = await withCheckedContinuation { continuation in
            NSWorkspace.shared.openApplication(at: application.url, configuration: configuration) { running, error in
                continuation.resume(returning: running != nil && error == nil)
            }
        }
        guard launched else { throw ActionError(code: .appNotFound, message: "The app could not be launched") }
    }

    private static func resolved(at url: URL) -> ResolvedApplication {
        let bundle = Bundle(url: url)
        let name = (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
            ?? (bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String)
            ?? url.deletingPathExtension().lastPathComponent
        return ResolvedApplication(bundleId: bundle?.bundleIdentifier, name: name, url: url)
    }

    /// App names are display names, never paths.
    private static func isPlainAppName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 200 && !name.contains("/") && !name.contains(":") && !name.hasPrefix(".")
    }

    private static func applicationDirectories() -> [URL] {
        var directories = [
            URL(fileURLWithPath: "/Applications", isDirectory: true),
            URL(fileURLWithPath: "/System/Applications", isDirectory: true),
            URL(fileURLWithPath: "/Applications/Utilities", isDirectory: true),
            URL(fileURLWithPath: "/System/Applications/Utilities", isDirectory: true),
        ]
        directories.append(FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true))
        return directories
    }
}

// MARK: - ActionBackend: scripts (FR-10)

extension MacAXEngine {
    public func runScript(_ request: ScriptRequest) async throws {
        guard !haltFlag.isHalted else { throw ActionError(code: .userTakeover, message: "The user has taken over") }
        switch request {
        case .openURL(let url):
            let opened: Bool = await withCheckedContinuation { continuation in
                NSWorkspace.shared.open(url, configuration: NSWorkspace.OpenConfiguration()) { _, error in
                    continuation.resume(returning: error == nil)
                }
            }
            guard opened else { throw ActionError(code: .scriptError, message: "The URL could not be opened") }
        case let .shortcut(name, input):
            try await runProcess(
                executable: "/usr/bin/shortcuts",
                arguments: ScriptSupport.shortcutArguments(name: name),
                standardInput: input,
                failure: "The Shortcut failed"
            )
        case .appleScript(let source):
            switch options.scriptRunner {
            case .process:
                try await runProcess(
                    executable: "/usr/bin/osascript", arguments: ["-l", "AppleScript", "-"],
                    standardInput: source, failure: "The script failed"
                )
            case .inProcess:
                try await runInProcess { Self.executeAppleScript(source) }
            }
        case .javaScript(let source):
            switch options.scriptRunner {
            case .process:
                try await runProcess(
                    executable: "/usr/bin/osascript", arguments: ["-l", "JavaScript", "-"],
                    standardInput: source, failure: "The script failed"
                )
            case .inProcess:
                try await runInProcess { Self.executeJavaScript(source) }
            }
        }
    }

    /// Run a helper tool. Script source and input travel over standard input,
    /// never through arguments or temporary files; output is discarded (it may
    /// contain app content and is not needed). The process is terminated when
    /// the calling task is cancelled (timeout, takeover, stop).
    private func runProcess(executable: String, arguments: [String], standardInput: String?, failure: String) async throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let inputPipe = standardInput == nil ? nil : Pipe()
        if let inputPipe {
            // A tool that exits without reading must not raise SIGPIPE in this process.
            _ = fcntl(inputPipe.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
            process.standardInput = inputPipe
        } else {
            process.standardInput = FileHandle.nullDevice
        }

        let status: Int32? = await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Int32?, Never>) in
                process.terminationHandler = { finished in
                    continuation.resume(returning: finished.terminationStatus)
                }
                do {
                    try process.run()
                } catch {
                    process.terminationHandler = nil
                    continuation.resume(returning: nil)
                    return
                }
                // Cancelled before the process existed: the handler below had nothing to stop.
                if Task.isCancelled { process.terminate() }
                if let inputPipe, let standardInput {
                    // Written off the cooperative pool: a large script can fill the pipe buffer.
                    let handle = inputPipe.fileHandleForWriting
                    DispatchQueue.global(qos: .userInitiated).async {
                        try? handle.write(contentsOf: Data(standardInput.utf8))
                        try? handle.close()
                    }
                }
            }
        } onCancel: {
            if process.isRunning { process.terminate() }
        }
        try Task.checkCancellation()
        // Only the outcome is reported: tool output can contain app content.
        guard status == 0 else { throw ActionError(code: .scriptError, message: failure) }
    }

    /// Run a script on the main thread (`NSAppleScript` and OSAKit are not thread-safe).
    private func runInProcess(_ body: @escaping () -> Bool) async throws {
        let succeeded = await onMain(body)
        guard succeeded else { throw ActionError(code: .scriptError, message: "The script failed") }
    }

    private static func executeAppleScript(_ source: String) -> Bool {
        guard let script = NSAppleScript(source: source) else { return false }
        var errorInfo: NSDictionary?
        _ = script.executeAndReturnError(&errorInfo)
        return errorInfo == nil
    }

    private static func executeJavaScript(_ source: String) -> Bool {
        guard let language = OSALanguage(forName: "JavaScript") else { return false }
        let script = OSAScript(source: source, language: language)
        var errorInfo: NSDictionary?
        let result = script.executeAndReturnError(&errorInfo)
        return result != nil && errorInfo == nil
    }
}
#endif
