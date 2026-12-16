import FreefallCore

/// A raw `AXValue` attribute, before stringification.
public enum RawAXValue: Sendable, Hashable {
    case string(String)
    case number(Double)
    case bool(Bool)
}

/// Attributes of one UI element as read from the platform.
public struct RawAXAttributes<Element> {
    public var role: String
    public var subrole: String?
    public var title: String?
    public var description: String?
    public var help: String?
    /// Must be `nil` for secure fields: sources never request it for them.
    public var value: RawAXValue?
    public var placeholder: String?
    public var identifier: String?
    /// Top-left corner in global display points (AX convention, y down).
    public var position: ScreenPoint?
    public var width: Double?
    public var height: Double?
    public var enabled: Bool?
    public var focused: Bool?
    public var selected: Bool?
    public var expanded: Bool?
    /// Title of the element's `AXTitleUIElement`, when it has no title of its own.
    public var linkedTitle: String?
    public var actions: [String]
    public var children: [Element]

    public init(
        role: String,
        subrole: String? = nil,
        title: String? = nil,
        description: String? = nil,
        help: String? = nil,
        value: RawAXValue? = nil,
        placeholder: String? = nil,
        identifier: String? = nil,
        position: ScreenPoint? = nil,
        width: Double? = nil,
        height: Double? = nil,
        enabled: Bool? = nil,
        focused: Bool? = nil,
        selected: Bool? = nil,
        expanded: Bool? = nil,
        linkedTitle: String? = nil,
        actions: [String] = [],
        children: [Element] = []
    ) {
        self.role = role
        self.subrole = subrole
        self.title = title
        self.description = description
        self.help = help
        self.value = value
        self.placeholder = placeholder
        self.identifier = identifier
        self.position = position
        self.width = width
        self.height = height
        self.enabled = enabled
        self.focused = focused
        self.selected = selected
        self.expanded = expanded
        self.linkedTitle = linkedTitle
        self.actions = actions
        self.children = children
    }
}

/// Reads element attributes for `AXTreeWalker`.
///
/// Implementations must never request the value of a secure text field
/// (`AXRoleName.isSecure`), and should batch attribute reads per element.
public protocol AXElementSource {
    associatedtype Element: Hashable
    /// Attributes of `element`, or `nil` when it is gone or not responding.
    /// `wantChildren` is false when the walker will not descend (depth budget).
    func attributes(of element: Element, wantChildren: Bool) -> RawAXAttributes<Element>?
}

/// Budgets for one tree capture.
public struct AXWalkOptions: Sendable, Hashable {
    /// Deepest level captured; the root is depth 0.
    public var maxDepth: Int
    /// Node budget; clamped to `ObservationLimits.maxAxNodes`.
    public var maxNodes: Int
    /// Do not descend into menu-bar items whose menu is closed (their full
    /// menu trees are always exposed by AppKit and would eat the node budget).
    public var collapseClosedMenus: Bool

    public static let defaultMaxDepth = 48

    public init(maxDepth: Int? = nil, maxNodes: Int? = nil, collapseClosedMenus: Bool = true) {
        self.maxDepth = max(0, min(maxDepth ?? Self.defaultMaxDepth, 128))
        self.maxNodes = max(1, min(maxNodes ?? ObservationLimits.maxAxNodes, ObservationLimits.maxAxNodes))
        self.collapseClosedMenus = collapseClosedMenus
    }
}

/// Result of one tree capture.
public struct AXTreeCapture: Sendable, Hashable {
    public var root: AXNode
    public var focusedRef: AxRef?
    public var nodeCount: Int
    /// True when a depth, node or time budget cut the tree short.
    public var truncated: Bool

    public init(root: AXNode, focusedRef: AxRef?, nodeCount: Int, truncated: Bool) {
        self.root = root
        self.focusedRef = focusedRef
        self.nodeCount = nodeCount
        self.truncated = truncated
    }
}

/// Breadth-first accessibility tree capture with depth, node and time budgets.
///
/// Breadth-first order means that when a budget runs out the shallow, most
/// structural part of the UI is complete and only deep detail is missing.
public enum AXTreeWalker {
    /// Capture the tree under `root`.
    ///
    /// - Parameters:
    ///   - root: Element that becomes the snapshot root.
    ///   - rootChildren: Overrides the root's children (used to scope an
    ///     application root to its focused window).
    ///   - focusedElement: The app's focused element, if known. When given,
    ///     exactly that node is flagged `focused`.
    ///   - source: Attribute reader.
    ///   - refs: Ref table; refs are allocated for every captured element.
    ///   - options: Depth and node budgets.
    ///   - isPastDeadline: Polled between elements; returning true stops the walk.
    /// - Returns: The capture, or `nil` if the root itself could not be read.
    public static func walk<Source: AXElementSource>(
        root: Source.Element,
        rootChildren: [Source.Element]? = nil,
        focusedElement: Source.Element? = nil,
        source: Source,
        refs: inout RefTable<Source.Element>,
        options: AXWalkOptions = AXWalkOptions(),
        isPastDeadline: () -> Bool = { false }
    ) -> AXTreeCapture? {
        typealias Pending = WalkPending<Source.Element>
        typealias Proto = WalkProto

        guard var rootRaw = source.attributes(of: root, wantChildren: options.maxDepth > 0) else { return nil }
        if let rootChildren { rootRaw.children = rootChildren }

        var protos: [Proto] = []
        var visited: Set<Source.Element> = [root]
        var queue: [Pending] = []
        var head = 0
        var truncated = false
        var focusedRef: AxRef?

        func admit(_ raw: RawAXAttributes<Source.Element>, element: Source.Element, depth: Int, parent: Int?) {
            let ref = refs.ref(for: element)
            var node = makeNode(ref: ref, raw: raw)
            if let focusedElement {
                node.focused = element == focusedElement
                if node.focused { focusedRef = ref }
            } else if node.focused {
                // Without a hint, the deepest non-container focused node wins.
                if raw.role == AXRoleName.window || raw.role == AXRoleName.application {
                    node.focused = false
                } else {
                    focusedRef = ref
                }
            }
            let index = protos.count
            protos.append(Proto(node: node))
            if let parent { protos[parent].children.append(index) }

            guard !raw.children.isEmpty else { return }
            if options.collapseClosedMenus, raw.role == AXRoleName.menuBarItem, raw.selected != true { return }
            if depth >= options.maxDepth {
                truncated = true
                return
            }
            for child in raw.children where visited.insert(child).inserted {
                queue.append(Pending(element: child, depth: depth + 1, parent: index))
            }
        }

        admit(rootRaw, element: root, depth: 0, parent: nil)
        while head < queue.count {
            if protos.count >= options.maxNodes || isPastDeadline() {
                truncated = true
                break
            }
            let pending = queue[head]
            head += 1
            guard let raw = source.attributes(of: pending.element, wantChildren: pending.depth < options.maxDepth) else { continue }
            admit(raw, element: pending.element, depth: pending.depth, parent: pending.parent)
        }

        // Children always have larger indices than their parent (breadth-first),
        // so assembling from the back sees every child fully built.
        var built = [AXNode?](repeating: nil, count: protos.count)
        for index in stride(from: protos.count - 1, through: 0, by: -1) {
            var node = protos[index].node
            node.children = protos[index].children.compactMap { built[$0] }
            for child in protos[index].children { built[child] = nil }
            built[index] = node
        }
        guard let rootNode = built.first ?? nil else { return nil }
        return AXTreeCapture(root: rootNode, focusedRef: focusedRef, nodeCount: protos.count, truncated: truncated)
    }

    /// Convert raw attributes to a protocol node (without children).
    ///
    /// Secure fields get `secure: true` and never a value. Values are
    /// stringified and capped at `ObservationLimits.maxValueChars`.
    public static func makeNode<Element>(ref: AxRef, raw: RawAXAttributes<Element>) -> AXNode {
        let secure = AXRoleName.isSecure(role: raw.role, subrole: raw.subrole)
        let title = clean(raw.title)
        let description = clean(raw.description)
        let help = clean(raw.help)
        let label = title ?? description ?? clean(raw.linkedTitle)
        // AXDescription is surfaced separately only when it did not become the label.
        let extra = (title != nil ? description : nil) ?? help

        var value: String?
        var valueTruncated: Bool?
        if !secure, let rawValue = raw.value {
            let text = stringify(rawValue)
            if text.count > ObservationLimits.maxValueChars {
                value = String(text.prefix(ObservationLimits.maxValueChars))
                valueTruncated = true
            } else {
                value = text
            }
        }

        return AXNode(
            ref: ref,
            role: raw.role.isEmpty ? "AXUnknown" : raw.role,
            subrole: clean(raw.subrole),
            label: label.map { cap($0, 500) },
            value: value,
            valueTruncated: valueTruncated,
            description: extra == label ? nil : extra.map { cap($0, 500) },
            placeholder: clean(raw.placeholder).map { cap($0, 500) },
            identifier: clean(raw.identifier).map { cap($0, 200) },
            frame: ScreenRect(
                x: finite(raw.position?.x),
                y: finite(raw.position?.y),
                w: max(0, finite(raw.width)),
                h: max(0, finite(raw.height))
            ),
            enabled: raw.enabled ?? true,
            focused: raw.focused ?? false,
            selected: raw.selected,
            expanded: raw.expanded,
            secure: secure,
            actions: raw.actions
        )
    }

    /// Render a raw value the way the protocol expects (`value` is always a string).
    public static func stringify(_ value: RawAXValue) -> String {
        switch value {
        case .string(let text): return text
        case .bool(let flag): return flag ? "1" : "0"
        case .number(let number):
            guard number.isFinite else { return "0" }
            if number == number.rounded(), abs(number) < 1e15 { return String(Int64(number)) }
            return String(number)
        }
    }

    private static func clean(_ text: String?) -> String? {
        guard let text, !text.isEmpty else { return nil }
        return text
    }

    private static func cap(_ text: String, _ limit: Int) -> String {
        text.count > limit ? String(text.prefix(limit)) : text
    }

    private static func finite(_ number: Double?) -> Double {
        guard let number, number.isFinite else { return 0 }
        return number
    }
}

/// Element waiting in the walker's breadth-first queue.
private struct WalkPending<Element> {
    var element: Element
    var depth: Int
    var parent: Int
}

/// Captured node plus the indices of its children in the flat capture list.
private struct WalkProto {
    var node: AXNode
    var children: [Int] = []
}
