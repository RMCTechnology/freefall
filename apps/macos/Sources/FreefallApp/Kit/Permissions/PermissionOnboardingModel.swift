import Foundation
import FreefallCore
import Observation

/// View model of the first-run onboarding: the AI notice, then one page per
/// permission with the plain-language explanation shown *before* the system
/// prompt (NFR-09), then a summary.
@MainActor
@Observable
public final class PermissionOnboardingModel {
    /// One page of the flow.
    public enum Page: Hashable, Sendable {
        /// The first-run AI notice (EU AI Act Art. 50).
        case notice
        case permission(PermissionKind)
        case summary
    }

    /// Permissions in request order.
    public private(set) var steps: [PermissionKind]
    /// Last known status per permission.
    public private(set) var statuses: [PermissionKind: PermissionStatus] = [:]
    /// Index into `pages`.
    public private(set) var pageIndex = 0
    /// A request is in flight.
    public private(set) var isBusy = false

    @ObservationIgnored private let checker: any PermissionChecker
    @ObservationIgnored private let onFinish: @MainActor (_ acknowledgedNoticeVersion: String) -> Void

    /// - Parameters:
    ///   - checker: platform permission checker.
    ///   - allowFrameStreaming: include the Screen Recording page.
    ///   - startAtPermissions: skip the notice (e.g. reopened from the menu).
    ///   - onFinish: called once with the notice version when the user finishes.
    public init(
        checker: any PermissionChecker,
        allowFrameStreaming: Bool,
        startAtPermissions: Bool = false,
        onFinish: @escaping @MainActor (_ acknowledgedNoticeVersion: String) -> Void = { _ in }
    ) {
        self.checker = checker
        self.steps = PermissionPlan.steps(allowFrameStreaming: allowFrameStreaming)
        self.onFinish = onFinish
        if startAtPermissions { pageIndex = 1 }
    }

    /// All pages in order.
    public var pages: [Page] { [.notice] + steps.map(Page.permission) + [.summary] }

    /// The current page.
    public var page: Page { pages[min(pageIndex, pages.count - 1)] }

    /// 1-based step number among permission pages, if on one.
    public var permissionStepNumber: Int? {
        guard case .permission(let kind) = page, let index = steps.firstIndex(of: kind) else { return nil }
        return index + 1
    }

    /// Status of `kind` (`notDetermined` until refreshed).
    public func status(of kind: PermissionKind) -> PermissionStatus {
        statuses[kind] ?? .notDetermined
    }

    /// True when every required permission is granted.
    public var requiredGranted: Bool {
        steps.filter { $0.importance == .required }.allSatisfy { status(of: $0) == .granted }
    }

    /// Re-read every status from the system.
    public func refresh() async {
        for kind in steps {
            statuses[kind] = await checker.status(of: kind)
        }
    }

    /// Primary action on a permission page: request (system prompt) and,
    /// when the system cannot prompt any more, open System Settings. Advances
    /// automatically once granted.
    public func performPrimaryAction() async {
        guard case .permission(let kind) = page, !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        let before = await checker.status(of: kind)
        if before == .granted {
            statuses[kind] = .granted
            advance()
            return
        }
        let after = await checker.request(kind)
        statuses[kind] = after
        if after == .granted {
            advance()
        } else if kind != .microphone {
            // Accessibility, Input Monitoring and Screen Recording are switched
            // on in System Settings; take the user there.
            await checker.openSettings(for: kind)
        }
    }

    /// Open System Settings for the current permission.
    public func openSettings() async {
        guard case .permission(let kind) = page else { return }
        await checker.openSettings(for: kind)
    }

    /// Next page ("Not now", "Skip", "Continue").
    public func advance() {
        guard pageIndex < pages.count - 1 else { return }
        pageIndex += 1
    }

    /// Previous page.
    public func goBack() {
        guard pageIndex > 0 else { return }
        pageIndex -= 1
    }

    /// Finish the flow (summary page "Done").
    public func finish() {
        onFinish(Strings.noticeVersion)
    }
}
