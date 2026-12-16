#if os(macOS)
import ApplicationServices
import Foundation
import FreefallCore

/// `AXUIElement` with value semantics by element identity (`CFEqual`/`CFHash`),
/// so it can key the ref table: two references to the same UI element are equal
/// even when they are distinct CoreFoundation objects.
struct AXElementKey: Hashable, @unchecked Sendable {
    let element: AXUIElement

    init(_ element: AXUIElement) {
        self.element = element
    }

    static func == (lhs: AXElementKey, rhs: AXElementKey) -> Bool {
        CFEqual(lhs.element, rhs.element)
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(CFHash(element))
    }

    /// Process that owns the element, or `nil` if it cannot be determined.
    var pid: pid_t? {
        var pid: pid_t = 0
        return AXUIElementGetPid(element, &pid) == .success ? pid : nil
    }
}

/// Typed access to accessibility attributes with explicit CoreFoundation type
/// checks: every value returned by the AX API is a `CFTypeRef` whose dynamic
/// type must be verified with `CFGetTypeID` before it is used.
enum AXRead {
    /// Copy one attribute. Returns the error together with the value.
    static func copy(_ element: AXUIElement, _ attribute: String) -> (error: AXError, value: CFTypeRef?) {
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        return (error, error == .success ? value : nil)
    }

    /// Copy several attributes in one IPC round trip. On success the result
    /// has one entry per attribute; missing or failed attributes are `nil`.
    static func copyMultiple(_ element: AXUIElement, _ attributes: [String]) -> (error: AXError, values: [CFTypeRef?]) {
        var raw: CFArray?
        let names = attributes.map { $0 as CFString } as CFArray
        let error = AXUIElementCopyMultipleAttributeValues(element, names, AXCopyMultipleAttributeOptions(rawValue: 0), &raw)
        guard error == .success, let raw else { return (error == .success ? .failure : error, []) }
        let array = raw as NSArray
        guard array.count == attributes.count else { return (.failure, []) }
        var values: [CFTypeRef?] = []
        values.reserveCapacity(array.count)
        for index in 0..<array.count {
            let object = array.object(at: index) as AnyObject
            values.append(isMissing(object) ? nil : object)
        }
        return (.success, values)
    }

    /// Without `stopOnError`, a failed attribute is reported in place as an
    /// `AXValue` of type `.axError` (or as `kCFNull`).
    private static func isMissing(_ object: AnyObject) -> Bool {
        let typeID = CFGetTypeID(object)
        if typeID == CFNullGetTypeID() { return true }
        if typeID == AXValueGetTypeID() {
            // The type id check above makes this cast safe.
            let value = object as! AXValue
            return AXValueGetType(value) == .axError
        }
        return false
    }

    static func string(_ value: CFTypeRef?) -> String? {
        guard let value, CFGetTypeID(value) == CFStringGetTypeID() else { return nil }
        return value as? String
    }

    static func bool(_ value: CFTypeRef?) -> Bool? {
        guard let value else { return nil }
        let typeID = CFGetTypeID(value)
        if typeID == CFBooleanGetTypeID() || typeID == CFNumberGetTypeID() {
            return (value as? NSNumber)?.boolValue
        }
        return nil
    }

    static func point(_ value: CFTypeRef?) -> CGPoint? {
        guard let axValue = axValue(value, ofType: .cgPoint) else { return nil }
        var point = CGPoint.zero
        return AXValueGetValue(axValue, .cgPoint, &point) ? point : nil
    }

    static func size(_ value: CFTypeRef?) -> CGSize? {
        guard let axValue = axValue(value, ofType: .cgSize) else { return nil }
        var size = CGSize.zero
        return AXValueGetValue(axValue, .cgSize, &size) ? size : nil
    }

    private static func axValue(_ value: CFTypeRef?, ofType type: AXValueType) -> AXValue? {
        guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        // The type id check above makes this cast safe.
        let axValue = value as! AXValue
        return AXValueGetType(axValue) == type ? axValue : nil
    }

    static func element(_ value: CFTypeRef?) -> AXUIElement? {
        guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        // The type id check above makes this cast safe.
        return (value as! AXUIElement)
    }

    static func elements(_ value: CFTypeRef?) -> [AXUIElement] {
        guard let value, CFGetTypeID(value) == CFArrayGetTypeID(), let array = value as? NSArray else { return [] }
        var result: [AXUIElement] = []
        result.reserveCapacity(array.count)
        for index in 0..<array.count {
            if let element = element(array.object(at: index) as AnyObject) { result.append(element) }
        }
        return result
    }

    /// An `AXValue` attribute as a raw value: strings, booleans and numbers.
    /// Other types (elements, ranges, attributed strings) are not text.
    static func rawValue(_ value: CFTypeRef?) -> RawAXValue? {
        guard let value else { return nil }
        let typeID = CFGetTypeID(value)
        if typeID == CFStringGetTypeID() { return (value as? String).map(RawAXValue.string) }
        if typeID == CFBooleanGetTypeID() { return (value as? NSNumber).map { .bool($0.boolValue) } }
        if typeID == CFNumberGetTypeID() { return (value as? NSNumber).map { .number($0.doubleValue) } }
        return nil
    }

    /// Names of the actions an element supports.
    static func actionNames(_ element: AXUIElement) -> [String] {
        var raw: CFArray?
        guard AXUIElementCopyActionNames(element, &raw) == .success, let raw else { return [] }
        let array = raw as NSArray
        var names: [String] = []
        for index in 0..<array.count {
            if let name = array.object(at: index) as? String { names.append(name) }
        }
        return names
    }

    static func isSettable(_ element: AXUIElement, _ attribute: String) -> Bool {
        var settable = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(element, attribute as CFString, &settable) == .success && settable.boolValue
    }
}

/// Reads element attributes for `AXTreeWalker` with one batched request per
/// element, plus a value request for non-secure, value-bearing roles.
struct MacAXTreeSource: AXElementSource {
    typealias Element = AXElementKey

    private static let batch: [String] = [
        AXAttributeName.role, AXAttributeName.subrole, AXAttributeName.title, AXAttributeName.description,
        AXAttributeName.help, AXAttributeName.placeholder, AXAttributeName.identifier, AXAttributeName.position,
        AXAttributeName.size, AXAttributeName.enabled, AXAttributeName.focused, AXAttributeName.selected,
        AXAttributeName.expanded, AXAttributeName.titleUIElement, AXAttributeName.children,
    ]
    private static let childrenIndex = 14

    func attributes(of key: AXElementKey, wantChildren: Bool) -> RawAXAttributes<AXElementKey>? {
        let element = key.element
        let names = wantChildren ? Self.batch : Array(Self.batch.dropLast())
        let (error, values) = AXRead.copyMultiple(element, names)
        guard error == .success, values.count == names.count else { return nil }
        guard let role = AXRead.string(values[0]) else { return nil }
        let subrole = AXRead.string(values[1])
        let secure = AXRoleName.isSecure(role: role, subrole: subrole)
        let position = AXRead.point(values[7])
        let size = AXRead.size(values[8])

        var raw = RawAXAttributes<AXElementKey>(
            role: role,
            subrole: subrole,
            title: AXRead.string(values[2]),
            description: AXRead.string(values[3]),
            help: AXRead.string(values[4]),
            placeholder: AXRead.string(values[5]),
            identifier: AXRead.string(values[6]),
            position: position.map { ScreenPoint(x: Double($0.x), y: Double($0.y)) },
            width: size.map { Double($0.width) },
            height: size.map { Double($0.height) },
            enabled: AXRead.bool(values[9]),
            focused: AXRead.bool(values[10]),
            selected: AXRead.bool(values[11]),
            expanded: AXRead.bool(values[12])
        )

        // The value of a secure field is never requested.
        if !secure, AXRoleName.mayCarryValue(role: role) {
            raw.value = AXRead.rawValue(AXRead.copy(element, AXAttributeName.value).value)
        }
        if AXRoleName.mayHaveActions(role: role) {
            raw.actions = AXRead.actionNames(element)
        }
        if (raw.title ?? "").isEmpty, (raw.description ?? "").isEmpty, let titleElement = AXRead.element(values[13]) {
            raw.linkedTitle = Self.text(ofLabel: titleElement)
        }
        if wantChildren {
            var children = AXRead.elements(values[Self.childrenIndex])
            if role == AXRoleName.table || role == AXRoleName.outline {
                children = Self.visibleChildren(of: element, all: children)
            }
            raw.children = children.map(AXElementKey.init)
        }
        return raw
    }

    /// Text of a label element (`AXTitleUIElement`): its title, else its value.
    private static func text(ofLabel element: AXUIElement) -> String? {
        let (error, values) = AXRead.copyMultiple(element, [AXAttributeName.role, AXAttributeName.subrole, AXAttributeName.title])
        guard error == .success, values.count == 3 else { return nil }
        if let title = AXRead.string(values[2]), !title.isEmpty { return title }
        let role = AXRead.string(values[0]) ?? ""
        guard !AXRoleName.isSecure(role: role, subrole: AXRead.string(values[1])) else { return nil }
        return AXRead.string(AXRead.copy(element, AXAttributeName.value).value)
    }

    /// Tables and outlines can hold tens of thousands of rows; keep the
    /// non-row children (headers, columns) and only the rows on screen.
    private static func visibleChildren(of element: AXUIElement, all: [AXUIElement]) -> [AXUIElement] {
        let (error, values) = AXRead.copyMultiple(element, ["AXRows", AXAttributeName.visibleRows])
        guard error == .success, values.count == 2 else { return all }
        let rows = Set(AXRead.elements(values[0]).map(AXElementKey.init))
        let visible = Set(AXRead.elements(values[1]).map(AXElementKey.init))
        guard !rows.isEmpty, !visible.isEmpty, visible.count < rows.count else { return all }
        return all.filter { child in
            let key = AXElementKey(child)
            return !rows.contains(key) || visible.contains(key)
        }
    }
}
#endif
