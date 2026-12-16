#if os(macOS)
import AppKit
import ApplicationServices
import Foundation
import FreefallCore

/// Cancellation state of one injection run, shared between the calling task
/// and the input queue.
private final class InjectionToken: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false

    var isCancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return cancelled
    }

    func cancel() {
        lock.lock()
        cancelled = true
        lock.unlock()
    }
}

// MARK: - ActionBackend: state and element access

extension MacAXEngine: ActionBackend {
    public func hasAccessibilityPermission() async -> Bool {
        AXIsProcessTrusted()
    }

    public func runningApplication(bundleId: BundleId) async -> AppContext? {
        let wanted = bundleId.lowercased()
        return NSWorkspace.shared.runningApplications
            .first { !$0.isTerminated && $0.bundleIdentifier?.lowercased() == wanted }
            .map(Self.context(for:))
    }

    public func displayLayout() async -> DisplayLayout {
        // CGDisplayBounds is already in the global top-left space used by AX and CGEvent.
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return DisplayLayout(displays: []) }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return DisplayLayout(displays: []) }
        let main = CGMainDisplayID()
        let active = Array(ids.prefix(Int(count)))
        // Primary display first: its height is the flip constant for AppKit conversions.
        let ordered = active.filter { $0 == main } + active.filter { $0 != main }
        return DisplayLayout(displays: ordered.map { id in
            let bounds = CGDisplayBounds(id)
            return ScreenRect(x: Double(bounds.origin.x), y: Double(bounds.origin.y), w: Double(bounds.width), h: Double(bounds.height))
        })
    }

    public func keyboardLayout() async -> KeyboardLayoutMap {
        let now = clock.uptimeMs()
        if let cached = cachedKeyboardLayout(now: now) { return cached }
        // Text Input Source APIs must be called on the main thread.
        let map = await onMain { MacKeyboardLayout.currentMap() }
        storeKeyboardLayout(map, now: now)
        return map
    }

    public func cursorLocation() async -> ScreenPoint {
        // A CGEvent created without a type reports the pointer in global top-left points.
        let location = CGEvent(source: nil)?.location ?? .zero
        return ScreenPoint(x: Double(location.x), y: Double(location.y))
    }

    public func node(at point: ScreenPoint, allowing: @escaping AppFilter) async -> AXLookup {
        await onAXQueue {
            guard let element = self.element(at: point) else { return .missing }
            let key = AXElementKey(element)
            // The owner is checked inside `lookup` before a ref is exposed or anything is read.
            guard let pid = key.pid else { return .missing }
            let bundleId = self.bundleId(ofPid: pid)
            guard allowing(bundleId) else { return .blocked(bundleId: bundleId) }
            return self.lookup(key, ref: self.refs.ref(for: key), allowing: allowing)
        }
    }

    public func ownerPid(at point: ScreenPoint) async -> Int? {
        await onAXQueue { self.element(at: point).flatMap { AXElementKey($0).pid }.map { Int($0) } }
    }

    public func performAction(_ name: String, ref: AxRef) async -> Bool {
        guard !haltFlag.isHalted else { return false }
        return await onAXQueue {
            guard let key = self.refs.element(for: ref) else { return false }
            let error = AXUIElementPerformAction(key.element, name as CFString)
            // An action that opens a modal sheet or menu does not return until the
            // messaging timeout: the action was delivered, so it counts as performed.
            return error == .success || error == .cannotComplete
        }
    }

    public func focus(ref: AxRef) async -> Bool {
        guard !haltFlag.isHalted else { return false }
        let frontPid = currentFrontmostApp()?.pid
        return await onAXQueue {
            guard let key = self.refs.element(for: ref), let pid = key.pid else { return false }
            // Keys go to the frontmost app; focusing an element elsewhere would not route them.
            guard frontPid == Int(pid) else { return false }
            return self.setFocused(key.element)
        }
    }

    public func setText(ref: AxRef, text: String, replaceAll: Bool) async -> Bool {
        guard options.preferAXValueTyping, !haltFlag.isHalted else { return false }
        let frontPid = currentFrontmostApp()?.pid
        return await onAXQueue {
            guard let key = self.refs.element(for: ref), let pid = key.pid, frontPid == Int(pid) else { return false }
            let element = key.element
            let (error, values) = AXRead.copyMultiple(element, [AXAttributeName.role, AXAttributeName.subrole])
            guard error == .success, values.count == 2, let role = AXRead.string(values[0]) else { return false }
            // Never write into (or read back from) a secure field through this path.
            guard !AXRoleName.isSecure(role: role, subrole: AXRead.string(values[1])) else { return false }
            guard AXRoleName.isTextEntry(role: role), !self.isInsideWebContent(element) else { return false }

            if replaceAll {
                guard AXRead.isSettable(element, AXAttributeName.value) else { return false }
                _ = self.setFocused(element)
                guard AXUIElementSetAttributeValue(element, AXAttributeName.value as CFString, text as CFString) == .success else {
                    return false
                }
                // Verify: some controls accept the call but keep their own model.
                let readBack = AXRead.string(AXRead.copy(element, AXAttributeName.value).value)
                return readBack == text
            }
            // Insert at the selection, which requires the element to hold focus.
            guard AXRead.isSettable(element, AXAttributeName.selectedText), self.setFocused(element) else { return false }
            return AXUIElementSetAttributeValue(element, AXAttributeName.selectedText as CFString, text as CFString) == .success
        }
    }

    // MARK: Element helpers (axQueue)

    /// The topmost element at `point`, skipping Freefall's own windows
    /// (overlays and the activity border sit above everything).
    private func element(at point: ScreenPoint) -> AXUIElement? {
        var found: AXUIElement?
        let error = AXUIElementCopyElementAtPosition(systemWide, Float(point.x), Float(point.y), &found)
        if error == .success, let found, AXElementKey(found).pid != ownPid { return found }
        // Either nothing was found or our own overlay is on top: ask the frontmost app directly.
        guard let app = currentFrontmostApp() else { return nil }
        var inApp: AXUIElement?
        let appElement = applicationElement(pid: pid_t(app.pid))
        guard AXUIElementCopyElementAtPosition(appElement, Float(point.x), Float(point.y), &inApp) == .success else { return nil }
        return inApp
    }

    private func setFocused(_ element: AXUIElement) -> Bool {
        guard AXUIElementSetAttributeValue(element, AXAttributeName.focused as CFString, kCFBooleanTrue) == .success else {
            return false
        }
        return AXRead.bool(AXRead.copy(element, AXAttributeName.focused).value) == true
    }

    /// Whether the element lives in web content (browser or Electron), where
    /// writing `AXValue` does not run the page's input handlers.
    private func isInsideWebContent(_ element: AXUIElement) -> Bool {
        var current = element
        for _ in 0..<48 {
            guard let parent = AXRead.element(AXRead.copy(current, AXAttributeName.parent).value) else { return false }
            guard let role = AXRead.string(AXRead.copy(parent, AXAttributeName.role).value) else { return false }
            if role == AXRoleName.webArea { return true }
            if role == AXRoleName.window || role == AXRoleName.application { return false }
            current = parent
        }
        return false
    }
}

// MARK: - ActionBackend: synthetic input

extension MacAXEngine {
    public func click(at point: ScreenPoint, button: MouseButton, clickCount: Int, modifiers: KeyModifiers) async throws {
        try await inject { token in
            let location = CGPoint(x: point.x, y: point.y)
            let flags = CGEventFlags(rawValue: modifiers.rawValue)
            let (down, up, cgButton) = Self.mouseTypes(for: button)
            try self.postMouse(.mouseMoved, at: location, button: .left, clickState: 0, flags: flags, token: token)
            for click in 1...max(1, min(clickCount, 3)) {
                try self.postMouse(down, at: location, button: cgButton, clickState: Int64(click), flags: flags, token: token)
                // The release is always posted so a halt can never leave a button held down.
                try self.postMouse(up, at: location, button: cgButton, clickState: Int64(click), flags: flags, token: token, force: true)
                if click < clickCount { usleep(12_000) }
            }
        }
    }

    public func drag(from: ScreenPoint, path: [ScreenPoint], stepDelayMs: Int) async throws {
        try await inject { token in
            let start = CGPoint(x: from.x, y: from.y)
            var last = start
            try self.postMouse(.mouseMoved, at: start, button: .left, clickState: 0, flags: [], token: token)
            try self.postMouse(.leftMouseDown, at: start, button: .left, clickState: 1, flags: [], token: token)
            var failure: Error?
            do {
                usleep(30_000) // let the app register the press before movement starts
                for point in path {
                    last = CGPoint(x: point.x, y: point.y)
                    try self.postMouse(.leftMouseDragged, at: last, button: .left, clickState: 1, flags: [], token: token)
                    if stepDelayMs > 0 { usleep(UInt32(min(stepDelayMs, 100)) * 1000) }
                }
                usleep(20_000) // drop targets need a moment at the final position
            } catch {
                failure = error
            }
            // Always release, even when halted or cancelled mid-drag.
            try? self.postMouse(.leftMouseUp, at: last, button: .left, clickState: 1, flags: [], token: token, force: true)
            if let failure { throw failure }
        }
    }

    public func scroll(at point: ScreenPoint, steps: [ScrollStep]) async throws {
        try await inject { token in
            let location = CGPoint(x: point.x, y: point.y)
            // Scroll events are routed to the window under the pointer.
            try self.postMouse(.mouseMoved, at: location, button: .left, clickState: 0, flags: [], token: token)
            for step in steps {
                guard let event = CGEvent(
                    scrollWheelEvent2Source: self.eventSource,
                    units: .pixel,
                    wheelCount: 2,
                    wheel1: step.wheelVertical,
                    wheel2: step.wheelHorizontal,
                    wheel3: 0
                ) else { throw Self.injectionFailed }
                event.location = location
                event.flags = []
                try self.post(event, token: token)
                usleep(8000)
            }
        }
    }

    public func press(_ stroke: KeyStroke) async throws {
        try await inject { token in
            let flags = CGEventFlags(rawValue: stroke.modifiers.rawValue)
            if stroke.modifiersOnly {
                // Press the modifier keys themselves, then release in reverse order.
                let codes = stroke.modifiers.keyCodes
                var pressed: [UInt16] = []
                var failure: Error?
                do {
                    for code in codes {
                        try self.postKey(code, down: true, flags: flags, unicode: nil, token: token)
                        pressed.append(code)
                    }
                } catch {
                    failure = error
                }
                for code in pressed.reversed() {
                    try? self.postKey(code, down: false, flags: [], unicode: nil, token: token, force: true)
                }
                if let failure { throw failure }
                return
            }
            try self.postKey(stroke.keyCode, down: true, flags: flags, unicode: stroke.unicode, token: token)
            try self.postKey(stroke.keyCode, down: false, flags: flags, unicode: stroke.unicode, token: token, force: true)
            usleep(self.options.keyEventIntervalMicros)
        }
    }

    public func type(_ steps: [TypingStep]) async throws {
        try await inject { token in
            for step in steps {
                switch step {
                case .text(let text):
                    // Key code 0 with an explicit Unicode string: the text arrives
                    // as given, whatever the keyboard layout (ğ, ş, ı, İ, ö, ü, ç …).
                    try self.postKey(0, down: true, flags: [], unicode: text, token: token)
                    try self.postKey(0, down: false, flags: [], unicode: text, token: token, force: true)
                case .key(let code):
                    try self.postKey(code, down: true, flags: [], unicode: nil, token: token)
                    try self.postKey(code, down: false, flags: [], unicode: nil, token: token, force: true)
                }
                usleep(self.options.keyEventIntervalMicros)
            }
        }
    }

    // MARK: Posting (inputQueue)

    private static var injectionFailed: ActionError {
        ActionError(code: .internal, message: "Could not create an input event")
    }

    private static var takeover: ActionError {
        ActionError(code: .userTakeover, message: "The user has taken over")
    }

    private static func mouseTypes(for button: MouseButton) -> (down: CGEventType, up: CGEventType, button: CGMouseButton) {
        switch button {
        case .left: return (.leftMouseDown, .leftMouseUp, .left)
        case .right: return (.rightMouseDown, .rightMouseUp, .right)
        case .middle: return (.otherMouseDown, .otherMouseUp, .center)
        }
    }

    /// Run `body` on the input queue, cancelling it when the calling task is cancelled.
    private func inject(_ body: @escaping (InjectionToken) throws -> Void) async throws {
        guard AXIsProcessTrusted() else {
            throw ActionError(code: .permissionDenied, message: "Accessibility permission is not granted")
        }
        let token = InjectionToken()
        let result: Result<Void, Error> = await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Result<Void, Error>, Never>) in
                inputQueue.async {
                    continuation.resume(returning: Result { try body(token) })
                }
            }
        } onCancel: {
            token.cancel()
        }
        try result.get()
    }

    /// Post one event at the HID event tap, tagged as Freefall's own.
    /// `force` is used for releases, which must go out even after a halt.
    private func post(_ event: CGEvent, token: InjectionToken, force: Bool = false) throws {
        if !force {
            if token.isCancelled { throw CancellationError() }
            if haltFlag.isHalted { throw Self.takeover }
        }
        event.setIntegerValueField(.eventSourceUserData, value: SyntheticEventMarker.userData)
        event.post(tap: .cghidEventTap)
    }

    private func postMouse(
        _ type: CGEventType,
        at location: CGPoint,
        button: CGMouseButton,
        clickState: Int64,
        flags: CGEventFlags,
        token: InjectionToken,
        force: Bool = false
    ) throws {
        guard let event = CGEvent(mouseEventSource: eventSource, mouseType: type, mouseCursorPosition: location, mouseButton: button) else {
            throw Self.injectionFailed
        }
        if clickState > 0 { event.setIntegerValueField(.mouseEventClickState, value: clickState) }
        event.flags = flags
        try post(event, token: token, force: force)
    }

    private func postKey(
        _ keyCode: UInt16,
        down: Bool,
        flags: CGEventFlags,
        unicode: String?,
        token: InjectionToken,
        force: Bool = false
    ) throws {
        guard let event = CGEvent(keyboardEventSource: eventSource, virtualKey: CGKeyCode(keyCode), keyDown: down) else {
            throw Self.injectionFailed
        }
        // Explicit flags: nothing held on the physical keyboard leaks into the event.
        event.flags = flags
        if let unicode {
            let units = Array(unicode.utf16)
            event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        }
        try post(event, token: token, force: force)
    }
}

// MARK: - ActionBackend: menus

extension MacAXEngine {
    public func selectMenu(path: [String], pid: Int) async throws {
        guard !haltFlag.isHalted else { throw ActionError(code: .userTakeover, message: "The user has taken over") }
        let result: Result<Void, ActionError> = await onAXQueue { self.selectMenuOnQueue(path: path, pid: pid_t(pid)) }
        try result.get()
    }

    private func selectMenuOnQueue(path: [String], pid: pid_t) -> Result<Void, ActionError> {
        guard AXIsProcessTrusted() else {
            return .failure(ActionError(code: .permissionDenied, message: "Accessibility permission is not granted"))
        }
        let appElement = applicationElement(pid: pid)
        guard var container = AXRead.element(AXRead.copy(appElement, AXAttributeName.menuBar).value) else {
            return .failure(ActionError(code: .menuNotFound, message: "The app has no menu bar"))
        }
        for (depth, wanted) in path.enumerated() {
            let items = menuItems(of: container)
            let titles = items.map { AXRead.string(AXRead.copy($0, AXAttributeName.title).value) ?? "" }
            guard let index = MenuPathMatcher.bestMatch(for: wanted, in: titles) else {
                return .failure(ActionError(code: .menuNotFound, message: "Menu item \(depth + 1) of the path was not found"))
            }
            let item = items[index]
            if depth < path.count - 1 {
                container = item
                continue
            }
            if AXRead.bool(AXRead.copy(item, AXAttributeName.enabled).value) == false {
                return .failure(ActionError(code: .targetDisabled, message: "The menu item is disabled"))
            }
            if haltFlag.isHalted {
                return .failure(ActionError(code: .userTakeover, message: "The user has taken over"))
            }
            let error = AXUIElementPerformAction(item, AXActionName.press as CFString)
            // `.cannotComplete`: the item opened something modal and the call timed out; it was delivered.
            guard error == .success || error == .cannotComplete else {
                return .failure(ActionError(code: .menuNotFound, message: "The menu item could not be selected"))
            }
        }
        return .success(())
    }

    /// The selectable items below a menu-bar, menu-bar item or menu item.
    /// Items with a submenu have a single `AXMenu` child that holds them.
    private func menuItems(of container: AXUIElement) -> [AXUIElement] {
        let children = AXRead.elements(AXRead.copy(container, AXAttributeName.children).value)
        if children.count == 1, AXRead.string(AXRead.copy(children[0], AXAttributeName.role).value) == AXRoleName.menu {
            return AXRead.elements(AXRead.copy(children[0], AXAttributeName.children).value)
        }
        return children
    }
}
#endif
