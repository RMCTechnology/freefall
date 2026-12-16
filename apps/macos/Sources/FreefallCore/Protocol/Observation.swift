import Foundation

// Mirror of `packages/protocol/src/observation.ts`. All text captured here is
// untrusted screen data and must never be treated as instructions.

/// Observation size limits (must match the TypeScript constants).
public enum ObservationLimits {
    /// Maximum characters of an AX/DOM value on the wire (`MAX_VALUE_CHARS`).
    public static let maxValueChars = 2000
    /// Maximum nodes in one AX snapshot before truncation (`MAX_AX_NODES`).
    public static let maxAxNodes = 1500
    /// Maximum nodes in one DOM snapshot before truncation (`MAX_DOM_NODES`).
    public static let maxDomNodes = 2500
}

/// The frontmost application and window an observation belongs to.
public struct AppContext: Codable, Sendable, Hashable {
    public var bundleId: BundleId
    public var name: String
    public var pid: Int
    public var windowTitle: String?

    public init(bundleId: BundleId, name: String, pid: Int, windowTitle: String? = nil) {
        self.bundleId = bundleId
        self.name = name
        self.pid = pid
        self.windowTitle = windowTitle
    }
}

/// One accessibility element. `secure` nodes never carry a `value` (redacted on device, NFR-07).
public struct AXNode: Codable, Sendable, Hashable {
    public var ref: AxRef
    /// Raw AX role, e.g. `AXButton`.
    public var role: String
    public var subrole: String?
    /// Best human label (AXTitle, else AXDescription, else linked title element).
    public var label: String?
    /// Stringified value, at most `ObservationLimits.maxValueChars` characters.
    public var value: String?
    public var valueTruncated: Bool?
    public var description: String?
    public var placeholder: String?
    public var identifier: String?
    public var frame: ScreenRect
    public var enabled: Bool
    public var focused: Bool
    public var selected: Bool?
    public var expanded: Bool?
    /// Secure text field: `value` must be absent.
    public var secure: Bool
    /// Raw AX action names, e.g. `AXPress`.
    public var actions: [String]
    public var children: [AXNode]

    public init(
        ref: AxRef,
        role: String,
        subrole: String? = nil,
        label: String? = nil,
        value: String? = nil,
        valueTruncated: Bool? = nil,
        description: String? = nil,
        placeholder: String? = nil,
        identifier: String? = nil,
        frame: ScreenRect,
        enabled: Bool = true,
        focused: Bool = false,
        selected: Bool? = nil,
        expanded: Bool? = nil,
        secure: Bool = false,
        actions: [String] = [],
        children: [AXNode] = []
    ) {
        self.ref = ref
        self.role = role
        self.subrole = subrole
        self.label = label
        self.value = value
        self.valueTruncated = valueTruncated
        self.description = description
        self.placeholder = placeholder
        self.identifier = identifier
        self.frame = frame
        self.enabled = enabled
        self.focused = focused
        self.selected = selected
        self.expanded = expanded
        self.secure = secure
        self.actions = actions
        self.children = children
    }

    /// True if this node is a secure text field, by flag or by AX subrole.
    public var isSecureField: Bool {
        secure || subrole == "AXSecureTextField" || role == "AXSecureTextField"
    }

    /// A copy of the subtree with secure values removed and long values truncated
    /// to `ObservationLimits.maxValueChars` (defence in depth before upload).
    public func sanitizedForUpload() -> AXNode {
        var copy = self
        if copy.isSecureField {
            copy.secure = true
            copy.value = nil
            copy.valueTruncated = nil
        } else if let value = copy.value, value.count > ObservationLimits.maxValueChars {
            copy.value = String(value.prefix(ObservationLimits.maxValueChars))
            copy.valueTruncated = true
        }
        copy.children = children.map { $0.sanitizedForUpload() }
        return copy
    }

    /// Depth-first search for a node by ref.
    public func find(ref: AxRef) -> AXNode? {
        if self.ref == ref { return self }
        for child in children {
            if let hit = child.find(ref: ref) { return hit }
        }
        return nil
    }

    /// Depth-first search for the first focused node.
    public func findFocused() -> AXNode? {
        if focused { return self }
        for child in children {
            if let hit = child.findFocused() { return hit }
        }
        return nil
    }

    /// Number of nodes in this subtree, including this one.
    public var subtreeCount: Int { 1 + children.reduce(0) { $0 + $1.subtreeCount } }
}

/// A full accessibility snapshot of the focused app or window.
public struct AXSnapshot: Codable, Sendable, Hashable {
    public var snapshotId: String
    public var app: AppContext
    public var focusedRef: AxRef?
    public var root: AXNode
    public var capturedAt: Timestamp
    /// True when the tree was cut at `ObservationLimits.maxAxNodes` or a depth limit.
    public var truncated: Bool
    public var nodeCount: Int?

    public init(
        snapshotId: String,
        app: AppContext,
        focusedRef: AxRef? = nil,
        root: AXNode,
        capturedAt: Timestamp,
        truncated: Bool,
        nodeCount: Int? = nil
    ) {
        self.snapshotId = snapshotId
        self.app = app
        self.focusedRef = focusedRef
        self.root = root
        self.capturedAt = capturedAt
        self.truncated = truncated
        self.nodeCount = nodeCount
    }
}

/// Partial update of an existing node: every field except `ref` and `children` is optional.
public struct AXNodePatch: Codable, Sendable, Hashable {
    public var role: String?
    public var subrole: String?
    public var label: String?
    public var value: String?
    public var valueTruncated: Bool?
    public var description: String?
    public var placeholder: String?
    public var identifier: String?
    public var frame: ScreenRect?
    public var enabled: Bool?
    public var focused: Bool?
    public var selected: Bool?
    public var expanded: Bool?
    public var secure: Bool?
    public var actions: [String]?

    public init(
        role: String? = nil,
        subrole: String? = nil,
        label: String? = nil,
        value: String? = nil,
        valueTruncated: Bool? = nil,
        description: String? = nil,
        placeholder: String? = nil,
        identifier: String? = nil,
        frame: ScreenRect? = nil,
        enabled: Bool? = nil,
        focused: Bool? = nil,
        selected: Bool? = nil,
        expanded: Bool? = nil,
        secure: Bool? = nil,
        actions: [String]? = nil
    ) {
        self.role = role
        self.subrole = subrole
        self.label = label
        self.value = value
        self.valueTruncated = valueTruncated
        self.description = description
        self.placeholder = placeholder
        self.identifier = identifier
        self.frame = frame
        self.enabled = enabled
        self.focused = focused
        self.selected = selected
        self.expanded = expanded
        self.secure = secure
        self.actions = actions
    }
}

/// One change in an `AXDiff` (discriminator: `op`).
public enum AXChange: Codable, Sendable, Hashable {
    /// Insert `node` under `parentRef` at `index` (append when `nil`).
    case add(parentRef: AxRef, index: Int?, node: AXNode)
    case remove(ref: AxRef)
    case update(ref: AxRef, patch: AXNodePatch)

    private enum CodingKeys: String, CodingKey { case op, parentRef, index, node, ref, patch }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let op = try c.decode(String.self, forKey: .op)
        switch op {
        case "add":
            self = .add(
                parentRef: try c.decode(AxRef.self, forKey: .parentRef),
                index: try c.decodeIfPresent(Int.self, forKey: .index),
                node: try c.decode(AXNode.self, forKey: .node)
            )
        case "remove":
            self = .remove(ref: try c.decode(AxRef.self, forKey: .ref))
        case "update":
            self = .update(ref: try c.decode(AxRef.self, forKey: .ref), patch: try c.decode(AXNodePatch.self, forKey: .patch))
        default:
            throw DecodingError.dataCorruptedError(forKey: .op, in: c, debugDescription: "Unknown AX change op \(op)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .add(parentRef, index, node):
            try c.encode("add", forKey: .op)
            try c.encode(parentRef, forKey: .parentRef)
            try c.encodeIfPresent(index, forKey: .index)
            try c.encode(node, forKey: .node)
        case let .remove(ref):
            try c.encode("remove", forKey: .op)
            try c.encode(ref, forKey: .ref)
        case let .update(ref, patch):
            try c.encode("update", forKey: .op)
            try c.encode(ref, forKey: .ref)
            try c.encode(patch, forKey: .patch)
        }
    }
}

/// Incremental change against a previous snapshot or diff (`baseSnapshotId`).
public struct AXDiff: Codable, Sendable, Hashable {
    public var snapshotId: String
    public var baseSnapshotId: String
    public var app: AppContext?
    public var focusedRef: AxRef?
    public var changes: [AXChange]
    public var capturedAt: Timestamp

    public init(
        snapshotId: String,
        baseSnapshotId: String,
        app: AppContext? = nil,
        focusedRef: AxRef? = nil,
        changes: [AXChange],
        capturedAt: Timestamp
    ) {
        self.snapshotId = snapshotId
        self.baseSnapshotId = baseSnapshotId
        self.app = app
        self.focusedRef = focusedRef
        self.changes = changes
        self.capturedAt = capturedAt
    }
}

/// One DOM element exposed by the browser extension. Password inputs never carry a value.
public struct DomNode: Codable, Sendable, Hashable {
    public var ref: DomRef
    public var tag: String
    public var role: String?
    public var name: String?
    public var value: String?
    public var href: String?
    public var inputType: String?
    public var rect: ScreenRect
    public var disabled: Bool?
    public var checked: Bool?
    public var editable: Bool?
    public var focused: Bool?
    public var redacted: Bool?
    public var children: [DomNode]

    public init(
        ref: DomRef,
        tag: String,
        role: String? = nil,
        name: String? = nil,
        value: String? = nil,
        href: String? = nil,
        inputType: String? = nil,
        rect: ScreenRect,
        disabled: Bool? = nil,
        checked: Bool? = nil,
        editable: Bool? = nil,
        focused: Bool? = nil,
        redacted: Bool? = nil,
        children: [DomNode] = []
    ) {
        self.ref = ref
        self.tag = tag
        self.role = role
        self.name = name
        self.value = value
        self.href = href
        self.inputType = inputType
        self.rect = rect
        self.disabled = disabled
        self.checked = checked
        self.editable = editable
        self.focused = focused
        self.redacted = redacted
        self.children = children
    }

    /// True for password inputs (or nodes the extension marked as redacted).
    public var isSensitive: Bool {
        (inputType ?? "").lowercased() == "password" || redacted == true
    }

    /// Depth-first search for a node by ref.
    public func find(ref: DomRef) -> DomNode? {
        if self.ref == ref { return self }
        for child in children {
            if let hit = child.find(ref: ref) { return hit }
        }
        return nil
    }

    /// A copy of the subtree with password values removed and long values truncated.
    public func sanitizedForUpload() -> DomNode {
        var copy = self
        if (copy.inputType ?? "").lowercased() == "password" {
            copy.value = nil
            copy.redacted = true
        } else if let value = copy.value, value.count > ObservationLimits.maxValueChars {
            copy.value = String(value.prefix(ObservationLimits.maxValueChars))
        }
        copy.children = children.map { $0.sanitizedForUpload() }
        return copy
    }
}

/// Browser the extension runs in.
public enum BrowserKind: String, Codable, Sendable, CaseIterable {
    case chrome, safari, edge, arc, other
}

/// Viewport geometry of a `DomSnapshot`.
public struct DomViewport: Codable, Sendable, Hashable {
    public var w: Double
    public var h: Double
    public var scrollX: Double
    public var scrollY: Double
    public var devicePixelRatio: Double?

    public init(w: Double, h: Double, scrollX: Double, scrollY: Double, devicePixelRatio: Double? = nil) {
        self.w = w
        self.h = h
        self.scrollX = scrollX
        self.scrollY = scrollY
        self.devicePixelRatio = devicePixelRatio
    }
}

/// Snapshot of one tab's document, produced by the browser extension.
public struct DomSnapshot: Codable, Sendable, Hashable {
    public var snapshotId: String
    public var browser: BrowserKind
    public var tabId: Int
    public var url: String
    public var title: String
    public var viewport: DomViewport
    /// Screen position (global points) of the viewport's top-left, when known.
    public var viewportOrigin: ScreenPoint?
    public var root: DomNode
    public var capturedAt: Timestamp
    public var truncated: Bool

    public init(
        snapshotId: String,
        browser: BrowserKind,
        tabId: Int,
        url: String,
        title: String,
        viewport: DomViewport,
        viewportOrigin: ScreenPoint? = nil,
        root: DomNode,
        capturedAt: Timestamp,
        truncated: Bool
    ) {
        self.snapshotId = snapshotId
        self.browser = browser
        self.tabId = tabId
        self.url = url
        self.title = title
        self.viewport = viewport
        self.viewportOrigin = viewportOrigin
        self.root = root
        self.capturedAt = capturedAt
        self.truncated = truncated
    }
}

/// Partial update of an existing DOM node (`DomNodePatch`): absent fields are unchanged.
public struct DomNodePatch: Codable, Sendable, Hashable {
    public var tag: String?
    public var role: String?
    public var name: String?
    public var value: String?
    public var href: String?
    public var inputType: String?
    public var rect: ScreenRect?
    public var disabled: Bool?
    public var checked: Bool?
    public var editable: Bool?
    public var focused: Bool?
    public var redacted: Bool?

    public init(
        tag: String? = nil,
        role: String? = nil,
        name: String? = nil,
        value: String? = nil,
        href: String? = nil,
        inputType: String? = nil,
        rect: ScreenRect? = nil,
        disabled: Bool? = nil,
        checked: Bool? = nil,
        editable: Bool? = nil,
        focused: Bool? = nil,
        redacted: Bool? = nil
    ) {
        self.tag = tag
        self.role = role
        self.name = name
        self.value = value
        self.href = href
        self.inputType = inputType
        self.rect = rect
        self.disabled = disabled
        self.checked = checked
        self.editable = editable
        self.focused = focused
        self.redacted = redacted
    }
}

/// Names of `DomNode` fields that a DOM `update` change may clear (`DomNodeField`).
public enum DomNodeField: String, Codable, Sendable, CaseIterable {
    case role, name, value, href, inputType, disabled, checked, editable, focused, redacted
}

/// One change in a `DomDiff` (discriminator: `op`). Moves are `remove` + `add`.
public enum DomChange: Codable, Sendable, Hashable {
    /// Insert `node` under `parentRef` at `index` (append when `nil`).
    case add(parentRef: DomRef, index: Int?, node: DomNode)
    case remove(ref: DomRef)
    /// Apply `patch` to the node, then clear the fields listed in `unset`.
    case update(ref: DomRef, patch: DomNodePatch, unset: [DomNodeField]?)

    private enum CodingKeys: String, CodingKey { case op, parentRef, index, node, ref, patch, unset }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let op = try c.decode(String.self, forKey: .op)
        switch op {
        case "add":
            self = .add(
                parentRef: try c.decode(DomRef.self, forKey: .parentRef),
                index: try c.decodeIfPresent(Int.self, forKey: .index),
                node: try c.decode(DomNode.self, forKey: .node)
            )
        case "remove":
            self = .remove(ref: try c.decode(DomRef.self, forKey: .ref))
        case "update":
            self = .update(
                ref: try c.decode(DomRef.self, forKey: .ref),
                patch: try c.decode(DomNodePatch.self, forKey: .patch),
                unset: try c.decodeIfPresent([DomNodeField].self, forKey: .unset)
            )
        default:
            throw DecodingError.dataCorruptedError(forKey: .op, in: c, debugDescription: "Unknown DOM change op \(op)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .add(parentRef, index, node):
            try c.encode("add", forKey: .op)
            try c.encode(parentRef, forKey: .parentRef)
            try c.encodeIfPresent(index, forKey: .index)
            try c.encode(node, forKey: .node)
        case let .remove(ref):
            try c.encode("remove", forKey: .op)
            try c.encode(ref, forKey: .ref)
        case let .update(ref, patch, unset):
            try c.encode("update", forKey: .op)
            try c.encode(ref, forKey: .ref)
            try c.encode(patch, forKey: .patch)
            try c.encodeIfPresent(unset, forKey: .unset)
        }
    }
}

/// Incremental change to a tab's `DomSnapshot`, produced by the browser extension.
/// `baseSnapshotId` is the previous snapshot or diff id, as for `AXDiff`.
public struct DomDiff: Codable, Sendable, Hashable {
    public var snapshotId: String
    public var baseSnapshotId: String
    public var tabId: Int
    /// Present when the URL changed (same-document navigation).
    public var url: String?
    /// Present when the title changed.
    public var title: String?
    public var viewport: DomViewport?
    public var changes: [DomChange]
    public var capturedAt: Timestamp
    /// True when the resulting tree was cut at the node limit.
    public var truncated: Bool?

    public init(
        snapshotId: String,
        baseSnapshotId: String,
        tabId: Int,
        url: String? = nil,
        title: String? = nil,
        viewport: DomViewport? = nil,
        changes: [DomChange],
        capturedAt: Timestamp,
        truncated: Bool? = nil
    ) {
        self.snapshotId = snapshotId
        self.baseSnapshotId = baseSnapshotId
        self.tabId = tabId
        self.url = url
        self.title = title
        self.viewport = viewport
        self.changes = changes
        self.capturedAt = capturedAt
        self.truncated = truncated
    }
}

/// Metadata for one JPEG frame; the bytes follow in a `VIDEO_JPEG` binary frame with `seq == frameSeq`.
public struct FrameMeta: Codable, Sendable, Hashable {
    public var frameSeq: Int
    public var capturedAt: Timestamp
    /// Encoded image size in pixels.
    public var width: Int
    public var height: Int
    /// Pixels per display point of the encoded image.
    public var scale: Double
    public var displayId: Int
    /// Captured region in global display points.
    public var region: ScreenRect
    public var app: AppContext?
    /// Regions (global points) masked before upload.
    public var maskedRegions: [ScreenRect]
    public var byteLength: Int
    /// Fraction of pixels changed vs. the previous frame (0...1).
    public var changeRatio: Double?
    /// Id of the `perception.request` that started this stream, if any.
    public var requestId: String?

    public init(
        frameSeq: Int,
        capturedAt: Timestamp,
        width: Int,
        height: Int,
        scale: Double,
        displayId: Int,
        region: ScreenRect,
        app: AppContext? = nil,
        maskedRegions: [ScreenRect] = [],
        byteLength: Int,
        changeRatio: Double? = nil,
        requestId: String? = nil
    ) {
        self.frameSeq = frameSeq
        self.capturedAt = capturedAt
        self.width = width
        self.height = height
        self.scale = scale
        self.displayId = displayId
        self.region = region
        self.app = app
        self.maskedRegions = maskedRegions
        self.byteLength = byteLength
        self.changeRatio = changeRatio
        self.requestId = requestId
    }
}

/// Which signal decided that the screen settled (FR-08).
public enum SettleSignal: String, Codable, Sendable, CaseIterable {
    case ax, frames, dom, timeout
}
