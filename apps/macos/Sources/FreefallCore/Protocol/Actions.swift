import Foundation

// Mirror of `packages/protocol/src/actions.ts`.

/// Action limits (must match the TypeScript constants).
public enum ActionLimits {
    /// Upper bound on characters typed by one `type` action (`MAX_TYPE_TEXT_CHARS`).
    public static let maxTypeTextChars = 10_000
    /// Upper bound on a `wait` action (`MAX_WAIT_MS`).
    public static let maxWaitMs = 30_000
    /// Default confirmation countdown in seconds (`DEFAULT_CONFIRMATION_SECONDS`).
    public static let defaultConfirmationSeconds = 3
}

/// Where an action lands: an AX element (preferred), a point, or an element with a fallback point.
public enum Target: Codable, Sendable, Hashable {
    case ref(AxRef)
    case point(ScreenPoint)
    case refWithFallback(ref: AxRef, fallbackPoint: ScreenPoint)

    private enum CodingKeys: String, CodingKey { case ref, point, fallbackPoint }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let ref = try c.decodeIfPresent(AxRef.self, forKey: .ref)
        let point = try c.decodeIfPresent(ScreenPoint.self, forKey: .point)
        let fallback = try c.decodeIfPresent(ScreenPoint.self, forKey: .fallbackPoint)
        switch (ref, point, fallback) {
        case let (ref?, nil, fallback?): self = .refWithFallback(ref: ref, fallbackPoint: fallback)
        case let (ref?, nil, nil): self = .ref(ref)
        case let (nil, point?, nil): self = .point(point)
        default:
            throw DecodingError.dataCorrupted(.init(
                codingPath: decoder.codingPath,
                debugDescription: "Target must be exactly one of {ref}, {point}, {ref, fallbackPoint}"
            ))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .ref(let ref):
            try c.encode(ref, forKey: .ref)
        case .point(let point):
            try c.encode(point, forKey: .point)
        case let .refWithFallback(ref, fallbackPoint):
            try c.encode(ref, forKey: .ref)
            try c.encode(fallbackPoint, forKey: .fallbackPoint)
        }
    }

    /// The AX ref, if the target names one.
    public var ref: AxRef? {
        switch self {
        case .ref(let ref), .refWithFallback(let ref, _): return ref
        case .point: return nil
        }
    }
}

/// Key names: modifiers, named keys or one printable character (e.g. `["cmd", "s"]`).
public typealias KeyName = String

/// Key-name vocabulary and validation (mirrors `KeyName` in TypeScript).
public enum KeyNames {
    /// Modifier key names (`MODIFIER_KEYS`).
    public static let modifiers: [KeyName] = ["cmd", "ctrl", "alt", "shift", "fn"]
    /// Named non-character keys (`NAMED_KEYS`).
    public static let named: [KeyName] = [
        "return", "enter", "tab", "space", "escape", "delete", "forwarddelete",
        "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "capslock",
    ] + (1...20).map { "f\($0)" }

    private static let namedSet = Set(modifiers + named)

    /// True if `key` is a modifier, a named key or exactly one printable character.
    public static func isValid(_ key: String) -> Bool {
        if namedSet.contains(key) { return true }
        return key.count == 1 && !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// True if `key` is one of the modifier names.
    public static func isModifier(_ key: String) -> Bool { modifiers.contains(key) }

    /// True if pressing `key` (without command-style modifiers) produces text.
    public static func producesText(_ key: String) -> Bool {
        if key == "space" { return true }
        return !namedSet.contains(key) && isValid(key)
    }
}

/// Mouse button.
public enum MouseButton: String, Codable, Sendable, CaseIterable {
    case left, right, middle
}

/// Click an element or point.
public struct ClickAction: Codable, Sendable, Hashable {
    public var target: Target
    public var button: MouseButton
    /// 1-3.
    public var clickCount: Int
    /// Modifiers held during the click, e.g. `["cmd"]`.
    public var modifiers: [KeyName]?

    public init(target: Target, button: MouseButton = .left, clickCount: Int = 1, modifiers: [KeyName]? = nil) {
        self.target = target
        self.button = button
        self.clickCount = clickCount
        self.modifiers = modifiers
    }

    private enum CodingKeys: String, CodingKey { case target, button, clickCount, modifiers }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        target = try c.decode(Target.self, forKey: .target)
        button = try c.decodeIfPresent(MouseButton.self, forKey: .button) ?? .left
        clickCount = try c.decodeIfPresent(Int.self, forKey: .clickCount) ?? 1
        modifiers = try c.decodeIfPresent([KeyName].self, forKey: .modifiers)
    }
}

/// Type text, optionally focusing a target and clearing it first.
public struct TypeTextAction: Codable, Sendable, Hashable {
    public var target: Target?
    public var text: String
    public var clearFirst: Bool

    public init(target: Target? = nil, text: String, clearFirst: Bool = false) {
        self.target = target
        self.text = text
        self.clearFirst = clearFirst
    }

    private enum CodingKeys: String, CodingKey { case target, text, clearFirst }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        target = try c.decodeIfPresent(Target.self, forKey: .target)
        text = try c.decode(String.self, forKey: .text)
        clearFirst = try c.decodeIfPresent(Bool.self, forKey: .clearFirst) ?? false
    }
}

/// Press one key chord: keys go down in order and up in reverse order.
public struct KeyAction: Codable, Sendable, Hashable {
    public var keys: [KeyName]
    /// Press the chord this many times (1-50).
    public var `repeat`: Int?

    public init(keys: [KeyName], repeat: Int? = nil) {
        self.keys = keys
        self.repeat = `repeat`
    }
}

/// Scroll by points; positive `dy` moves content towards its end.
public struct ScrollAction: Codable, Sendable, Hashable {
    public var target: Target?
    public var dx: Double
    public var dy: Double

    public init(target: Target? = nil, dx: Double = 0, dy: Double = 0) {
        self.target = target
        self.dx = dx
        self.dy = dy
    }

    private enum CodingKeys: String, CodingKey { case target, dx, dy }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        target = try c.decodeIfPresent(Target.self, forKey: .target)
        dx = try c.decodeIfPresent(Double.self, forKey: .dx) ?? 0
        dy = try c.decodeIfPresent(Double.self, forKey: .dy) ?? 0
    }
}

/// Press at `from`, move to `to`, release.
public struct DragAction: Codable, Sendable, Hashable {
    public var from: Target
    public var to: Target
    public var durationMs: Int?

    public init(from: Target, to: Target, durationMs: Int? = nil) {
        self.from = from
        self.to = to
        self.durationMs = durationMs
    }
}

/// Select a menu-bar item by title path, e.g. `["File", "Export…"]`.
public struct MenuAction: Codable, Sendable, Hashable {
    public var path: [String]
    /// App whose menu bar to use; defaults to the frontmost app.
    public var bundleId: BundleId?

    public init(path: [String], bundleId: BundleId? = nil) {
        self.path = path
        self.bundleId = bundleId
    }
}

/// Launch or activate an application by bundle id (preferred) or display name.
public struct LaunchAction: Codable, Sendable, Hashable {
    public var bundleId: BundleId?
    public var appName: String?

    public init(bundleId: BundleId? = nil, appName: String? = nil) {
        self.bundleId = bundleId
        self.appName = appName
    }
}

/// Script language for `ScriptAction`.
public enum ScriptLanguage: String, Codable, Sendable, CaseIterable {
    case applescript, jxa, shortcut, url
}

/// Script-level action (FR-10), subject to policy `allowScripts`.
public struct ScriptAction: Codable, Sendable, Hashable {
    public var language: ScriptLanguage
    public var source: String
    /// Optional text input passed to a Shortcut.
    public var input: String?

    public init(language: ScriptLanguage, source: String, input: String? = nil) {
        self.language = language
        self.source = source
        self.input = input
    }
}

/// Sleep for a fixed time.
public struct WaitAction: Codable, Sendable, Hashable {
    public var ms: Int

    public init(ms: Int) { self.ms = ms }
}

/// Wait until the screen has settled (FR-08).
public struct SettleAction: Codable, Sendable, Hashable {
    public var timeoutMs: Int?

    public init(timeoutMs: Int? = nil) { self.timeoutMs = timeoutMs }
}

/// Navigate a tab (or a new tab) via the browser extension.
public struct BrowserNavigateAction: Codable, Sendable, Hashable {
    public var url: String
    public var tabId: Int?
    public var newTab: Bool?

    public init(url: String, tabId: Int? = nil, newTab: Bool? = nil) {
        self.url = url
        self.tabId = tabId
        self.newTab = newTab
    }
}

/// Click a DOM element via the browser extension.
public struct BrowserClickAction: Codable, Sendable, Hashable {
    public var ref: DomRef
    public var tabId: Int?

    public init(ref: DomRef, tabId: Int? = nil) {
        self.ref = ref
        self.tabId = tabId
    }
}

/// Fill a DOM input via the browser extension.
public struct BrowserFillAction: Codable, Sendable, Hashable {
    public var ref: DomRef
    public var value: String
    public var tabId: Int?
    /// Press Enter / submit the form after filling (treated as `submit` risk).
    public var submit: Bool?

    public init(ref: DomRef, value: String, tabId: Int? = nil, submit: Bool? = nil) {
        self.ref = ref
        self.value = value
        self.tabId = tabId
        self.submit = submit
    }
}

/// Every action the client can execute (discriminator: `type`).
public enum Action: Codable, Sendable, Hashable {
    case click(ClickAction)
    case type(TypeTextAction)
    case key(KeyAction)
    case scroll(ScrollAction)
    case drag(DragAction)
    case menu(MenuAction)
    case launch(LaunchAction)
    case script(ScriptAction)
    case wait(WaitAction)
    case settle(SettleAction)
    case browserNavigate(BrowserNavigateAction)
    case browserClick(BrowserClickAction)
    case browserFill(BrowserFillAction)

    /// All `type` discriminator values (`ACTION_TYPES`).
    public static let allTypeNames = [
        "click", "type", "key", "scroll", "drag", "menu", "launch", "script", "wait", "settle",
        "browser.navigate", "browser.click", "browser.fill",
    ]

    private enum TypeKey: String, CodingKey { case type }

    /// The wire `type` discriminator.
    public var typeName: String {
        switch self {
        case .click: return "click"
        case .type: return "type"
        case .key: return "key"
        case .scroll: return "scroll"
        case .drag: return "drag"
        case .menu: return "menu"
        case .launch: return "launch"
        case .script: return "script"
        case .wait: return "wait"
        case .settle: return "settle"
        case .browserNavigate: return "browser.navigate"
        case .browserClick: return "browser.click"
        case .browserFill: return "browser.fill"
        }
    }

    /// True for `browser.*` actions, which run through the browser extension.
    public var isBrowserAction: Bool {
        switch self {
        case .browserNavigate, .browserClick, .browserFill: return true
        default: return false
        }
    }

    /// True for actions that inject no input at all (`wait`, `settle`).
    public var isPassive: Bool {
        switch self {
        case .wait, .settle: return true
        default: return false
        }
    }

    /// AX targets the action addresses, in field order.
    public var targets: [Target] {
        switch self {
        case .click(let a): return [a.target]
        case .type(let a): return a.target.map { [$0] } ?? []
        case .scroll(let a): return a.target.map { [$0] } ?? []
        case .drag(let a): return [a.from, a.to]
        default: return []
        }
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: TypeKey.self)
        let type = try c.decode(String.self, forKey: .type)
        switch type {
        case "click": self = .click(try ClickAction(from: decoder))
        case "type": self = .type(try TypeTextAction(from: decoder))
        case "key": self = .key(try KeyAction(from: decoder))
        case "scroll": self = .scroll(try ScrollAction(from: decoder))
        case "drag": self = .drag(try DragAction(from: decoder))
        case "menu": self = .menu(try MenuAction(from: decoder))
        case "launch": self = .launch(try LaunchAction(from: decoder))
        case "script": self = .script(try ScriptAction(from: decoder))
        case "wait": self = .wait(try WaitAction(from: decoder))
        case "settle": self = .settle(try SettleAction(from: decoder))
        case "browser.navigate": self = .browserNavigate(try BrowserNavigateAction(from: decoder))
        case "browser.click": self = .browserClick(try BrowserClickAction(from: decoder))
        case "browser.fill": self = .browserFill(try BrowserFillAction(from: decoder))
        default:
            throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown action type \(type)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        switch self {
        case .click(let a): try a.encode(to: encoder)
        case .type(let a): try a.encode(to: encoder)
        case .key(let a): try a.encode(to: encoder)
        case .scroll(let a): try a.encode(to: encoder)
        case .drag(let a): try a.encode(to: encoder)
        case .menu(let a): try a.encode(to: encoder)
        case .launch(let a): try a.encode(to: encoder)
        case .script(let a): try a.encode(to: encoder)
        case .wait(let a): try a.encode(to: encoder)
        case .settle(let a): try a.encode(to: encoder)
        case .browserNavigate(let a): try a.encode(to: encoder)
        case .browserClick(let a): try a.encode(to: encoder)
        case .browserFill(let a): try a.encode(to: encoder)
        }
        var c = encoder.container(keyedBy: TypeKey.self)
        try c.encode(typeName, forKey: .type)
    }
}

/// Reversibility class of an action.
public enum ActionClass: String, Codable, Sendable, CaseIterable {
    case read, reversible, irreversible
}

/// What kind of consequence an action has.
public enum RiskCategory: String, Codable, Sendable, CaseIterable {
    case none, send, submit, delete, purchase, publish
    case settingsChange = "settings_change"
    case credential, payment

    /// Risks that always trigger the confirmation pause (`CONFIRMATION_RISKS`, FR-14).
    public static let confirmationRisks: Set<RiskCategory> = [.send, .submit, .delete, .purchase, .publish, .settingsChange]
    /// Risks that are never executed and are handed to the user (`HARD_BLOCKED_RISKS`).
    public static let hardBlockedRisks: Set<RiskCategory> = [.credential, .payment]

    /// True if this risk requires a confirmation pause.
    public var requiresConfirmation: Bool { Self.confirmationRisks.contains(self) }
    /// True if this risk is hard-blocked.
    public var isHardBlocked: Bool { Self.hardBlockedRisks.contains(self) }
}

/// How a confirmation resolves: `countdown` proceeds unless the user objects; `explicit` needs a yes.
public enum ConfirmationMode: String, Codable, Sendable, CaseIterable {
    case countdown, explicit
}

/// Terminal status of an action.
public enum ActionStatus: String, Codable, Sendable, CaseIterable {
    case ok, failed, blocked, cancelled, timeout
}

/// Machine-readable failure reasons for `ActionError`.
public enum ActionErrorCode: String, Codable, Sendable, CaseIterable {
    case targetNotFound = "target_not_found"
    case targetDisabled = "target_disabled"
    case targetOffscreen = "target_offscreen"
    case secureField = "secure_field"
    case appBlocked = "app_blocked"
    case appNotFound = "app_not_found"
    case menuNotFound = "menu_not_found"
    case permissionDenied = "permission_denied"
    case policyDenied = "policy_denied"
    case userTakeover = "user_takeover"
    case userDenied = "user_denied"
    case settleTimeout = "settle_timeout"
    case scriptError = "script_error"
    case extensionUnavailable = "extension_unavailable"
    case unsupported
    case invalidAction = "invalid_action"
    case `internal`
}

/// Error detail for non-`ok` action results. Must not contain screen content (max 500 chars).
public struct ActionError: Codable, Sendable, Hashable, Error {
    public var code: ActionErrorCode
    public var message: String

    public init(code: ActionErrorCode, message: String) {
        self.code = code
        self.message = String(message.prefix(500))
    }
}

/// How an action's target was resolved.
public enum ResolvedBy: String, Codable, Sendable, CaseIterable {
    case ref, fallbackPoint, point, dom, none
}

/// Shared shape of an action result (the `action.result` payload).
public struct ActionResultBody: Codable, Sendable, Hashable {
    public var actionId: String
    public var status: ActionStatus
    public var error: ActionError?
    /// Receipt (or approval) of the request to input dispatched.
    public var latencyMs: DurationMs
    /// When the screen settled after the action, if settle detection ran.
    public var settledAt: Timestamp?
    public var resolvedBy: ResolvedBy?

    public init(
        actionId: String,
        status: ActionStatus,
        error: ActionError? = nil,
        latencyMs: DurationMs,
        settledAt: Timestamp? = nil,
        resolvedBy: ResolvedBy? = nil
    ) {
        self.actionId = actionId
        self.status = status
        self.error = error
        self.latencyMs = latencyMs
        self.settledAt = settledAt
        self.resolvedBy = resolvedBy
    }
}
