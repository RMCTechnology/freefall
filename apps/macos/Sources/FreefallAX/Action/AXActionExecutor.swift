import Foundation
import FreefallCore

/// Tuning for `AXActionExecutor`.
public struct AXActionExecutorOptions: Sendable, Hashable {
    /// Time allowed for keyboard focus to move after a focusing click.
    public var focusSettleMs: Int
    /// Upper bound on `key.repeat`.
    public var maxKeyRepeat: Int
    /// UTF-16 units per Unicode keyboard event when typing.
    public var typingUnitsPerEvent: Int

    public init(focusSettleMs: Int = 40, maxKeyRepeat: Int = 100, typingUnitsPerEvent: Int = TypingPlanner.defaultUnitsPerEvent) {
        self.focusSettleMs = max(0, focusSettleMs)
        self.maxKeyRepeat = max(1, maxKeyRepeat)
        self.typingUnitsPerEvent = typingUnitsPerEvent
    }
}

/// `ActionExecutor` for native macOS actions (FR-09, FR-10).
///
/// Resolution order follows the protocol contract: element `ref` first (AX
/// actions, then a click on the element's frame), then `fallbackPoint`, then
/// `point`. Before anything is dispatched the executor re-checks, against the
/// live UI, that the app involved is permitted by policy and that text never
/// goes into a secure field.
///
/// `wait` and `settle` are owned by the session controller and rejected here.
/// `browser.*` actions are forwarded to `browser` (the extension bridge) when
/// one is supplied.
public final class AXActionExecutor: ActionExecutor, Sendable {
    /// Shared stop switch; hand the same instance to the takeover monitor.
    public let haltFlag: HaltFlag

    private let backend: any ActionBackend
    private let clock: any FreefallClock
    private let browser: (any ActionExecutor)?
    private let options: AXActionExecutorOptions

    public init(
        backend: any ActionBackend,
        clock: any FreefallClock = SystemClock(),
        haltFlag: HaltFlag = HaltFlag(),
        browser: (any ActionExecutor)? = nil,
        options: AXActionExecutorOptions = AXActionExecutorOptions()
    ) {
        self.backend = backend
        self.clock = clock
        self.haltFlag = haltFlag
        self.browser = browser
        self.options = options
    }

    // MARK: - ActionExecutor

    public func halt() async {
        haltFlag.halt()
        await browser?.halt()
    }

    public func resume() async {
        haltFlag.resume()
        await browser?.resume()
    }

    public func execute(_ action: Action, context: ActionContext) async throws -> ActionOutcome {
        try ensureRunnable()
        switch action {
        case .wait, .settle:
            throw ActionError(code: .invalidAction, message: "wait and settle are handled by the session controller")
        case .browserNavigate, .browserClick, .browserFill:
            guard let browser else {
                throw ActionError(code: .extensionUnavailable, message: "The browser extension is not connected")
            }
            return try await browser.execute(action, context: context)
        default:
            break
        }

        guard await backend.hasAccessibilityPermission() else {
            throw ActionError(code: .permissionDenied, message: "Accessibility permission is not granted")
        }
        do {
            let resolvedBy: ResolvedBy
            switch action {
            case .click(let click): resolvedBy = try await perform(click, context)
            case .type(let type): resolvedBy = try await perform(type, context)
            case .key(let key): resolvedBy = try await perform(key, context)
            case .scroll(let scroll): resolvedBy = try await perform(scroll, context)
            case .drag(let drag): resolvedBy = try await perform(drag, context)
            case .menu(let menu): resolvedBy = try await perform(menu, context)
            case .launch(let launch): resolvedBy = try await perform(launch, context)
            case .script(let script): resolvedBy = try await perform(script, context)
            default: throw ActionError(code: .unsupported, message: "Unsupported action")
            }
            return ActionOutcome(resolvedBy: resolvedBy, dispatchedAtUptimeMs: clock.uptimeMs())
        } catch let error as ActionError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            // Never surface platform error text: it can contain screen content.
            throw ActionError(code: .internal, message: "Action execution failed")
        }
    }

    // MARK: - Click

    private func perform(_ click: ClickAction, _ context: ActionContext) async throws -> ResolvedBy {
        guard (1...3).contains(click.clickCount) else {
            throw ActionError(code: .invalidAction, message: "clickCount must be 1...3")
        }
        guard let modifiers = KeyModifiers(names: click.modifiers ?? []) else {
            throw ActionError(code: .invalidAction, message: "Unknown click modifier")
        }
        try await requireFrontmostAllowed(context)
        let target = try await resolve(click.target, context)

        if let node = target.node, let ref = target.ref {
            guard node.enabled else { throw ActionError(code: .targetDisabled, message: "The target element is disabled") }
            try ensureRunnable()
            // Element first: a plain click maps to the element's own action.
            if click.clickCount == 1, modifiers.isEmpty {
                switch click.button {
                case .left:
                    if let name = [AXActionName.press, AXActionName.pick].first(where: node.actions.contains),
                       await backend.performAction(name, ref: ref) {
                        return .ref
                    }
                case .right:
                    if node.actions.contains(AXActionName.showMenu), await backend.performAction(AXActionName.showMenu, ref: ref) {
                        return .ref
                    }
                case .middle:
                    break
                }
            }
            // Coordinates second, still anchored on the resolved element.
            let point = try await clickPoint(for: node, ref: ref, pid: target.pid)
            try ensureRunnable()
            try await backend.click(at: point, button: click.button, clickCount: click.clickCount, modifiers: modifiers)
            return .ref
        }

        guard let point = target.point else { throw ActionError(code: .targetNotFound, message: "The target could not be resolved") }
        try ensureRunnable()
        try await backend.click(at: point, button: click.button, clickCount: click.clickCount, modifiers: modifiers)
        return target.resolvedBy
    }

    // MARK: - Type

    private func perform(_ type: TypeTextAction, _ context: ActionContext) async throws -> ResolvedBy {
        guard type.text.count <= ActionLimits.maxTypeTextChars else {
            throw ActionError(code: .invalidAction, message: "Text is too long")
        }
        try await requireFrontmostAllowed(context)
        var resolvedBy = ResolvedBy.none

        if let wanted = type.target {
            let target = try await resolve(wanted, context)
            resolvedBy = target.resolvedBy
            if let node = target.node, let ref = target.ref {
                guard !node.isSecureField else { throw secureFieldError }
                guard node.enabled else { throw ActionError(code: .targetDisabled, message: "The target element is disabled") }
                try ensureRunnable()
                // Fastest path: write through AX without key events.
                if AXRoleName.isTextEntry(role: node.role),
                   await backend.setText(ref: ref, text: type.text, replaceAll: type.clearFirst) {
                    return .ref
                }
                if !(await backend.focus(ref: ref)) {
                    let point = try await clickPoint(for: node, ref: ref, pid: target.pid)
                    try ensureRunnable()
                    try await backend.click(at: point, button: .left, clickCount: 1, modifiers: [])
                    try await clock.sleep(milliseconds: options.focusSettleMs)
                }
            } else if let point = target.point {
                if target.node?.isSecureField == true { throw secureFieldError }
                try ensureRunnable()
                try await backend.click(at: point, button: .left, clickCount: 1, modifiers: [])
                try await clock.sleep(milliseconds: options.focusSettleMs)
            }
        }

        // Whatever now has focus receives the keys: verify it.
        try await requireFocusAcceptsText(context)
        try ensureRunnable()
        if type.clearFirst {
            let layout = await backend.keyboardLayout()
            try await backend.press(try KeyChord.resolve(["cmd", "a"], layout: layout).get())
            try ensureRunnable()
            try await backend.press(KeyStroke(keyCode: KeyCodeTable.delete))
        }
        let steps = TypingPlanner.plan(type.text, unitsPerEvent: options.typingUnitsPerEvent)
        if !steps.isEmpty {
            try ensureRunnable()
            try await backend.type(steps)
        }
        return resolvedBy
    }

    // MARK: - Key

    private func perform(_ key: KeyAction, _ context: ActionContext) async throws -> ResolvedBy {
        try await requireFrontmostAllowed(context)
        let stroke = try KeyChord.resolve(key.keys, layout: await backend.keyboardLayout()).get()
        let producesText = key.keys.contains { KeyNames.producesText($0) }
        let isShortcut = stroke.modifiers.contains(.command) || stroke.modifiers.contains(.control)
        if producesText, !isShortcut { try await requireFocusAcceptsText(context) }
        let count = max(1, min(key.repeat ?? 1, options.maxKeyRepeat))
        for _ in 0..<count {
            try ensureRunnable()
            try await backend.press(stroke)
        }
        return .none
    }

    // MARK: - Scroll

    private func perform(_ scroll: ScrollAction, _ context: ActionContext) async throws -> ResolvedBy {
        try await requireFrontmostAllowed(context)
        let steps = ScrollPlanner.steps(dx: scroll.dx, dy: scroll.dy)
        var resolvedBy = ResolvedBy.none
        let point: ScreenPoint
        if let wanted = scroll.target {
            let target = try await resolve(wanted, context)
            resolvedBy = target.resolvedBy
            point = try await anchorPoint(for: target)
        } else {
            // No target: scroll what the user is working in, else under the pointer.
            let layout = await backend.displayLayout()
            if let focused = await backend.focusedNode(allowing: filter(context)).live,
               let focusPoint = layout.clickPoint(for: focused.node.frame) {
                point = focusPoint
            } else {
                point = await backend.cursorLocation()
                _ = try await checkPoint(point, context)
            }
        }
        guard !steps.isEmpty else { return resolvedBy }
        try ensureRunnable()
        try await backend.scroll(at: point, steps: steps)
        return resolvedBy
    }

    // MARK: - Drag

    private func perform(_ drag: DragAction, _ context: ActionContext) async throws -> ResolvedBy {
        try await requireFrontmostAllowed(context)
        let from = try await resolve(drag.from, context)
        let to = try await resolve(drag.to, context)
        let start = try await anchorPoint(for: from)
        let end = try await anchorPoint(for: to)
        let path = DragPlanner.path(from: start, to: end, durationMs: drag.durationMs)
        try ensureRunnable()
        try await backend.drag(
            from: start,
            path: path,
            stepDelayMs: DragPlanner.stepDelayMs(durationMs: drag.durationMs, count: path.count)
        )
        return from.resolvedBy
    }

    // MARK: - Menu

    private func perform(_ menu: MenuAction, _ context: ActionContext) async throws -> ResolvedBy {
        guard MenuPathMatcher.isValid(path: menu.path) else {
            throw ActionError(code: .invalidAction, message: "Menu path is not valid")
        }
        let app: AppContext
        if let bundleId = menu.bundleId {
            guard isAllowed(bundleId, context) else { throw appBlocked(bundleId) }
            guard let running = await backend.runningApplication(bundleId: bundleId) else {
                throw ActionError(code: .appNotFound, message: "App \(bundleId) is not running")
            }
            app = running
        } else {
            guard let front = await backend.frontmostApp() else {
                throw ActionError(code: .appNotFound, message: "No frontmost app")
            }
            app = front
        }
        guard isAllowed(app.bundleId, context) else { throw appBlocked(app.bundleId) }
        try ensureRunnable()
        try await backend.selectMenu(path: menu.path, pid: app.pid)
        return .none
    }

    // MARK: - Launch

    private func perform(_ launch: LaunchAction, _ context: ActionContext) async throws -> ResolvedBy {
        guard launch.bundleId != nil || launch.appName != nil else {
            throw ActionError(code: .invalidAction, message: "launch needs a bundleId or an appName")
        }
        if let bundleId = launch.bundleId, !isAllowed(bundleId, context) { throw appBlocked(bundleId) }
        guard let application = await backend.resolveApplication(bundleId: launch.bundleId, name: launch.appName) else {
            throw ActionError(code: .appNotFound, message: "The app could not be found")
        }
        // A name resolves to a bundle id only now; apply policy to what will actually launch.
        guard isAllowed(application.bundleId, context) else { throw appBlocked(application.bundleId ?? application.name) }
        try ensureRunnable()
        try await backend.launch(application)
        return .none
    }

    // MARK: - Script

    private func perform(_ script: ScriptAction, _ context: ActionContext) async throws -> ResolvedBy {
        guard context.policy.allowScripts else {
            throw ActionError(code: .policyDenied, message: "Scripts are disabled by workspace policy")
        }
        let request: ScriptRequest
        switch script.language {
        case .url:
            let url = try ScriptSupport.validateURL(script.source).get()
            guard let handler = await backend.handlerApplication(for: url) else {
                throw ActionError(code: .appNotFound, message: "No app handles this URL")
            }
            guard isAllowed(handler.bundleId, context) else { throw appBlocked(handler.bundleId ?? handler.name) }
            request = .openURL(url)
        case .shortcut:
            request = .shortcut(name: try ScriptSupport.validateShortcutName(script.source).get(), input: script.input)
        case .applescript, .jxa:
            if let error = ScriptSupport.checkSource(script.source, language: script.language) { throw error }
            try await checkScriptTargets(script, context)
            request = script.language == .applescript ? .appleScript(source: script.source) : .javaScript(source: script.source)
        }
        try ensureRunnable()
        try await backend.runScript(request)
        return .none
    }

    /// Apply the app policy to every application a script addresses.
    private func checkScriptTargets(_ script: ScriptAction, _ context: ActionContext) async throws {
        let references = ScriptSupport.referencedApplications(in: script.source, language: script.language)
        let restricted = !context.policy.appAllowlist.isEmpty
        if references.isEmpty {
            // Without a named app the script acts on whatever is frontmost.
            try await requireFrontmostAllowed(context)
            return
        }
        for reference in references {
            switch reference {
            case .bundleId(let bundleId):
                guard isAllowed(bundleId, context) else { throw appBlocked(bundleId) }
            case .name(let name):
                if let application = await backend.resolveApplication(bundleId: nil, name: name) {
                    guard isAllowed(application.bundleId, context) else { throw appBlocked(application.bundleId ?? name) }
                } else if restricted {
                    throw ActionError(code: .appBlocked, message: "Script targets an app that cannot be verified against the allowlist")
                }
            }
        }
    }

    // MARK: - Target resolution

    private struct ResolvedTarget {
        var resolvedBy: ResolvedBy
        /// Set when the target resolved by ref.
        var ref: AxRef?
        /// The resolved element (by ref), or the element under the point if known.
        var node: AXNode?
        var pid: Int?
        /// Set when the target resolved to a point.
        var point: ScreenPoint?
    }

    private func resolve(_ target: Target, _ context: ActionContext) async throws -> ResolvedTarget {
        switch target {
        case .ref(let ref):
            guard let found = try await lookup(ref: ref, context) else {
                throw ActionError(code: .targetNotFound, message: "Element \(ref) no longer exists")
            }
            return found
        case let .refWithFallback(ref, fallbackPoint):
            if let found = try await lookup(ref: ref, context) { return found }
            let hit = try await checkPoint(fallbackPoint, context)
            return ResolvedTarget(resolvedBy: .fallbackPoint, ref: nil, node: hit?.node, pid: hit?.pid, point: fallbackPoint)
        case .point(let point):
            let hit = try await checkPoint(point, context)
            return ResolvedTarget(resolvedBy: .point, ref: nil, node: hit?.node, pid: hit?.pid, point: point)
        }
    }

    /// Resolve a ref against the live UI; `nil` when the element is gone.
    private func lookup(ref: AxRef, _ context: ActionContext) async throws -> ResolvedTarget? {
        switch await backend.liveNode(ref: ref, allowing: filter(context)) {
        case .found(let live):
            return ResolvedTarget(resolvedBy: .ref, ref: ref, node: live.node, pid: live.pid, point: nil)
        case .blocked(let bundleId):
            throw appBlocked(bundleId ?? "unknown")
        case .missing:
            return nil
        }
    }

    /// Validate a raw point: it must be on a display and not over an app that policy forbids.
    private func checkPoint(_ point: ScreenPoint, _ context: ActionContext) async throws -> AXLiveNode? {
        guard await backend.displayLayout().contains(point) else {
            throw ActionError(code: .targetOffscreen, message: "The point is outside every display")
        }
        switch await backend.node(at: point, allowing: filter(context)) {
        case .found(let live): return live
        case .blocked(let bundleId): throw appBlocked(bundleId ?? "unknown")
        case .missing: return nil
        }
    }

    /// Where to click an element: the centre of its visible part. Scrolls it
    /// into view when possible, and refuses if another app covers the spot.
    private func clickPoint(for node: AXNode, ref: AxRef, pid: Int?) async throws -> ScreenPoint {
        let layout = await backend.displayLayout()
        var point = layout.clickPoint(for: node.frame)
        if point == nil, node.actions.contains(AXActionName.scrollToVisible),
           await backend.performAction(AXActionName.scrollToVisible, ref: ref),
           let refreshed = await backend.liveNode(ref: ref, allowing: { _ in true }).live {
            // The element's app was already checked when the ref was resolved.
            point = layout.clickPoint(for: refreshed.node.frame)
        }
        guard let point else {
            throw ActionError(code: .targetOffscreen, message: "The target element is not on screen")
        }
        if let pid, let owner = await backend.ownerPid(at: point), owner != pid {
            throw ActionError(code: .targetOffscreen, message: "The target element is covered by another app")
        }
        return point
    }

    /// The point to use for pointer actions on a resolved target.
    private func anchorPoint(for target: ResolvedTarget) async throws -> ScreenPoint {
        if let point = target.point { return point }
        guard let node = target.node, let ref = target.ref else {
            throw ActionError(code: .targetNotFound, message: "The target could not be resolved")
        }
        return try await clickPoint(for: node, ref: ref, pid: target.pid)
    }

    // MARK: - Guards

    private var secureFieldError: ActionError {
        ActionError(code: .secureField, message: "Refusing to type into a secure field")
    }

    private func appBlocked(_ app: String) -> ActionError {
        ActionError(code: .appBlocked, message: "App \(app) is not permitted by policy")
    }

    private func isAllowed(_ bundleId: BundleId?, _ context: ActionContext) -> Bool {
        AccessibilityService.isAllowed(bundleId, policy: context.policy)
    }

    private func filter(_ context: ActionContext) -> AppFilter {
        let policy = context.policy
        return { AccessibilityService.isAllowed($0, policy: policy) }
    }

    /// Input goes to the frontmost app; refuse when it is not permitted.
    private func requireFrontmostAllowed(_ context: ActionContext) async throws {
        guard let front = await backend.frontmostApp() else {
            if context.policy.appAllowlist.isEmpty { return }
            throw ActionError(code: .appBlocked, message: "Frontmost app unknown while an app allowlist is in force")
        }
        guard isAllowed(front.bundleId, context) else { throw appBlocked(front.bundleId) }
    }

    /// Keys are about to be typed: the focused element must not be a secure
    /// field and must belong to a permitted app.
    private func requireFocusAcceptsText(_ context: ActionContext) async throws {
        try await requireFrontmostAllowed(context)
        switch await backend.focusedNode(allowing: filter(context)) {
        case .found(let focused):
            if focused.node.isSecureField { throw secureFieldError }
        case .blocked(let bundleId):
            throw appBlocked(bundleId ?? "unknown")
        case .missing:
            break
        }
    }

    private func ensureRunnable() throws {
        try Task.checkCancellation()
        if haltFlag.isHalted {
            throw ActionError(code: .userTakeover, message: "The user has taken over")
        }
    }
}
