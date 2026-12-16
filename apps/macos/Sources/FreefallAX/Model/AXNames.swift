import Foundation

/// Accessibility attribute names (the string values of the `kAX…Attribute` constants).
public enum AXAttributeName {
    public static let role = "AXRole"
    public static let subrole = "AXSubrole"
    public static let title = "AXTitle"
    public static let description = "AXDescription"
    public static let value = "AXValue"
    public static let help = "AXHelp"
    public static let placeholder = "AXPlaceholderValue"
    public static let identifier = "AXIdentifier"
    public static let position = "AXPosition"
    public static let size = "AXSize"
    public static let enabled = "AXEnabled"
    public static let focused = "AXFocused"
    public static let selected = "AXSelected"
    public static let expanded = "AXExpanded"
    public static let children = "AXChildren"
    public static let visibleRows = "AXVisibleRows"
    public static let parent = "AXParent"
    public static let titleUIElement = "AXTitleUIElement"
    public static let focusedWindow = "AXFocusedWindow"
    public static let mainWindow = "AXMainWindow"
    public static let windows = "AXWindows"
    public static let focusedUIElement = "AXFocusedUIElement"
    public static let focusedApplication = "AXFocusedApplication"
    public static let menuBar = "AXMenuBar"
    public static let selectedText = "AXSelectedText"
    public static let frontmost = "AXFrontmost"
    /// Electron/Chromium: setting this on the application element forces the
    /// renderer accessibility tree to be exposed.
    public static let manualAccessibility = "AXManualAccessibility"
}

/// Accessibility role and subrole names.
public enum AXRoleName {
    public static let application = "AXApplication"
    public static let window = "AXWindow"
    public static let menuBar = "AXMenuBar"
    public static let menuBarItem = "AXMenuBarItem"
    public static let menu = "AXMenu"
    public static let menuItem = "AXMenuItem"
    public static let textField = "AXTextField"
    public static let textArea = "AXTextArea"
    public static let comboBox = "AXComboBox"
    public static let webArea = "AXWebArea"
    public static let table = "AXTable"
    public static let outline = "AXOutline"
    public static let secureTextFieldSubrole = "AXSecureTextField"
    public static let searchFieldSubrole = "AXSearchField"

    /// Container/structural roles whose `AXValue` is absent or not text; the
    /// reader skips the value request for them to save one IPC round trip.
    static let valuelessRoles: Set<String> = [
        "AXApplication", "AXWindow", "AXGroup", "AXButton", "AXImage", "AXToolbar", "AXScrollArea",
        "AXSplitGroup", "AXSplitter", "AXList", "AXTable", "AXRow", "AXColumn", "AXOutline", "AXMenuBar",
        "AXMenu", "AXMenuBarItem", "AXMenuItem", "AXUnknown", "AXLayoutArea", "AXTabGroup", "AXSheet",
        "AXDrawer", "AXBrowser", "AXWebArea", "AXLink", "AXHeading", "AXRadioGroup", "AXGrowArea",
        "AXRuler", "AXMatte", "AXPopover",
    ]

    /// Structural roles that expose no useful actions; the reader skips
    /// `AXUIElementCopyActionNames` for them.
    static let actionlessRoles: Set<String> = [
        "AXApplication", "AXWindow", "AXGroup", "AXStaticText", "AXImage", "AXToolbar", "AXScrollArea",
        "AXSplitGroup", "AXList", "AXTable", "AXRow", "AXColumn", "AXOutline", "AXMenuBar", "AXUnknown",
        "AXLayoutArea", "AXTabGroup", "AXSheet", "AXWebArea", "AXHeading", "AXRadioGroup", "AXCell",
        "AXScrollBar", "AXValueIndicator", "AXGrowArea", "AXRuler", "AXMatte", "AXSplitter",
    ]

    /// Whether `AXValue` is worth requesting for an element with this role.
    public static func mayCarryValue(role: String) -> Bool { !valuelessRoles.contains(role) }

    /// Whether action names are worth requesting for an element with this role.
    public static func mayHaveActions(role: String) -> Bool { !actionlessRoles.contains(role) }

    /// True when the role/subrole pair denotes a secure (password) field, whose
    /// value must never be read.
    public static func isSecure(role: String, subrole: String?) -> Bool {
        subrole == secureTextFieldSubrole || role == secureTextFieldSubrole
    }

    /// Roles that accept text entry.
    public static func isTextEntry(role: String) -> Bool {
        role == textField || role == textArea || role == comboBox
    }
}

/// Accessibility action names.
public enum AXActionName {
    public static let press = "AXPress"
    public static let confirm = "AXConfirm"
    public static let showMenu = "AXShowMenu"
    public static let cancel = "AXCancel"
    public static let pick = "AXPick"
    public static let raise = "AXRaise"
    public static let scrollToVisible = "AXScrollToVisible"
}

/// Accessibility notification names observed through `AXObserver`.
public enum AXNotificationName {
    public static let focusedUIElementChanged = "AXFocusedUIElementChanged"
    public static let focusedWindowChanged = "AXFocusedWindowChanged"
    public static let mainWindowChanged = "AXMainWindowChanged"
    public static let valueChanged = "AXValueChanged"
    public static let windowCreated = "AXWindowCreated"
    public static let layoutChanged = "AXLayoutChanged"
    public static let titleChanged = "AXTitleChanged"
    public static let uiElementDestroyed = "AXUIElementDestroyed"
    public static let selectedChildrenChanged = "AXSelectedChildrenChanged"
    public static let selectedTextChanged = "AXSelectedTextChanged"
    public static let rowCountChanged = "AXRowCountChanged"
    public static let menuOpened = "AXMenuOpened"
    public static let menuClosed = "AXMenuClosed"
    public static let sheetCreated = "AXSheetCreated"
    public static let windowMoved = "AXWindowMoved"
    public static let windowResized = "AXWindowResized"

    /// Notifications registered on the application element of the observed app.
    public static let observed: [String] = [
        focusedUIElementChanged, focusedWindowChanged, mainWindowChanged, valueChanged, windowCreated,
        layoutChanged, titleChanged, uiElementDestroyed, selectedChildrenChanged, rowCountChanged,
        menuOpened, menuClosed, sheetCreated, windowMoved, windowResized,
    ]
}

/// What changed, as reported by the platform (AXObserver / NSWorkspace).
public enum AXChangeKind: String, Sendable, Hashable, CaseIterable {
    /// Another application became frontmost.
    case appActivated
    case focusedWindowChanged
    case focusChanged
    case valueChanged
    case windowCreated
    case layoutChanged
    case titleChanged
    case elementDestroyed
    case selectionChanged
    case menuOpened
    case menuClosed
    case geometryChanged
    case other

    /// Map an AX notification name to a change kind.
    public init(notification: String) {
        switch notification {
        case AXNotificationName.focusedUIElementChanged: self = .focusChanged
        case AXNotificationName.focusedWindowChanged, AXNotificationName.mainWindowChanged: self = .focusedWindowChanged
        case AXNotificationName.valueChanged, AXNotificationName.selectedTextChanged: self = .valueChanged
        case AXNotificationName.windowCreated, AXNotificationName.sheetCreated: self = .windowCreated
        case AXNotificationName.layoutChanged, AXNotificationName.rowCountChanged: self = .layoutChanged
        case AXNotificationName.titleChanged: self = .titleChanged
        case AXNotificationName.uiElementDestroyed: self = .elementDestroyed
        case AXNotificationName.selectedChildrenChanged: self = .selectionChanged
        case AXNotificationName.menuOpened: self = .menuOpened
        case AXNotificationName.menuClosed: self = .menuClosed
        case AXNotificationName.windowMoved, AXNotificationName.windowResized: self = .geometryChanged
        default: self = .other
        }
    }

    /// Changes that replace the observed window or app, so observers publish a
    /// full snapshot rather than a diff.
    public var invalidatesTree: Bool { self == .appActivated }
}

/// One change notification from the platform.
public struct AXChangeEvent: Sendable, Hashable {
    public var kind: AXChangeKind
    /// Process the change belongs to.
    public var pid: Int

    public init(kind: AXChangeKind, pid: Int) {
        self.kind = kind
        self.pid = pid
    }
}
