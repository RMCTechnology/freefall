import Foundation

/// What the policy check needs to know about the live screen.
public struct PolicyContext: Sendable {
    public var mode: SessionMode
    /// Frontmost app (input lands here), or `nil` if unknown.
    public var frontmostApp: AppContext?
    /// Live AX nodes for the action's target refs (missing = unresolved).
    public var targetNodes: [AxRef: AXNode]
    /// Currently focused AX element.
    public var focusedNode: AXNode?
    /// DOM node addressed by a `browser.*` action, if known from the last relayed snapshot.
    public var domNode: DomNode?

    public init(
        mode: SessionMode,
        frontmostApp: AppContext? = nil,
        targetNodes: [AxRef: AXNode] = [:],
        focusedNode: AXNode? = nil,
        domNode: DomNode? = nil
    ) {
        self.mode = mode
        self.frontmostApp = frontmostApp
        self.targetNodes = targetNodes
        self.focusedNode = focusedNode
        self.domNode = domNode
    }
}

/// Client-side policy enforcement: defence in depth behind the server's guard.
///
/// The effective policy merges the gateway's `EffectivePolicy` with the user's
/// local `AppPolicySnapshot`, the stricter rule winning (CONTRACTS section 8):
/// allowlist = intersection when both are non-empty, else the non-empty one;
/// blocklist = union; booleans come from the server.
public struct ClientPolicy: Sendable, Hashable {
    /// The user's local app policy (sent in `session.start`).
    public private(set) var local: AppPolicySnapshot
    /// The merged policy enforced locally.
    public private(set) var effective: EffectivePolicy

    public init(local: AppPolicySnapshot, server: EffectivePolicy? = nil) {
        self.local = local
        self.effective = Self.merge(local: local, server: server)
    }

    /// Apply the policy from `session.ready`.
    public mutating func update(server: EffectivePolicy) {
        effective = Self.merge(local: local, server: server)
    }

    /// Merge local and server policy; the stricter rule wins.
    public static func merge(local: AppPolicySnapshot, server: EffectivePolicy?) -> EffectivePolicy {
        let serverAllow = server?.appAllowlist ?? []
        let allow: [BundleId]
        switch (local.appAllowlist.isEmpty, serverAllow.isEmpty) {
        case (false, false):
            let serverSet = Set(serverAllow.map { $0.lowercased() })
            allow = local.appAllowlist.filter { serverSet.contains($0.lowercased()) }
            // Both lists non-empty but disjoint: nothing is allowed. Keep a sentinel
            // that matches no bundle id so the allowlist stays non-empty.
            if allow.isEmpty { return finish(allow: [Self.denyAllSentinel], local: local, server: server) }
        case (false, true): allow = local.appAllowlist
        case (true, false): allow = serverAllow
        case (true, true): allow = []
        }
        return finish(allow: allow, local: local, server: server)
    }

    /// Matches no real bundle id (bundle ids cannot start with `-`).
    static let denyAllSentinel = "-deny-all-"

    private static func finish(allow: [BundleId], local: AppPolicySnapshot, server: EffectivePolicy?) -> EffectivePolicy {
        var seen = Set<String>()
        let block = (local.appBlocklist + (server?.appBlocklist ?? [])).filter { seen.insert($0.lowercased()).inserted }
        return EffectivePolicy(
            appAllowlist: allow,
            appBlocklist: block,
            allowScripts: server?.allowScripts ?? true,
            allowFrameStreaming: server?.allowFrameStreaming ?? true
        )
    }

    /// True if the app may be read and controlled. Bundle ids compare case-insensitively.
    public func isAppAllowed(_ bundleId: BundleId) -> Bool {
        Self.isAppAllowed(bundleId, policy: effective)
    }

    /// True if `bundleId` may be read and controlled under `policy`.
    public static func isAppAllowed(_ bundleId: BundleId, policy: EffectivePolicy) -> Bool {
        let id = bundleId.lowercased()
        if policy.appBlocklist.contains(where: { $0.lowercased() == id }) { return false }
        if policy.appAllowlist.isEmpty { return true }
        return policy.appAllowlist.contains { $0.lowercased() == id }
    }

    /// Check an `action.request` before anything reaches the screen.
    ///
    /// Returns `nil` to allow, or the error to report with status `blocked`.
    public func check(_ request: ActionRequestPayload, context: PolicyContext) -> ActionError? {
        if context.mode == .teach {
            return ActionError(code: .policyDenied, message: "Actions are disabled in teaching mode")
        }
        if request.riskCategory.isHardBlocked {
            return ActionError(code: .policyDenied, message: "Credential and payment steps are done by the user")
        }
        let action = request.action
        if action.isPassive { return nil }

        if case .script = action, !effective.allowScripts {
            return ActionError(code: .policyDenied, message: "Scripts are disabled by workspace policy")
        }
        if let error = checkApps(action, context: context) { return error }
        return checkSecureInput(action, context: context)
    }

    // MARK: - App policy

    private func checkApps(_ action: Action, context: PolicyContext) -> ActionError? {
        switch action {
        case .launch(let launch):
            if let bundleId = launch.bundleId {
                return isAppAllowed(bundleId) ? nil : blocked(bundleId)
            }
            // A display name cannot be checked against bundle-id lists here; with an
            // allowlist in force, fail closed. Executors re-check the resolved bundle id.
            if !effective.appAllowlist.isEmpty {
                return ActionError(code: .appBlocked, message: "Launching by name is not permitted while an app allowlist is in force")
            }
            return nil
        case .menu(let menu):
            if let bundleId = menu.bundleId ?? context.frontmostApp?.bundleId {
                return isAppAllowed(bundleId) ? nil : blocked(bundleId)
            }
            return unknownFrontmost()
        case .browserNavigate, .browserClick, .browserFill:
            // Runs in a browser tab through the extension, not in the frontmost app.
            return nil
        default:
            guard let app = context.frontmostApp else { return unknownFrontmost() }
            return isAppAllowed(app.bundleId) ? nil : blocked(app.bundleId)
        }
    }

    private func unknownFrontmost() -> ActionError? {
        effective.appAllowlist.isEmpty
            ? nil
            : ActionError(code: .appBlocked, message: "Frontmost app unknown while an app allowlist is in force")
    }

    private func blocked(_ bundleId: BundleId) -> ActionError {
        ActionError(code: .appBlocked, message: "App \(bundleId) is not permitted by policy")
    }

    // MARK: - Secure input

    private func checkSecureInput(_ action: Action, context: PolicyContext) -> ActionError? {
        let secureFieldError = ActionError(code: .secureField, message: "Refusing to type into a secure field")
        switch action {
        case .type(let type):
            switch type.target {
            case nil:
                // Text goes to the focused element.
                return context.focusedNode?.isSecureField == true ? secureFieldError : nil
            case .ref(let ref)?, .refWithFallback(let ref, _)?:
                // An unresolved ref fails or falls back to a point; the executor
                // re-checks the element that actually receives focus.
                return context.targetNodes[ref]?.isSecureField == true ? secureFieldError : nil
            case .point?:
                // Clicking a point moves focus; the executor re-checks after focusing.
                return nil
            }
        case .key(let key):
            let hasCommandModifier = key.keys.contains { ["cmd", "ctrl"].contains($0) }
            let producesText = key.keys.contains { KeyNames.producesText($0) }
            if producesText, !hasCommandModifier, context.focusedNode?.isSecureField == true {
                return secureFieldError
            }
            return nil
        case .browserFill:
            if context.domNode?.isSensitive == true { return secureFieldError }
            return nil
        default:
            return nil
        }
    }
}

/// Sliding one-minute window enforcing `maxActionsPerMinute` (NFR-03).
public struct ActionRateLimiter: Sendable {
    public var maxPerMinute: Int
    private var dispatchTimes: [Double] = []

    public init(maxPerMinute: Int = Limits.maxActionsPerMinute) {
        self.maxPerMinute = max(1, maxPerMinute)
    }

    /// Milliseconds to wait before the next dispatch at `nowMs` (monotonic).
    public mutating func delayBeforeNext(nowMs: Double) -> Double {
        dispatchTimes.removeAll { $0 <= nowMs - 60_000 }
        guard dispatchTimes.count >= maxPerMinute, let oldest = dispatchTimes.first else { return 0 }
        return max(0, oldest + 60_000 - nowMs)
    }

    /// Record a dispatch at `nowMs`.
    public mutating func record(nowMs: Double) {
        dispatchTimes.append(nowMs)
        if dispatchTimes.count > maxPerMinute * 2 { dispatchTimes.removeFirst(dispatchTimes.count - maxPerMinute * 2) }
    }
}
