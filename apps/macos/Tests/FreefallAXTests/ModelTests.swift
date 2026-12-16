import XCTest
@testable import FreefallAX
import FreefallCore

final class RefTableTests: XCTestCase {
    func testRefsAreStableUniqueAndNeverReused() {
        var table = RefTable<String>()
        table.beginGeneration()
        let a = table.ref(for: "a")
        let b = table.ref(for: "b")
        XCTAssertEqual(a, "e1") // e0 is reserved for the hidden-content placeholder
        XCTAssertEqual(b, "e2")
        table.beginGeneration()
        XCTAssertEqual(table.ref(for: "a"), a)
        XCTAssertEqual(table.element(for: b), "b")
        XCTAssertTrue(ProtocolValidation.isAxRef(a))

        table.remove(ref: a)
        XCTAssertNil(table.element(for: a))
        XCTAssertNil(table.existingRef(for: "a"))
        XCTAssertEqual(table.ref(for: "a"), "e3", "a removed element gets a fresh ref")
    }

    func testPruneKeepsRecentGenerationsAndRespectsCapacity() {
        var table = RefTable<Int>()
        table.beginGeneration()
        for value in 0..<10 { _ = table.ref(for: value) }
        for _ in 0..<6 {
            table.beginGeneration()
            _ = table.ref(for: 0)
        }
        table.prune(keepGenerations: 4, maxEntries: 100)
        XCTAssertEqual(table.count, 10, "below capacity nothing is pruned")
        table.prune(keepGenerations: 4, maxEntries: 5)
        XCTAssertEqual(table.count, 1)
        XCTAssertEqual(table.existingRef(for: 0), "e1")
    }

    func testRemoveAllWhere() {
        var table = RefTable<Int>()
        for value in 0..<6 { _ = table.ref(for: value) }
        table.removeAll { $0 % 2 == 0 }
        XCTAssertEqual(table.count, 3)
        XCTAssertNil(table.existingRef(for: 2))
        XCTAssertNotNil(table.existingRef(for: 3))
    }
}

final class AXTreeWalkerTests: XCTestCase {
    private func sampleSource() -> FakeSource {
        let source = FakeSource()
        source.add("app", role: "AXApplication", children: ["win", "menubar"]) { $0.title = "Mail" }
        source.add("win", role: "AXWindow", children: ["send", "to", "pw"]) {
            $0.title = "New Message"
            $0.focused = true
            $0.position = ScreenPoint(x: 10, y: 20)
            $0.width = 800
            $0.height = 600
        }
        source.add("send", role: "AXButton") {
            $0.description = "Send"
            $0.help = "Send the message"
            $0.actions = ["AXPress"]
        }
        source.add("to", role: "AXTextField") {
            $0.value = .string("ayşe@example.com")
            $0.linkedTitle = "To:"
            $0.focused = true
        }
        source.add("pw", role: "AXTextField") {
            $0.subrole = "AXSecureTextField"
            $0.value = .string("hunter2") // a misbehaving source; the walker must still drop it
            $0.title = "Password"
        }
        source.add("menubar", role: "AXMenuBar", children: ["file", "edit"])
        source.add("file", role: "AXMenuBarItem", children: ["fileMenu"]) { $0.title = "File" }
        source.add("fileMenu", role: "AXMenu", children: ["new"])
        source.add("new", role: "AXMenuItem") { $0.title = "New" }
        source.add("edit", role: "AXMenuBarItem", children: ["editMenu"]) {
            $0.title = "Edit"
            $0.selected = true
        }
        source.add("editMenu", role: "AXMenu", children: ["copy"])
        source.add("copy", role: "AXMenuItem") { $0.title = "Copy" }
        return source
    }

    func testCapturesTreeWithLabelsFramesAndSecureRedaction() throws {
        let source = sampleSource()
        var refs = RefTable<String>()
        let capture = try XCTUnwrap(AXTreeWalker.walk(root: "app", focusedElement: "to", source: source, refs: &refs))
        XCTAssertFalse(capture.truncated)

        let window = try XCTUnwrap(capture.root.children.first)
        XCTAssertEqual(window.role, "AXWindow")
        XCTAssertEqual(window.frame, rect(10, 20, 800, 600))
        XCTAssertFalse(window.focused, "only the hinted element is flagged focused")

        let send = window.children[0]
        XCTAssertEqual(send.label, "Send")
        XCTAssertEqual(send.description, "Send the message")
        XCTAssertEqual(send.actions, ["AXPress"])
        XCTAssertTrue(send.enabled)

        let to = window.children[1]
        XCTAssertEqual(to.label, "To:")
        XCTAssertEqual(to.value, "ayşe@example.com")
        XCTAssertTrue(to.focused)
        XCTAssertEqual(capture.focusedRef, to.ref)

        let password = window.children[2]
        XCTAssertTrue(password.secure)
        XCTAssertNil(password.value, "secure values never leave the reader")
        XCTAssertEqual(password.label, "Password")
    }

    func testClosedMenusAreCollapsedOpenOnesCaptured() throws {
        let source = sampleSource()
        var refs = RefTable<String>()
        let capture = try XCTUnwrap(AXTreeWalker.walk(root: "app", source: source, refs: &refs))
        let menuBar = capture.root.children[1]
        XCTAssertEqual(menuBar.children.map(\.label), ["File", "Edit"])
        XCTAssertTrue(menuBar.children[0].children.isEmpty, "closed menu is not descended into")
        XCTAssertEqual(menuBar.children[1].children.first?.children.first?.label, "Copy")
        XCTAssertFalse(source.reads.contains("fileMenu"))
        XCTAssertFalse(capture.truncated)

        var fullRefs = RefTable<String>()
        let full = try XCTUnwrap(AXTreeWalker.walk(
            root: "menubar", source: sampleSource(), refs: &fullRefs, options: AXWalkOptions(collapseClosedMenus: false)
        ))
        XCTAssertEqual(full.root.children[0].children.first?.children.first?.label, "New")
    }

    func testRootChildrenOverrideScopesTheTree() throws {
        let source = sampleSource()
        var refs = RefTable<String>()
        let capture = try XCTUnwrap(AXTreeWalker.walk(root: "app", rootChildren: ["win"], source: source, refs: &refs))
        XCTAssertEqual(capture.root.children.map(\.role), ["AXWindow"])
        XCTAssertFalse(source.reads.contains("menubar"))
        XCTAssertEqual(capture.nodeCount, capture.root.subtreeCount)
    }

    func testNodeBudgetIsBreadthFirstAndMarksTruncated() throws {
        let source = FakeSource()
        source.add("root", children: ["a", "b", "c"])
        for id in ["a", "b", "c"] {
            source.add(id, children: ["\(id)1", "\(id)2"])
            source.add("\(id)1")
            source.add("\(id)2")
        }
        var refs = RefTable<String>()
        let capture = try XCTUnwrap(AXTreeWalker.walk(root: "root", source: source, refs: &refs, options: AXWalkOptions(maxNodes: 5)))
        XCTAssertTrue(capture.truncated)
        XCTAssertEqual(capture.nodeCount, 5)
        XCTAssertEqual(capture.root.children.count, 3, "all shallow nodes are present before any deep one")
        XCTAssertEqual(capture.root.subtreeCount, 5)
    }

    func testDepthBudgetAndChildRequests() throws {
        let source = FakeSource()
        source.add("root", children: ["a"])
        source.add("a", children: ["b"])
        source.add("b", children: ["c"])
        source.add("c")
        var refs = RefTable<String>()
        let capture = try XCTUnwrap(AXTreeWalker.walk(root: "root", source: source, refs: &refs, options: AXWalkOptions(maxDepth: 1)))
        XCTAssertEqual(capture.nodeCount, 2)
        XCTAssertEqual(source.childRequests["a"], false, "children are not requested at the depth limit")
        XCTAssertFalse(source.reads.contains("b"))

        let leafSource = FakeSource()
        leafSource.add("root", children: ["a"])
        leafSource.add("a")
        var leafRefs = RefTable<String>()
        let leaf = try XCTUnwrap(AXTreeWalker.walk(root: "root", source: leafSource, refs: &leafRefs, options: AXWalkOptions(maxDepth: 1)))
        XCTAssertFalse(leaf.truncated)
    }

    func testDeadlineCyclesAndDeadElements() throws {
        let source = FakeSource()
        source.add("root", children: ["a", "gone", "a", "root"])
        source.add("a", children: ["root"])
        var refs = RefTable<String>()
        let capture = try XCTUnwrap(AXTreeWalker.walk(root: "root", source: source, refs: &refs))
        XCTAssertEqual(capture.nodeCount, 2, "duplicates, cycles and unreadable elements are skipped")

        var calls = 0
        var lateRefs = RefTable<String>()
        let late = try XCTUnwrap(AXTreeWalker.walk(root: "root", source: source, refs: &lateRefs, isPastDeadline: {
            calls += 1
            return true
        }))
        XCTAssertTrue(late.truncated)
        XCTAssertEqual(late.nodeCount, 1)
        XCTAssertGreaterThan(calls, 0)

        var noRefs = RefTable<String>()
        XCTAssertNil(AXTreeWalker.walk(root: "missing", source: source, refs: &noRefs))
    }

    func testRefsStayStableAcrossCaptures() throws {
        let source = sampleSource()
        var refs = RefTable<String>()
        let first = try XCTUnwrap(AXTreeWalker.walk(root: "app", source: source, refs: &refs))
        source.nodes["win"]?.children = ["to", "send"]
        let second = try XCTUnwrap(AXTreeWalker.walk(root: "app", source: source, refs: &refs))
        let firstSend = first.root.children[0].children[0]
        let secondSend = second.root.children[0].children[1]
        XCTAssertEqual(firstSend.ref, secondSend.ref)
        XCTAssertEqual(first.root.ref, second.root.ref)
    }

    func testFocusWithoutHintIgnoresContainers() throws {
        let source = sampleSource()
        var refs = RefTable<String>()
        let capture = try XCTUnwrap(AXTreeWalker.walk(root: "app", source: source, refs: &refs))
        XCTAssertEqual(capture.focusedRef, capture.root.children[0].children[1].ref)
        XCTAssertFalse(capture.root.children[0].focused)
    }

    func testMakeNodeValuesAndLimits() {
        XCTAssertEqual(AXTreeWalker.stringify(.number(1)), "1")
        XCTAssertEqual(AXTreeWalker.stringify(.number(0.5)), "0.5")
        XCTAssertEqual(AXTreeWalker.stringify(.bool(true)), "1")
        XCTAssertEqual(AXTreeWalker.stringify(.number(.nan)), "0")

        let long = String(repeating: "ğ", count: ObservationLimits.maxValueChars + 10)
        let raw = RawAXAttributes<String>(role: "AXTextArea", value: .string(long), position: ScreenPoint(x: .nan, y: 5), width: -4)
        let made = AXTreeWalker.makeNode(ref: "e9", raw: raw)
        XCTAssertEqual(made.value?.count, ObservationLimits.maxValueChars)
        XCTAssertEqual(made.valueTruncated, true)
        XCTAssertEqual(made.frame, rect(0, 5, 0, 0))
        XCTAssertNil(made.label)

        let secureRole = AXTreeWalker.makeNode(ref: "e1", raw: RawAXAttributes<String>(role: "AXSecureTextField", value: .string("x")))
        XCTAssertTrue(secureRole.secure)
        XCTAssertNil(secureRole.value)

        let titled = AXTreeWalker.makeNode(ref: "e2", raw: RawAXAttributes<String>(role: "AXButton", title: "OK", description: "Confirm", help: "h"))
        XCTAssertEqual(titled.label, "OK")
        XCTAssertEqual(titled.description, "Confirm")
        XCTAssertEqual(AXTreeWalker.makeNode(ref: "e3", raw: RawAXAttributes<String>(role: "")).role, "AXUnknown")
    }

    func testOptionsAreClamped() {
        XCTAssertEqual(AXWalkOptions(maxNodes: 1_000_000).maxNodes, ObservationLimits.maxAxNodes)
        XCTAssertEqual(AXWalkOptions(maxDepth: -3, maxNodes: 0).maxDepth, 0)
        XCTAssertEqual(AXWalkOptions(maxNodes: 0).maxNodes, 1)
    }

    func testRoleClassification() {
        XCTAssertFalse(AXRoleName.mayCarryValue(role: "AXGroup"))
        XCTAssertTrue(AXRoleName.mayCarryValue(role: "AXTextField"))
        XCTAssertTrue(AXRoleName.mayCarryValue(role: "AXCheckBox"))
        XCTAssertFalse(AXRoleName.mayHaveActions(role: "AXStaticText"))
        XCTAssertTrue(AXRoleName.mayHaveActions(role: "AXButton"))
        XCTAssertTrue(AXRoleName.isSecure(role: "AXTextField", subrole: "AXSecureTextField"))
        XCTAssertFalse(AXRoleName.isSecure(role: "AXTextField", subrole: "AXSearchField"))
        XCTAssertEqual(AXChangeKind(notification: "AXValueChanged"), .valueChanged)
        XCTAssertEqual(AXChangeKind(notification: "AXSomethingNew"), .other)
        for name in AXNotificationName.observed { XCTAssertNotEqual(AXChangeKind(notification: name), .other, name) }
    }
}

final class AXTreeDifferTests: XCTestCase {
    private func changes(_ old: AXNode, _ new: AXNode, file: StaticString = #filePath, line: UInt = #line) -> [AXChange] {
        guard case .changes(let changes) = AXTreeDiffer.diff(old: old, new: new) else {
            XCTFail("expected a diff", file: file, line: line)
            return []
        }
        XCTAssertEqual(AXTreeDiffer.apply(changes, to: old), new, "applying the diff must reproduce the new tree", file: file, line: line)
        return changes
    }

    func testIdenticalTreesProduceNoChanges() {
        let tree = node("e1", children: [node("e2"), node("e3", children: [node("e4")])])
        XCTAssertEqual(changes(tree, tree), [])
    }

    func testFieldUpdateBecomesPatch() {
        let old = node("e1", children: [node("e2", "AXTextField", value: "a")])
        var new = old
        new.children[0].value = "ab"
        new.children[0].focused = true
        new.children[0].frame = rect(1, 2, 3, 4)
        XCTAssertEqual(changes(old, new), [
            .update(ref: "e2", patch: AXNodePatch(value: "ab", frame: rect(1, 2, 3, 4), focused: true)),
        ])
    }

    func testAddAndRemoveWithIndices() {
        let old = node("e1", children: [node("e2"), node("e3"), node("e4")])
        let new = node("e1", children: [node("e5"), node("e2"), node("e4"), node("e6", children: [node("e7")])])
        let result = changes(old, new)
        XCTAssertEqual(result.first, .remove(ref: "e3"), "removals come first")
        XCTAssertTrue(result.contains(.add(parentRef: "e1", index: 0, node: node("e5"))))
        XCTAssertTrue(result.contains(.add(parentRef: "e1", index: 3, node: node("e6", children: [node("e7")]))))
        XCTAssertEqual(AXTreeDiffer.weight(of: result), 4)
    }

    func testReorderMovesTheMinimumNumberOfNodes() {
        let old = node("e1", children: [node("e2"), node("e3"), node("e4"), node("e5")])
        let new = node("e1", children: [node("e3"), node("e4"), node("e5"), node("e2")])
        let result = changes(old, new)
        XCTAssertEqual(result, [.remove(ref: "e2"), .add(parentRef: "e1", index: 3, node: node("e2"))])
    }

    func testMoveBetweenParents() {
        let old = node("e1", children: [node("e2", children: [node("e4", label: "moved")]), node("e3")])
        let new = node("e1", children: [node("e2"), node("e3", children: [node("e4", label: "moved")])])
        let result = changes(old, new)
        XCTAssertEqual(result, [.remove(ref: "e4"), .add(parentRef: "e3", index: 0, node: node("e4", label: "moved"))])
    }

    func testClearedFieldReplacesTheNode() {
        let old = node("e1", children: [node("e2", label: "Draft", value: "text"), node("e3")])
        var new = old
        new.children[0].value = nil
        let result = changes(old, new)
        XCTAssertEqual(result, [.remove(ref: "e2"), .add(parentRef: "e1", index: 0, node: new.children[0])])
    }

    func testBecomingSecureReplacesTheNodeSoTheValueDisappears() {
        let old = node("e1", children: [node("e2", "AXTextField", value: "visible")])
        var new = old
        new.children[0].secure = true
        new.children[0].value = nil
        let result = changes(old, new)
        XCTAssertEqual(result.count, 2)
        if case .add(_, _, let added) = result[1] {
            XCTAssertTrue(added.secure)
            XCTAssertNil(added.value)
        } else {
            XCTFail("expected the node to be re-added")
        }
    }

    func testRootProblemsRequireSnapshot() {
        XCTAssertEqual(AXTreeDiffer.diff(old: node("e1"), new: node("e2")), .snapshotRequired)
        XCTAssertEqual(AXTreeDiffer.diff(old: node("e1", label: "a"), new: node("e1")), .snapshotRequired)
    }

    func testTruncationFlagTravelsWithValue() {
        var old = node("e1", children: [node("e2", value: "abc")])
        old.children[0].valueTruncated = true
        var new = old
        new.children[0].valueTruncated = nil
        XCTAssertEqual(changes(old, new), [.update(ref: "e2", patch: AXNodePatch(value: "abc", valueTruncated: false))])
        new.children[0].value = "abcd"
        new.children[0].valueTruncated = true
        _ = changes(old, new)
    }

    func testLongestIncreasingRun() {
        XCTAssertEqual(AXTreeDiffer.longestIncreasingRun([]), [])
        XCTAssertEqual(AXTreeDiffer.longestIncreasingRun([0, 1, 2]), [0, 1, 2])
        XCTAssertEqual(AXTreeDiffer.longestIncreasingRun([3, 0, 1, 2]), [1, 2, 3])
        XCTAssertEqual(AXTreeDiffer.longestIncreasingRun([2, 1, 0]).count, 1)
        XCTAssertEqual(AXTreeDiffer.longestIncreasingRun([0, 8, 4, 12, 2, 10, 6, 14, 1, 9]).count, 4)
    }

    /// Random edits: whatever happened to the tree, applying the diff to the
    /// old tree must yield exactly the new tree.
    func testRandomMutationsRoundTrip() {
        var generator = SplitMix(seed: 0x5EED)
        for round in 0..<300 {
            var nextRef = 1
            let old = randomTree(depth: 0, nextRef: &nextRef, generator: &generator)
            var new = old
            let mutations = Int(generator.next() % 6) + 1
            for _ in 0..<mutations { mutate(&new, nextRef: &nextRef, generator: &generator) }
            switch AXTreeDiffer.diff(old: old, new: new) {
            case .changes(let changes):
                XCTAssertEqual(AXTreeDiffer.apply(changes, to: old), new, "round \(round)")
                if old == new { XCTAssertTrue(changes.isEmpty, "round \(round)") }
            case .snapshotRequired:
                // Only legal when the root itself changed in an inexpressible way.
                XCTAssertEqual(AXTreeDiffer.patch(from: old, to: new), .inexpressible, "round \(round)")
            }
        }
    }

    private struct SplitMix {
        var state: UInt64
        init(seed: UInt64) { state = seed }
        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
    }

    private func randomTree(depth: Int, nextRef: inout Int, generator: inout SplitMix) -> AXNode {
        let ref = "e\(nextRef)"
        nextRef += 1
        let childCount = depth >= 3 ? 0 : Int(generator.next() % 4)
        let children = (0..<childCount).map { _ in randomTree(depth: depth + 1, nextRef: &nextRef, generator: &generator) }
        return node(ref, label: generator.next() % 2 == 0 ? "l\(ref)" : nil, value: generator.next() % 3 == 0 ? "v" : nil, children: children)
    }

    private func allPaths(_ root: AXNode) -> [[Int]] {
        var paths: [[Int]] = [[]]
        func visit(_ current: AXNode, _ path: [Int]) {
            for (index, child) in current.children.enumerated() {
                paths.append(path + [index])
                visit(child, path + [index])
            }
        }
        visit(root, [])
        return paths
    }

    private func with(_ root: inout AXNode, path: [Int], _ body: (inout AXNode) -> Void) {
        guard let first = path.first else { return body(&root) }
        with(&root.children[first], path: Array(path.dropFirst()), body)
    }

    private func mutate(_ root: inout AXNode, nextRef: inout Int, generator: inout SplitMix) {
        let paths = allPaths(root)
        let path = paths[Int(generator.next() % UInt64(paths.count))]
        switch generator.next() % 7 {
        case 0: // edit a field
            with(&root, path: path) { $0.value = "v\(generator.next() % 5)" }
        case 1: // clear a field
            with(&root, path: path) { $0.label = nil }
        case 2: // insert a new child
            let ref = "e\(nextRef)"
            nextRef += 1
            with(&root, path: path) { target in
                target.children.insert(node(ref), at: Int(generator.next() % UInt64(target.children.count + 1)))
            }
        case 3: // remove a child
            with(&root, path: path) { target in
                if !target.children.isEmpty { target.children.remove(at: Int(generator.next() % UInt64(target.children.count))) }
            }
        case 4: // shuffle children
            with(&root, path: path) { target in
                guard target.children.count > 1 else { return }
                for index in stride(from: target.children.count - 1, to: 0, by: -1) {
                    target.children.swapAt(index, Int(generator.next() % UInt64(index + 1)))
                }
            }
        case 5: // move a subtree under another parent
            guard path.count >= 1 else { return }
            var moved: AXNode?
            with(&root, path: Array(path.dropLast())) { moved = $0.children.remove(at: path[path.count - 1]) }
            guard let moved else { return }
            let targets = allPaths(root)
            let target = targets[Int(generator.next() % UInt64(targets.count))]
            with(&root, path: target) { $0.children.append(moved) }
        default: // toggle flags
            with(&root, path: path) {
                $0.enabled.toggle()
                $0.selected = true
            }
        }
    }
}
