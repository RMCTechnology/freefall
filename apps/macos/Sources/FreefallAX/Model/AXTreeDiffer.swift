import FreefallCore

/// Computes `AXChange` lists between two captures of the same tree.
///
/// The output is designed for the server's `applyDiff`: changes are applied in
/// order, `remove` is idempotent, and `add` inserts at `index` among the
/// parent's current children. All removals are emitted before any addition so
/// indices refer to a list that only contains surviving children in their
/// final order. A node that moved (new parent or new position among its
/// siblings) is expressed as remove + add of its whole subtree.
public enum AXTreeDiffer {
    /// Outcome of a diff.
    public enum Result: Sendable, Hashable {
        /// Ordered changes turning the old tree into the new one (may be empty).
        case changes([AXChange])
        /// The trees cannot be related by a diff (different root, or a root
        /// change a patch cannot express); send a full snapshot instead.
        case snapshotRequired
    }

    /// Diff `old` against `new`. Nodes are matched by `ref`.
    public static func diff(old: AXNode, new: AXNode) -> Result {
        guard old.ref == new.ref else { return .snapshotRequired }
        var removes: [AXChange] = []
        var edits: [AXChange] = []
        switch patch(from: old, to: new) {
        case .inexpressible: return .snapshotRequired
        case .patch(let patch): edits.append(.update(ref: new.ref, patch: patch))
        case .unchanged: break
        }
        diffChildren(old: old, new: new, removes: &removes, edits: &edits)
        return .changes(removes + edits)
    }

    /// Number of nodes carried by `changes` (added subtrees plus one per
    /// update/remove); used to decide when a snapshot is cheaper than a diff.
    public static func weight(of changes: [AXChange]) -> Int {
        changes.reduce(0) { total, change in
            switch change {
            case .add(_, _, let node): return total + node.subtreeCount
            case .remove, .update: return total + 1
            }
        }
    }

    // MARK: - Patches

    /// Field-level comparison of two versions of one node (children excluded).
    public enum PatchResult: Sendable, Hashable {
        case unchanged
        case patch(AXNodePatch)
        /// A change `AXNodePatch` cannot carry: an optional field was cleared,
        /// or the node became secure (its value must disappear).
        case inexpressible
    }

    /// Compare all non-child fields of `old` and `new`.
    public static func patch(from old: AXNode, to new: AXNode) -> PatchResult {
        var patch = AXNodePatch()
        var changed = false
        var inexpressible = false

        func optional<T: Equatable>(_ before: T?, _ after: T?, _ assign: (T) -> Void) {
            guard before != after else { return }
            if let after {
                assign(after)
                changed = true
            } else {
                inexpressible = true
            }
        }
        func required<T: Equatable>(_ before: T, _ after: T, _ assign: (T) -> Void) {
            guard before != after else { return }
            assign(after)
            changed = true
        }

        required(old.role, new.role) { patch.role = $0 }
        optional(old.subrole, new.subrole) { patch.subrole = $0 }
        optional(old.label, new.label) { patch.label = $0 }
        optional(old.value, new.value) { patch.value = $0 }
        optional(old.description, new.description) { patch.description = $0 }
        optional(old.placeholder, new.placeholder) { patch.placeholder = $0 }
        optional(old.identifier, new.identifier) { patch.identifier = $0 }
        optional(old.selected, new.selected) { patch.selected = $0 }
        optional(old.expanded, new.expanded) { patch.expanded = $0 }
        required(old.frame, new.frame) { patch.frame = $0 }
        required(old.enabled, new.enabled) { patch.enabled = $0 }
        required(old.focused, new.focused) { patch.focused = $0 }
        required(old.actions, new.actions) { patch.actions = $0 }
        if old.secure != new.secure {
            if new.secure { inexpressible = true } else { patch.secure = false; changed = true }
        }
        // `valueTruncated` only travels together with a value.
        let wasTruncated = old.valueTruncated ?? false
        let isTruncated = new.valueTruncated ?? false
        if wasTruncated != isTruncated || (isTruncated && patch.value != nil) {
            patch.valueTruncated = isTruncated
            if patch.value == nil, let value = new.value { patch.value = value }
            changed = true
        }

        if inexpressible { return .inexpressible }
        return changed ? .patch(patch) : .unchanged
    }

    // MARK: - Children

    private static func diffChildren(old: AXNode, new: AXNode, removes: inout [AXChange], edits: inout [AXChange]) {
        if old.children.isEmpty && new.children.isEmpty { return }

        // Old children that can stay in place: same parent, patchable, and part
        // of the longest run that keeps its relative order.
        var oldIndexByRef: [AxRef: Int] = [:]
        oldIndexByRef.reserveCapacity(old.children.count)
        for (index, child) in old.children.enumerated() { oldIndexByRef[child.ref] = index }

        var candidates: [(newIndex: Int, oldIndex: Int, patch: PatchResult)] = []
        for (newIndex, child) in new.children.enumerated() {
            guard let oldIndex = oldIndexByRef[child.ref] else { continue }
            let result = patch(from: old.children[oldIndex], to: child)
            if case .inexpressible = result { continue }
            candidates.append((newIndex, oldIndex, result))
        }
        let keptPositions = longestIncreasingRun(candidates.map(\.oldIndex))
        var kept: [Int: (oldIndex: Int, patch: PatchResult)] = [:]
        var keptOld = Set<Int>()
        for position in keptPositions {
            let candidate = candidates[position]
            kept[candidate.newIndex] = (candidate.oldIndex, candidate.patch)
            keptOld.insert(candidate.oldIndex)
        }

        for (oldIndex, child) in old.children.enumerated() where !keptOld.contains(oldIndex) {
            removes.append(.remove(ref: child.ref))
        }
        for (newIndex, child) in new.children.enumerated() {
            if let match = kept[newIndex] {
                if case .patch(let patch) = match.patch { edits.append(.update(ref: child.ref, patch: patch)) }
                diffChildren(old: old.children[match.oldIndex], new: child, removes: &removes, edits: &edits)
            } else {
                edits.append(.add(parentRef: new.ref, index: newIndex, node: child))
            }
        }
    }

    /// Indices (into `values`) of one longest strictly increasing subsequence.
    static func longestIncreasingRun(_ values: [Int]) -> [Int] {
        guard !values.isEmpty else { return [] }
        // Fast path: already increasing (the common case: nothing moved).
        var sorted = true
        for index in 1..<values.count where values[index] <= values[index - 1] {
            sorted = false
            break
        }
        if sorted { return Array(values.indices) }

        var tails: [Int] = [] // tails[k] = index of the smallest tail of a run of length k + 1
        var previous = [Int](repeating: -1, count: values.count)
        for index in values.indices {
            var low = 0
            var high = tails.count
            while low < high {
                let mid = (low + high) / 2
                if values[tails[mid]] < values[index] { low = mid + 1 } else { high = mid }
            }
            if low > 0 { previous[index] = tails[low - 1] }
            if low == tails.count { tails.append(index) } else { tails[low] = index }
        }
        var result: [Int] = []
        var cursor = tails.last ?? -1
        while cursor >= 0 {
            result.append(cursor)
            cursor = previous[cursor]
        }
        return result.reversed()
    }

    // MARK: - Applying (reference implementation)

    /// Apply `changes` to `root` with the server's semantics. Used to verify
    /// diffs in tests and to keep a local mirror of what the server holds.
    public static func apply(_ changes: [AXChange], to root: AXNode) -> AXNode {
        var root = root
        for change in changes {
            switch change {
            case let .add(parentRef, index, node):
                if node.ref != root.ref { _ = detach(ref: node.ref, from: &root) }
                _ = mutate(ref: parentRef, in: &root) { parent in
                    let position = min(index ?? parent.children.count, parent.children.count)
                    parent.children.insert(node, at: max(0, position))
                }
            case let .remove(ref):
                if ref != root.ref { _ = detach(ref: ref, from: &root) }
            case let .update(ref, patch):
                _ = mutate(ref: ref, in: &root) { applyPatch(patch, to: &$0) }
            }
        }
        return root
    }

    /// Merge `patch` into `node`.
    public static func applyPatch(_ patch: AXNodePatch, to node: inout AXNode) {
        if let role = patch.role { node.role = role }
        if let subrole = patch.subrole { node.subrole = subrole }
        if let label = patch.label { node.label = label }
        if let value = patch.value {
            node.value = value
            node.valueTruncated = patch.valueTruncated == true ? true : nil
        } else if let truncated = patch.valueTruncated {
            node.valueTruncated = truncated ? true : nil
        }
        if let description = patch.description { node.description = description }
        if let placeholder = patch.placeholder { node.placeholder = placeholder }
        if let identifier = patch.identifier { node.identifier = identifier }
        if let frame = patch.frame { node.frame = frame }
        if let enabled = patch.enabled { node.enabled = enabled }
        if let focused = patch.focused { node.focused = focused }
        if let selected = patch.selected { node.selected = selected }
        if let expanded = patch.expanded { node.expanded = expanded }
        if let secure = patch.secure { node.secure = secure }
        if let actions = patch.actions { node.actions = actions }
    }

    private static func mutate(ref: AxRef, in node: inout AXNode, _ body: (inout AXNode) -> Void) -> Bool {
        if node.ref == ref {
            body(&node)
            return true
        }
        for index in node.children.indices where mutate(ref: ref, in: &node.children[index], body) {
            return true
        }
        return false
    }

    private static func detach(ref: AxRef, from node: inout AXNode) -> Bool {
        if let index = node.children.firstIndex(where: { $0.ref == ref }) {
            node.children.remove(at: index)
            return true
        }
        for index in node.children.indices where detach(ref: ref, from: &node.children[index]) {
            return true
        }
        return false
    }
}
